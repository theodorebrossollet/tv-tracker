import SwiftUI

// What a show's status and a movie's share.

/// How a status reads.
struct StatusText {
    let label: String
    let hint: String
    let symbol: String

    static let untracked = StatusText(
        label: "Not tracked", hint: "Not in your library", symbol: "minus")
}

/// The status, which opens the sheet that changes it.
struct StatusPill: View {
    let label: String
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Text(label).lineLimitUnlessLarge(1)
                Image(systemName: "chevron.down").font(.caption.weight(.bold))
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.onAccent)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .pillBackground(Theme.accent)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Status")
        .accessibilityValue(label)
    }
}

/// The top of the sheet: whose status it is, and what it is now.
struct StatusHeader: View {
    let name: String
    let current: StatusText

    var body: some View {
        Text("Track \(name) as")
            .font(.sectionTitle)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 8)
            .padding(.bottom, 10)
        StatusRow(text: current, isCurrent: true)
    }
}

struct StatusChoice: View {
    let text: StatusText
    let action: @MainActor () -> Void

    var body: some View {
        RowButton(action: action) { StatusRow(text: text, isCurrent: false) }
    }
}

struct StatusNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 10)
            .padding(.top, 12)
    }
}

private struct StatusRow: View {
    let text: StatusText
    let isCurrent: Bool

    /// Muted falls under 4.5:1 on the current one's lighter background.
    private var quiet: Color { isCurrent ? Theme.foreground.opacity(0.85) : Theme.muted }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: text.symbol)
                .font(.subheadline.weight(.semibold))
                .symbolStaysInside()
                .foregroundStyle(isCurrent ? Theme.onAccent : Theme.foreground)
                .frame(width: 34, height: 34)
                .background(isCurrent ? Theme.accent : Theme.surface, in: .rect(cornerRadius: 11))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(text.label).font(.subheadline.weight(.medium))
                Text(text.hint)
                    .font(.caption)
                    .foregroundStyle(quiet)
            }
            Spacer(minLength: 0)
            if isCurrent {
                Text("Now")
                    .font(.caption)
                    .foregroundStyle(quiet)
            }
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 58)
        .background(isCurrent ? Theme.foreground.opacity(0.08) : Color.clear, in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
    }
}
