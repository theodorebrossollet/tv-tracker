import SwiftUI

/// Finds any show or movie, and adds it to the watchlist.
struct SearchView: View {
    let screens: Screens
    let open: @MainActor (TitleLink) -> Void

    var body: some View {
        @Bindable var search = screens.search

        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ChipRow {
                    ForEach(TitleSearch.Filter.allCases) { filter in
                        Chip(text: filter.rawValue, selected: filter == search.filter) {
                            search.filter = filter
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 4)

                answer(search)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background)
        .feelsChanges(screens)
        .navigationTitle("Search")
        .searchable(text: $search.text, prompt: "Shows and movies")
        .autocorrectionDisabled()
        .task(id: search.question) { await search.askSoon() }
    }

    @ViewBuilder
    private func answer(_ search: TitleSearch) -> some View {
        if search.question != nil {
            SearchAnswer(search: search) { result in
                ResultRow(
                    result: result,
                    status: screens.status(of: result),
                    canToggle: search.canToggle(result, status: screens.status(of: result)),
                    isChanging: screens.isChanging(result),
                    open: {
                        search.remember()
                        open(TitleLink(result.key))
                    },
                    setWatchlist: { listed in
                        search.remember()
                        Task { await screens.setWatchlist(result, listed) }
                    }
                )
            }
        } else if search.recent.isEmpty {
            SearchNote("Find any show or movie, then add it to your watchlist.")
        } else {
            recent(search)
        }
    }

    @ViewBuilder
    private func recent(_ search: TitleSearch) -> some View {
        SectionTitle("Recent")
        ForEach(search.recent, id: \.self) { text in
            RowButton {
                search.text = text
            } label: {
                Label(text, systemImage: "clock")
                    .font(.subheadline)
                    .foregroundStyle(Theme.muted)
                    .lineLimitUnlessLarge(1)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .padding(.horizontal, 16)
            }
        }
    }
}

/// What a search found, once something is typed.
struct SearchAnswer<Row: View>: View {
    let search: TitleSearch
    @ViewBuilder let row: (SearchResult) -> Row

    var body: some View {
        if let results = search.results {
            if results.isEmpty {
                SearchNote("No results for “\(search.question?.text ?? "")”.")
            }
            ForEach(results, id: \.key) { row($0) }
        } else if let failure = search.failure {
            PartFailure(failure: failure) { await search.ask() }
        } else {
            PartLoading()
        }
    }
}

struct SearchNote: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(Theme.muted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.vertical, 40)
    }
}

/// A result's poster, title and year.
struct ResultLabel: View {
    let result: SearchResult

    var body: some View {
        HStack(spacing: 12) {
            Artwork(url: result.posterUrl)
                .frame(width: 46, height: 69)
                .clipShape(.rect(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 3) {
                Text(result.title)
                    .font(.callout.weight(.semibold))
                    .lineLimitUnlessLarge(2)
                Text(result.detail)
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(Theme.muted)
            }
        }
    }
}

/// The round "+", or a tick once it is added.
struct AddedMark: View {
    let isAdded: Bool
    let isChanging: Bool
    var plain = Theme.surface

    var body: some View {
        Image(systemName: isAdded ? "checkmark" : "plus")
            .font(.callout.weight(.semibold))
            .symbolStaysInside()
            .foregroundStyle(isAdded ? Theme.onAccent : Theme.foreground)
            .frame(width: 44, height: 44)
            .background(isAdded ? Theme.accent : plain, in: .circle)
            .opacity(isChanging ? 0.6 : 1)
            .contentShape(.circle)
    }
}

private struct ResultRow: View {
    let result: SearchResult
    let status: String?
    let canToggle: Bool
    let isChanging: Bool
    let open: @MainActor () -> Void
    let setWatchlist: @MainActor (Bool) -> Void

    var body: some View {
        HStack(spacing: 8) {
            RowButton(action: open) {
                StackedWhenLarge(spacing: 12) {
                    ResultLabel(result: result)
                    Spacer(minLength: 0)
                    if let status, !canToggle {
                        Text(SearchResult.label(status))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Theme.muted)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 5)
                            .background(Theme.surface, in: .capsule)
                            .fixedSize()
                    }
                }
            }
            if canToggle { button }
        }
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.border).frame(height: 1) }
        .padding(.horizontal, 16)
    }

    private var button: some View {
        Button {
            setWatchlist(status == nil)
        } label: {
            AddedMark(isAdded: status != nil, isChanging: isChanging)
        }
        .buttonStyle(.plain)
        .disabled(isChanging)
        .accessibilityLabel(
            status == nil
                ? "Add \(result.title) to watchlist" : "Remove \(result.title) from watchlist")
    }
}
