import SwiftUI

/// A picture filling the space it is given, or a quiet block without one.
struct Artwork: View {
    let url: URL?

    var body: some View {
        Theme.surfaceRaised
            .overlay {
                AsyncImage(url: url) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    Color.clear
                }
            }
            .clipped()
            .accessibilityHidden(true)
    }
}

struct ProgressTrack: View {
    /// 0 to 1.
    let value: Double
    let height: CGFloat

    var body: some View {
        GeometryReader { proxy in
            Capsule()
                .fill(Theme.foreground.opacity(0.3))
                .overlay(alignment: .leading) {
                    Capsule()
                        .fill(Theme.accent)
                        .frame(width: proxy.size.width * value)
                }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

struct SectionTitle: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.sectionTitle)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 16)
            .padding(.top, 36)
            .padding(.bottom, 8)
    }
}

/// An empty section of a screen that has others.
struct EmptyNote: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(spacing: 6) {
            Text(title).font(.subheadline.weight(.medium))
            Text(detail)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(24)
        .overlay {
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Theme.border, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .accessibilityElement(children: .combine)
    }
}

extension APIError {
    var title: String {
        switch kind {
        case .offline: "You're offline"
        case .updating: "TV Tracker is being updated"
        case .signedOut, .other: "Couldn't load"
        }
    }

    var symbol: String {
        switch kind {
        case .offline: "wifi.slash"
        case .updating: "arrow.triangle.2.circlepath"
        case .signedOut, .other: "exclamationmark.triangle"
        }
    }
}

/// A screen with nothing to show because it couldn't be fetched.
struct LoadFailure: View {
    let failure: APIError
    let retry: () async -> Void

    var body: some View {
        ContentUnavailableView {
            Label(failure.title, systemImage: failure.symbol)
        } description: {
            Text(failure.message)
        } actions: {
            Button("Try again") { Task { await retry() } }
                .buttonStyle(.bordered)
        }
    }
}

/// The round tick. Give it a label that says what it ticks.
struct CheckButton: View {
    let checked: Bool
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                .font(.title2)
                .foregroundStyle(checked ? Theme.accent : Theme.muted)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// Says a change was made, for a few seconds, with a way back.
struct UndoNotice: View {
    let text: String
    let undo: @MainActor () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Label(text, systemImage: "checkmark")
                .font(.footnote.weight(.medium))
            Button(action: undo) {
                Text("Undo")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Theme.highlight)
                    .frame(minWidth: 60, minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(.leading, 16)
        .background(Theme.surfaceRaised, in: .capsule)
        .padding(.bottom, 8)
    }
}

/// Over a screen that is showing what it had.
struct StaleNotice: View {
    let failure: APIError

    var body: some View {
        Label("\(failure.title). Showing what was saved.", systemImage: failure.symbol)
            .font(.footnote.weight(.medium))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Theme.surfaceRaised, in: .capsule)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
    }
}
