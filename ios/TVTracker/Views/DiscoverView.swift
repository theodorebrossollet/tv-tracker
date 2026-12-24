import SwiftUI

/// What to watch next, one card at a time.
struct DiscoverView<Profile: View>: View {
    let screens: Screens
    let open: @MainActor (TitleLink) -> Void
    @ViewBuilder let profile: Profile

    @Environment(\.scenePhase) private var scenePhase

    private struct Visit: Equatable {
        let filters: DeckFilters
        let phase: ScenePhase
    }

    var body: some View {
        @Bindable var deck = screens.deck

        VStack(alignment: .leading, spacing: 0) {
            ScreenHeader(title: "Discover") {
                HStack(spacing: 2) {
                    HeaderButton(label: "Reshuffle", symbol: "shuffle") { deck.reshuffle() }
                    profile
                }
            }
            .padding(.top, 12)
            ChipRow {
                ForEach(DeckFilters.Kind.allCases) { kind in
                    Chip(text: kind.rawValue, selected: kind == deck.filters.kind) { deck.show(kind) }
                }
                Chip(text: "Under 2h", selected: deck.filters.short) { deck.toggleShort() }
            }
            .padding(.top, 4)
            if let screen = deck.screen {
                if screen.needsRatings { note("Rate a few more titles to get recommendations.") }
                if screen.recommendationsUnavailable {
                    note("Recommendations are unavailable right now.")
                }
            }
            content(deck)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.top, 18)
                .padding(.bottom, 12)
        }
        .padding(.horizontal, 16)
        // The card has to fit the screen, so its text stops growing here.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .safeAreaInset(edge: .bottom) {
            if deck.cards?.isEmpty == false, let failure = deck.failure {
                StaleNotice(failure: failure)
            }
        }
        .background(Theme.background)
        .toolbar(.hidden, for: .navigationBar)
        .feelsChanges(screens)
        .task(id: Visit(filters: deck.filters, phase: scenePhase)) {
            guard scenePhase == .active else { return }
            await deck.loadIfOld()
        }
        .sheet(
            isPresented: Binding(
                get: { deck.tonight != nil }, set: { if !$0 { deck.tonight = nil } })
        ) {
            FittedSheet(screens: screens) {
                if let card = deck.tonight { tonight(card, deck) }
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.footnote).foregroundStyle(Theme.muted)
    }

    @ViewBuilder
    private func content(_ deck: Deck) -> some View {
        if let cards = deck.cards {
            if !cards.isEmpty {
                pile(cards)
            } else if deck.isLoading {
                ProgressView()
            } else if let failure = deck.failure {
                // There may be more, but they couldn't be asked for.
                LoadFailure(failure: failure) { await deck.load() }
            } else if deck.hasPassed || deck.screen?.cards.isEmpty == false {
                message("You’ve seen them all") {
                    PillButton(text: "Refresh", isMain: true) { deck.reshuffle() }
                }
            } else if deck.filters.isNarrowed {
                message("Nothing matches", detail: "Try another choice above.") {}
            } else {
                message(
                    "Nothing to pick from yet",
                    detail:
                        "Add titles to your watchlist or rate a few you’ve watched, and they’ll show up here."
                ) {}
            }
        } else if let failure = deck.failure {
            LoadFailure(failure: failure) { await deck.load() }
        } else {
            ProgressView()
        }
    }

    private func pile(_ cards: [DeckCard]) -> some View {
        ZStack {
            ForEach(cards.prefix(2).reversed(), id: \.key) { card in
                DeckCardView(
                    card: card,
                    isOnTop: card.key == cards.first?.key,
                    isBusy: screens.choosing != nil,
                    details: screens.details(of: card),
                    open: { open(TitleLink(card.key)) },
                    choose: { await screens.choose($0, card) }
                )
            }
        }
    }

    private func message<Action: View>(
        _ title: String, detail: String? = nil, @ViewBuilder action: () -> Action
    ) -> some View {
        VStack(spacing: 8) {
            Text(title).font(.sectionTitle)
            if let detail {
                Text(detail)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
            }
            action().padding(.top, 8)
        }
        .padding(24)
    }

    private func tonight(_ card: DeckCard, _ deck: Deck) -> some View {
        VStack(spacing: 8) {
            Artwork(url: card.posterUrl)
                .frame(width: 160, height: 240)
                .clipShape(.rect(cornerRadius: 12))
            Text("Tonight: \(card.title)")
                .font(.sectionTitle)
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
                .padding(.vertical, 8)
            PillButton(text: "Open", isMain: true) {
                deck.tonight = nil
                deck.pass(card)
                open(TitleLink(card.key))
            }
            PillButton(text: "Pick another") {
                deck.tonight = nil
                deck.pass(card)
            }
        }
        .frame(maxWidth: .infinity)
    }
}

