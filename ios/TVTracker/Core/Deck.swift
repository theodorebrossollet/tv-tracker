import Foundation
import Observation

/// What can be done with a card: with its buttons or, but for `watched`, by
/// swiping it.
enum DeckChoice: Sendable {
    case no, watched, yes

    /// Nil when the card should spring back: not far enough, or more down the
    /// screen than across it.
    init?(across: Double, down: Double) {
        guard abs(across) >= 96, abs(across) > abs(down) else { return nil }
        self = across > 0 ? .yes : .no
    }
}

struct DeckFilters: Hashable, Sendable {
    enum Kind: String, CaseIterable, Identifiable, Sendable {
        case any = "Any"
        case movie = "Movie"
        case show = "Show"

        var id: Self { self }
    }

    var kind = Kind.any
    /// Movies under two hours only.
    var short = false
    /// How many fresh picks were asked for. The server deals the same cards all
    /// day for the same number.
    var shuffle = 0

    var isNarrowed: Bool { kind != .any || short }

    var query: [URLQueryItem] {
        var query: [URLQueryItem] = []
        if kind != .any { query.append(URLQueryItem(name: "kind", value: kind == .movie ? "movie" : "show")) }
        if short { query.append(URLQueryItem(name: "short", value: "1")) }
        if shuffle > 0 { query.append(URLQueryItem(name: "shuffle", value: String(shuffle))) }
        return query
    }
}

/// Discover's cards. The server deals them; what it can't know is which were
/// passed over on this visit. Nothing is kept once the app closes.
@MainActor
@Observable
final class Deck {
    private(set) var filters = DeckFilters()
    /// The own title picked for tonight, while it is being looked at.
    var tonight: DeckCard?
    /// Whether a card was passed over since the filters changed: it tells a
    /// finished deck from an empty one.
    private(set) var hasPassed = false
    private(set) var isLoading = false

    private var answer: (filters: DeckFilters, screen: DiscoverResponse)?
    private var refusal: (filters: DeckFilters, error: APIError)?
    private var passed: Set<TitleKey> = []
    @ObservationIgnored private var passedAt = Date.distantPast
    /// Nil once something changed that the deck depends on.
    @ObservationIgnored private var loadedAt: Date?
    /// Counts changes, so an answer asked for before one can be told apart.
    @ObservationIgnored private var updates = 0
    @ObservationIgnored private let session: Session

    init(session: Session) {
        self.session = session
    }

    /// The last answer, unless it was for other filters.
    var screen: DiscoverResponse? {
        answer?.filters == filters ? answer?.screen : nil
    }

    /// The cards left, the one on top first. Nil until they are here.
    var cards: [DeckCard]? { screen?.cards.filter { !passed.contains($0.key) } }

    var failure: APIError? {
        refusal?.filters == filters ? refusal?.error : nil
    }

    func show(_ kind: DeckFilters.Kind) {
        guard kind != filters.kind else { return }
        filters.kind = kind
        hasPassed = false
    }

    func toggleShort() {
        filters.short.toggle()
        hasPassed = false
    }

    /// A fresh pick of the account's own titles, starting the deck over.
    func reshuffle() {
        filters.shuffle += 1
        startOver()
    }

    private func startOver() {
        passed = []
        hasPassed = false
    }

    func pass(_ card: DeckCard, now: Date = .now) {
        passed.insert(card.key)
        passedAt = now
        hasPassed = true
    }

    /// Takes a title off the deck when its card no longer holds: one suggested
    /// that is now tracked, or one that left the watchlist.
    func settle(_ title: TitleKey, status: String?) {
        guard let card = answer?.screen.cards.first(where: { $0.key == title }) else { return }
        if status != (card.because == nil ? "watchlist" : nil) { pass(card) }
    }

    /// For a change that can alter what is dealt. It is asked for again when next
    /// on screen, or when few cards are left.
    func outdate() {
        updates += 1
        loadedAt = nil
    }

    /// For coming on screen. Cards passed over come back after two hours.
    func loadIfOld(now: Date = .now) async {
        if !passed.isEmpty, now.timeIntervalSince(passedAt) > 2 * 60 * 60 {
            startOver()
            answer = nil
        }
        if screen != nil, let loadedAt, abs(now.timeIntervalSince(loadedAt)) < 60 { return }
        await load()
    }

    /// Suggestions run out as they are taken, and the server has more.
    func topUp() async {
        if let cards, cards.count < 5, loadedAt == nil { await load() }
    }

    func load() async {
        let filters = filters
        isLoading = true
        defer { if filters == self.filters { isLoading = false } }
        do {
            var asked: Int
            var screen: DiscoverResponse
            repeat {
                asked = updates
                screen = try await session.load("discover", query: filters.query)
            } while asked != updates
            // A slow answer must not replace the one to the filters picked since.
            guard filters == self.filters else { return }
            screen.cards.removeAll { $0.kind == .other }
            screen.keepOnTop(cards ?? [])
            answer = (filters, screen)
            loadedAt = .now
            refusal = nil
        } catch let error as APIError {
            guard filters == self.filters else { return }
            refusal = (filters, error)
        } catch {
            // Cancelled, or signed out.
        }
    }
}

extension DiscoverResponse {
    /// The two cards on screen stay where they are when a new deck comes in.
    fileprivate mutating func keepOnTop(_ showing: [DeckCard]) {
        for card in showing.prefix(2).reversed() {
            guard let index = cards.firstIndex(where: { $0.key == card.key }) else { continue }
            cards.insert(cards.remove(at: index), at: 0)
        }
    }
}

extension DeckCard {
    /// "2025 · 2h 42m · Because you rated Andor ★ 9.2"
    func detail(runtime: Int?) -> String {
        let reason =
            because.map { because in
                let isWhole = because.rating == because.rating.rounded()
                let rating = isWhole ? String(Int(because.rating)) : Format.average(because.rating)
                return "Because you rated \(because.title) ★ \(rating)"
            } ?? "On your watchlist"
        return [year, runtime.map(Format.runtime), reason].compactMap { $0 }
            .joined(separator: " · ")
    }
}
