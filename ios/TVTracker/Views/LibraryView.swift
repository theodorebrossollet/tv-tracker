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
    @AppStorage("libraryLayout") private var layout = LibraryLayout.posters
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
            ForEach(LibraryKind.allCases) { choice in
                Chip(text: choice.rawValue, selected: choice == kind) { kind = choice }
            }
            Spacer(minLength: 0)
            Button {
                layout = layout.other
            } label: {
                Image(systemName: layout.other.symbol)
                    .font(.subheadline.weight(.semibold))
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
            LazyVGrid(columns: layout.columns, spacing: layout.spacing) {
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

/// Kept on the phone. The website remembers its own.
private enum LibraryLayout: String {
    case posters, rows

    var other: LibraryLayout { self == .posters ? .rows : .posters }

    var symbol: String { self == .posters ? "square.grid.2x2" : "list.bullet" }

    var spacing: CGFloat { self == .posters ? 14 : 8 }

    var columns: [GridItem] {
        Array(
            repeating: GridItem(.flexible(), spacing: 10, alignment: .top),
            count: self == .posters ? 3 : 1)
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

extension LibraryTitle {
    fileprivate var line: String {
        [detail, rating].compactMap { $0 }.joined(separator: " · ")
    }

    /// The posters show less than this, so it is said for both.
    fileprivate var spokenDetail: String {
        [isDone ? "Done" : nil, detail, rating.map { "Rated \($0.dropFirst(2))" }]
            .compactMap { $0 }
            .joined(separator: ", ")
    }
}

private struct PosterCell: View {
    let title: LibraryTitle
    let isQuiet: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Artwork(url: title.posterUrl)
                .aspectRatio(2 / 3, contentMode: .fit)
                .opacity(isQuiet ? 0.7 : 1)
                .overlay(alignment: .topTrailing) {
                    if title.isDone {
                        Image(systemName: "checkmark")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Theme.onAccent)
                            .frame(width: 22, height: 22)
                            .background(Theme.accent, in: .circle)
                            .padding(6)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    if let rating = title.rating {
                        Text(rating)
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Theme.background.opacity(0.75), in: .capsule)
                            .padding(6)
                    }
                }
                .clipShape(.rect(cornerRadius: 10))
            Text(title.name)
                .font(.caption.weight(.medium))
                .foregroundStyle(isQuiet ? Theme.muted : Theme.foreground)
                .lineLimit(1)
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
            .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
    }
}
