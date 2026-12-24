import SwiftUI

@main
struct TVTrackerApp: App {
    /// Nil until `ios/setup.sh` has said where the site is.
    @State private var session = Self.siteURL.map {
        Session(client: APIClient(baseURL: $0), tokens: Keychain(), cache: .standard)
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if let session, let site = Self.siteURL {
                    if let token = session.token {
                        // A new sign-in starts every screen afresh.
                        MainTabs(session: session).id(token)
                    } else {
                        SignInView(session: session, site: site)
                    }
                } else {
                    ContentUnavailableView(
                        "Setup isn't finished",
                        systemImage: "wrench.adjustable",
                        description: Text("Run ios/setup.sh on the Mac, then press Run in Xcode again.")
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.background)
            .foregroundStyle(Theme.foreground)
            .tint(Theme.accent)
            .toggleStyle(SwitchStyle())
            .preferredColorScheme(.dark)
        }
    }

    private static let siteURL: URL? = {
        guard
            let host = Bundle.main.object(forInfoDictionaryKey: "APIHost") as? String,
            !host.isEmpty
        else { return nil }
        return URL(string: "https://\(host)")
    }()
}
