import SwiftUI

/// Where a tap on a title leads.
enum TitleLink: Hashable {
    case show(String)
    case movie(String)
}

struct MainTabs: View {
    let session: Session
    @State private var screens: Screens
    @State private var watchingPath: [TitleLink] = []
    @Environment(\.scenePhase) private var scenePhase

    init(session: Session) {
        self.session = session
        _screens = State(initialValue: Screens(session: session))
    }

    var body: some View {
        TabView {
            Tab("Watching", systemImage: "play.tv") {
                NavigationStack(path: $watchingPath) {
                    WatchingView(screens: screens, open: open) {
                        ProfileMenu(nickname: screens.me.screen?.nickname, signOut: session.signOut)
                    }
                    .navigationDestination(for: TitleLink.self) { link in
                        switch link {
                        case .show(let id): ShowView(id: id, screens: screens)
                        case .movie(let id): MovieView(id: id, screens: screens)
                        }
                    }
                }
            }
            Tab("Library", systemImage: "books.vertical") { NotBuiltYet(name: "Library") }
            Tab("Discover", systemImage: "sparkles") { NotBuiltYet(name: "Discover") }
            Tab("Lists", systemImage: "list.bullet") { NotBuiltYet(name: "Lists") }
            Tab("Search", systemImage: "magnifyingglass", role: .search) {
                NotBuiltYet(name: "Search")
            }
        }
        // iOS 27 puts Search in the bar with the others unless choosing it also
        // starts a search; this keeps it in its own circle, as on iOS 26.
        .tabViewSearchActivation(.searchTabSelection)
        .alert(
            screens.refusal?.title ?? "",
            isPresented: Binding(
                get: { screens.refusal != nil && !screens.sheetIsOpen },
                set: { if !$0 { screens.refusal = nil } }
            )
        ) {
            Button("OK") {}
        } message: {
            Text(screens.refusal?.message ?? "")
        }
        .onChange(of: scenePhase, initial: true) {
            guard scenePhase == .active else { return }
            Task { await screens.watching.loadIfOld() }
            Task { await screens.me.loadIfOld() }
        }
    }

    private func open(_ link: TitleLink) {
        // Every visit starts at the season being watched.
        if case .show(let id) = link { screens.show(id).forgetQuery() }
        watchingPath.append(link)
    }
}

/// Stands in for a screen phase 4 brings.
private struct NotBuiltYet: View {
    let name: String

    var body: some View {
        ContentUnavailableView(
            name,
            systemImage: "hammer",
            description: Text("Not built yet. Use the website for now.")
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
    }
}

/// The avatar. Phase 4 makes it open the profile; until then it only signs out.
private struct ProfileMenu: View {
    let nickname: String?
    let signOut: () -> Void

    var body: some View {
        Menu {
            Section(nickname ?? "Signed in") {
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    signOut()
                }
            }
        } label: {
            Text(Format.initials(nickname))
                .font(.subheadline.bold())
                .foregroundStyle(Theme.onAccent)
                .frame(width: 36, height: 36)
                .background(Theme.accent, in: .circle)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .accessibilityLabel("Profile")
    }
}
