import SwiftUI

/// The show to watch next, full-bleed under the status bar. It carries the
/// screen's header over its artwork, as on the web, and the button that marks
/// the episode.
struct WatchingHero<Header: View>: View {
    let show: WatchingShow
    let topInset: CGFloat
    /// The mark is on its way to the server.
    let marking: Bool
    let open: @MainActor () -> Void
    let mark: @MainActor () -> Void
    @ViewBuilder let header: Header

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            // Everything between the header and the button opens the show.
            Button(action: open) {
                VStack(alignment: .leading, spacing: 0) {
                    Spacer(minLength: 150)
                    details
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            if let next = show.nextEpisode {
                Button(action: mark) {
                    Label(marking ? "Watched" : "Mark watched", systemImage: "checkmark")
                        .font(.callout.weight(.semibold))
                        .foregroundStyle(Theme.onAccent)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.accent.opacity(marking ? 0.6 : 1), in: .capsule)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .disabled(marking)
                .accessibilityLabel(
                    "Mark \(show.name) \(Format.episode(next.seasonNumber, next.episodeNumber)) watched"
                )
                .padding(.top, 4)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, topInset + 12)
        .frame(maxWidth: .infinity, minHeight: 460 + topInset, alignment: .leading)
        .background {
            Artwork(url: show.heroUrl)
                .overlay {
                    // Dark behind the header, clear in the middle, and the page's
                    // own colour where the text sits.
                    LinearGradient(
                        stops: [
                            .init(color: Theme.background.opacity(0.55), location: 0),
                            .init(color: Theme.background.opacity(0), location: 0.28),
                            .init(color: Theme.background.opacity(0.45), location: 0.62),
                            .init(color: Theme.background, location: 1),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
        }
    }

    @ViewBuilder
    private var details: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("Up next").foregroundStyle(Theme.highlight)
                if let next = show.nextEpisode {
                    Text("·").foregroundStyle(Theme.foreground.opacity(0.5))
                        .accessibilityHidden(true)
                    Text(Format.episode(next.seasonNumber, next.episodeNumber)).foregroundStyle(Theme.foreground.opacity(0.8))
                }
            }
            .font(.caption.weight(.semibold))
            .textCase(.uppercase)

            Text(show.name)
                .font(.hero)
                .accessibilityAddTraits(.isHeader)

            if let detail {
                Text(detail)
                    .font(.callout)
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
    }

    private var detail: String? {
        guard let next = show.nextEpisode else { return nil }
        let parts = [next.name, next.runtime.map(Format.runtime)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}
