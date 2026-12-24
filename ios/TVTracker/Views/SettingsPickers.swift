import SwiftUI

/// Picks the country streaming is looked up in, and goes back.
struct CountryView: View {
    let screens: Screens
    @State private var text = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        PickerPage(title: "Country", prompt: "Countries", text: $text, screens: screens) { options in
            if options.countries == nil {
                PartFailure(failure: .unreachable) { await screens.settingsOptions.load() }
            } else {
                let found = options.countries(matching: text)
                if text.isEmpty { row("Not set", nil) }
                ForEach(found) { row($0.name, $0.code) }
                if found.isEmpty { SearchNote("No results for “\(text)”.") }
            }
        }
    }

    private func row(_ name: String, _ code: String?) -> some View {
        ChoiceRow(name: name, isChosen: code == screens.country) {
            Task { await screens.setCountry(code) }
            dismiss()
        }
    }
}

/// Picks the streaming services the account has.
struct ServicesView: View {
    let screens: Screens
    @State private var text = ""
    /// Those it had when the page opened: a row that jumped to the other section
    /// as it was tapped would be hard to follow.
    @State private var mine: Set<Int>

    init(screens: Screens) {
        self.screens = screens
        _mine = State(initialValue: Set(screens.serviceIds))
    }

    var body: some View {
        PickerPage(
            title: "Streaming services", prompt: "Services", text: $text, screens: screens
        ) { options in
            if options.services == nil {
                PartFailure(failure: .unreachable) { await screens.settingsOptions.load() }
            } else {
                let found = options.services(matching: text, mine: mine)
                section("Your services", found.mine)
                section(mine.isEmpty ? "Services" : "Other services", found.others)
                if found.mine.isEmpty && found.others.isEmpty {
                    SearchNote("No results for “\(text)”.")
                }
            }
        }
    }

    @ViewBuilder
    private func section(_ title: String, _ services: [StreamingService]) -> some View {
        if !services.isEmpty {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.muted)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 16)
                .padding(.top, 16)
            ForEach(services) { service in
                let has = screens.serviceIds.contains(service.id)
                ChoiceRow(name: service.name, logo: .some(service.logoUrl), isChosen: has) {
                    Task { await screens.setService(service.id, !has) }
                }
            }
        }
    }
}

/// A list to search and pick from.
private struct PickerPage<Content: View>: View {
    let title: String
    let prompt: String
    @Binding var text: String
    let screens: Screens
    @ViewBuilder let content: (SettingsOptionsResponse) -> Content

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                Part(store: screens.settingsOptions, content: content)
            }
            .padding(.bottom, 24)
        }
        .safeAreaInset(edge: .bottom) {
            if screens.settingsOptions.screen != nil, let failure = screens.settingsOptions.failure {
                StaleNotice(failure: failure)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $text, prompt: prompt)
        .autocorrectionDisabled()
        .task { await screens.settingsOptions.loadIfOld() }
    }
}

private struct ChoiceRow: View {
    let name: String
    /// Nil for a row with no place for one.
    var logo: URL??
    let isChosen: Bool
    let action: @MainActor () -> Void

    var body: some View {
        RowButton(action: action) {
            HStack(spacing: 12) {
                if let logo {
                    Artwork(url: logo)
                        .frame(width: 28, height: 28)
                        .clipShape(.rect(cornerRadius: 7))
                }
                Text(name).font(.subheadline)
                Spacer(minLength: 0)
                if isChosen {
                    Image(systemName: "checkmark")
                        .font(.subheadline.weight(.semibold))
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(minHeight: 50)
        }
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}
