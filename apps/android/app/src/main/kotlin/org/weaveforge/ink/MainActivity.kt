package org.weaveforge.ink

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.CookieManager
import android.webkit.SafeBrowsingResponse
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.net.URI

/**
 * The Android inking shell (docs/internal/design/ink-native-bridges.md §2).
 *
 * The whole app is the web app, loaded in a WebView; this activity adds one
 * thing over it, the [InkingOverlayView], and the bridge the web side uses to
 * tell the overlay where the page is and what the pen looks like. A finished
 * stroke goes back as `window.onNativeStrokeComplete([x, y, p, t, ...])`.
 *
 * ## Why this activity has a navigation policy
 *
 * `addJavascriptInterface` grants a capability to the *WebView*, not to an
 * origin: every document that loads in it can call `window.AndroidInkingBridge`.
 * With the default `WebViewClient` — whose `shouldOverrideUrlLoading` returns
 * `false`, i.e. "load everything here" — an OAuth redirect, a DOI link in a
 * paper, a collaborator's `<a href>` in a shared note and an attacker's page
 * opened from a search result are all callers. Android's own lint names
 * untrusted content in a WebView that has a JS interface as the most common
 * WebView vulnerability, and this shell is a browser without the browser's
 * security UI: no padlock, no origin indicator, no safe-browsing interstitial
 * unless one is asked for.
 *
 * So the policy is an explicit host allow-list, decided at build time from the
 * URL the shell was built to load (see `app/build.gradle.kts`). Nothing a page
 * contains can extend it.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var inkOverlay: InkingOverlayView
    private lateinit var inkGesture: InkGestureView

    /** Top-level hosts the shell may navigate to, from the build that produced it. */
    private val allowedHosts: Set<String> = HostAllowList.parse(BuildConfig.ALLOWED_HOSTS)

    /** Hosts the shell may fetch sub-resources from (API, R2 blobs, fonts, OAuth assets). */
    private val allowedResourceHosts: Set<String> = HostAllowList.parse(BuildConfig.ALLOWED_RESOURCE_HOSTS)

    /** Configured development host permitted over cleartext `http://` (null in production). */
    private val cleartextDevHost: String? = runCatching { URI(BuildConfig.APP_URL) }.getOrNull()
        ?.takeIf { it.scheme?.lowercase() == "http" }
        ?.host
        ?.lowercase()
        ?.takeIf { it.isNotEmpty() }

    private val accountPicker = GoogleAccountPicker(this)

    private fun isAllowed(uri: Uri?): Boolean =
        HostAllowList.allowsUrl(uri?.scheme, uri?.host, allowedHosts, cleartextDevHost)

    private fun isAllowedResource(uri: Uri?): Boolean =
        HostAllowList.allowsUrl(uri?.scheme, uri?.host, allowedResourceHosts, cleartextDevHost)

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        inkOverlay = findViewById(R.id.inkOverlay)

        // The parent decides which layer a touch stream belongs to; it wires its
        // overlay itself from the layout's id. The bridge needs it for the pen state.
        inkGesture = findViewById(R.id.inkGesture)

        // Android 15 (targetSdk 35) enforces edge-to-edge. Apply system-bar,
        // cutout, and keyboard insets as outer margins on `inkGesture` (never
        // inner padding) so `webView` and `inkOverlay` keep identical (0, 0)
        // coordinates while the app stays clear of the status and nav bars.
        ViewCompat.setOnApplyWindowInsetsListener(inkGesture) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars()
                    or WindowInsetsCompat.Type.displayCutout()
                    or WindowInsetsCompat.Type.ime(),
            )
            val lp = view.layoutParams as? ViewGroup.MarginLayoutParams
            if (lp != null) {
                lp.setMargins(insets.left, insets.top, insets.right, insets.bottom)
                view.layoutParams = lp
            }
            WindowInsetsCompat.CONSUMED
        }

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            // A tap is required before anything plays. Off, any loaded page could
            // start audio and video unprompted — and a note can carry a
            // collaborator's link.
            mediaPlaybackRequiresUserGesture = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            // A WebView is a browser minus the security UI; safe browsing is the
            // one interstitial it can still show, so it is asked for explicitly.
            setSafeBrowsingEnabled(true)
            // The shell loads one first-party origin. It has no reason to reach
            // the filesystem or a content provider, and file: URLs are a
            // long-standing WebView escalation path.
            //
            // `setAllowFileAccessFromFileURLs` and `setAllowUniversalAccessFromFileURLs`
            // are deliberately not set: both are deprecated no-ops at minSdk 29 and
            // above, which is where this module starts. Setting them compiles with a
            // warning and does nothing, so they were removed rather than left in as
            // reassurance — `allowFileAccess = false` is what actually closes the path.
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            // Google OAuth blocks generic Android WebViews with error 403: disallowed_useragent
            // when the User-Agent contains '; wv' or 'Version/4.0'.
            // Stripping those markers yields standard Chrome Mobile so Google OAuth and
            // external providers function properly. The web app detects the native bridge
            // via window.AndroidInkingBridge, not by User-Agent token.
            val rawUa = userAgentString
            userAgentString = rawUa
                .replace("; wv", "")
                .replace(Regex("Version/[0-9.]+ "), "")
        }

        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        webView.overScrollMode = View.OVER_SCROLL_NEVER

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
            ): Boolean {
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase()
                if (isAllowed(uri)) return false
                if (scheme == "about") return false

                // Subframe (`<iframe>`) navigations must never launch external apps or
                // system browsers; allow safe inline schemes and silently cancel everything else.
                if (!request.isForMainFrame) {
                    if (scheme == "data" || scheme == "blob") return false
                    Log.w(TAG, "Blocked external subframe navigation to ${uri.host ?: scheme ?: "unknown"}")
                    return true
                }

                // If navigation is to an external origin, hand it off to the system browser
                // only for explicitly allowed external schemes (never intent://, file://, etc.).
                if (!HostAllowList.isAllowedExternalScheme(uri.scheme)) {
                    Log.w(TAG, "Blocked external navigation with disallowed scheme: ${uri.scheme ?: "none"}")
                    return true
                }
                return try {
                    val intent = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
                    view?.context?.startActivity(intent)
                    true
                } catch (e: Exception) {
                    Log.w(TAG, "Refused navigation to ${uri.host ?: "unknown host"}: ${e.message}")
                    true
                }
            }

            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?,
            ): WebResourceResponse? {
                val uri = request?.url
                val scheme = uri?.scheme?.lowercase()
                // Enforce top-level allowlist on main-frame requests too: Android does not
                // invoke `shouldOverrideUrlLoading` for top-level HTTP POST form submissions.
                if (request?.isForMainFrame == true) {
                    if (isAllowed(uri) || scheme == "about") return null
                    Log.w(TAG, "Blocked main-frame request to ${uri?.host ?: "an unknown host"}")
                    return WebResourceResponse("text/plain", "utf-8", null)
                }
                // Sub-resources too: a page on an allowed origin can point a
                // script or an image at an internal host, and that request would
                // otherwise go out with the shell's network identity.
                if (isAllowedResource(uri)) return null
                if (scheme == "data" || scheme == "blob" || scheme == "about") return null
                Log.w(TAG, "Blocked sub-resource from ${uri?.host ?: "an unknown host"}")
                return WebResourceResponse("text/plain", "utf-8", null)
            }

            override fun onSafeBrowsingHit(
                view: WebView?,
                request: WebResourceRequest?,
                threatType: Int,
                callback: SafeBrowsingResponse?,
            ) {
                // Back to safety rather than proceeding: the user has no address
                // bar here to tell them where they are.
                callback?.backToSafety(true)
            }
        }

        // Installed for the life of the WebView, not per document. What keeps
        // other origins away from it is the navigation policy above: only an
        // allowed host loads here, anything else goes to the system browser.
        // It is removed in `onDestroy`.
        webView.addJavascriptInterface(NativeBridge(inkOverlay, inkGesture), BRIDGE_NAME)
        accountPicker.install(webView, BuildConfig.APP_URL)

        inkOverlay.onStrokeFinished = { pointsJson ->
            runOnUiThread {
                webView.evaluateJavascript(
                    "typeof window.onNativeStrokeComplete === 'function' && window.onNativeStrokeComplete($pointsJson)",
                    null,
                )
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        // `restoreState` returns null when it could not restore anything; a blank
        // shell is worse than starting at the app's address again. Rotation is
        // handled by `configChanges`, so this path is a restore after process death.
        val incoming = routeUrl(intent)
        val restored = savedInstanceState?.let { webView.restoreState(it) }
        if (incoming != null) {
            webView.loadUrl(incoming)
        } else if (restored == null) {
            webView.loadUrl(BuildConfig.APP_URL)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        routeUrl(intent)?.let(webView::loadUrl)
    }

    /**
     * The page a launch asks for: either a named route extra from the deadlines
     * widget (`ROUTE_PLAN`), or a verified `https` Android App Link targeting
     * `BuildConfig.APP_URL`'s exact host (e.g. an email magic-link callback).
     */
    private fun routeUrl(intent: Intent?): String? {
        if (intent == null) return null
        val namedPath = when (intent.getStringExtra(EXTRA_ROUTE)) {
            ROUTE_PLAN -> "/plan"
            else -> null
        }
        if (namedPath != null) {
            val url = runCatching { URI(BuildConfig.APP_URL).resolve(namedPath).toString() }.getOrNull() ?: return null
            return url.takeIf { isAllowed(Uri.parse(it)) }
        }
        if (intent.action == Intent.ACTION_VIEW) {
            val link = HostAllowList.appLinkUrl(intent.dataString, BuildConfig.APP_URL) ?: return null
            return link.takeIf { isAllowed(Uri.parse(it)) }
        }
        return null
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        accountPicker.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    /**
     * The WebView teardown checklist, in order.
     *
     * `destroy()` releases the native engine but not the Java-side graph that
     * points at it. A WebView holds a strong reference to every
     * `@JavascriptInterface` object, and [NativeBridge] holds the overlay, whose
     * `onStrokeFinished` lambda captures this activity's `webView` — three
     * objects holding each other, none released, so the whole activity (layout,
     * WebView, renderer, DOM) survives a destroy until the process is killed.
     * The front-buffered renderer also keeps a callback that would otherwise
     * outlive the surface.
     *
     * (The activity already declares `configChanges` for orientation, so a rotate
     * is not a destroy at all; this path is a real finish, a task removal or a
     * low-memory kill.)
     */
    override fun onDestroy() {
        // Break the callback cycle first, so nothing can post into a dead renderer.
        inkOverlay.release()
        accountPicker.release(webView)
        // Detach the capability before the page can be reloaded by anything else.
        webView.removeJavascriptInterface(BRIDGE_NAME)
        webView.stopLoading()
        webView.loadUrl("about:blank")
        webView.removeAllViews()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }

    /**
     * What `window.AndroidInkingBridge` is on the web side. Every method runs on
     * the WebView's JavaScript thread, so anything touching the view is posted
     * to the main thread. Only primitives cross; the viewport is five numbers.
     *
     * The interface is installed for the whole life of the WebView today, which
     * is safe only because the navigation policy above confines that WebView to
     * one origin. If this bridge ever grows a method that touches storage, the
     * same origin gate has to be re-argued for it rather than assumed.
     */
    class NativeBridge(
        private val overlay: InkingOverlayView,
        private val gesture: InkGestureView,
    ) {
        /**
         * Which tool is selected, and whether the page is pen-only.
         *
         * The tool name is what decides gesture routing, so it has to cross the
         * bridge: with Select chosen the pen manipulates the page and nothing inks,
         * and with Pen or Highlighter chosen the pen writes while one finger still
         * moves the paper and two still move and zoom it.
         *
         * Setting this through [setTool] would tie routing to a colour pick — the ink
         * bar calls `setTool` for a width change too — so the mode is its own call.
         * That also keeps the ink bar's own separation ("no tool selected" is a state,
         * not a colour) visible on this side.
         *
         * `penOnly` stays in the signature because the web side passes it; that
         * side's own gate is what enforces it, so nothing here reads it.
         */
        @Suppress("UNUSED_PARAMETER")
        @JavascriptInterface
        fun setToolMode(tool: String, penOnly: Boolean) {
            val mode = if (tool == "pen" || tool == "highlighter") {
                InkToolMode.INK
            } else {
                InkToolMode.NONE
            }
            gesture.post {
                gesture.toolMode = mode
                overlay.visibility = if (mode == InkToolMode.INK) View.VISIBLE else View.GONE
            }
        }

        @JavascriptInterface
        fun setViewport(left: Float, top: Float, width: Float, height: Float, dpr: Float) {
            overlay.post { overlay.setViewport(left * dpr, top * dpr, width * dpr, height * dpr) }
        }

        @JavascriptInterface
        fun clearViewport() {
            overlay.post { overlay.clearViewport() }
        }

        @JavascriptInterface
        fun setTool(colourArgb: String, widthPx: Float) {
            val colour = try {
                Color.parseColor(colourArgb)
            } catch (_: IllegalArgumentException) {
                Color.BLACK
            }
            overlay.post { overlay.setPenStyle(colour, widthPx) }
        }

        /**
         * A no-op kept because the web side still calls it. Pen-only is enforced by
         * the web side's own gate, and gesture ownership is the tool mode's job, so
         * nothing on this side reads it.
         */
        @Suppress("UNUSED_PARAMETER")
        @JavascriptInterface
        fun setPenOnly(enabled: Boolean) = Unit

        /** A no-op for the same reason: no rest-zone heuristic reads it yet. */
        @Suppress("UNUSED_PARAMETER")
        @JavascriptInterface
        fun setHandedness(hand: String) = Unit

        @JavascriptInterface
        fun clearOverlay() {
            overlay.post { overlay.clear() }
        }
    }

    companion object {
        private const val TAG = "WeaveForgeInk"
        private const val BRIDGE_NAME = "AndroidInkingBridge"

        /** Which page to open; one of the `ROUTE_*` names. */
        const val EXTRA_ROUTE = "org.weaveforge.ink.ROUTE"
        const val ROUTE_PLAN = "plan"
    }
}
