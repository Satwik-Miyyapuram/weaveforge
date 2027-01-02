package org.weaveforge.ink

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The one host match the shell, the widget setup and the widget model share
 * (42-15): a host is allowed when it is a listed host or a subdomain of one.
 */
class HostAllowListTest {
    private val hosts = HostAllowList.parse("weaveforge.org, Google.com,,  ")

    @Test
    fun `the build list is trimmed, lower-cased and has no blanks`() {
        assertEquals(setOf("weaveforge.org", "google.com"), hosts)
        assertEquals(emptySet<String>(), HostAllowList.parse(""))
    }

    @Test
    fun `a listed host and its subdomains are allowed, in any case`() {
        assertTrue(HostAllowList.allows("weaveforge.org", hosts))
        assertTrue(HostAllowList.allows("app.weaveforge.org", hosts))
        assertTrue(HostAllowList.allows("APP.WeaveForge.org", hosts))
        assertTrue(HostAllowList.allows("accounts.google.com", hosts))
    }

    @Test
    fun `a look-alike host is refused`() {
        assertFalse(HostAllowList.allows("evilweaveforge.org", hosts))
        assertFalse(HostAllowList.allows("evil-weaveforge.org", hosts))
        assertFalse(HostAllowList.allows("weaveforge.org.evil.example", hosts))
        assertFalse(HostAllowList.allows("evil.supabase.co", hosts))
        assertFalse(HostAllowList.allows("example.com", hosts))
    }

    @Test
    fun `pinned supabase auth host is allowed without wildcarding other projects`() {
        val pinned = HostAllowList.parse("app.weaveforge.org, accounts.google.com, htrwmhtcvatvmijhjdid.supabase.co")
        assertTrue(HostAllowList.allowsUrl("https", "htrwmhtcvatvmijhjdid.supabase.co", pinned))
        assertFalse(HostAllowList.allowsUrl("https", "evil.supabase.co", pinned))
        assertFalse(HostAllowList.allowsUrl("https", "supabase.co", pinned))
        assertFalse(HostAllowList.allowsUrl("http", "htrwmhtcvatvmijhjdid.supabase.co", pinned))
    }

    @Test
    fun `no host is refused`() {
        assertFalse(HostAllowList.allows(null, hosts))
        assertFalse(HostAllowList.allows("", hosts))
        assertFalse(HostAllowList.allows("weaveforge.org", emptySet()))
    }

    @Test
    fun `allowsUrl requires https except for the configured dev cleartext host`() {
        val devHosts = HostAllowList.parse("app.weaveforge.org, 192.168.1.10")
        assertTrue(HostAllowList.allowsUrl("https", "app.weaveforge.org", devHosts))
        assertTrue(HostAllowList.allowsUrl("HTTPS", "APP.WEAVEFORGE.ORG", devHosts))
        assertFalse(HostAllowList.allowsUrl("http", "app.weaveforge.org", devHosts))
        assertFalse(HostAllowList.allowsUrl("javascript", "app.weaveforge.org", devHosts))
        assertFalse(HostAllowList.allowsUrl("file", "app.weaveforge.org", devHosts))
        assertFalse(HostAllowList.allowsUrl("http", "192.168.1.10", devHosts, cleartextHost = null))
        assertTrue(HostAllowList.allowsUrl("http", "192.168.1.10", devHosts, cleartextHost = "192.168.1.10"))
        assertFalse(HostAllowList.allowsUrl("http", "app.weaveforge.org", devHosts, cleartextHost = "192.168.1.10"))
    }

    @Test
    fun `isAllowedExternalScheme restricts ACTION_VIEW handoffs`() {
        assertTrue(HostAllowList.isAllowedExternalScheme("https"))
        assertTrue(HostAllowList.isAllowedExternalScheme("HTTP"))
        assertTrue(HostAllowList.isAllowedExternalScheme("mailto"))
        assertTrue(HostAllowList.isAllowedExternalScheme("tel"))
        assertTrue(HostAllowList.isAllowedExternalScheme("sms"))
        assertFalse(HostAllowList.isAllowedExternalScheme("intent"))
        assertFalse(HostAllowList.isAllowedExternalScheme("file"))
        assertFalse(HostAllowList.isAllowedExternalScheme("content"))
        assertFalse(HostAllowList.isAllowedExternalScheme("javascript"))
        assertFalse(HostAllowList.isAllowedExternalScheme(null))
    }

    @Test
    fun `appLinkUrl allows exact https app links with auth fragments and rejects other hosts`() {
        val appUrl = "https://app.weaveforge.org/"
        assertEquals(
            "https://app.weaveforge.org/#access_token=abc&type=magiclink",
            HostAllowList.appLinkUrl("https://app.weaveforge.org/#access_token=abc&type=magiclink", appUrl),
        )
        assertEquals(
            "https://app.weaveforge.org/papers?code=xyz",
            HostAllowList.appLinkUrl("https://app.weaveforge.org/papers?code=xyz", appUrl),
        )
        assertNull(HostAllowList.appLinkUrl("http://app.weaveforge.org/#access_token=abc", appUrl))
        assertNull(HostAllowList.appLinkUrl("https://api.weaveforge.org/v1", appUrl))
        assertNull(HostAllowList.appLinkUrl("https://accounts.google.com/signin", appUrl))
        assertNull(HostAllowList.appLinkUrl("https://user@app.weaveforge.org/", appUrl))
        assertNull(HostAllowList.appLinkUrl("https://app.weaveforge.org:8443/", appUrl))
        assertNull(HostAllowList.appLinkUrl("https://evil.example/", appUrl))
        assertNull(HostAllowList.appLinkUrl(null, appUrl))
    }
}
