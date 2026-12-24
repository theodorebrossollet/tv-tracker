# TV Tracker for iPhone

What it is: `docs/scope-ios.md`. How it is put together:
`docs/technical-design-ios.md`, section 4.

## Put it on your iPhone

Needs a Mac with Xcode 26 or later, an Apple account added in Xcode's settings
(free is enough), and an iPhone on iOS 26 or later.

1. Run `ios/setup.sh`. It finds your Apple team, asks for your site's address,
   whether that team is in the paid Apple Developer Program, and writes them to
   `Config/Local.xcconfig`, which git ignores.
2. Open `ios/TVTracker.xcodeproj`.
3. Plug in the iPhone, choose it at the top of the window, and press Run.

On a free account the app stops opening after 7 days. Press Run again.

**Notifications need the paid program**, so they are off without it: the profile
doesn't mention them, and the app doesn't ask iOS for them. After joining, run
`ios/setup.sh` again and answer yes. The app gets a new id, which makes it another
app to the phone: delete the old one and sign in again. The script also prints the
two values the server needs, `APNS_TEAM_ID` and `APNS_TOPIC`.

**Don't pick a team under Signing & Capabilities.** Xcode would write its id into
the project file, and this repository is public.

## Tests

Choose an iPhone simulator, not the phone, and press Command-U. They read
`tests/api-fixtures/` from this repository, the same examples the server's own
tests are held to.

## Layout

- `TVTracker/Core`: the API's responses, requests, the session, the saved copy of
  each screen. No SwiftUI.
- `TVTracker/Views`: the screens. `Theme.swift` repeats the colours in
  `src/app/globals.css`, and `tests/ios-theme.test.ts` checks they agree.
- `Config`: build settings and `Info.plist`.

The two Inter Tight files are the Bold and ExtraBold weights cut from Google
Fonts' variable font, under the licence beside them.
