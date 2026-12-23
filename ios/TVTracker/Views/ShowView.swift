import SwiftUI

/// Where a tap on a show leads.
struct ShowLink: Hashable {
    let id: String
}

/// A show: its episodes season by season, where to watch it, and about it.
struct ShowView: View {
    private enum Section: String, CaseIterable, Identifiable {
        case episodes = "Episodes"
        case watch = "Watch"
        case about = "About"

        var id: Self { self }
    }

    private enum Sheet: Hashable, Identifiable {
        case status
        case episode(String)

        var id: Self { self }
    }

    let screens: Screens
    private let id: String
    private let store: ScreenStore<ShowResponse>
    @Environment(\.scenePhase) private var scenePhase
    @State private var section = Section.episodes
    /// The season last asked for, which may not be here yet.
    @State private var pickedSeason: Int?
    @State private var sheet: Sheet?
    @State private var confirmsUnmarking = false

    init(link: ShowLink, screens: Screens) {
        self.screens = screens
        id = link.id
        store = screens.show(link.id)
    }

    var body: some View {
        GeometryReader { proxy in
            if let show = store.screen {
                content(show, topInset: proxy.safeAreaInsets.top)
            } else if let failure = store.failure {
                LoadFailure(failure: failure) { await store.load() }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.background)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Status and more", systemImage: "ellipsis") { sheet = .status }
                    .disabled(store.screen == nil)
            }
        }
        .sheet(item: $sheet) { sheet in
            FittedSheet(screens: screens) {
                if let show = store.screen {
                    switch sheet {
                    case .status:
                        StatusSheet(show: show, screens: screens)
                    case .episode(let episodeId):
                        if let episode = show.season?.episodes.first(where: { $0.id == episodeId }) {
                            EpisodeSheet(show: show, episode: episode, screens: screens) {
                                flip(episode)
                            }
                        }
                    }
                }
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.loadIfOld()
            await loadSection()
        }
        .task(id: section) { await loadSection() }
    }

    private func loadSection() async {
        switch section {
        case .episodes: break
        case .watch: await screens.watchOptions(id).loadIfOld()
        case .about: await screens.about(id).loadIfOld()
        }
    }

