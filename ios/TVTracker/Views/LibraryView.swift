import SwiftUI

/// Everything tracked that isn't in progress: what to watch later, and what is
/// done with.
struct LibraryView<Profile: View>: View {
    let screens: Screens
    let open: @MainActor (TitleLink) -> Void
    @ViewBuilder let profile: Profile

    /// Full rows of three posters. The web shows ten at a time.
    private static var pageSize: Int { 30 }
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("libraryLayout") private var layout = TitleLayout.posters
    @State private var kind = LibraryKind.shows
    @State private var tab = LibraryTab.watchlist
    /// By section.
    @State private var limits: [String: Int] = [:]

    var body: some View {
        Group {
            switch kind {
            case .shows: page(screens.libraryShows)
            case .movies: page(screens.libraryMovies)
            }
        }
        .background(Theme.background)
        .toolbar(.hidden, for: .navigationBar)
        .feelsChanges(screens)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await loadIfOld()
        }
        .task(id: kind) { await loadIfOld() }
    }

    private func loadIfOld() async {
        switch kind {
        case .shows: await screens.libraryShows.loadIfOld()
        case .movies: await screens.libraryMovies.loadIfOld()
        }
    }

    private func page<Response: LibraryResponse>(_ store: ScreenStore<Response>) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ScreenHeader(title: "Library") { profile }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                choices
                TabRow(selected: $tab) { store.screen?.count($0) }
                Part(store: store) { content($0.sections(tab)) }
            }
            .padding(.bottom, 24)
        }
        .refreshable { [store] in await store.load() }
        .safeAreaInset(edge: .bottom) {
            if store.screen != nil, let failure = store.failure { StaleNotice(failure: failure) }
        }
    }

    private var choices: some View {
        HStack(spacing: 8) {
            ChipRow {
                ForEach(LibraryKind.allCases) { choice in
                    Chip(text: choice.rawValue, selected: choice == kind) { kind = choice }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                layout = layout.other
            } label: {
                Image(systemName: layout.other.symbol)
                    .font(.subheadline.weight(.semibold))
                    .symbolStaysInside()
                    .frame(width: 36, height: 36)
                    .background(Theme.surface, in: .circle)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Show as \(layout.other.rawValue)")
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    @ViewBuilder
    private func content(_ sections: [LibrarySection]) -> some View {
        if sections.isEmpty {
            EmptyNote(
                title: tab == .watchlist ? "Watchlist is empty" : "Nothing archived yet",
                detail: emptyDetail)
        } else {
            LazyVGrid(columns: layout.columns(typeSize), spacing: layout.spacing) {
                ForEach(sections) { section in
                    let limit = limits[section.id] ?? Self.pageSize
                    Section {
                        ForEach(section.titles.prefix(limit)) { title in
                            RowButton { open(kind.link(title.id)) } label: {
                                switch layout {
                                case .posters: PosterCell(title: title, isQuiet: section.isQuiet)
                                case .rows: TitleRow(title: title, isQuiet: section.isQuiet)
                                }
                            }
                            .accessibilityLabel(title.name)
                            .accessibilityValue(title.spokenDetail)
                        }
                    } header: {
                        if let title = section.title {
                            Text(title)
                                .font(.sectionTitle)
                                .accessibilityAddTraits(.isHeader)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, section.id == sections.first?.id ? 8 : 18)
                        }
                    } footer: {
                        MoreButton(left: section.titles.count - limit, step: Self.pageSize) {
                            limits[section.id] = limit + Self.pageSize
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
        }
    }

    /// The web's words.
    private var emptyDetail: String {
        switch (tab, kind) {
        case (.watchlist, .shows):
            "Add shows here when you want to remember to start them later."
        case (.watchlist, .movies):
            "Add movies here when you want to remember to watch them later."
        case (.archive, .shows):
            "Shows land here when you finish them, or when you stop watching one for good."
        case (.archive, .movies):
            "Movies land here when you mark them watched, or when you decide they aren't for you."
        }
    }
}

extension LibraryKind {
    fileprivate func link(_ id: String) -> TitleLink {
        switch self {
        case .shows: .show(id)
        case .movies: .movie(id)
        }
    }
}

private struct TitleRow: View {
    let title: LibraryTitle
    let isQuiet: Bool

    var body: some View {
        HStack(spacing: 12) {
            Artwork(url: title.posterUrl)
                .frame(width: 52, height: 78)
                .clipShape(.rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 3) {
                Text(title.name)
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(isQuiet ? Theme.muted : Theme.foreground)
                HStack(spacing: 6) {
                    if title.isDone { Image(systemName: "checkmark").font(.caption2.weight(.bold)) }
                    Text(title.line).monospacedDigit()
                }
                .font(.caption)
                .foregroundStyle(Theme.muted)
            }
            .lineLimitUnlessLarge(1)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
    }
}
