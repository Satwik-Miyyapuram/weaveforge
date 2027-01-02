import Foundation

/// Pure navigation and host-allowlist policy shared by `WebViewController` and XCTest.
enum NavigationPolicy {
    static let appURL = URL(string: "https://app.weaveforge.org/")!

    /// Top-level hosts allowed to load inside the embedded WKWebView.
    /// Kept narrow to first-party origins, the pinned Supabase Auth project,
    /// and Google OAuth sign-in endpoints (never wildcarding *.supabase.co).
    static let allowedHosts: [String] = [
        "app.weaveforge.org",
        "api.weaveforge.org",
        "weaveforge.org",
        "accounts.google.com",
        "htrwmhtcvatvmijhjdid.supabase.co",
    ]

    /// The only non-web schemes a page may hand to another app (42-07).
    static let externalSchemes: Set<String> = ["mailto", "tel", "sms"]

    enum Decision: Equatable {
        case allow
        case openInSafari(URL)
        case openExternal(URL)
        case cancel
    }

    /// Requires HTTPS and a host matching `allowedHosts` (exact or subdomain).
    static func isAllowed(_ url: URL?) -> Bool {
        guard url?.scheme?.lowercased() == "https",
              let host = url?.host?.lowercased(),
              !host.isEmpty else {
            return false
        }
        return allowedHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
    }

    /// Policy for `webView(_:decidePolicyFor:decisionHandler:)`.
    static func decideNavigation(url: URL?, isMainFrame: Bool) -> Decision {
        let scheme = url?.scheme?.lowercased()
        if scheme == "about" {
            return .allow
        }
        // Restrict `data:` and `blob:` to subframes so untrusted top-level navigations
        // cannot execute in the main WebView frame.
        if !isMainFrame, scheme == "blob" || scheme == "data" {
            return .allow
        }
        if isAllowed(url) {
            return .allow
        }
        // Subframe (`<iframe>`) navigations to non-allowlisted origins must never
        // present Safari or hand off to external apps.
        if !isMainFrame {
            return .cancel
        }
        if let url, scheme == "http" || scheme == "https",
           let host = url.host, !host.isEmpty {
            return .openInSafari(url)
        }
        if let url, let scheme, externalSchemes.contains(scheme) {
            return .openExternal(url)
        }
        return .cancel
    }

    /// Policy for `webView(_:createWebViewWith:for:windowFeatures:)` (`target="_blank"` / `window.open`).
    static func decideNewWindow(url: URL?) -> Decision {
        guard let url else { return .cancel }
        if isAllowed(url) {
            return .allow
        }
        let scheme = url.scheme?.lowercased()
        if scheme == "http" || scheme == "https",
           let host = url.host, !host.isEmpty {
            return .openInSafari(url)
        }
        if let scheme, externalSchemes.contains(scheme) {
            return .openExternal(url)
        }
        return .cancel
    }
}
