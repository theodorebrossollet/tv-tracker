import SwiftUI

/// What to watch next.
struct WatchingView<Profile: View>: View {
    let screens: Screens
    let open: @MainActor (ShowLink) -> Void
    @ViewBuilder let profile: Profile

    /// As many rows as the web shows, and adds, at a time.
    private static var pageSize: Int { 15 }
    @State private var episodeLimit = Self.pageSize
    @State private var movieLimit = Self.pageSize

    private var store: ScreenStore<WatchingResponse> { screens.watching }

    var body: some View {
        GeometryReader { proxy in
            if let screen = store.screen {
                content(screen, topInset: proxy.safeAreaInsets.top)
            } else if let failure = store.failure {
                LoadFailure(failure: failure) { await store.load() }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.background)
        .toolbar(.hidden, for: .navigationBar)
    }

    private func content(_ screen: WatchingResponse, topInset: CGFloat) -> some View {
        List {
            Group {
                if let hero = screen.hero {
                    WatchingHero(
                        show: hero,
                        topInset: topInset,
                        marking: isMarking(hero),
                        open: { open(ShowLink(id: hero.id)) },
                        mark: { mark(hero) }
                    ) { header }
                } else {
                    header
                        .padding(.horizontal, 16)
                        .padding(.top, topInset + 12)
                }

                if screen.hero == nil && screen.continueWatching.isEmpty {
                    EmptyNote(
                        title: "Nothing in progress",
                        detail: "Shows land here on their own once you mark an episode watched."
                    )
                } else if !screen.continueWatching.isEmpty {
                    SectionTitle("Continue watching")
                    ForEach(screen.continueWatching) { show in
                        ContinueRow(
                            show: show,
                            marking: isMarking(show),
                            open: { open(ShowLink(id: show.id)) },
                            mark: { mark(show) }
                        )
                        .swipeActions(edge: .leading, allowsFullSwipe: true) {
                            if show.nextEpisode != nil {
                                Button("Watched", systemImage: "checkmark") {
                                    mark(show, canUndo: true)
                                }
                                .tint(Theme.surfaceRaised)
                            }
                        }
                    }
                }

                upcomingEpisodes(screen.upcoming)
                upcomingMovies(screen.upcomingMovies)
            }
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .ignoresSafeArea(.container, edges: .top)
        .refreshable { [store] in await store.load() }
        .safeAreaInset(edge: .bottom) {
            if let episodeId = screens.undoable {
                UndoNotice(text: "Marked watched") {
                    Task { await screens.mark(episodeId, watched: false) }
                }
                .task(id: episodeId) {
                    try? await Task.sleep(for: .seconds(6))
                    if !Task.isCancelled { screens.forgetUndo(episodeId) }
                }
            } else if let failure = store.failure {
                StaleNotice(failure: failure)
            }
        }
    }

    private func isMarking(_ show: WatchingShow) -> Bool {
        show.nextEpisode.map { screens.marking[$0.id] != nil } ?? false
    }

    /// A swipe can be a scroll that drifted, and by the time that is noticed the
    /// row has moved on to the next episode: it gets an Undo. A tap doesn't.
    private func mark(_ show: WatchingShow, canUndo: Bool = false) {
        guard let next = show.nextEpisode else { return }
        Task { await screens.mark(next.id, watched: true, canUndo: canUndo) }
    }

    private var header: some View {
        HStack {
            Text("Watching")
                .font(.screenTitle)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            profile
        }
    }

    /// Whether "Tomorrow" and the like still hold. A copy from another day, or a
    /// screen left open overnight, shows dates instead.
    private var labelsHold: Bool {
        store.loadedAt.map { CalendarDay.isSameEasternDay($0) } ?? false
    }

    @ViewBuilder
    private func upcomingEpisodes(_ sections: [UpcomingSection]) -> some View {
        SectionTitle("Upcoming episodes")

        if sections.isEmpty {
            EmptyNote(
                title: "Nothing scheduled",
                detail: "None of your tracked shows have an announced air date coming up."
            )
        }

        ForEach(sections.firstRows(episodeLimit)) { section in
            Text(sectionLabel(section))
                .font(.caption.weight(.semibold))
                .textCase(.uppercase)
                .foregroundStyle(section.day != nil && labelsHold ? Theme.highlight : Theme.faint)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 2)

            ForEach(section.rows) { row in
                RowButton { open(ShowLink(id: row.showId)) } label: {
                    UpcomingEpisodeRow(row: row, showsDate: section.day == nil)
                }
            }
        }

        MoreButton(left: sections.rowCount - episodeLimit, step: Self.pageSize) {
            episodeLimit += Self.pageSize
        }
    }

    private func sectionLabel(_ section: UpcomingSection) -> String {
        guard let day = section.day, !labelsHold else { return section.label }
        return CalendarDay.long(day)
    }

    @ViewBuilder
    private func upcomingMovies(_ movies: [UpcomingMovie]) -> some View {
        if !movies.isEmpty {
            SectionTitle("Upcoming movies")

            ForEach(movies.prefix(movieLimit)) { movie in
                UpcomingMovieRow(movie: movie, labelHolds: labelsHold)
            }

            MoreButton(left: movies.count - movieLimit, step: Self.pageSize) {
                movieLimit += Self.pageSize
            }
        }
    }
}

/// A whole row that opens something. Not a `NavigationLink`, which adds an arrow
/// of its own inside a list.
private struct RowButton<Label: View>: View {
    let action: @MainActor () -> Void
    @ViewBuilder let label: Label

