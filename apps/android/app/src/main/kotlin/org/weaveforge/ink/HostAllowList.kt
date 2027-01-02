package org.weaveforge.ink

import java.net.URI

/**
 * The build's host allow-list (`BuildConfig.ALLOWED_HOSTS`, see
 * `app/build.gradle.kts`) and the one rule for matching it. The shell's
 * navigation policy, the widget setup screen and [PlanWidgetModel] all use it,
 * so they cannot drift apart. Free of Android types, so it is a JVM test.
 */
object HostAllowList {
    private val EXTERNAL_SCHEMES = setOf("http", "https", "mailto", "tel", "sms")

    /** The comma-separated build list, trimmed and lower-cased, blanks dropped. */
    fun parse(csv: String): Set<String> =
        csv.split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()

    /** Whether [host] is a listed host or a subdomain of one. */
    fun allows(host: String?, hosts: Collection<String>): Boolean {
        val h = host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        return hosts.any { h == it || h.endsWith(".$it") }
    }

    /**
     * Whether a URL with [scheme] and [host] may load inside the shell.
     *
     * Requires `https`, except `http` is permitted strictly for the configured
     * development [cleartextHost] (exact host match).
     */
    fun allowsUrl(
        scheme: String?,
        host: String?,
        hosts: Collection<String>,
        cleartextHost: String? = null,
    ): Boolean {
        val s = scheme?.lowercase() ?: return false
        val h = host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return false
        if (!allows(h, hosts)) return false
        return when (s) {
            "https" -> true
            "http" -> cleartextHost != null && h == cleartextHost.lowercase()
            else -> false
        }
    }

    /** Schemes permitted for external `ACTION_VIEW` handoffs out of the WebView. */
    fun isAllowedExternalScheme(scheme: String?): Boolean =
        scheme?.lowercase()?.let { it in EXTERNAL_SCHEMES } == true

    /**
     * Validates an incoming Android App Link (`ACTION_VIEW`) URL before loading it
     * into the WebView (for example, an email sign-in magic link or password reset).
     *
     * Requires `https`, exact match to [appUrl]'s host, no embedded credentials,
     * and standard HTTPS port. Preserves query parameters and hash fragments
     * (needed by Supabase auth callbacks).
     */
    fun appLinkUrl(rawUrl: String?, appUrl: String): String? {
        val candidate = rawUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val uri = runCatching { URI(candidate) }.getOrNull() ?: return null
        val expectedHost = runCatching { URI(appUrl) }.getOrNull()?.host?.lowercase()?.takeIf { it.isNotEmpty() }
            ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true)) return null
        if (uri.userInfo != null) return null
        if (uri.port != -1 && uri.port != 443) return null
        val host = uri.host?.lowercase() ?: return null
        if (host != expectedHost) return null
        return candidate
    }
}
