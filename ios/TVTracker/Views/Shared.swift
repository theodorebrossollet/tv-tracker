import Accessibility
import SwiftUI

/// A main screen's name, with the avatar and any other button beside it.
struct ScreenHeader<Profile: View>: View {
    let title: String
    @ViewBuilder let profile: Profile

    var body: some View {
        HStack {
            Text(title)
                .font(.screenTitle)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            profile
        }
    }
}

/// A round button beside the avatar.
struct HeaderButton: View {
    let label: String
    let symbol: String
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.bold))
                .symbolStaysInside()
                .frame(width: 36, height: 36)
                .background(Theme.surface, in: .circle)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityShowsLargeContentViewer { Label(label, systemImage: symbol) }
    }
}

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

/// The top of a title's page: its artwork behind its name.
struct TitleHeader<Details: View>: View {
    let name: String
    let metaLine: String?
    let artwork: URL?
    let topInset: CGFloat
    @ViewBuilder let details: Details

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Spacer(minLength: 0)
            Text(name)
                .font(.hero)
                // Any larger and a long word no longer fits on a line.
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                .accessibilityAddTraits(.isHeader)
            if let metaLine {
                Text(metaLine)
                    .font(.footnote)
                    .foregroundStyle(Theme.foreground.opacity(0.85))
            }
            details
        }
        .padding(.horizontal, 16)
        .padding(.top, topInset + 12)
        .frame(maxWidth: .infinity, minHeight: 280 + topInset, alignment: .leading)
        .background {
            Artwork(url: artwork)
                .overlay {
                    ArtworkShade(stops: [(0.35, 0), (0.35, 0.45), (1, 1)])
                }
        }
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
        }
        .multilineTextAlignment(.center)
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
    @State private var isRetrying = false

    var body: some View {
        ContentUnavailableView {
            Label(failure.title, systemImage: failure.symbol)
        } description: {
            Text(failure.message)
        } actions: {
            // Dimmed while it tries, or a second failure looks like a dead button.
            Button("Try again") {
                isRetrying = true
                Task {
                    await retry()
                    isRetrying = false
                }
            }
            .buttonStyle(.bordered)
            .disabled(isRetrying)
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
                .frame(minWidth: 44, minHeight: 44)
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
        .pillBackground(Theme.surfaceRaised)
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .floatsOverContent()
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
            .pillBackground(Theme.surfaceRaised)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            .floatsOverContent()
    }
}

extension View {
    /// A notice takes its room from the screen under it, so its text stops growing.
    fileprivate func floatsOverContent() -> some View {
        dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

/// A whole row that opens something. Not a `NavigationLink`, which adds an arrow
/// of its own inside a list.
struct RowButton<Label: View>: View {
    let action: @MainActor () -> Void
    @ViewBuilder let label: Label

    var body: some View {
        Button(action: action) { label.contentShape(.rect) }
            .buttonStyle(.plain)
    }
}

struct PillButton: View {
    let text: String
    var symbol: String?
    var isMain = false
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let symbol { Image(systemName: symbol).font(.footnote.weight(.bold)) }
                Text(text).lineLimitUnlessLarge(1)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(isMain ? Theme.onAccent : Theme.foreground)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .pillBackground(isMain ? Theme.accent : Theme.surface)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
    }
}

struct MoreButton: View {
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

/// The system's switch has a white knob, which can't be seen on a white accent.
struct SwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(spacing: 12) {
                configuration.label
                Spacer(minLength: 0)
                Capsule()
                    .fill(configuration.isOn ? Theme.accent : Theme.faint.opacity(0.4))
                    .frame(width: 52, height: 32)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle()
                            .fill(configuration.isOn ? Theme.onAccent : Theme.foreground)
                            .padding(4)
                    }
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .animation(.snappy, value: configuration.isOn)
        // VoiceOver still finds a switch.
        .accessibilityRepresentation {
            Toggle(configuration).toggleStyle(.switch)
        }
    }
}

