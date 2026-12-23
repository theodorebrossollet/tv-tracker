import SwiftUI

/// The account's lists.
struct ListsView<Profile: View>: View {
    let screens: Screens
    let open: @MainActor (TitleLink) -> Void
    @ViewBuilder let profile: Profile

    @Environment(\.scenePhase) private var scenePhase
    @State private var isMakingList = false

    var body: some View {
        let store = screens.lists

        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ScreenHeader(title: "Lists") {
                    HStack(spacing: 2) {
                        Button {
                            isMakingList = true
                        } label: {
                            Image(systemName: "plus")
                                .font(.subheadline.weight(.bold))
                                .frame(width: 36, height: 36)
                                .background(Theme.surface, in: .circle)
                                .frame(width: 44, height: 44)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("New list")
                        profile
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                Part(store: store) { content($0.lists) }
            }
            .padding(.bottom, 24)
        }
        .refreshable { [store] in await store.load() }
        .safeAreaInset(edge: .bottom) {
            if store.screen != nil, let failure = store.failure { StaleNotice(failure: failure) }
        }
        .background(Theme.background)
        .toolbar(.hidden, for: .navigationBar)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.loadIfOld()
        }
        .sheet(isPresented: $isMakingList) {
            FittedSheet(screens: screens) {
                ListForm(title: "New list", saveLabel: "Create list") { settings in
                    guard let id = await screens.createList(settings) else { return false }
                    isMakingList = false
                    open(.list(id))
                    return true
                }
            }
        }
    }

    @ViewBuilder
    private func content(_ lists: [ListSummary]) -> some View {
        if lists.isEmpty {
            EmptyNote(
                title: "Start your first list",
                detail: "Keep shows and movies together for a mood, a friend, or a movie night.")
            HStack {
                Spacer(minLength: 0)
                PillButton(text: "New list", isMain: true) { isMakingList = true }
                Spacer(minLength: 0)
            }
        } else {
            VStack(spacing: 8) {
                ForEach(lists) { list in
                    RowButton { open(.list(list.id)) } label: { ListCard(list: list) }
                }
            }
            .padding(.horizontal, 16)
        }
    }
}

private struct ListCard: View {
    let list: ListSummary

    var body: some View {
        HStack(spacing: 16) {
            PosterFan(posters: list.posterUrls)
            VStack(alignment: .leading, spacing: 3) {
                Text(list.name)
                    .font(.sectionTitle)
                    .lineLimit(2)
                Text(titleCount(list.itemCount))
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
            if list.trackSeparately {
                Text("Together")
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Theme.surfaceRaised, in: .capsule)
                    .fixedSize()
            }
        }
        .padding(12)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
    }
}

/// Up to three posters, the newest upright in front of the others.
private struct PosterFan: View {
    let posters: [URL]

    private static var tilts: [(angle: Double, offset: CGFloat)] { [(0, 0), (-7, -12), (7, 12)] }

    var body: some View {
        ZStack {
            if posters.isEmpty {
                Theme.surfaceRaised
                    .frame(width: 48, height: 72)
                    .clipShape(.rect(cornerRadius: 8))
            }
            // Back to front.
            ForEach(Array(zip(posters, Self.tilts).enumerated().reversed()), id: \.offset) { _, card in
                Artwork(url: card.0)
                    .frame(width: 48, height: 72)
                    .clipShape(.rect(cornerRadius: 8))
                    .shadow(color: Theme.background.opacity(0.5), radius: 8, y: 6)
                    .rotationEffect(.degrees(card.1.angle))
                    .offset(x: card.1.offset)
            }
        }
        .frame(width: 84, height: 84)
        .accessibilityHidden(true)
    }
}
