import Foundation

extension SettingsOptionsResponse {
    /// The countries a search leaves, by name.
    func countries(matching text: String) -> [Country] {
        (countries ?? []).filter { text.isEmpty || $0.name.localizedStandardContains(text) }
    }

    /// The services a search leaves: those in `mine` first, by name, then the
    /// others with the best known first.
    func services(matching text: String, mine: Set<Int>) -> (
        mine: [StreamingService], others: [StreamingService]
    ) {
        let found = (services ?? []).filter {
            text.isEmpty || $0.name.localizedStandardContains(text)
        }
        return (
            found.filter { mine.contains($0.id) }.sorted { $0.name < $1.name },
            found.filter { !mine.contains($0.id) }
        )
    }

    /// A country's name; the phone's own when the server's isn't here.
    static func name(ofCountry code: String, in options: SettingsOptionsResponse?) -> String {
        options?.countries?.first { $0.code == code }?.name
            ?? Locale(identifier: "en_GB").localizedString(forRegionCode: code) ?? code
    }
}
