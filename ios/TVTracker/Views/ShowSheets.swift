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

/// How a status reads. Not always the stored one: a show with every episode
/// watched is "Finished".
private struct StatusText {
    let label: String
    let hint: String
    let symbol: String

    init(_ status: TrackStatus?, finished: Bool = false) {
        if finished {
            (label, hint, symbol) = ("Finished", "Every episode that is out is watched", "checkmark")
        } else if let status {
            (label, hint, symbol) = (status.label, status.hint, status.symbol)
        } else {
            (label, hint, symbol) = ("Not tracked", "Not in your library", "minus")
        }
    }
}

/// The show's status, which opens the sheet that changes it.
struct StatusPill: View {
    let show: ShowResponse
    /// A change on its way, shown as if it had arrived.
    let change: ShowChange?
    let action: @MainActor () -> Void

    var body: some View {
        let text = text
        HStack {
            Button(action: action) {
                HStack(spacing: 7) {
                    Text(text.label)
                    Image(systemName: "chevron.down").font(.caption.weight(.bold))
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.onAccent)
                .padding(.horizontal, 16)
                .frame(minHeight: 44)
                .background(Theme.accent, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Status")
            .accessibilityValue(text.label)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    private var text: StatusText {
        switch change {
        case .status(let status): StatusText(status)
        case .untrack: StatusText(nil)
        default: StatusText(show.status, finished: show.status != nil && show.fullyWatched)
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
            Text("Track \(show.name) as")
                .font(.sectionTitle)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 8)
                .padding(.bottom, 10)

            StatusRow(
                text: StatusText(show.status, finished: show.status != nil && show.fullyWatched),
                isCurrent: true)

            // A status this build has never heard of can't be sent back.
            ForEach(show.statusTargets.filter { $0 != .other }) { status in
                choice(StatusText(status)) { set(.status(status)) }
            }
            if show.status != nil {
                choice(StatusText(nil)) { set(.untrack) }
            }
            if show.canStartOver {
                Rectangle().fill(Theme.border).frame(height: 1).padding(.vertical, 6)
                choice(.startOver) { confirmsStartingOver = true }
            }

            if show.status == nil || show.status == .watchlist {
                note("A show moves to Watching when you mark an episode watched.")
            }
            if show.resetHistory != nil {
                note("Resetting a show's history is done on the website.")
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
        RowButton(action: action) { StatusRow(text: text, isCurrent: false) }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 10)
            .padding(.top, 12)
    }
}

extension TrackStatus: Identifiable {
    var id: Self { self }
}

extension StatusText {
    fileprivate static let startOver = StatusText(
        label: "Start over", hint: "Keep this run as a past run and begin again",
        symbol: "arrow.counterclockwise")

    private init(label: String, hint: String, symbol: String) {
        self.label = label
        self.hint = hint
        self.symbol = symbol
    }
}

private struct StatusRow: View {
    let text: StatusText
    let isCurrent: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: text.symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(isCurrent ? Theme.onAccent : Theme.foreground)
                .frame(width: 34, height: 34)
                .background(isCurrent ? Theme.accent : Theme.surface, in: .rect(cornerRadius: 11))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(text.label).font(.subheadline.weight(.medium))
                Text(text.hint)
                    .font(.caption)
                    .foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
            if isCurrent {
                Text("Now")
                    .font(.caption)
                    .foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 58)
        .background(isCurrent ? Theme.foreground.opacity(0.08) : Color.clear, in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
    }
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
            HStack {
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