/// Underlined tabs, for the parts of one screen.
struct TabRow<Choice>: View
where
    Choice: Hashable & Identifiable & CaseIterable & RawRepresentable<String>,
    Choice.AllCases: RandomAccessCollection
{
    @Binding var selected: Choice
    var count: (Choice) -> Int? = { _ in nil }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            choices
            ScrollView(.horizontal) { choices }.scrollIndicators(.hidden)
        }
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.border).frame(height: 1) }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    private var choices: some View {
        HStack(spacing: 22) {
            ForEach(Choice.allCases) { choice in
                Button {
                    selected = choice
                } label: {
                    HStack(spacing: 5) {
                        Text(choice.rawValue)
                            .foregroundStyle(choice == selected ? Theme.foreground : Theme.muted)
                        if let count = count(choice) {
                            Text("\(count)")
                                .fontWeight(.medium)
                                .monospacedDigit()
                                .foregroundStyle(Theme.faint)
                        }
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(minHeight: 44)
                    .overlay(alignment: .bottom) {
                        if choice == selected {
                            Rectangle().fill(Theme.accent).frame(height: 2)
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(choice == selected ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
    }
}

/// One of a row of choices.
struct Chip: View {
    let text: String
    var symbol: String?
    let selected: Bool
    let action: @MainActor () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(text).monospacedDigit()
                if let symbol { Image(systemName: symbol).font(.caption2.weight(.bold)) }
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(selected ? Theme.onAccent : Theme.muted)
            .padding(.horizontal, 14)
            .frame(minHeight: 34)
            .background(selected ? Theme.accent : Theme.surface, in: .capsule)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A part of a screen that comes separately: it can fail without the rest. The
/// screen starts the load, because in a list every row here would start its own.
struct Part<Screen: Decodable & Sendable, Content: View>: View {
    let store: ScreenStore<Screen>
    @ViewBuilder let content: (Screen) -> Content

    var body: some View {
        if let screen = store.screen {
            content(screen)
        } else if let failure = store.failure {
            PartFailure(failure: failure) { await store.load() }
        } else {
            PartLoading()
        }
    }
}

struct PartLoading: View {
    var body: some View {
        ProgressView().frame(maxWidth: .infinity, minHeight: 120)
    }
}

struct PartFailure: View {
    let failure: APIError
    let retry: @MainActor () async -> Void
    @State private var isRetrying = false

    var body: some View {
        VStack(spacing: 4) {
            Text(failure.title).font(.subheadline.weight(.medium))
            Text(failure.message)
                .font(.footnote)
                .foregroundStyle(Theme.muted)
            Button {
                isRetrying = true
                Task {
                    await retry()
                    isRetrying = false
                }
            } label: {
                Text("Try again")
                    .font(.footnote.weight(.semibold))
                    .frame(minWidth: 88, minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(isRetrying)
            .opacity(isRetrying ? 0.5 : 1)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(16)
    }
}

/// A sheet as tall as what is in it, which scrolls when that is too tall. It
/// says why a change made from it wasn't saved, because it covers the alert.
struct FittedSheet<Content: View>: View {
    let screens: Screens
    @ViewBuilder let content: Content
    @State private var height: CGFloat = 400

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                content
                RefusalText(screens: screens).padding(.top, 12)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, 28)
            .padding(.bottom, 16)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .foregroundStyle(Theme.foreground)
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.surfaceRaised)
        .holdsRefusals(screens)
    }
}

/// Why the last change wasn't saved, inside a sheet that `holdsRefusals`.
struct RefusalText: View {
    let screens: Screens

    var body: some View {
        if let refusal = screens.refusal {
            Text(refusal.message)
                .font(.footnote)
                .foregroundStyle(Theme.danger)
                // The alert it stands in for would have been read out.
                .isAnnounced(refusal.message)
        }
    }
}

extension View {
    /// Has VoiceOver read out something that comes up on its own.
    func isAnnounced(_ text: String) -> some View {
        onChange(of: text, initial: true) {
            AccessibilityNotification.Announcement(text).post()
        }
    }

    /// For a sheet that shows `RefusalText`: no alert opens under it.
    func holdsRefusals(_ screens: Screens) -> some View {
        onAppear { screens.sheetIsOpen = true }
            .onDisappear {
                screens.refusal = nil
                screens.sheetIsOpen = false
            }
    }
}
