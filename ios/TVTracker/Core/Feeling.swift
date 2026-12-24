/// What the phone makes felt, once for each thing the person did. Loading,
/// scrolling and moving between screens are never felt.
struct Feeling: Equatable, Sendable {
    enum Kind: Sendable {
        /// An episode marked, a title ticked, a rating given, or one of them
        /// taken back. Felt with the tap, as it is drawn.
        case tick
        /// What to do with a Discover card.
        case choice
        /// Something that wasn't saved after all.
        case refusal
    }

    private(set) var kind = Kind.tick
    /// Tells two in a row apart.
    private(set) var count = 0

    mutating func feel(_ kind: Kind) {
        self.kind = kind
        count += 1
    }
}

extension ShowChange {
    var isFelt: Bool {
        switch self {
        case .season, .rating: true
        case .status, .untrack, .startOver: false
        }
    }
}

extension MovieChange {
    var isFelt: Bool {
        if case .rating = self { true } else { false }
    }
}

extension DeckChoice {
    /// Whether a card being dragged has just gone far enough that letting go
    /// decides. Going back, or letting go, isn't felt.
    static func isReached(from old: DeckChoice?, to new: DeckChoice?) -> Bool {
        new != nil && new != old
    }
}
