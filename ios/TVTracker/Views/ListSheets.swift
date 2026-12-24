import SwiftUI

/// Names a list and says how it tracks watched, in the web's words. It goes in a
/// `FittedSheet`.
struct ListForm: View {
    let title: String
    let saveLabel: String
    /// Says whether it was saved.
    let save: @MainActor (ListSettings) async -> Bool
    @State private var settings: ListSettings
    @State private var isSaving = false
    @FocusState private var isNaming: Bool

    init(
        title: String, saveLabel: String, settings: ListSettings = ListSettings(),
        save: @escaping @MainActor (ListSettings) async -> Bool
    ) {
        self.title = title
        self.saveLabel = saveLabel
        self.save = save
        _settings = State(initialValue: settings)
    }

    private var canSave: Bool {
        !isSaving && !settings.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(title)
                .font(.sectionTitle)
                .accessibilityAddTraits(.isHeader)
            TextField("List name", text: $settings.name)
                .submitLabel(.done)
                .focused($isNaming)
                .onSubmit(submit)
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
                .background(Theme.surface, in: .rect(cornerRadius: 14))
            Toggle(isOn: $settings.trackSeparately) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Track what you've watched separately in this list")
                        .font(.subheadline.weight(.medium))
                    Text(
                        """
                        Use this for a list you'll watch with other people. Each title gets its own \
                        tick, next to your real status.
                        """
                    )
                    .font(.caption)
                    .foregroundStyle(Theme.muted)
                }
            }
            Button(action: submit) {
                Text(saveLabel)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.onAccent)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Theme.accent, in: .capsule)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .disabled(!canSave)
            .opacity(canSave ? 1 : 0.5)
        }
        .onAppear { isNaming = true }
    }

    private func submit() {
        guard canSave else { return }
        isSaving = true
        Task {
            _ = await save(settings)
            isSaving = false
        }
    }
}

/// "Add to list" on a title's page: a tick for each list, and a new one.
struct ListPicker: View {
    let title: TitleKey
    let lists: [ListMembership]
    let screens: Screens
    /// The form takes the picker's place, because a second sheet would cover it.
    @State private var isMakingList = false

    var body: some View {
        if isMakingList {
            ListForm(title: "New list", saveLabel: "Create list") { settings in
                guard await screens.createList(settings, adding: title) != nil else { return false }
                isMakingList = false
                return true
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                Text("Add to list")
                    .font(.sectionTitle)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.bottom, 8)
                if lists.isEmpty {
                    Text(
                        """
                        Lists let you group movies and shows your own way, like “Weekend watches”. \
                        Only you can see them.
                        """
                    )
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .padding(.bottom, 8)
                }
                ForEach(lists, id: \.listId) { row($0) }
                Rectangle().fill(Theme.border).frame(height: 1).padding(.vertical, 6)
                RowButton { isMakingList = true } label: {
                    Label("New list", systemImage: "plus")
                        .font(.callout.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                }
            }
        }
    }

    private func row(_ list: ListMembership) -> some View {
        let isListed = screens.isListed(title, on: list.listId, itemId: list.itemId)
        let isChanging = screens.listing[ListSpot(listId: list.listId, title: title)] != nil
        return RowButton {
            Task { _ = await screens.setListed(title, on: list.listId, itemId: list.itemId) }
        } label: {
            HStack(spacing: 12) {
                Text(list.name)
                    .font(.callout.weight(.medium))
                    .lineLimitUnlessLarge(1)
                Spacer(minLength: 0)
                Image(systemName: isListed ? "checkmark.circle.fill" : "circle")
                    .font(.title2)
                    .foregroundStyle(isListed ? Theme.accent : Theme.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 52)
        }
        .disabled(isChanging)
        .opacity(isChanging ? 0.6 : 1)
        .accessibilityAddTraits(isListed ? .isSelected : [])
    }
}

/// Search, for putting titles on one list. The search tab adds to the watchlist.
struct AddTitlesSheet: View {
    let list: ListResponse
    let screens: Screens
    @State private var search: TitleSearch
    @FocusState private var isTyping: Bool
    @Environment(\.dismiss) private var dismiss

    init(list: ListResponse, screens: Screens) {
        self.list = list
        self.screens = screens
        _search = State(initialValue: screens.newSearch())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Add to \(list.name)")
                        .font(.episodeTitle)
                        .lineLimit(2)
                        .accessibilityAddTraits(.isHeader)
                    Text("\(titleCount(list.count)) on it")
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 0)
                PillButton(text: "Done", isMain: true) { dismiss() }
            }
            // It doesn't scroll, and has to leave room for the results.
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            field
            RefusalText(screens: screens)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if search.question != nil {
                        SearchAnswer(search: search) { row($0) }
                    }
                    Text("Adding to a list doesn't change your watchlist or what you've watched.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .padding(.vertical, 16)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .padding(.horizontal, 16)
        .padding(.top, 28)
        .foregroundStyle(Theme.foreground)
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.surface)
        .holdsRefusals(screens)
        .onAppear { isTyping = true }
        .task(id: search.question) { await search.askSoon() }
    }

    private var field: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            TextField("Search for a show or movie", text: $search.text)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($isTyping)
            if !search.text.isEmpty {
                Button {
                    search.text = ""
                    isTyping = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Theme.muted)
                        .symbolStaysInside()
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear")
            }
        }
        .padding(.leading, 14)
        .frame(minHeight: 48)
        .background(Theme.background, in: .rect(cornerRadius: 14))
    }

    private func row(_ result: SearchResult) -> some View {
        let itemId = list.itemId(of: result.key)
        let isListed = screens.isListed(result.key, on: list.id, itemId: itemId)
        let isChanging = screens.listing[ListSpot(listId: list.id, title: result.key)] != nil
        return RowButton {
            Task { _ = await screens.setListed(result.key, on: list.id, itemId: itemId) }
        } label: {
            HStack(spacing: 12) {
                ResultLabel(result: result)
                Spacer(minLength: 0)
                AddedMark(isAdded: isListed, isChanging: isChanging, plain: Theme.surfaceRaised)
            }
        }
        .disabled(isChanging)
        .accessibilityLabel(
            isListed
                ? "Remove \(result.title) from \(list.name)" : "Add \(result.title) to \(list.name)")
        .accessibilityValue(result.detail)
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.border).frame(height: 1) }
    }
}
