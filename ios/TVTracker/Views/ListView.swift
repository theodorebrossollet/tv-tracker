import SwiftUI

/// One list: what is left to watch, then what is watched. A "together" list goes
/// by its own ticks, a personal one by the account's own status.
struct ListView: View {
    private enum Sheet: Hashable, Identifiable {
        case settings
        case adding

        var id: Self { self }
    }

    let screens: Screens
    private let id: String
    private let store: ScreenStore<ListResponse>
    private let open: @MainActor (TitleLink) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("listLayout") private var layout = TitleLayout.rows
    @State private var sheet: Sheet?
    @State private var confirmsDeleting = false
    @State private var isDeleting = false

    init(id: String, screens: Screens, open: @escaping @MainActor (TitleLink) -> Void) {
        self.id = id
        self.screens = screens
        self.open = open
        store = screens.list(id)
    }

    var body: some View {
        Group {
            if let list = store.screen {
                content(list)
            } else if let failure = store.failure {
                LoadFailure(failure: failure) { await store.load() }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background)
        .feelsChanges(screens)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Show as \(layout.other.rawValue)", systemImage: layout.other.symbol) {
                    layout = layout.other
                }
                .disabled(store.screen == nil)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Edit list", systemImage: "pencil") { sheet = .settings }
                    Button("Delete list", systemImage: "trash", role: .destructive) {
                        confirmsDeleting = true
                    }
                } label: {
                    Label("List options", systemImage: "ellipsis")
                }
                .disabled(store.screen == nil || isDeleting)
            }
        }
        .alert("Delete this list?", isPresented: $confirmsDeleting) {
            Button("Cancel", role: .cancel) {}
            Button("Delete", role: .destructive, action: delete)
        } message: {
            Text(
                """
                “\(store.screen?.name ?? "")” will be deleted. The titles in it stay in your library.
                """)
        }
        .sheet(item: $sheet) { sheet in
            if let list = store.screen {
                switch sheet {
                case .settings:
                    FittedSheet(screens: screens) {
                        ListForm(title: "Edit list", saveLabel: "Save", settings: list.settings) {
                            settings in
                            guard await screens.updateList(id, settings) else { return false }
                            self.sheet = nil
                            return true
                        }
                    }
                case .adding:
                    AddTitlesSheet(list: list, screens: screens)
                }
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.loadIfOld()
        }
    }

    private func delete() {
        isDeleting = true
        Task {
            if await screens.deleteList(id) { dismiss() }
            isDeleting = false
        }
    }

    private func content(_ list: ListResponse) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                StackedWhenLarge(spacing: 12) {
                    Text(list.name)
                        .font(.screenTitle)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    PillButton(text: "Add", symbol: "plus", isMain: true) { sheet = .adding }
                        .fixedSize()
                }
                if list.trackSeparately {
                    Text("Ticks here are for what you watched together.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 12)

            if list.count == 0 {
                EmptyNote(
                    title: "Nothing here yet",
                    detail: "Search for shows and movies to put in this list.")
            } else {
                LazyVGrid(columns: layout.columns(typeSize), spacing: layout.spacing) {
                    items(list.toWatch, of: list, isWatched: false)
                    if !list.watched.isEmpty {
                        Section {
                            items(list.watched, of: list, isWatched: true)
                        } header: {
                            Text("Watched")
                                .font(.sectionTitle)
                                .accessibilityAddTraits(.isHeader)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, list.toWatch.isEmpty ? 0 : 18)
                        } footer: {
                            EmptyView()
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
        }
        .refreshable { [store] in await store.load() }
        .safeAreaInset(edge: .bottom) {
            if let failure = store.failure { StaleNotice(failure: failure) }
        }
    }

    private func items(_ items: [ListItem], of list: ListResponse, isWatched: Bool) -> some View {
        ForEach(items, id: \.itemId) { item in
            switch layout {
            case .posters:
                let title = item.listed(isDone: isWatched, together: list.trackSeparately)
                RowButton { open(TitleLink(item.key)) } label: {
                    PosterCell(title: title, isQuiet: isWatched)
                }
                .accessibilityLabel(title.name)
                .accessibilityValue(title.spokenDetail)
            case .rows:
                ItemRow(item: item, list: list, isQuiet: isWatched, screens: screens) {
                    open(TitleLink(item.key))
                }
            }
        }
    }
}

extension ListItem {
    fileprivate func listed(isDone: Bool, together: Bool) -> LibraryTitle {
        LibraryTitle(
            id: itemId, name: title, posterUrl: posterUrl, detail: detail(together: together),
            rating: ratingText, isDone: isDone)
    }
}

private struct ItemRow: View {
    let item: ListItem
    let list: ListResponse
    let isQuiet: Bool
    let screens: Screens
    let open: @MainActor () -> Void

    /// A movie on a personal list can be marked watched from here. A show's
    /// progress lives on its page.
    private var canMarkWatched: Bool {
        !list.trackSeparately && item.kind == .movie && !item.isSeen
    }

    private var isChanging: Bool {
        screens.listing[ListSpot(listId: list.id, title: item.key)] != nil
            || (item.kind == .movie && screens.changingMovies[item.id] != nil)
    }

    var body: some View {
        StackedWhenLarge(spacing: 0) {
            RowButton(action: open) {
                HStack(spacing: 12) {
                    Artwork(url: item.posterUrl)
                        .frame(width: 46, height: 69)
                        .clipShape(.rect(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title)
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(isQuiet ? Theme.muted : Theme.foreground)
                        Text(
                            [item.detail(together: list.trackSeparately), item.ratingText]
                                .compactMap { $0 }
                                .filter { !$0.isEmpty }
                                .joined(separator: " · ")
                        )
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Theme.muted)
                    }
                    .lineLimitUnlessLarge(2)
                    Spacer(minLength: 0)
                }
            }
            .accessibilityLabel(item.title)
            .accessibilityValue(
                item.listed(isDone: isQuiet, together: list.trackSeparately).spokenDetail)
            HStack(spacing: 0) { buttons }
        }
        .padding(.vertical, 8)
        .padding(.leading, 10)
        .padding(.trailing, 4)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
        .disabled(isChanging)
        .opacity(isChanging ? 0.6 : 1)
    }

    @ViewBuilder
    private var buttons: some View {
        if list.trackSeparately {
            CheckButton(checked: screens.isTicked(item)) {
                Task { await screens.tick(item, on: list.id) }
            }
            .disabled(screens.ticking[item.itemId] != nil)
            .accessibilityLabel("\(item.title) watched together")
            .accessibilityAddTraits(screens.isTicked(item) ? .isSelected : [])
        }
        Menu {
            if canMarkWatched {
                Button("Mark watched", systemImage: "checkmark") {
                    Task { _ = await screens.changeMovie(item.id, .status(.watched)) }
                }
            }
            Button("Remove from list", systemImage: "minus.circle", role: .destructive) {
                Task { _ = await screens.setListed(item.key, on: list.id, itemId: item.itemId) }
            }
        } label: {
            Image(systemName: "ellipsis")
                .foregroundStyle(Theme.muted)
                .symbolStaysInside()
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .accessibilityLabel("Options for \(item.title)")
    }
}
