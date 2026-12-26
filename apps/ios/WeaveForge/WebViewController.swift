import SafariServices
import UIKit
import WebKit

/// The whole app is the web app in a WKWebView, with a strict host and scheme
/// policy (aligned with the Android shell in apps/android/app/build.gradle.kts):
/// allowed HTTPS origins load here; external web links open in Safari; mailto,
/// tel and sms hand off to the system.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private static let maxTerminationReloads = 3
    private static let terminationWindowSeconds: TimeInterval = 30

    private var webView: WKWebView!
    private var terminationReloadTimestamps: [Date] = []

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        // Google sign-in refuses embedded web views whose UA lacks the Safari token.
        config.applicationNameForUserAgent = "Version/17.0 Mobile/15E148 Safari/604.1"

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0xF1 / 255, green: 0xEC / 255, blue: 0xE1 / 255, alpha: 1)
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        webView.load(URLRequest(url: NavigationPolicy.appURL))
    }

    private func presentSafari(_ url: URL) {
        guard presentedViewController == nil, let host = url.host, !host.isEmpty else { return }
        present(SFSafariViewController(url: url), animated: true)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        switch NavigationPolicy.decideNavigation(url: navigationAction.request.url, isMainFrame: isMainFrame) {
        case .allow:
            decisionHandler(.allow)
        case .openInSafari(let url):
            decisionHandler(.cancel)
            presentSafari(url)
        case .openExternal(let url):
            decisionHandler(.cancel)
            UIApplication.shared.open(url)
        case .cancel:
            decisionHandler(.cancel)
        }
    }

    // window.open / target="_blank": load allowed HTTPS pages here (OAuth popups),
    // open other web links in Safari, and hand off mailto/tel/sms to the system.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil {
            switch NavigationPolicy.decideNewWindow(url: navigationAction.request.url) {
            case .allow:
                webView.load(navigationAction.request)
            case .openInSafari(let url):
                presentSafari(url)
            case .openExternal(let url):
                UIApplication.shared.open(url)
            case .cancel:
                break
            }
        }
        return nil
    }

    // A killed web content process leaves a blank view; reload it, rate-limited so
    // a crash loop cannot spin indefinitely.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        terminationReloadTimestamps = terminationReloadTimestamps.filter {
            now.timeIntervalSince($0) < Self.terminationWindowSeconds
        }
        guard terminationReloadTimestamps.count < Self.maxTerminationReloads else { return }
        terminationReloadTimestamps.append(now)
        if webView.url != nil {
            webView.reload()
        } else {
            webView.load(URLRequest(url: NavigationPolicy.appURL))
        }
    }
}
