import SwiftUI

@main
struct TVTrackerApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    /// Nil until `ios/setup.sh` has said where the site is. Not the view's own,
    /// because "Mark watched" on a notification needs it with no view there.
    private static let session = siteURL.map {
        Session(client: APIClient(baseURL: $0), tokens: Keychain(), cache: .standard)
    }

    static let push = session.map {
        Push(
            session: $0, phone: ThisPhone(),
            isAvailable: Bundle.main.object(forInfoDictionaryKey: "PushEnabled") as? String == "YES",
            environment: environment)
    }

    /// Which of Apple's servers this build's token is for. The wrong one fails
    /// silently.
    private static var environment: String {
        #if DEBUG
            "sandbox"
        #else
            "production"
        #endif
    }

    @State private var lock = AppLock(owner: PhoneOwner())

    var body: some Scene {
        WindowGroup {
            Group {
                if let session = Self.session, let push = Self.push, let site = Self.siteURL {
                    if let token = session.token {
                        // A new sign-in starts every screen afresh.
                        SignedInView(session: session, lock: lock, push: push).id(token)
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
            // The choice goes with the account, and a password was enough to sign in.
            .onChange(of: Self.session?.token) { _, token in
                guard token == nil else { return }
                lock.turnOff()
                Self.push?.signedOut()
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