    var body: some View {
        Button(action: action) { label.contentShape(.rect) }
            .buttonStyle(.plain)
    }
}

private struct ContinueRow: View {
    let show: WatchingShow
    let marking: Bool
    let open: @MainActor () -> Void
    let mark: @MainActor () -> Void

    var body: some View {
        HStack(spacing: 4) {
            RowButton(action: open) { summary }
                .accessibilityValue("\(show.watchedCount) of \(show.airedCount) watched")
            if let next = show.nextEpisode {
                CheckButton(checked: marking, action: mark)
                    .disabled(marking)
                    .accessibilityLabel(
                        "Mark \(show.name) \(Format.episode(next.seasonNumber, next.episodeNumber)) watched"
                    )
            }
        }
        .padding(10)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
        .padding(.horizontal, 16)
        .padding(.vertical, 5)
    }

    private var summary: some View {
        HStack(spacing: 12) {
            Artwork(url: show.thumbnailUrl)
                .frame(width: 112, height: 63)
                .overlay(alignment: .bottom) {
                    ProgressTrack(value: show.progress, height: 3)
                        .padding(.horizontal, 8)
                        .padding(.bottom, 6)
                }
                .clipShape(.rect(cornerRadius: 10))

            VStack(alignment: .leading, spacing: 2) {
                Text(show.name)
                    .font(.callout.weight(.semibold))
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
            }
            .lineLimit(1)

            Spacer(minLength: 0)
        }
    }

    private var detail: String {
        guard let next = show.nextEpisode else {
            return show.airedCount > 0 ? "Caught up" : "No episodes aired yet"
        }
        return [Format.episode(next.seasonNumber, next.episodeNumber), next.name].compactMap { $0 }.joined(separator: " · ")
    }
}

private struct UpcomingEpisodeRow: View {
    let row: UpcomingRow
    let showsDate: Bool

    var body: some View {
        CompactRow(posterUrl: row.posterUrl) {
            HStack(spacing: 7) {
                Text(row.showName)
                    .font(.subheadline.weight(.medium))
                if row.status == .watchlist {
                    Text("Watchlist")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Theme.muted)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Theme.surfaceRaised, in: .capsule)
                        .fixedSize()
                }
            }
            Text(row.detail)
                .font(.caption)
                .foregroundStyle(Theme.faint)
        } trailing: {
            if showsDate {
                VStack(alignment: .trailing, spacing: 3) {
                    Text(CalendarDay.short(row.airDate))
                    if row.moreCount > 0 { Text("+\(row.moreCount) more").font(.caption2) }
                }
                .foregroundStyle(Theme.faint)
            }
        }
    }
}

private struct UpcomingMovieRow: View {
    let movie: UpcomingMovie
    let labelHolds: Bool

    var body: some View {
        CompactRow(posterUrl: movie.posterUrl) {
            Text(movie.title)
                .font(.subheadline.weight(.medium))
            Text(releases)
                .font(.caption)
                .foregroundStyle(Theme.faint)
        } trailing: {
            Text(labelHolds ? movie.label : CalendarDay.short(movie.next.date))
                .foregroundStyle(isSoon ? Theme.highlight : Theme.faint)
        }
    }

    private var isSoon: Bool {
        labelHolds && CalendarDay.daysAway(movie.next.date) < 7
    }

    private var releases: String {
        guard let later = movie.later else { return movie.next.name }
        return "\(movie.next.name) · \(later.name) \(CalendarDay.short(later.date))"
    }
}

/// A small poster, two lines of text and something at the end.
private struct CompactRow<Text: View, Trailing: View>: View {
    let posterUrl: URL?
    @ViewBuilder let text: Text
    @ViewBuilder let trailing: Trailing

    var body: some View {
        HStack(spacing: 11) {
            Artwork(url: posterUrl)
                .frame(width: 34, height: 51)
                .clipShape(.rect(cornerRadius: 6))
            VStack(alignment: .leading, spacing: 3) { text }
                .lineLimit(1)
            Spacer(minLength: 0)
            trailing
                .font(.caption)
                .monospacedDigit()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 9)
        .accessibilityElement(children: .combine)
    }
}

private struct MoreButton: View {
    let left: Int
    let step: Int
    let action: @MainActor () -> Void

    var body: some View {
        if left > 0 {
            Button(action: action) {
                Text("Show \(min(left, step)) more")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
    }
}
