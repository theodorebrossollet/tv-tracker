import SwiftUI

/// What to be notified about, and when.
struct NotificationsView: View {
    let screens: Screens
    let push: Push
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    var body: some View {
        let store = screens.notifications

        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(
                    """
                    One check a day, at the time you pick. A show sends one alert, however many \
                    episodes it adds.
                    """
                )
                .font(.footnote)
                .foregroundStyle(Theme.muted)
                Part(store: store) { saved in
                    choices(screens.notificationSettings ?? saved)
                }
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
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.loadIfOld()
        }
        // Also for an account that turned them on elsewhere.
        .task(id: screens.notificationSettings?.enabled) {
            if screens.notificationSettings?.enabled == true { await push.allow() }
        }
    }

    @ViewBuilder
    private func choices(_ settings: NotificationSettingsResponse) -> some View {
        SettingsGroup {
            switchRow("Allow notifications", "Episodes and movies you follow", \.enabled, settings)
            if settings.enabled {
                SettingsLine()
                hourRow(settings.hour)
            }
        }
        if settings.enabled {
            if push.permission == .denied { blocked }
            SettingsGroup {
                switchRow("New episodes", "The day an episode airs", \.episodes, settings)
                SettingsLine()
                switchRow(
                    "Movie releases",
                    screens.me.screen != nil && screens.country == nil
                        ? "Needs a country, which you can set in your profile"
                        : "The day one is out on digital in your country",
                    \.movies, settings)
                SettingsLine()
                switchRow(
                    "Season premieres only", "Skip weekly episodes, tell me when a season starts",
                    \.premieresOnly, settings)
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("Which shows")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.muted)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.leading, 4)
                SettingsGroup {
                    scopeRow("Shows I'm watching", watchlist: false, settings)
                    SettingsLine()
                    scopeRow("Watching and watchlist", watchlist: true, settings)
                }
            }
            test
        }
    }

    private func switchRow(
        _ label: String, _ hint: String,
        _ field: WritableKeyPath<NotificationSettingsResponse, Bool> & Sendable,
        _ settings: NotificationSettingsResponse
    ) -> some View {
        Toggle(
            isOn: Binding(
                get: { settings[keyPath: field] },
                set: { on in Task { await screens.setNotifications { $0[keyPath: field] = on } } }
            )
        ) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(.subheadline.weight(.medium))
                Text(hint).font(.caption).foregroundStyle(Theme.muted)
            }
            .padding(.vertical, 8)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 60)
    }

    private func hourRow(_ hour: Int) -> some View {
        Menu {
            Picker(
                "Alert time",
                selection: Binding(
                    get: { hour },
                    set: { hour in Task { await screens.setNotifications { $0.hour = hour } } }
                )
            ) {
                ForEach(0..<24, id: \.self) { Text(Format.hour($0)).tag($0) }
            }
        } label: {
            StackedWhenLarge(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Alert time").font(.subheadline.weight(.medium))
                    Text("In your phone's time zone").font(.caption).foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 0)
                Text(Format.hour(hour))
                    .font(.subheadline.weight(.medium))
                    .monospacedDigit()
                    .padding(.horizontal, 12)
                    .frame(minHeight: 34)
                    .background(Theme.surfaceRaised, in: .capsule)
            }
            .multilineTextAlignment(.leading)
            .foregroundStyle(Theme.foreground)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: 60)
            .contentShape(.rect)
        }
    }

    private func scopeRow(
        _ label: String, watchlist: Bool, _ settings: NotificationSettingsResponse
    ) -> some View {
        let isChosen = settings.watchlist == watchlist

        return RowButton {
            Task { await screens.setNotifications { $0.watchlist = watchlist } }
        } label: {
            HStack(spacing: 12) {
                Text(label)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(isChosen ? Theme.foreground : Theme.muted)
                Spacer(minLength: 0)
                if isChosen {
                    Image(systemName: "checkmark")
                        .font(.subheadline.weight(.semibold))
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
        }
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }

    /// iOS asks once ever; after a no, only its own Settings can change it.
    private var blocked: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Notifications are off for TV Tracker in the iPhone's Settings, so none will arrive.")
                .font(.footnote)
            Button {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                    openURL(url)
                }
            } label: {
                Text("Open Settings")
                    .font(.footnote.weight(.semibold))
                    .frame(minHeight: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: .rect(cornerRadius: 16))
    }

    private var test: some View {
        VStack(spacing: 8) {
            Button {
                Task { await screens.testNotifications() }
            } label: {
                Text(screens.isTesting ? "Sending…" : "Send a test notification")
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Theme.surface, in: .capsule)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .disabled(screens.isTesting)
            if let answer = screens.testAnswer {
                Text(answer)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
            }
        }
    }
}