private struct DeckCardView: View {
    let card: DeckCard
    /// The one under it waits, a little smaller.
    let isOnTop: Bool
    let isBusy: Bool
    let details: ScreenStore<CardDetailsResponse>
    let open: @MainActor () -> Void
    /// Says whether the deck moved on.
    let choose: @MainActor (DeckChoice) async -> Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @GestureState(resetTransaction: Transaction(animation: .snappy)) private var drag = CGSize.zero
    /// Where it was thrown, until the choice is saved. It comes back if it isn't.
    @State private var thrown: DeckChoice?

    var body: some View {
        VStack(spacing: 0) {
            RowButton(action: open) {
                VStack(alignment: .leading, spacing: 0) {
                    poster
                    text
                }
            }
            .accessibilityHint("Opens its page")
            buttons
        }
        .background(Theme.surface, in: .rect(cornerRadius: 16))
        .clipShape(.rect(cornerRadius: 16))
        .shadow(color: Theme.background.opacity(0.5), radius: 20, y: 9)
        .highPriorityGesture(swipe, isEnabled: isOnTop && !isBusy)
        .rotationEffect(.degrees(reduceMotion ? 0 : max(-12, min(12, across / 10))))
        .offset(x: across, y: isOnTop ? 0 : -9)
        .scaleEffect(isOnTop ? 1 : 0.93, anchor: .top)
        .opacity(thrown == nil ? 1 : 0)
        .animation(.snappy, value: thrown)
        .animation(reduceMotion ? nil : .snappy, value: isOnTop)
        .sensoryFeedback(trigger: DeckChoice(across: drag.width, down: drag.height)) { old, new in
            DeckChoice.isReached(from: old, to: new) ? .selection : nil
        }
        .allowsHitTesting(isOnTop)
        .accessibilityHidden(!isOnTop)
        .task { await details.loadIfOld() }
    }

    private var across: CGFloat {
        switch thrown {
        case .no: reduceMotion ? 0 : -500
        case .yes, .watched: reduceMotion ? 0 : 500
        case nil: drag.width
        }
    }

    private var swipe: some Gesture {
        // Measured on the screen, because the card itself moves.
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .updating($drag) { value, drag, _ in drag = value.translation }
            .onEnded { value in
                if let choice = DeckChoice(
                    across: value.translation.width, down: value.translation.height)
                {
                    make(choice)
                }
            }
    }

    private func make(_ choice: DeckChoice) {
        // Picking an own title for tonight opens a sheet over the card.
        if choice != .yes || card.because != nil { thrown = choice }
        Task {
            if await !choose(choice) { thrown = nil }
        }
    }

    private var poster: some View {
        Artwork(url: card.posterUrl)
            .scaleEffect(1.25)
            .blur(radius: 24)
            .opacity(0.6)
            .overlay {
                Artwork(url: card.posterUrl)
                    .aspectRatio(2 / 3, contentMode: .fit)
                    .clipShape(.rect(cornerRadius: 10))
                    .shadow(color: Theme.background.opacity(0.5), radius: 20, y: 9)
                    .padding(18)
            }
            .overlay(alignment: .topLeading) {
                Text(card.kind == .movie ? "MOVIE" : "SHOW")
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Theme.background.opacity(0.7), in: .capsule)
                    .padding(16)
            }
            .clipped()
    }

    private var text: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(card.title)
                .font(.episodeTitle)
                .lineLimit(2)
            Text(card.detail(runtime: details.screen?.runtime))
                .accessibilityLabel(
                    card.detail(runtime: details.screen?.runtime).replacing(" ★ ", with: ", "))
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Theme.muted)
                .lineLimit(2)
            // Its line is there from the start, so the poster doesn't move.
            Text(services ?? " ")
                .font(.footnote)
                .lineLimit(1)
                .accessibilityHidden(services == nil)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 6)
    }

    private var services: String? {
        guard let services = details.screen?.services, !services.isEmpty else { return nil }
        return "On \(services.joined(separator: ", "))"
    }

    private var buttons: some View {
        HStack(spacing: 18) {
            button("Not this one", "xmark", size: 56) { make(.no) }
            if card.kind == .movie {
                button("Already watched", "eye", size: 48) { make(.watched) }
            }
            button(
                card.because == nil ? "Pick for tonight" : "Add to watchlist", "checkmark",
                size: 56, isMain: true
            ) { make(.yes) }
        }
        .disabled(isBusy)
        .padding(.top, 10)
        .padding(.bottom, 16)
    }

    private func button(
        _ label: String, _ symbol: String, size: CGFloat, isMain: Bool = false,
        action: @escaping @MainActor () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title3.weight(.semibold))
                .foregroundStyle(isMain ? Theme.onAccent : Theme.foreground)
                .frame(width: size, height: size)
                .background(isMain ? Theme.accent : Theme.surfaceRaised, in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
