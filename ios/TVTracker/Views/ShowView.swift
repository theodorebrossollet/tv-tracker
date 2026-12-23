import SwiftUI

/// Where a tap on a show leads.
struct ShowLink: Hashable {
    let id: String
}

/// A show and the season being watched. The rest of the page is still to come.
struct ShowView: View {
    let screens: Screens
    let store: ScreenStore<ShowResponse>
    @Environment(\.scenePhase) private var scenePhase

    init(link: ShowLink, screens: Screens) {
        self.screens = screens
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
        .task(id: scenePhase) {
            if scenePhase == .active { await store.loadIfOld() }
        }
    }

    private func content(_ show: ShowResponse, topInset: CGFloat) -> some View {
        List {
            Group {
                ShowHeader(show: show, topInset: topInset)

                if let season = show.season {
                    SectionTitle("Season \(season.seasonNumber)")
                    ForEach(season.episodes) { episode in
                        row(episode)
                    }
                } else {
                    EmptyNote(
                        title: "No episodes yet",
                        detail: "They appear here once they are announced."
                    )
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
        .refreshable { [store] in await store.load() }
        .safeAreaInset(edge: .bottom) {
            if let failure = store.failure { StaleNotice(failure: failure) }
        }
    }

    private func row(_ episode: ShowEpisode) -> some View {
        let watched = screens.isWatched(episode)
        let flip: @MainActor () -> Void = {
            Task { await screens.mark(episode.id, watched: !watched) }
        }
        return EpisodeRow(episode: episode, watched: watched, flip: flip)
            .disabled(screens.marking[episode.id] != nil)
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if episode.aired {
                    Button(
                        watched ? "Unwatch" : "Watched",
                        systemImage: watched ? "arrow.uturn.backward" : "checkmark",
                        action: flip
                    )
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
            HStack(spacing: 10) {
                ProgressTrack(value: show.progress, height: 4)
                Text("\(show.watchedCount) of \(show.airedCount)")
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
}

private struct EpisodeRow: View {
    let episode: ShowEpisode
    let watched: Bool
    let flip: @MainActor () -> Void

    var body: some View {
        HStack(spacing: 4) {
            CheckButton(checked: watched, action: flip)
                .opacity(episode.aired ? 1 : 0.35)
                .disabled(!episode.aired)
                .accessibilityLabel("\(code) watched")
                .accessibilityValue(watched ? "Yes" : "No")

            VStack(alignment: .leading, spacing: 3) {
                Text(episode.name ?? "Untitled episode")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(watched || !episode.aired ? Theme.muted : Theme.foreground)
                Text(detail)
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(Theme.faint)
            }
            .lineLimit(1)
            .accessibilityElement(children: .combine)

            Spacer(minLength: 0)
        }
        .padding(.leading, 6)
        .padding(.trailing, 16)
        .padding(.vertical, 6)
    }

    private var code: String { Format.episode(episode.seasonNumber, episode.episodeNumber) }

    private var detail: String {
        [
            code,
            episode.runtime.map(Format.runtime),
            episode.airDate.map { CalendarDay.short($0) } ?? "TBA",
            episode.airDate != nil && !episode.aired ? "upcoming" : nil,
        ]
        .compactMap { $0 }
        .joined(separator: " · ")
    }
}
