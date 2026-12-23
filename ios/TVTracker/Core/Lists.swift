import Foundation

/// A title on a list, or about to be.
struct ListSpot: Hashable {
    let listId: String
    let title: TitleKey
}

/// What a list is called, and whether it is a "together" list, whose titles get
/// ticks of their own.
struct ListSettings: Encodable, Equatable, Sendable {
    var name = ""
    var trackSeparately = false
}

extension ListResponse {
    var settings: ListSettings { ListSettings(name: name, trackSeparately: trackSeparately) }

    var count: Int { toWatch.count + watched.count }

    /// What to remove to take a title off; nil when it isn't on the list.
    func itemId(of title: TitleKey) -> String? {
        (toWatch + watched).first { $0.key == title }?.itemId
    }
}

extension ListItem {
    var key: TitleKey { TitleKey(kind: kind, id: id) }

    /// The account has seen it, whatever its tick on this list says.
    var isSeen: Bool { finished || status == "watched" }

    /// "★ 8.5" for a show's average, "★ 9" for a movie.
    var ratingText: String? {
        rating.map { kind == .movie ? "★ \(Int($0))" : "★ \(Format.average($0))" }
    }

    /// "Show · 2022 · Watching", without the rating. A "together" list leaves out
    /// the account's own status, but for "You've seen this".
    func detail(together: Bool) -> String {
        let parts: [String?] =
            together
            ? [year, isSeen ? "You've seen this" : nil]
            : [
                kind == .movie ? "Movie" : "Show", year,
                finished ? "Finished" : status.map(SearchResult.label),
            ]
        return parts.compactMap { $0 }.joined(separator: " · ")
    }
}

/// "1 title", "6 titles"
func titleCount(_ count: Int) -> String {
    "\(count) title\(count == 1 ? "" : "s")"
}

extension ListsResponse {
    /// Puts a list that changed, or is new, among the others. Its posters come
    /// from the server.
    mutating func settle(_ list: ListResponse) {
        let index = lists.firstIndex { $0.id == list.id }
        let summary = ListSummary(
            id: list.id, name: list.name, trackSeparately: list.trackSeparately,
            itemCount: list.count, posterUrls: index.map { lists[$0].posterUrls } ?? [])
        if let index { lists[index] = summary } else { lists.insert(summary, at: 0) }
    }
}

extension [ListMembership] {
    /// The same for the lists a title's page offers.
    mutating func settle(_ list: ListResponse, for title: TitleKey) {
        let membership = ListMembership(
            listId: list.id, name: list.name, itemId: list.itemId(of: title))
        if let index = firstIndex(where: { $0.listId == list.id }) {
            self[index] = membership
        } else {
            insert(membership, at: 0)
        }
    }
}
