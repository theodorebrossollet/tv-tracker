import SwiftUI

/// Where a tap on a show leads.
struct ShowLink: Hashable {
    let id: String
}

/// A show and the season being watched. Phase 4 brings the rest of the page.
///
/// It is here first to try, on a phone, whether swiping a row to mark it and
/// swiping back can share a screen: both go left to right. Nothing can be saved
/// until the API has writes, so a mark made here is only drawn, and says so.
struct ShowView: View {
    @State private var store: ScreenStore<ShowResponse>
    /// Episodes flipped by the trial. Phase 4 replaces this with real writes.
    @State private var flipped: Set<String> = []
    @Environment(\.scenePhase) private var scenePhase

    init(link: ShowLink, session: Session) {
        _store = State(initialValue: ScreenStore("shows/\(link.id)", session: session))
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
        .onChange(of: store.loadedAt) { flipped = [] }
    }

    private func content(_ show: ShowResponse, topInset: CGFloat) -> some View {
        List {
            Group {
                ShowHeader(show: show, topInset: topInset)

                if let season = show.season {
                    SectionTitle("Season \(season.seasonNumber)")
                    Text("Try swiping an episode to the right. Ticks aren't saved yet.")
                        .font(.footnote)
                        .foregroundStyle(Theme.highlight)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 8)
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
        let watched = episode.watched != flipped.contains(episode.id)
        return EpisodeRow(episode: episode, watched: watched) { flip(episode) }
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if episode.aired {
                    Button(
                        watched ? "Unwatch" : "Watched",
                        systemImage: watched ? "arrow.uturn.backward" : "checkmark"
                    ) { flip(episode) }
                    .tint(Theme.surfaceRaised)
                }
            }
    }

    private func flip(_ episode: ShowEpisode) {
        flipped.formSymmetricDifference([episode.id])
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
            Button(action: flip) {
                Image(systemName: watched ? "checkmark.circle.fill" : "circle")
                    .font(.title2)
                    .foregroundStyle(watched ? Theme.accent : Theme.muted)
                    .opacity(episode.aired ? 1 : 0.35)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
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
