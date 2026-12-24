import Foundation

// Wording the web writes too (`src/lib/format.ts`, `src/lib/episode-code.ts`).

enum Format {
    /// "S2 · E7"
    static func episode(_ season: Int, _ number: Int) -> String {
        "S\(season) · E\(number)"
    }

    /// 49 is "49m", 95 is "1h 35m".
    static func runtime(_ minutes: Int) -> String {
        guard minutes >= 60 else { return "\(minutes)m" }
        let rest = minutes % 60
        return rest == 0 ? "\(minutes / 60)h" : "\(minutes / 60)h \(rest)m"
    }

    /// Time spent watching: "45m", then whole hours, "1,204h".
    static func watchTime(_ minutes: Int) -> String {
        minutes < 60 ? "\(max(0, minutes))m" : "\(count(minutes / 60))h"
    }

    /// "1,204"
    static func count(_ number: Int) -> String {
        number.formatted(.number.locale(Locale(identifier: "en_GB")))
    }

    /// An hour of the day, 0 to 23, the way the phone writes times: "18:00" or
    /// "6:00 PM".
    static func hour(_ hour: Int, locale: Locale = .autoupdatingCurrent) -> String {
        Date(timeIntervalSince1970: Double(hour) * 3600).formatted(
            Date.FormatStyle(locale: locale, timeZone: .gmt).hour().minute())
    }

    /// A moment as "Mar 2026", in UTC as on the web.
    static func month(_ moment: Date) -> String {
        moment.formatted(
            Date.FormatStyle(
                locale: Locale(identifier: "en_GB"), calendar: Calendar(identifier: .gregorian),
                timeZone: .gmt
            ).month(.abbreviated).year())
    }

    /// An average rating, always with one decimal: "8.0".
    static func average(_ rating: Double) -> String {
        String(format: "%.1f", (rating * 10).rounded() / 10)
    }

    /// For VoiceOver, which calls the star a "black star".
    static func spoken(_ text: String) -> String {
        text.replacing("★", with: "rated")
    }

    /// A moment as "1 Oct 2026", on the phone's own calendar day. Not for air
    /// dates, which go through `CalendarDay`.
    static func day(_ moment: Date, timeZone: TimeZone = .current) -> String {
        moment.formatted(
            Date.FormatStyle(
                locale: Locale(identifier: "en_GB"), calendar: Calendar(identifier: .gregorian),
                timeZone: timeZone
            ).day().month(.abbreviated).year())
    }

    /// "5 Jan 2026 – 9 Feb 2026", or one date for a single day.
    static func days(_ first: Date?, _ last: Date?, timeZone: TimeZone = .current) -> String? {
        var days = [first, last].compactMap { $0 }.map { day($0, timeZone: timeZone) }
        if days.first == days.last { days = Array(days.prefix(1)) }
        return days.isEmpty ? nil : days.joined(separator: " – ")
    }

    /// The first letters of a nickname's first and last words.
    static func initials(_ nickname: String?) -> String {
        let letters = (nickname ?? "")
            .split(whereSeparator: \.isWhitespace)
            .compactMap { word in word.first { $0.isLetter || $0.isNumber } }
        guard let first = letters.first else { return "?" }
        let last = letters.count > 1 ? String(letters[letters.count - 1]) : ""
        return (String(first) + last).uppercased()
    }
}

/// Air and release dates. The server stores midnight US Eastern, whose UTC date
/// is the date meant, so these are read in UTC wherever the phone is.
enum CalendarDay {
    private static let utc = calendar("UTC")
    private static let eastern = calendar("America/New_York")

    private static func calendar(_ zone: String) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone) ?? .gmt
        return calendar
    }

    private static func style(for date: Date, now: Date) -> Date.FormatStyle {
        let style = Date.FormatStyle(
            locale: Locale(identifier: "en_GB"), calendar: utc, timeZone: utc.timeZone
        ).day().month(.abbreviated)
        let thisYear = utc.component(.year, from: date) == utc.component(.year, from: now)
        return thisYear ? style : style.year()
    }

    /// "24 Dec", or "3 Jan 2027" outside this year.
    static func short(_ date: Date, now: Date = .now) -> String {
        date.formatted(style(for: date, now: now))
    }

    static func year(_ date: Date) -> String {
        String(utc.component(.year, from: date))
    }

    /// "2026-12-24" as "Thu 24 Dec".
    static func long(_ day: String, now: Date = .now) -> String {
        guard let date = try? Date("\(day)T12:00:00.000Z", strategy: .iso8601WithMilliseconds)
        else { return day }
        return date.formatted(style(for: date, now: now).weekday(.abbreviated))
            .replacing(",", with: "")
    }

    /// Whole days from today's Eastern date, never below 0.
    static func daysAway(_ date: Date, now: Date = .now) -> Int {
        let today = utc.date(from: eastern.dateComponents([.year, .month, .day], from: now)) ?? now
        let days = utc.dateComponents([.day], from: today, to: utc.startOfDay(for: date)).day
        return max(0, days ?? 0)
    }

    /// Whether "Tomorrow", said at `then`, is still right: the Eastern date hasn't
    /// turned. When it has, show dates instead.
    static func isSameEasternDay(_ then: Date, as now: Date = .now) -> Bool {
        eastern.isDate(then, inSameDayAs: now)
    }
}

extension [UpcomingSection] {
    var rowCount: Int { reduce(0) { $0 + $1.rows.count } }

    /// The first `limit` rows, still under their days.
    func firstRows(_ limit: Int) -> [UpcomingSection] {
        var left = limit
        return compactMap { section in
            guard left > 0 else { return nil }
            let rows = [UpcomingRow](section.rows.prefix(left))
            left -= rows.count
            return UpcomingSection(day: section.day, label: section.label, rows: rows)
        }
    }
}
