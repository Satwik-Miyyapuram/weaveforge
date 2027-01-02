import XCTest
@testable import WeaveForge

final class NavigationPolicyTests: XCTestCase {
    func testIsAllowedRequiresHttpsAndAllowListedHost() {
        XCTAssertTrue(NavigationPolicy.isAllowed(URL(string: "https://app.weaveforge.org/papers")))
        XCTAssertTrue(NavigationPolicy.isAllowed(URL(string: "HTTPS://API.WEAVEFORGE.ORG/v1")))
        XCTAssertTrue(NavigationPolicy.isAllowed(URL(string: "https://accounts.google.com/o/oauth2/auth")))
        XCTAssertTrue(NavigationPolicy.isAllowed(URL(string: "https://htrwmhtcvatvmijhjdid.supabase.co/auth/v1/authorize")))

        // Wildcard *.supabase.co tenants are not allow-listed.
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "https://evil.supabase.co/auth/v1")))
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "https://supabase.co/auth/v1")))
        // Plain HTTP on an allow-listed host is rejected.
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "http://app.weaveforge.org/")))
        // Look-alike and untrusted hosts are rejected.
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "https://evilweaveforge.org/")))
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "https://weaveforge.org.evil.example/")))
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "https://docs.google.com/")))
        XCTAssertFalse(NavigationPolicy.isAllowed(URL(string: "javascript:alert(1)")))
        XCTAssertFalse(NavigationPolicy.isAllowed(nil))
    }

    func testDecideNavigationRestrictsDataAndBlobToSubframes() {
        let dataURL = URL(string: "data:text/html,<h1>hi</h1>")!
        let blobURL = URL(string: "blob:https://app.weaveforge.org/123")!

        XCTAssertEqual(NavigationPolicy.decideNavigation(url: dataURL, isMainFrame: true), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: blobURL, isMainFrame: true), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: dataURL, isMainFrame: false), .allow)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: blobURL, isMainFrame: false), .allow)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: URL(string: "about:blank"), isMainFrame: true), .allow)
    }

    func testDecideNavigationCancelsExternalSubframes() {
        let allowed = URL(string: "https://app.weaveforge.org/embed")!
        let externalWeb = URL(string: "https://accounts.youtube.com/accounts/CheckConnection")!
        let mailto = URL(string: "mailto:team@weaveforge.org")!
        let tel = URL(string: "tel:+1234567890")!

        XCTAssertEqual(NavigationPolicy.decideNavigation(url: allowed, isMainFrame: false), .allow)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: externalWeb, isMainFrame: false), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: mailto, isMainFrame: false), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: tel, isMainFrame: false), .cancel)
    }

    func testDecideNavigationRoutesExternalWebAndSystemSchemes() {
        let externalWeb = URL(string: "HTTPS://doi.org/10.1000/xyz")!
        let mailto = URL(string: "MAILTO:team@weaveforge.org")!
        let tel = URL(string: "tel:+1234567890")!
        let sms = URL(string: "sms:+1234567890")!
        let unsafe = URL(string: "file:///etc/passwd")!
        let hostlessHttps = URL(string: "https:")!
        let hostlessHttpPath = URL(string: "http:///foo")!

        XCTAssertEqual(NavigationPolicy.decideNavigation(url: externalWeb, isMainFrame: true), .openInSafari(externalWeb))
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: mailto, isMainFrame: true), .openExternal(mailto))
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: tel, isMainFrame: true), .openExternal(tel))
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: sms, isMainFrame: true), .openExternal(sms))
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: unsafe, isMainFrame: true), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: hostlessHttps, isMainFrame: true), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNavigation(url: hostlessHttpPath, isMainFrame: true), .cancel)
    }

    func testDecideNewWindowHandlesAllowedExternalWebAndExternalSchemes() {
        let allowed = URL(string: "https://accounts.google.com/signin")!
        let external = URL(string: "https://arxiv.org/abs/2401.00001")!
        let mailto = URL(string: "mailto:help@weaveforge.org")!
        let tel = URL(string: "tel:5550100")!
        let sms = URL(string: "sms:5550100")!
        let js = URL(string: "javascript:void(0)")!
        let hostlessHttps = URL(string: "https:")!
        let hostlessHttpPath = URL(string: "http:///foo")!

        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: allowed), .allow)
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: external), .openInSafari(external))
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: mailto), .openExternal(mailto))
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: tel), .openExternal(tel))
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: sms), .openExternal(sms))
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: js), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: hostlessHttps), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: hostlessHttpPath), .cancel)
        XCTAssertEqual(NavigationPolicy.decideNewWindow(url: nil), .cancel)
    }
}
