import Foundation
import Observation

/// Search as you type: what was asked, and the answer to exactly that. Nothing
/// is kept once the app closes.
@MainActor
@Observable
final class TitleSearch {
    enum Filter: String, CaseIterable, Identifiable {
        case all = "All"
        case shows = "Shows"
        case movies = "Movies"

        var id: Self { self }

        fileprivate var kind: TitleKind? {
            switch self {
            case .all: nil
            case .shows: .show
            case .movies: .movie
            }
        }
    }

    struct Question: Hashable {
        let text: String
        let filter: Filter
    }

    var text = ""
    var filter = Filter.all
    /// The last searches that led to a title, newest first.
    private(set) var recent: [String] = []

    private var answer: (question: Question, results: [SearchResult])?
    private var refusal: (question: Question, error: APIError)?
    /// Titles added from here, which can be taken off again with the same button.
    private var addedHere: Set<SearchResult.Key> = []
    /// Counts changes, so an answer asked for before one can be told apart.
    @ObservationIgnored private var updates = 0
    @ObservationIgnored private let session: Session

    init(session: Session) {
        self.session = session
    }

    /// Nil when nothing is typed.
    var question: Question? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : Question(text: trimmed, filter: filter)
    }

    /// Nil until the answer to what is typed now is here.
    var results: [SearchResult]? {
        guard let answer, answer.question == question else { return nil }
        return answer.results
    }

    var failure: APIError? {
        guard let refusal, refusal.question == question else { return nil }
        return refusal.error
    }

    /// Asks once the typing pauses. Cancel it when the question changes.
    func askSoon() async {
        guard question != nil, results == nil else { return }
        try? await Task.sleep(for: .milliseconds(250))
        if !Task.isCancelled { await ask() }
    }

    func ask() async {
        guard let question else { return }
        var query = [URLQueryItem(name: "q", value: question.text)]
        if let kind = question.filter.kind {
            query.append(URLQueryItem(name: "kind", value: kind.rawValue))
        }

        do {
            var asked: Int
            var response: SearchResponse
            repeat {
                asked = updates
                response = try await session.load("search", query: query)
            } while asked != updates
            // A slow answer must not replace the one to what was typed since.
            guard question == self.question else { return }
            answer = (question, response.results.filter { $0.kind != .other })
            refusal = nil
        } catch let error as APIError {
            guard question == self.question else { return }
            refusal = (question, error)
        } catch {
            // Cancelled, or signed out.
        }
    }

    /// For when a change may or may not have been saved.
    func askAgain() async {
        updates += 1
        if results != nil { await ask() } else { answer = nil }
    }

    /// Remembers a search that led somewhere, rather than every start of one.
    func remember() {
        guard let text = question?.text else { return }
        let others = recent.filter { $0.lowercased() != text.lowercased() }
        recent = Array(([text] + others).prefix(6))
    }

    /// Whether the title has a button. One that was already tracked has none: a
    /// tap could delete the day a movie was watched and its rating.
    func canToggle(_ result: SearchResult, status: String?) -> Bool {
        status == nil || (status == "watchlist" && addedHere.contains(result.key))
    }

    func offerWayBack(_ result: SearchResult) {
        addedHere.insert(result.key)
    }

    /// Puts a title's status, changed anywhere in the app, into the results.
    func settle(_ kind: TitleKind, _ id: String, status: String?) {
        updates += 1
        guard
            let index = answer?.results.firstIndex(where: { $0.kind == kind && $0.id == id })
        else { return }
        answer?.results[index].status = status
    }
}

extension SearchResult {
    /// "Show · 2022"
    var detail: String {
        [kind == .movie ? "Movie" : "Show", year].compactMap { $0 }.joined(separator: " · ")
    }

    /// How a status reads, a show's or a movie's.
    static func label(_ status: String) -> String {
        switch status {
        case "watching": "Watching"
        case "watchlist": "Watchlist"
        case "paused": "Paused"
        case "stopped": "Stopped"
        case "watched": "Watched"
        case "not_interested": "Not interested"
        default: "Tracked"
        }
    }
}
