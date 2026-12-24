import SwiftUI

/// The initials in a circle.
struct Avatar: View {
    let nickname: String?
    let size: CGFloat
    let font: Font

    var body: some View {
        Text(Format.initials(nickname))
            .font(font)
            .symbolStaysInside()
            .foregroundStyle(Theme.onAccent)
            .frame(width: size, height: size)
            .background(Theme.accent, in: .circle)
    }
}

/// Who is signed in, what they have watched, and their settings.
struct ProfileView: View {
    let screens: Screens
    let lock: AppLock
    let hasNotifications: Bool
    let signOut: @MainActor () -> Void
    let open: @MainActor (TitleLink) -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    var body: some View {
        let store = screens.me

        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Part(store: store) { me in
                    VStack(alignment: .leading, spacing: 18) {
                        name(me)
                        StatsRow(stats: me.stats)
                        choices
                    }
                }
                onThisPhone
                Button(action: signOut) {
                    Text("Sign out")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.danger)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.surface, in: .rect(cornerRadius: 16))
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                // TMDB and JustWatch both ask to be named.
                Text(
                    """
                    This product uses the TMDB API but is not endorsed or certified by TMDB. \
                    Streaming data from JustWatch.
                    """
                )
                .font(.caption)
                .foregroundStyle(Theme.faint)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
        .refreshable { [store] in await store.load() }
        .safeAreaInset(edge: .bottom) {
            if store.screen != nil, let failure = store.failure { StaleNotice(failure: failure) }
        }
        .background(Theme.background)
        .navigationTitle("Profile")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.loadIfOld()
            // For the country's name, and so its pages open filled.
            await screens.settingsOptions.loadIfOld()
        }
    }

    private func name(_ me: MeResponse) -> some View {
        StackedWhenLarge(spacing: 14) {
            Avatar(nickname: me.nickname, size: 64, font: .title2.bold())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(me.nickname)
                    .font(.screenTitle)
                    .accessibilityAddTraits(.isHeader)
                Text("Since \(Format.month(me.stats.memberSince))")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
            }
        }
    }

    private var choices: some View {
        SettingsGroup {
            SettingsRow(label: "Country", value: countryName) { open(.country) }
            SettingsLine()
            SettingsRow(
                label: "Streaming services",
                value: screens.serviceIds.isEmpty ? "None" : "\(screens.serviceIds.count) selected"
            ) { open(.services) }
            if hasNotifications {
                SettingsLine()
                SettingsRow(label: "Notifications") { open(.notifications) }
            }
        }
    }

    private var countryName: String {
        screens.country.map {
            SettingsOptionsResponse.name(ofCountry: $0, in: screens.settingsOptions.screen)
        } ?? "Not set"
    }

    private var onThisPhone: some View {
        SettingsGroup {
            Toggle(
                isOn: Binding(
                    get: { lock.isOn },
                    set: { on in
                        if on { Task { await lock.turnOn() } } else { lock.turnOff() }
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Open with Face ID").font(.subheadline)
                    if let problem = lock.problem {
                        Text(problem).font(.caption).foregroundStyle(Theme.danger)
                    }
                }
                .padding(.vertical, 8)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            SettingsLine()
            SettingsRow(
                label: "Account on the web",
                hint: "Password, hidden suggestions, sign out everywhere, clear my data",
                symbol: "arrow.up.right"
            ) { openURL(screens.site.appending(path: "settings")) }
            .accessibilityAddTraits(.isLink)
        }
    }
}

/// Four numbers side by side, or one under the other when the text is very large.
private struct StatsRow: View {
    let stats: MeResponse.Stats
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 14)) : AnyLayout(HStackLayout(spacing: 0))

        layout {
            stat("Watched", Format.watchTime(stats.minutesWatched))
            stat("Episodes", Format.count(stats.episodesWatched))
            stat("Movies", Format.count(stats.moviesWatched))
            stat("Finished", Format.count(stats.showsFinished))
        }
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
    }

    private func stat(_ label: String, _ value: String) -> some View {
        VStack(spacing: 3) {
            Text(value)
                .font(.statNumber)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            Text(label)
                .font(.caption)
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
        }
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(value)
    }
}

/// Rows on one card.
struct SettingsGroup<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .background(Theme.surface, in: .rect(cornerRadius: 16))
    }
}

struct SettingsLine: View {
    var body: some View {
        Rectangle().fill(Theme.border).frame(height: 1)
    }
}

struct SettingsRow: View {
    let label: String
    var hint: String?
    var value: String?
    var symbol = "chevron.right"
    let action: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        RowButton(action: action) {
            HStack(spacing: 10) {
                StackedWhenLarge(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(label).font(.subheadline)
                        if let hint {
                            Text(hint).font(.caption).foregroundStyle(Theme.muted)
                        }
                    }
                    Spacer(minLength: 0)
                    if let value {
                        Text(value)
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .multilineTextAlignment(
                                typeSize.isAccessibilitySize ? .leading : .trailing)
                    }
                }
                Image(systemName: symbol)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.muted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: 50)
        }
    }
}
