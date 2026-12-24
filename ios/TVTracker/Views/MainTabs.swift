import SwiftUI

/// A page a tab can open.
enum TitleLink: Hashable {
    case show(String)
    case movie(String)
    case list(String)
    case profile, country, services, notifications

    init(_ title: TitleKey) {
        self = title.kind == .movie ? .movie(title.id) : .show(title.id)
    }
}

/// Where someone is in the app.
struct Places {
    enum Main { case watching, library, discover, lists, search }

    var tab = Main.watching
    var watching: [TitleLink] = []
    var library: [TitleLink] = []
    var discover: [TitleLink] = []
    var lists: [TitleLink] = []
    var search: [TitleLink] = []
}

/// Everything behind the sign-in, and behind Face ID when that is on. The screens
/// are taken away while locked, open sheets included, but what they had loaded and
/// where they were is kept here.
struct SignedInView: View {
    let session: Session
    let lock: AppLock
    let push: Push
    @State private var screens: Screens
    @State private var places = Places()
    /// Grows with each notification opened, which starts the tabs afresh: a page
    /// opened under a sheet wouldn't be seen.
    @State private var visit = 0
    @Environment(\.scenePhase) private var scenePhase

    init(session: Session, lock: AppLock, push: Push) {
        self.session = session
        self.lock = lock
        self.push = push
        _screens = State(initialValue: Screens(session: session))
    }

    var body: some View {
        Group {
            if lock.isLocked {
                LockView(lock: lock)
            } else {
                MainTabs(
                    session: session, lock: lock, push: push, screens: screens, places: $places
                )
                .id(visit)
            }
        }
        .onChange(of: scenePhase, initial: true) {
            switch scenePhase {
            case .background: lock.lock()
            case .active: Task { await push.refresh() }
            default: break
            }
        }
        .onChange(of: push.opening, initial: true) {
            guard let title = push.opening else { return }
            push.opening = nil
            places.tab = .watching
            places.watching = [TitleLink(title)]
            visit += 1
        }
        .onAppear { push.screens = screens }
    }
}

private struct MainTabs: View {
    let session: Session
    let lock: AppLock
    let push: Push
    let screens: Screens
    @Binding var places: Places
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        TabView(selection: $places.tab) {
            Tab("Watching", systemImage: "play.tv", value: Places.Main.watching) {
                titles($places.watching) {
                    WatchingView(screens: screens, open: { open($0, on: $places.watching) }) {
                        avatar(on: $places.watching)
                    }
                }
            }
            Tab("Library", systemImage: "books.vertical", value: Places.Main.library) {
                titles($places.library) {
                    LibraryView(screens: screens, open: { open($0, on: $places.library) }) {
                        avatar(on: $places.library)
                    }
                }
            }
            Tab("Discover", systemImage: "sparkles", value: Places.Main.discover) {
                titles($places.discover) {
                    DiscoverView(screens: screens, open: { open($0, on: $places.discover) }) {
                        avatar(on: $places.discover)
                    }
                }
            }
            Tab("Lists", systemImage: "list.bullet", value: Places.Main.lists) {
                titles($places.lists) {
                    ListsView(screens: screens, open: { open($0, on: $places.lists) }) {
                        avatar(on: $places.lists)
                    }
                }
            }
            Tab("Search", systemImage: "magnifyingglass", value: Places.Main.search, role: .search) {
                titles($places.search) {
                    SearchView(screens: screens) { open($0, on: $places.search) }
                }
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
        // Here once for every tab and sheet: on each screen, those left open in other
        // tabs would answer too.
        .sensoryFeedback(trigger: screens.feeling) { _, feeling in
            switch feeling.kind {
            case .tick: .impact(weight: .light)
            case .choice: .impact(weight: .medium)
            case .refusal: .error
            }
        }
        .onChange(of: scenePhase, initial: true) {
            guard scenePhase == .active else { return }
            Task { await screens.watching.loadIfOld() }
            Task { await screens.me.loadIfOld() }
        }
    }

    private func avatar(on path: Binding<[TitleLink]>) -> some View {
        AvatarButton(nickname: screens.me.screen?.nickname) { open(.profile, on: path) }
    }

    /// A tab whose titles open their pages in it.
    private func titles<Root: View>(
        _ path: Binding<[TitleLink]>, @ViewBuilder root: () -> Root
    ) -> some View {
        NavigationStack(path: path) {
            root().navigationDestination(for: TitleLink.self) { link in
                switch link {
                case .show(let id): ShowView(id: id, screens: screens)
                case .movie(let id): MovieView(id: id, screens: screens)
                case .list(let id): ListView(id: id, screens: screens) { open($0, on: path) }
                case .profile:
                    ProfileView(
                        screens: screens, lock: lock, hasNotifications: push.isAvailable,
                        signOut: session.signOut
                    ) { open($0, on: path) }
                case .country: CountryView(screens: screens)
                case .services: ServicesView(screens: screens)
                case .notifications: NotificationsView(screens: screens, push: push)
                }
            }
        }
    }

    private func open(_ link: TitleLink, on path: Binding<[TitleLink]>) {
        // Every visit starts at the season being watched.
        if case .show(let id) = link { screens.show(id).forgetQuery() }
        path.wrappedValue.append(link)
    }
}

/// Opens the profile.
private struct AvatarButton: View {
    let nickname: String?
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            Avatar(nickname: nickname, size: 36, font: .subheadline.bold())
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Profile")
        .accessibilityShowsLargeContentViewer { Label("Profile", systemImage: "person") }
    }
}