    private func content(_ show: ShowResponse, topInset: CGFloat) -> some View {
        List {
            Group {
                ShowHeader(show: show, topInset: topInset)
                StatusPill(show: show, change: screens.changing[id]) { sheet = .status }
                sections

                switch section {
                case .episodes:
                    episodes(show)
                case .watch:
                    WatchPart(store: screens.watchOptions(id))
                case .about:
                    AboutPart(show: show, store: screens.about(id), site: screens.site)
                }
            }
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .ignoresSafeArea(.container, edges: .top)
        .refreshable { [screens, id, section] in
            switch section {
            case .episodes: await screens.refresh(id)
            case .watch: await screens.watchOptions(id).load()
            case .about: await screens.about(id).load()
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let failure = store.failure, isShowingPickedSeason(show) {
                StaleNotice(failure: failure)
            }
        }
    }

    private var sections: some View {
        HStack(spacing: 22) {
            ForEach(Section.allCases) { choice in
                Button {
                    section = choice
                } label: {
                    Text(choice.rawValue)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(choice == section ? Theme.foreground : Theme.muted)
                        .frame(minHeight: 44)
                        .overlay(alignment: .bottom) {
                            if choice == section {
                                Rectangle().fill(Theme.accent).frame(height: 2)
                            }
                        }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(choice == section ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.border).frame(height: 1) }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }

    // MARK: Episodes

    @ViewBuilder
    private func episodes(_ show: ShowResponse) -> some View {
        if let caughtUp = show.caughtUp {
            CaughtUpCard(state: caughtUp, countdownHolds: countdownHolds)
        }

        if let season = show.season {
            SeasonPicker(
                seasons: show.seasons, selected: pickedSeason ?? season.seasonNumber, pick: pick)

            if isShowingPickedSeason(show) {
                seasonLine(show, season)
                ForEach(season.episodes) { episode in
                    row(episode, isNext: episode.id == show.nextEpisode?.id)
                }
            } else if let failure = store.failure {
                PartFailure(failure: failure) { await store.load() }
            } else {
                PartLoading()
            }
        } else {
            EmptyNote(
                title: "No episodes yet",
                detail: "They appear here once they are announced."
            )
        }

        if let runs = show.pastRuns, !runs.isEmpty {
            PastRuns(runs: runs)
        }
    }

    /// Whether "In 3 days" was said today.
    private var countdownHolds: Bool {
        store.loadedAt.map { CalendarDay.isSameEasternDay($0) } ?? false
    }

    private func isShowingPickedSeason(_ show: ShowResponse) -> Bool {
        pickedSeason == nil || pickedSeason == show.season?.seasonNumber
    }

    private func pick(_ season: Int) {
        pickedSeason = season
        Task {
            await store.ask(for: .season(season))
            // The answer may be another season, if TMDB dropped this one.
            if store.failure == nil { pickedSeason = nil }
        }
    }

    @ViewBuilder
    private func seasonLine(_ show: ShowResponse, _ season: ShowResponse.Season) -> some View {
        let number = season.seasonNumber
        let summary = show.seasons.first { $0.seasonNumber == number }
        let change = screens.changing[id]

        HStack(spacing: 8) {
            if let average = season.ratingAverage {
                RatingText(average: average, coverage: season.ratingCoverage, prefix: "Season average")
            }
            Spacer(minLength: 0)
            if let summary, summary.airedCount > 0 {
                Button {
                    if summary.allWatched {
                        confirmsUnmarking = true
                    } else {
                        set(.season(number, watched: true))
                    }
                } label: {
                    Text(summary.allWatched ? "Unmark all" : "Mark all")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.muted)
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(change != nil)
            }
        }
        .padding(.horizontal, 16)
        .confirmationDialog(
            "Unmark all of season \(number)?", isPresented: $confirmsUnmarking,
            titleVisibility: .visible
        ) {
            Button("Unmark all", role: .destructive) { set(.season(number, watched: false)) }
        } message: {
            Text("The ratings and watch dates of its episodes are deleted.")
        }
    }

    private func set(_ change: ShowChange) {
        Task { _ = await screens.change(id, change) }
    }

    private func flip(_ episode: ShowEpisode) {
        // The page would otherwise move on once the season is finished.
        store.stay(on: .season(episode.seasonNumber))
        let watched = screens.isWatched(episode, of: id)
        Task { await screens.mark(episode.id, watched: !watched) }
    }

    private func row(_ episode: ShowEpisode, isNext: Bool) -> some View {
        let watched = screens.isWatched(episode, of: id)
        return EpisodeRow(
            episode: episode,
            watched: watched,
            rating: screens.rating(episode, of: id),
            isNext: isNext && !watched,
            open: { sheet = .episode(episode.id) },
            flip: { flip(episode) }
        )
        .disabled(screens.marking[episode.id] != nil)
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if episode.aired {
                Button(
                    watched ? "Unwatch" : "Watched",
                    systemImage: watched ? "arrow.uturn.backward" : "checkmark"
                ) {
                    flip(episode)
                }
                .tint(Theme.surfaceRaised)
            }
        }
    }
}

private struct ShowHeader: View {
    let show: ShowResponse
    let topInset: CGFloat

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Spacer(minLength: 0)
            Text(show.name)
                .font(.hero)
                .accessibilityAddTraits(.isHeader)
            if let metaLine = show.metaLine {
                Text(metaLine)
                    .font(.footnote)
                    .foregroundStyle(Theme.foreground.opacity(0.85))
            }
            if let average = show.ratingAverage {
                RatingText(average: average, coverage: show.ratingCoverage)
            }
            HStack(spacing: 10) {
                ProgressTrack(value: show.progress, height: 4)
                Text(progress)
                    .font(.caption.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(Theme.foreground.opacity(0.75))
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, topInset + 12)
        .frame(maxWidth: .infinity, minHeight: 280 + topInset, alignment: .leading)
        .background {
            Artwork(url: show.backdropUrl)
                .overlay {
                    LinearGradient(
                        stops: [
                            .init(color: Theme.background.opacity(0.35), location: 0),
                            .init(color: Theme.background.opacity(0.35), location: 0.45),
                            .init(color: Theme.background, location: 1),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
        }
    }

    private var progress: String {
        let count = "\(show.watchedCount) of \(show.airedCount)"
        guard let run = show.runNumber, run > 1 else { return count }
        return "\(count) · Run \(run)"
    }
}

/// "★ 8.4 · 5 of 6 rated"
private struct RatingText: View {
    let average: Double
    let coverage: String?
    var prefix: String?

    var body: some View {
        HStack(spacing: 5) {
            if let prefix { Text(prefix) }
            Text("★ \(Format.average(average))")
                .fontWeight(.semibold)
                .foregroundStyle(Theme.foreground)
                .accessibilityLabel("Average rating \(Format.average(average)) out of 10")
            if let coverage { Text("· \(coverage)") }
        }
        .font(.footnote)
        .monospacedDigit()
        .foregroundStyle(Theme.muted)
        .lineLimit(1)
        .accessibilityElement(children: .combine)
    }
}

private struct SeasonPicker: View {
    let seasons: [SeasonSummary]
    let selected: Int
    let pick: @MainActor (Int) -> Void

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(seasons) { season in
                        Chip(
                            text: title(season),
                            symbol: season.allWatched ? "checkmark" : nil,
                            selected: season.seasonNumber == selected
                        ) {
                            pick(season.seasonNumber)
                        }
                        .id(season.seasonNumber)
                    }
                }
                .padding(.horizontal, 16)
            }
            .scrollIndicators(.hidden)
            .onAppear { proxy.scrollTo(selected, anchor: .center) }
        }
    }

    private func title(_ season: SeasonSummary) -> String {
        let name = "Season \(season.seasonNumber)"
        guard season.airedCount > 0, !season.allWatched else { return name }
        return "\(name) · \(season.watchedCount)/\(season.airedCount)"
    }
}

private struct CaughtUpCard: View {
    let state: ShowResponse.CaughtUp
    let countdownHolds: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(state.label)
                    .font(.caption2.weight(.semibold))
                    .textCase(.uppercase)
                    .foregroundStyle(Theme.muted)
                Text(state.title).font(.subheadline.weight(.medium))
                Text(state.detail)
                    .font(.caption)
                    .foregroundStyle(Theme.faint)
            }
            Spacer(minLength: 0)
            if let countdown = state.countdown, countdownHolds {
                Text(countdown)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.highlight)
                    .fixedSize()
            }
        }
        .padding(14)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }
}

