import SwiftUI

extension TrackStatus {
    fileprivate var label: String {
        switch self {
        case .watching: "Watching"
        case .watchlist: "Watchlist"
        case .paused: "Paused"
        case .stopped: "Stopped"
        case .other: "Tracked"
        }
    }

    fileprivate var hint: String {
        switch self {
        case .watching: "In progress"
        case .watchlist: "Saved for later"
        case .paused: "Hidden from Watching"
        case .stopped: "Moved to your archive"
        case .other: "In your library"
        }
    }

    fileprivate var symbol: String {
        switch self {
        case .watching, .other: "checkmark"
        case .watchlist: "bookmark"
        case .paused: "pause"
        case .stopped: "archivebox"
        }
    }
}

extension StatusText {
    fileprivate init(_ status: TrackStatus) {
        self.init(label: status.label, hint: status.hint, symbol: status.symbol)
    }

    /// Not always the stored one: a show with every episode watched is "Finished".
    fileprivate init(show: ShowResponse) {
        if show.status != nil && show.fullyWatched {
            self.init(
                label: "Finished", hint: "Every episode that is out is watched", symbol: "checkmark")
        } else {
            self = show.status.map { StatusText($0) } ?? .untracked
        }
    }

    /// With a change on its way, as if it had arrived.
    init(show: ShowResponse, change: ShowChange?) {
        switch change {
        case .status(let status): self.init(status)
        case .untrack: self = .untracked
        default: self.init(show: show)
        }
    }
}

struct StatusSheet: View {
    let show: ShowResponse
    let screens: Screens
    @Environment(\.dismiss) private var dismiss
    @State private var confirmsStartingOver = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StatusHeader(name: show.name, current: StatusText(show: show))

            // A status this build has never heard of can't be sent back.
            ForEach(show.statusTargets.filter { $0 != .other }) { status in
                choice(StatusText(status)) { set(.status(status)) }
            }
            if show.status != nil {
                choice(.untracked) { set(.untrack) }
            }
            if show.canStartOver {
                Rectangle().fill(Theme.border).frame(height: 1).padding(.vertical, 6)
                choice(.startOver) { confirmsStartingOver = true }
            }

            if show.status == nil || show.status == .watchlist {
                StatusNote("A show moves to Watching when you mark an episode watched.")
            }
            if show.resetHistory != nil {
                StatusNote("Resetting a show's history is done on the website.")
            }
        }
        .disabled(screens.changing[show.id] != nil)
        .alert("Start this show over?", isPresented: $confirmsStartingOver) {
            Button("Cancel", role: .cancel) {}
            Button("Start over", role: .destructive) { set(.startOver) }
        } message: {
            Text(
                """
                Your current progress (\(show.watchedCount) of \(show.airedCount) episodes) is kept \
                as \(show.runNumber.map { "Run \($0)" } ?? "a past run"). This show goes back to \
                the start. This can't be undone.
                """)
        }
    }

    private func set(_ change: ShowChange) {
        Task {
            if await screens.change(show.id, change) { dismiss() }
        }
    }

    private func choice(_ text: StatusText, action: @escaping @MainActor () -> Void) -> some View {
        StatusChoice(text: text, action: action)
    }
}

extension TrackStatus: Identifiable {
    var id: Self { self }
}

extension StatusText {
    fileprivate static let startOver = StatusText(
        label: "Start over", hint: "Keep this run as a past run and begin again",
        symbol: "arrow.counterclockwise")
}

/// One episode: what happens in it, whether it is watched, and its rating.
struct EpisodeSheet: View {
    let show: ShowResponse
    let episode: ShowEpisode
    let screens: Screens
    let flip: @MainActor () -> Void

    var body: some View {
        let watched = screens.isWatched(episode, of: show.id)

        VStack(alignment: .leading, spacing: 0) {
            if let still = episode.stillUrl {
                Artwork(url: still)
                    .frame(height: 178)
                    .clipShape(.rect(cornerRadius: 18))
                    .padding(.bottom, 16)
            }
            Text("\(show.name) · \(episode.detail)")
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Theme.muted)
            Text(episode.name ?? "Untitled episode")
                .font(.episodeTitle)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 3)
            if let overview = episode.overview {
                Text(overview)
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .padding(.top, 8)
            }

            if episode.aired {
                watchedButton(watched)
                if watched {
                    RatingPicker(rating: screens.rating(episode, of: show.id)) { rating in
                        let change = ShowChange.rating(episodeId: episode.id, rating)
                        Task { _ = await screens.change(show.id, change) }
                    }
                    .disabled(isBusy)
                } else {
                    Text("You can rate an episode once it's marked watched.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 16)
                }
            }
        }
    }

    private var isBusy: Bool {
        screens.marking[episode.id] != nil || screens.changing[show.id] != nil
    }

    private func watchedButton(_ watched: Bool) -> some View {
        Button(action: flip) {
            Label(watched ? "Watched" : "Mark watched", systemImage: "checkmark")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(watched ? Theme.foreground : Theme.onAccent)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(watched ? Theme.foreground.opacity(0.1) : Theme.accent, in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
        .accessibilityLabel(watched ? "Watched. Unmark" : "Mark watched")
        .padding(.top, 16)
    }
}

/// Two rows of five, so each step is wide enough to tap.
struct RatingPicker: View {
    let rating: Int?
    /// Nil clears it.
    let rate: @MainActor (Int?) -> Void

    private static let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 5)

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            StackedWhenLarge {
                Text("Your rating")
                    .font(.sectionTitle)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Text(rating.map { "Tap \($0) again to clear" } ?? "Not rated")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
            }
            LazyVGrid(columns: Self.columns, spacing: 6) {
                ForEach(1...10, id: \.self) { step in
                    let chosen = step == rating
                    Button {
                        rate(chosen ? nil : step)
                    } label: {
                        Text("\(step)")
                            .font(.callout.weight(.semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.6)
                            .foregroundStyle(chosen ? Theme.onAccent : Theme.foreground)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(
                                chosen ? Theme.accent : Theme.foreground.opacity(0.08),
                                in: .rect(cornerRadius: 12)
                            )
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Rate \(step) out of 10")
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                }
            }
        }
        .padding(.top, 20)
    }
}
