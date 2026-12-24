import SwiftUI

/// A movie: its status and rating, where to watch it, and about it.
struct MovieView: View {
    let screens: Screens
    private let id: String
    private let store: ScreenStore<MovieResponse>
    private let extras: ScreenStore<MovieExtrasResponse>
    @Environment(\.scenePhase) private var scenePhase
    @State private var showsStatus = false
    @State private var showsLists = false
    @State private var confirmsWatchingAgain = false
    /// The country last asked for, which may not be here yet.
    @State private var pickedCountry: String?

    init(id: String, screens: Screens) {
        self.screens = screens
        self.id = id
        store = screens.movie(id)
        extras = screens.movieExtras(id)
    }

    var body: some View {
        GeometryReader { proxy in
            if let movie = store.screen {
                content(movie.with(screens.changingMovies[id]), topInset: proxy.safeAreaInsets.top)
            } else if let failure = store.failure {
                LoadFailure(failure: failure) { await load() }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.background)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Add to list", systemImage: "text.badge.plus") { showsLists = true }
                    .disabled(store.screen?.lists == nil)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Status and more", systemImage: "ellipsis") { showsStatus = true }
                    .disabled(store.screen == nil)
            }
        }
        .sheet(isPresented: $showsStatus) {
            FittedSheet(screens: screens) {
                if let movie = store.screen { MovieStatusSheet(movie: movie, screens: screens) }
            }
        }
        .sheet(isPresented: $showsLists) {
            FittedSheet(screens: screens) {
                ListPicker(
                    title: TitleKey(kind: .movie, id: id), lists: store.screen?.lists ?? [],
                    screens: screens)
            }
        }
        .feelsChanges(screens)
        // The answer may be another country, if TMDB dropped this one.
        .onChange(of: extras.loadedAt) { pickedCountry = nil }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            async let movie: Void = store.loadIfOld()
            async let extras: Void = extras.loadIfOld()
            _ = await (movie, extras)
        }
    }

    private func load() async {
        async let movie: Void = store.load()
        async let extras: Void = extras.load()
        _ = await (movie, extras)
    }

    private func content(_ movie: MovieResponse, topInset: CGFloat) -> some View {
        List {
            Group {
                TitleHeader(
                    name: movie.title, metaLine: movie.metaLine,
                    artwork: movie.backdropUrl ?? movie.posterUrl, topInset: topInset
                ) {
                    if let directors = extras.screen?.details?.directors, !directors.isEmpty {
                        Text("Directed by \(directors.joined(separator: ", "))")
                            .font(.footnote)
                            .foregroundStyle(Theme.foreground.opacity(0.85))
                    }
                }
                actions(movie)

                if movie.status == .watched {
                    RatingPicker(rating: movie.rating) { set(.rating($0)) }
                        .disabled(isBusy)
                        .padding(.horizontal, 16)
                }
                if let watches = movie.pastWatches, !watches.isEmpty {
                    PastWatches(watches: watches)
                }

                Part(store: extras) { extras in
                    whereToWatch(extras.watch)
                }
                about(movie, extras.screen?.details)
            }
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .ignoresSafeArea(.container, edges: .top)
        .refreshable { [store, extras] in
            async let movie: Void = store.load()
            async let more: Void = extras.load()
            _ = await (movie, more)
        }
        .safeAreaInset(edge: .bottom) {
            if let failure = store.failure ?? extrasStaleness { StaleNotice(failure: failure) }
        }
        .alert("Log a new watch?", isPresented: $confirmsWatchingAgain) {
            Button("Cancel", role: .cancel) {}
            Button("Watch again") { set(.watchAgain) }
        } message: {
            Text(Self.kept(movie))
        }
    }

    /// Why what comes with the movie is old. With nothing to show, or another
    /// country asked for, it says so in its place.
    private var extrasStaleness: APIError? {
        guard let screen = extras.screen, screen.watch?.isShowing(pickedCountry) ?? true
        else { return nil }
        return extras.failure
    }

    /// What "Watch again" does, in the web's words.
    private static func kept(_ movie: MovieResponse) -> String {
        let date = movie.watchedAt.map { "\(Format.day($0)) " } ?? ""
        let rating = movie.rating.map { " and its rating (\($0)) are" } ?? " is"
        return """
            Your \(date)watch\(rating) kept in Past watches. The movie shows as watched today with \
            no rating.
            """
    }

    private var isBusy: Bool { screens.changingMovies[id] != nil }

    private func set(_ change: MovieChange) {
        Task { _ = await screens.changeMovie(id, change) }
    }

    private func actions(_ movie: MovieResponse) -> some View {
        StackedWhenLarge(spacing: 8) {
            if movie.status == nil {
                PillButton(text: "Add to watchlist", isMain: true) { set(.status(.watchlist)) }
                    .disabled(isBusy)
            } else {
                StatusPill(label: StatusText(movie: movie).label) { showsStatus = true }
            }

            switch movie.status {
            case nil, .watchlist:
                PillButton(text: "Mark watched") { set(.status(.watched)) }
                    .disabled(isBusy)
            case .watched:
                PillButton(text: "Watch again") { confirmsWatchingAgain = true }
                    .disabled(isBusy)
            case .notInterested, .other:
                EmptyView()
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    @ViewBuilder
    private func whereToWatch(_ options: WatchOptionsResponse?) -> some View {
        if let options {
            WatchPart(options: options, store: extras, topPadding: 20, picked: $pickedCountry)
        } else {
            EmptyNote(title: "Couldn't load where to watch", detail: "Pull down to try again.")
        }
    }

    @ViewBuilder
    private func about(_ movie: MovieResponse, _ details: MovieExtrasResponse.Details?) -> some View {
        if movie.overview != nil || details?.tagline != nil {
            VStack(alignment: .leading, spacing: 8) {
                if let tagline = details?.tagline {
                    Text(tagline).italic().foregroundStyle(Theme.foreground)
                }
                if let overview = movie.overview {
                    Text(overview).foregroundStyle(Theme.muted)
                }
            }
            .font(.subheadline)
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 8)
        }

        if let details {
            if let trailer = details.trailer {
                TrailerCard(
                    trailers: [trailer], artwork: movie.backdropUrl ?? movie.posterUrl,
                    site: screens.site)
            }
            if !details.cast.isEmpty {
                SectionTitle("Cast")
                CastRow(cast: details.cast)
            }
            FactRow(label: "TMDB score", value: details.score.map { "\(Format.average($0)) out of 10" })
            FactRow(label: "Part of", value: details.collection)
        }
    }
}

private struct PastWatches: View {
    let watches: [PastWatch]

    private func line(_ watch: PastWatch) -> String {
        [Format.day(watch.watchedAt), watch.rating.map { "★ \($0)" }]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    var body: some View {
        SectionTitle("Past watches")
        ForEach(watches) { watch in
            Text(line(watch))
                .accessibilityLabel(Format.spoken(line(watch)))
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
        }
    }
}

private struct CastRow: View {
    let cast: [CastMember]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 14) {
                ForEach(cast) { person in
                    VStack(spacing: 3) {
                        photo(person)
                            .frame(width: 64, height: 64)
                            .clipShape(.circle)
                            .padding(.bottom, 3)
                        Text(person.name).font(.caption.weight(.medium))
                        if let character = person.character {
                            Text(character)
                                .font(.caption2)
                                .foregroundStyle(Theme.muted)
                        }
                    }
                    .lineLimitUnlessLarge(2)
                    .multilineTextAlignment(.center)
                    .frame(width: typeSize.isAccessibilitySize ? 180 : 80)
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
        }
        .scrollIndicators(.hidden)
    }

    /// Initials for someone TMDB has no photo of.
    @ViewBuilder
    private func photo(_ person: CastMember) -> some View {
        if let url = person.photoUrl {
            Artwork(url: url)
        } else {
            Theme.surfaceRaised
                .overlay {
                    Text(Format.initials(person.name))
                        .font(.subheadline)
                        .symbolStaysInside()
                        .foregroundStyle(Theme.muted)
                }
                .accessibilityHidden(true)
        }
    }
}

extension StatusText {
    fileprivate init(_ status: MovieStatus) {
        switch status {
        case .watchlist:
            self.init(label: "Watchlist", hint: "Saved for later", symbol: "bookmark")
        case .watched:
            self.init(label: "Watched", hint: "Seen it", symbol: "checkmark")
        case .notInterested:
            self.init(label: "Not interested", hint: "Moved to your archive", symbol: "xmark")
        case .other:
            self.init(label: "Tracked", hint: "In your library", symbol: "checkmark")
        }
    }

    /// "Watched 14 Nov 2026", when the day is known.
    fileprivate init(movie: MovieResponse) {
        guard let status = movie.status else {
            self = .untracked
            return
        }
        let text = StatusText(status)
        let day = status == .watched ? movie.watchedAt.map { " \(Format.day($0))" } : nil
        self.init(label: text.label + (day ?? ""), hint: text.hint, symbol: text.symbol)
    }
}

private struct MovieStatusSheet: View {
    let movie: MovieResponse
    let screens: Screens
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StatusHeader(name: movie.title, current: StatusText(movie: movie))

            // A status this build has never heard of can't be sent back.
            ForEach(movie.statusTargets.filter { $0 != .other }) { status in
                StatusChoice(text: StatusText(status)) { set(.status(status)) }
            }
            if movie.status != nil {
                StatusChoice(text: .untracked) { set(.untrack) }
            }

            if movie.status == .watched {
                StatusNote("Any other choice deletes the watch date and your rating.")
            }
            if movie.resetHistory != nil {
                StatusNote("Resetting a movie's history is done on the website.")
            }
        }
        .disabled(screens.changingMovies[movie.id] != nil)
    }

    private func set(_ change: MovieChange) {
        Task {
            if await screens.changeMovie(movie.id, change) { dismiss() }
        }
    }
}

extension MovieStatus: Identifiable {
    var id: Self { self }
}