private struct EpisodeRow: View {
    let episode: ShowEpisode
    let watched: Bool
    let rating: Int?
    let isNext: Bool
    let open: @MainActor () -> Void
    let flip: @MainActor () -> Void

    var body: some View {
        HStack(spacing: 4) {
            CheckButton(checked: watched, action: flip)
                .opacity(episode.aired ? 1 : 0.35)
                .disabled(!episode.aired)
                .accessibilityLabel("\(episode.code) watched")
                .accessibilityValue(watched ? "Yes" : "No")

            RowButton(action: open) {
                HStack(spacing: 0) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(episode.name ?? "Untitled episode")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(watched || !episode.aired ? Theme.muted : Theme.foreground)
                        Text(detail)
                            .font(.caption)
                            .monospacedDigit()
                            .foregroundStyle(isNext ? Theme.highlight : Theme.faint)
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 44)
            }
        }
        .padding(.leading, 6)
        .padding(.trailing, 16)
        .padding(.vertical, 6)
    }

    private var detail: String {
        [
            isNext ? "Up next" : nil,
            episode.detail,
            watched ? rating.map { "★ \($0)" } ?? "Rate it" : nil,
        ]
        .compactMap { $0 }
        .joined(separator: " · ")
    }
}

extension ShowEpisode {
    var code: String { Format.episode(seasonNumber, episodeNumber) }

    /// "S2 · E7 · 48m · 24 Dec · upcoming"
    var detail: String {
        [
            code,
            runtime.map(Format.runtime),
            airDate.map { CalendarDay.short($0) } ?? "TBA",
            airDate != nil && !aired ? "upcoming" : nil,
        ]
        .compactMap { $0 }
        .joined(separator: " · ")
    }
}

private struct PastRuns: View {
    let runs: [PastRun]

    var body: some View {
        SectionTitle("Past runs")
        ForEach(runs) { run in
            Text(line(run))
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
        }
    }

    private func line(_ run: PastRun) -> String {
        [
            "Run \(run.runNumber)",
            Format.days(run.firstWatchedAt, run.lastWatchedAt),
            "\(run.episodeCount) \(run.episodeCount == 1 ? "episode" : "episodes")",
            run.ratingAverage.map { "★ \(Format.average($0))" },
        ]
        .compactMap { $0 }
        .joined(separator: " · ")
    }
}
