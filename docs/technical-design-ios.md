# TV Tracker — Technical design: iOS app (v3)

Based on `docs/scope-ios.md`; read that first. This covers what the iOS app
needs from the server, how the app is put together, and how push works. It is
a plan, not a description of code: section 6 says how much is built. Reviewed against the code on 22 December 2026.

## 1. Architecture

```
SwiftUI app (iPhone)                        Browser / installed PWA
  │  Authorization: Bearer <token>             │  tvt_session cookie
  ▼                                            ▼
Next.js on Vercel ─────────────────────────────────────────────
  ├── /api/v1/*  route handlers (NEW) ─┐
  ├── pages + server actions ──────────┤── src/lib/services/* (NEW, shared)
  │                                    └── src/lib/queries.ts (unchanged rules)
  ├── /api/cron/refresh-episodes (existing)
  └── /api/cron/notify (NEW) ── APNs (HTTP/2, token auth)
                │
            Turso (same database, three additive migrations)
```

The iOS app never talks to TMDB or Turso directly. It is a client of the same
deployment the web uses, so every rule in `AGENTS.md` (finished vs caught up,
Eastern air dates, ratings derived, rewatch archives, per-user scoping) is
enforced in one place.

## 2. The API

### One implementation of each write

Today each write lives in a server action: gate, validation, Prisma calls,
`revalidatePath`, all in one function. A route handler that copied that body
would be the "two derivations of one rule" problem `AGENTS.md` warns about,
applied to every write.

So the first server step is a refactor: move each action's body below the gate
into `src/lib/services/<area>.ts` as a function that takes `userId` plus the
raw arguments, validates them, and returns a result. What the web app does for
valid input doesn't change. Then:

- the server action keeps its gate (above the `try`), calls the service, and
  revalidates
- the `/api/v1` handler does its own gate, calls the same service, and returns
  JSON

The services import `server-only`. They never call `revalidatePath` (a
request from the API has no page cache to invalidate on the phone; the web's
cache is revalidated by the handler calling `revalidateShowViews()` after a
write, so the PWA isn't stale after a write from the phone; it is in
`lib/revalidate.ts` for this).

Two things have to change in the move, because the API depends on both:

- **Results carry a code.** `ActionResult` is `{ ok, error? }`, where `error` is
  a sentence. A handler can't turn a sentence into a status, and `toResult`
  flattens "the database is behind the code" into one, so the promised
  `503 updating` would be unreachable. Service results gain a `code`
  (`invalid`, `not_found`, `not_allowed`, `limited`, `upstream`, `updating`,
  `unexpected`), set by `toServiceFailure` and by each refusal. The web goes on
  showing `error`: a server action drops the code (`toActionResult`), so what
  reaches the browser is unchanged and the action tests, which compare whole
  results, stay as they are. `toResult` keeps returning no code, for the two
  actions with no service (`logout`, `setViewMode`), which only change a cookie.
- **Every argument is checked at runtime.** Most actions did this already. These
  relied on their TypeScript types, which a JSON body doesn't respect:

  | Action | Check added |
  |---|---|
  | `markEpisodeWatched`, `unmarkEpisodeWatched` | the episode id is a string of sane length (`rateEpisode` has the check to share) |
  | `setSeasonWatched` | the season is a whole number, `watched` is a boolean |
  | `updateNotificationPrefs` | `enabled` is a boolean |
  | `updateCountry`, `searchSuggestions`, `loginWithPassword`, `loginWithCode`, `changePassword`, `completeOnboarding` | the text is a string before `.trim()` is called on it, or its length is read |
  | those relying on `isTmdbShowId` / `isTmdbMovieId` alone | the id is a string: the regex accepts a number |

  The first row matters most. `unmarkEpisodeWatched` passes the id straight
  into a `deleteMany` filter, where an object would be read as a filter rather
  than an id. It stays inside the caller's own rows, but it is not what was
  asked for. Each check gets a test that fails without it.

The 38 exported actions across the six action modules map onto it (the
seventh, `view-actions.ts`, is a web-only cookie). This can land one module at
a time, each a reviewable pull request, before any iOS code exists.

### Authentication: bearer sessions in the existing table

- `POST /api/v1/auth/login` takes `{ nickname, password }` and runs the same
  checks as `loginWithPassword`, including `lib/login-throttle.ts` (counter
  incremented in the database, as the rule requires). On success it creates a
  `Session` row exactly like the web does (SHA-256 of a random token as the
  id, 90-day sliding expiry) and returns the raw token once. `issueSession`
  creates the row and returns the token; the web's half, `setSessionCookie`,
  puts it in the cookie.
- Every other `/api/v1` route reads `Authorization: Bearer <token>`, hashes
  it, and looks it up: `requireApiSession(request)` in `lib/auth.ts`, the
  header twin of `requireOnboardedSession()`. A session for an account that
  hasn't finished onboarding is refused (the app sends that person to the
  web's `/welcome`).
- The API never reads the cookie, and the web never reads the header. Bearer
  tokens are not sent automatically by a browser, so the API needs no CSRF
  defence; that only stays true if the cookie is never accepted there.
- Revocation is free. Code recovery and Sign out everywhere delete every
  `Session` row for the account; `changePassword` deletes all but the one
  making the change. Those screens stay on the web, so each of them signs the
  phone out, which is what the settings copy promises.
- Additive migration: `Session.client` (`"web"` | `"ios"`, nullable), so a
  future "signed-in devices" list can say which is which, and so the cron can
  drop device tokens whose session is gone.

Gates on `route.ts` files are what `tests/route-gates.test.ts` checks;
`requireApiSession` joins its list of gate names, and the login route joins its
allow-list, since it runs before there is a session. Every new query also gets a
case in `tests/isolation.test.ts`.

### Shape: screen-shaped reads, resource-shaped writes

Reads return what one screen needs in one request, built from the query
functions the pages already use, so derived fields (`aired`, finished,
caught up, averages, `runNumber`) are computed on the server and never in
Swift:

| Endpoint | Built from |
|---|---|
| `GET /api/v1/watching` | `getShowBuckets`, `splitHero`, upcoming episodes, `lib/upcoming-movies.ts` |
| `GET /api/v1/library?type=` | `getShowBuckets`, `getMovieBuckets` (Watchlist and Archive together: one query answers both; `type` is required) |
| `GET /api/v1/shows/:id?season=` | `getShowDetail` (which calls `ensureShowCached`), `showUpNext`, `getListsForTitle` |
| `GET /api/v1/shows/:id/watch?country=` | `getWatchProviders`, `getWatchRegions`, `whereToWatch` |
| `GET /api/v1/shows/:id/about` | `getShowTrailer`, `getSeasonTrailers` |
| `GET /api/v1/movies/:id` | `getMovieDetail`, `getListsForTitle` |
| `GET /api/v1/movies/:id/extras?country=` | `getMovieExtras`, `getMovieWatchProviders`, `getWatchRegions`, `whereToWatch` |
| `GET /api/v1/search?q=&kind=&list=` | `searchSuggestions` |
| `GET /api/v1/discover?kind=&short=&shuffle=` | `lib/discover.ts` (same seeded pick) |
| `GET /api/v1/discover/:kind/:id` | `loadCardDetails` |
| `GET /api/v1/lists`, `GET /api/v1/lists/:id` | `getLists`, `getListDetail` |
| `GET /api/v1/me` | user, `getProfileStats`, settings |
| `GET /api/v1/settings/options` | `getWatchRegions`, `getWatchProviderList` (the country and service pickers) |

The TMDB-backed extras have their own endpoints for the reason the show page
fetches them per tab: they are slow, soft (a failure drops the section, never
the page), and most visits never look at them. Pull-to-refresh on a show is a
write, `POST /api/v1/shows/:id/refresh`, over `refreshShow` and its cooldown.

A show arrives with every season's counts but one season's episodes, as on the
web: a daily soap has over 10,000 episodes, more than a response may hold. The
app asks again with `?season=` when another is picked. An unknown season or
country gets the usual one, and the response names which it is: TMDB drops both,
and a saved screen may still ask for it. When TMDB is down, `watch` and `about`
are errors (`502`), so the app can say so and offer to try again. Ask for them
after the show itself, not beside it: all three fetch a show nobody has opened yet.
A movie's `extras` hold two such parts, the details and where to watch, and
either can be missing (`null`) without the other; only losing both is an error.
The countries and services in `settings/options` work the same way.

`kind` is `movie` or `show` everywhere, search included (the web's search says
`tv`), and always travels with the id: TMDB numbers the two separately, so a
movie and a show can share one. An unknown `kind` is a `400`. A Discover deck
is the web's for the same filters all day; the app remembers which cards were
passed over, as the browser does.

Writes are small verbs on resources: `PUT`/`DELETE` on
`/api/v1/episodes/:id/watched`, `/api/v1/shows/:id/seasons/:n/watched`,
`/api/v1/shows/:id/status` and `/api/v1/episodes/:id/rating`, `POST
/api/v1/shows/:id/start-over`, and so on, each returning the fresh state of what it changed so the app can reconcile its
optimistic update. For an episode that includes its show's summary (counts,
status, next episode to watch), because marking one from Watching has to put the
next one in its place. The writes made only from the show page (all of the above
but the first, and `refresh`) answer with that whole page, for the `?season=` on
screen: one change moves counts, averages, what is next and which statuses are
on offer. A movie's writes (`PUT`/`DELETE` on `/api/v1/movies/:id/status` and
`/rating`, `POST /api/v1/movies/:id/watch-again`) answer with the movie page.
A list's (`POST /api/v1/lists`, `PUT /api/v1/lists/:id`, `POST
/api/v1/lists/:id/items`, `DELETE /api/v1/lists/:id/items/:itemId` and
`PUT`/`DELETE` on `.../items/:itemId/ticked`) answer with that whole list, and
`DELETE /api/v1/lists/:id` with the lists that are left. Discover adds one write,
`PUT /api/v1/discover/:kind/:id/dismissed`, which answers with the title alone:
dealing a deck is slow, so the app takes the card off its own copy and asks for
another deck only when few are left. The other two choices are ordinary status
writes. Settings are two writes, `PUT /api/v1/settings/country` and
`PUT /api/v1/settings/services` (the whole list each time), and both answer with
every setting.

Rules carried over:

- **Images**: full URLs built by `lib/images.ts`, so the app never hard-codes
  TMDB's image host or sizes.
- **Dates**: ISO 8601 strings exactly as stored. Air dates keep the Eastern
  midnight anchor, so Swift formats the *UTC calendar date* (the same trick
  `formatAirDate` relies on) and never converts to local time.
- **Caching**: every response is one account's data, so every handler sends
  `Cache-Control: private, no-store`, from one shared helper rather than by
  remembering. The app's `URLSession` runs without a `URLCache`; its own disk
  copy (section 4) is the only one, and signing out deletes it.
- **Validation**: every argument is validated in the service, not the handler,
  so both entry points get it. A read has no service, so its handler checks its
  own query. Watching and Library take no paging params: they send whole lists,
  small rows the app reveals as it likes. If a later read does page, bound it
  with `limitFrom` (today in `components/show-more-link.tsx`; move it to `lib/`).
- **Words that depend on today's Eastern date** ("Tomorrow", "In 4 days") come
  from the server beside the date they describe. A screen shown from the disk
  copy (section 4) may be a day old, so there the app shows the date instead.
- **Errors**: `{ error: { code, message } }` with an HTTP status. A
  service result's `code` picks the status; `signed_out` (401) and `onboarding`
  (403) are the gate's own. `401` is only ever "this session is over", so a
  wrong password is a `403`. A read that throws goes through the same
  `toServiceFailure`, so a late migration maps to `503` + `code: "updating"`, and the app
  shows "The app is being updated" rather than a generic failure.
- **Versioning**: `/api/v1`. Installed builds linger up to 90 days, so a
  breaking change gets `/v2` beside `/v1`, not an edit to `/v1`.
- **Logging**: `api.<area>.<verb>` events, one JSON line, never a TMDB URL,
  never a token.

The contract is typed once in TypeScript (`src/lib/api/types.ts`), with
fixture JSON files under `tests/api-fixtures/` that a vitest test checks the
handlers against. The Swift tests decode the same fixtures, so a field renamed
on one side fails a test on the other.

## 3. Push notifications

Needs the paid Apple Developer Program, so it is the last feature built. The
server half exists: `lib/services/notify.ts` (the daily run), `lib/push.ts` (the
wording), `lib/apns.ts` (sending), `lib/services/notifications.ts` (preferences,
phones, the test). It does nothing until there is an Apple key and a schedule.
The app's half exists too: `Core/Push.swift` (permission, registering, acting on a
notification), `Views/PushPhone.swift` (iOS's side of it) and
`Views/NotificationsView.swift`. `PUSH` in `ios/Config` turns it on, and is `NO`
unless `ios/setup.sh` is told the team is in the paid program: without it there is
no entitlement, no row in the profile, and iOS is never asked.

| Endpoint | |
|---|---|
| `GET`, `PUT /api/v1/settings/notifications` | `{ enabled, episodes, movies, premieresOnly, watchlist, hour, timeZone }`; `PUT` takes only the fields that change |
| `PUT /api/v1/devices` | `{ token, environment, timeZone }`, all three; answers with the settings |
| `DELETE /api/v1/devices` | forgets the caller's phone; no body |
| `POST /api/v1/devices/test` | `{ sent }`; `limited` within a minute, `not_allowed` with no phone or no Apple key, `upstream` when Apple refuses |
| `GET /api/cron/notify` | the hourly run |

### Data (two additive migrations, applied before merging)

First migration, two new tables:

- `DeviceToken`: `id`, `userId`, `token` (APNs hex, unique), `environment`
  (`sandbox` | `production`), `sessionId` (cascades), `createdAt`,
  `lastSeenAt`. Registered with `PUT /api/v1/devices`, removed on sign-out and
  when APNs answers `410 Unregistered`. A token already held by another account
  moves to the one registering it. A session has one token: registering a new one
  replaces it and keeps `createdAt`, since it is the same phone. The app registers
  at every launch, because Apple can change the token.
- `NotificationLog`: `userId`, `kind`, `refKey` (e.g. `show:1396:2026-11-20`),
  `status` (`pending` | `sent` | `failed`), `claimedAt`, `sentAt` (nullable),
  unique on (`userId`, `kind`, `refKey`). `kind` is `show`, `movie`, or `test`: one
  row per account that holds the time of the last test.

Second migration, columns on `Settings` next to `notifyEnabled` (the master
switch): `notifyEpisodes`, `notifyMovies`, `notifyPremieresOnly` and
`notifyWatchlist` ("Which shows": off is watching only, on adds the watchlist),
plus `notifyHour` (0 to 23, default 18), `notifyTimeZone` (nullable; no alerts
until the app has sent it) and `notifiedOn` (nullable, see Scheduling).
Additive `ADD COLUMN`s with defaults. Prisma generated a rebuild of the whole
table for this one, so its SQL is written by hand (back up first either way).

"Clear all my data" deletes the log and, with the settings, every choice made
here, the time zone included. The phone stays registered, as its session does, and
nothing is sent until notifications are turned on again and the app has registered
once more.

### What counts as new

Owned by `lib/queries.ts`, like every other "aired" rule. Episodes whose stored
`airDate` falls on today's US Eastern date **or one of the two before it**, for
shows the user is `watching` (plus `watchlist` if chosen; never paused or
stopped), not already watched and not already logged as `sent`, grouped into
one notification per show. The look-back is what makes a skipped or failed run
recoverable; looking only at today would lose that day for good. Dates before
the device was registered are left out, so turning notifications on doesn't
announce the last three days. (That is the phone's date, not the switch's: turning
the switch off and on again later does announce them.)

Movies use `getUpcomingMovieCandidates` and `getMovieReleaseDates` (digital, in
the user's Settings country, same look-back). Not `nextReleases`: it drops
dates that have arrived, which are the ones wanted here. No country set means no
movie notifications, and the settings screen says so.

Like the Library query, the episode join carries `AND w."userId" = ${userId}`,
and dates are bound as `Date`, never as epoch milliseconds.

### Scheduling

Each account picks the hour its alerts arrive, 18:00 to start with, in the
phone's time zone. An hourly job, a few minutes past each hour, calls
`GET /api/cron/notify`, which handles the accounts whose hour has come.

- **Vercel Schedules, not Cron Jobs.** On the free Hobby plan a cron job may run
  only once a day, but Schedules, their replacement, may run every 15 minutes,
  starting within a 15-minute window. So an hourly run costs nothing extra, and
  the picker offers whole hours only. The daily refresh stays a cron job.
- **It is not declared yet.** Checked on 24 December 2026, against search results
  quoting Vercel's docs and the types in its `@vercel/config` package: Schedules
  is a public beta on every plan, and a schedule with a `path` sends
  `Authorization: Bearer $CRON_SECRET` as a cron job does. But the README of
  Vercel's own `@vercel/schedules` package says deploying one **fails** unless
  Schedules is enabled for the team, and only the owner can see whether it is.
  `vercel.json` is read by every deployment, so this goes in alone, on a branch,
  and is merged only once its preview has deployed:

  ```json
  "schedules": {
    "notify": {
      "schedule": "7 * * * *",
      "path": "/api/cron/notify",
      "requestMethod": "GET"
    }
  }
  ```

  Beside `crons`, which stays. `requestMethod` matters: without it Vercel sends
  `POST`, which the route doesn't answer. Nothing is lost by waiting, because no
  phone can register before the app's half exists. If it can't be enabled, fall
  back to one fixed evening run with `crons`, leave the picker out, and have the
  run ignore `notifyHour`: one call a day before someone's hour would never send
  them anything.
- **"Is it past their hour, and not done today?"**, never "is it their hour?", so
  a late or skipped run still sends. "Today" is the date in the account's time
  zone. The run claims the account by writing that date to `notifiedOn` with a
  conditional update, then works through what is new.
- **Once a day means once, even if more turns up.** Without `notifiedOn`, a phone
  in Los Angeles set to 18:00 would get a second alert at 21:00, when the Eastern
  date changes and tomorrow's episodes count as aired. They wait for the next
  day's alert.
- **The time zone** is an IANA name (`Europe/Paris`, never an offset, so clock
  changes are handled; Node's `Intl` accepts offsets, so the service refuses them
  itself). The app sends it when it registers the device and again
  whenever it changes. The service rejects a name `Intl.DateTimeFormat` doesn't
  accept, and an hour that isn't a whole number from 0 to 23.
- **Changing the hour** takes effect the same day if that day's alert hasn't gone
  out yet, otherwise the next day.

A morning hour means the alert can come before the episode airs that evening,
since TMDB gives only a date. "New today" is still true, which is another reason
for that wording. When the Eastern date isn't the account's own (an early hour in
Europe, or a look-back after a failed run), the copy names the date instead.

Not used: an hourly GitHub Actions schedule. GitHub disables schedules in a public
repository after 60 days without activity. A finished app is exactly that
repository, and the symptom would be silence.

`GET /api/cron/notify` checks `CRON_SECRET` exactly as the refresh route does
(the schedule is declared with `GET`), and joins the route-gates allow-list.

### Claiming and retrying

There is one row per show and air date (or movie and date), and a notification
covering two dates claims both. Inserting the `pending` row is the claim: a second run in parallel hits the
unique constraint and skips it. The row becomes `sent` once APNs accepts the
notification for at least one device, or `failed` otherwise. The next day's run
takes over `failed` rows, and `pending` ones over an hour old, with a
conditional update. A run stops starting things after 40 seconds: accounts it
hasn't begun are still due an hour later.

Without all four `APNS_*` variables, or with a key that can't be read, the route
stops before claiming anything, so nobody's day or announcement is used up.

Marking the row as done before sending, as this doc first had it, loses the
notification whenever APNs fails. This way round the worst case is a crash
between sending and recording, which repeats one notification. That is the
better mistake.

### Sending

- APNs token-based auth: a `.p8` key, its key id and the team id sign a short
  ES256 JWT, which is reused for up to an hour. HTTP/2 via `node:http2`, with no
  new dependency. Secrets live in Vercel env vars (`APNS_KEY`, `APNS_KEY_ID`,
  `APNS_TEAM_ID`, `APNS_TOPIC` = bundle id) and are never in the repository
  or a log line.
- `POST /api/v1/devices/test` sends one notification to the caller's own
  devices, limited to one a minute. It is the quickest way to tell a delivery
  problem from "nothing came out today".
- **TestFlight builds use the production APNs host; Xcode debug builds use
  sandbox.** The app reports which it is, and each token is sent to its own
  host. Getting this wrong fails silently: APNs accepts nothing and the phone
  stays quiet.
- Apple keeps trying for a day, so a phone that was off overnight still gets it.
- Payload: `thread-id` per show (iOS groups a show's notifications), and the
  title's `kind` and `id`. `PushPayload` in `lib/api/types.ts`, with the
  `push-*.json` fixtures for the Swift tests to decode. The body reads "New today:
  S01E02 · Part 2" or, for a movie, "New today: digital release". The copy says "new today", since TMDB gives no time of day.
  No spoilers: the episode title is shown, not the synopsis.
- The server picks the category. `EPISODE` carries the episode id and the
  actions `MARK_WATCHED` (background) and `OPEN` (foreground), and is used only
  when the notification covers one episode and it is the show's only unwatched
  aired one. Anything else is `TITLE`, with `OPEN` alone: with two new episodes,
  or older ones still to watch, "Mark watched" would have to guess.
- "Mark watched" from the lock screen runs in the app's background handler,
  which calls `PUT /api/v1/episodes/:id/watched` with the Keychain token. So
  the token is stored as `AfterFirstUnlockThisDeviceOnly`, or the handler can't
  read it while the phone is locked. If it fails, a notification of the app's own
  says so, since nothing else is on screen to.
- Signing out also stops the phone itself receiving any, for when the server
  couldn't be told.

## 4. The iOS app

- **Targets**: iOS 26+ (Liquid Glass, current SwiftUI). iPhone only, portrait
  first. Dark appearance forced. The owner's iPhone (iOS 27) and Xcode
  ran a blank test app together on 22 December 2026.
- **Structure**: one Xcode project under `ios/` in this repository, so a pull
  request can change an endpoint and its client together. CI keeps running
  web checks only. iOS builds, installs and later TestFlight uploads happen
  from Xcode on the owner's Mac (Xcode Cloud later, if uploading by hand gets
  old). The repository is public: the team id lives in a git-ignored
  `.xcconfig`, and no keys are committed.
- **Layers**: `APIClient` (async/await `URLSession`, `Codable`, bearer header,
  maps `401` to signed-out and `503 updating` to the update message),
  `@Observable` stores per screen, SwiftUI views. No third-party packages to
  start with.
- **State the server can change**: the same lesson as the web's
  `useOptimistic` rule. Views render the store's copy of server state. An
  optimistic change is applied, then replaced by what the write returns, and
  rolled back with a visible error if it fails. Never a separate local flag
  that a refresh can't correct. `Core/Screens.swift` does this for every
  screen: `marking` holds a change only while its request runs, and an answer
  asked for before the change is dropped and asked for again.
- **Caching**: the last good response per screen is kept on disk and shown on
  launch while a fresh one loads. Reads only, never queued writes. Search and
  the Discover deck keep none: a saved deck would deal cards already passed over.
- **Design**: Marquee tokens in `Views/Theme.swift`, by hand from
  `src/app/globals.css` (a dozen colours; a web test checks the two agree), Inter Tight bundled (OFL) for titles,
  SF Pro for body text, SF Symbols for icons. The tab bar is the system one, with
  Search in the search role. iOS 27 moved that tab in with the others, so
  `.tabViewSearchActivation(.searchTabSelection)` asks for its own circle back. Each tab has its own `NavigationStack`, so a pushed
  screen keeps the bar: never hide it with `.toolbar(.hidden, for: .tabBar)`. The app icon is rendered from
  `scripts/icons/icon-app.svg` (outlined paths, still no `<text>`).
- **Face ID** (`Core/AppLock.swift`) locks the app each time it leaves the screen,
  with the phone's passcode when Face ID doesn't work. While locked, `SignedInView`
  takes the screens away rather than covering them, because a cover on the root
  view would sit under an open sheet. What was loaded and which pages were open
  are kept above it.
- **Accessibility**: Dynamic Type through `Font.custom(_:size:relativeTo:)`,
  VoiceOver labels on every icon button, touch areas of at least 44pt even where
  the drawing is smaller, and the check button stays the accessible alternative
  to swipe-to-mark, as on the web. At the accessibility text sizes, rows stack, line
  limits lift and posters go two to a row (`Views/LargeText.swift`); the Discover
  card and the notices at the bottom stop growing. Artwork behind text is darkened
  further there and with Increase Contrast. `muted` is under 4.5:1 only on a
  selected row inside a sheet, which uses the foreground.
- **Haptics**: `Core/Feeling.swift` decides, once per act and with the tap, as the
  change is drawn: an episode or a season marked, a tick on a "together" list, a
  rating, a Discover choice, and a refusal. Dragging a Discover card is also felt
  where letting go starts to decide. Loading, scrolling and moving about never
  are. The tab view plays them, in one place for every screen and sheet; sign-in,
  outside it, plays its own refusal.
- **When a load fails**: with nothing to show, the screen or the part says why in its
  place, with "Try again". With something to show, it stays, under a notice at the
  bottom, for the Watch and About tabs and Discover's cards too.
- **Swipe to mark** is a leading swipe action, on Watching and on the show page.
  There it shares a direction with iOS 26's back gesture; the owner tried both on
  the phone in December 2026 and they don't get in each other's way. As on the web, a swipe on
  Watching offers an Undo for a few seconds and a tap on the button doesn't.

## 5. Apple-side setup (the owner)

**With the free account, before phase 3:**

1. Add the Apple account in Xcode and let it sign with the Personal Team.
2. Use a development bundle id (ending in `.dev`), so the final one is still
   free to register under the paid team.
3. Leave the Push Notifications capability **off**. A Personal Team can't sign an
   app that asks for it.
4. Expect to reinstall from Xcode every 7 days: free installs stop opening after
   that. If it becomes a nuisance, that is a reason to do the next part early.

**With the paid membership ($99 a year), before phase 5:**

1. Enrol in the Apple Developer Program, as an individual.
2. Register the final App ID with the Push Notifications capability.
3. Create an APNs auth key (`.p8`). It is downloadable once: store it in a
   password manager, and put it in Vercel env vars when phase 5's server work
   lands.
4. Create the app record in App Store Connect (needed for TestFlight) and add
   yourself as an internal tester.
5. In the app: `ITSAppUsesNonExemptEncryption = NO` (HTTPS only) and a privacy
   manifest (`PrivacyInfo.xcprivacy`).
6. The new bundle id and team make it a new app to the phone: delete the
   development one and sign in once more.

TMDB and JustWatch are named at the foot of the profile, as drawn.

## 6. Phases

Each phase ends with something usable. Schema changes follow `AGENTS.md`:
additive, migrated on Turso before the merge that uses them.

0. **Prep (now)**: this doc, the scope and the design canvas, all three settled.
1. **Services refactor**: action bodies into `lib/services`, results with codes,
   the missing argument checks. One action module per pull request, starting
   with the smallest (ratings). The web suite stays green throughout. Done.
2. **API, read side + auth**: `requireApiSession`, login/logout/me, the read
   endpoints, fixtures, gate and isolation tests. `Session.client` migration.
   Done. One pull request each: sign-in and `me` (with the migration); Watching and
   Library; the show page; the movie page; search, Discover, lists and the
   settings options.
3. **iOS skeleton on the phone**: project, sign-in, Watching read-only, installed
   from Xcode with the free account. This proves signing early, and is where the
   swipe and back gestures are tried.
4. **Parity**: write endpoints and the screens in the scope's list, except push.
5. **Paid membership, TestFlight, push**: a TestFlight build first, then the
   migrations, the notify query and the sender (these three are done), the hourly
   schedule, notification actions, preferences UI (these two are done).
6. **Polish**: haptics, empty states, accessibility pass, app icon (done, but for
   trying them on the phone with VoiceOver and the largest text). A week of daily
   use against the success criteria.

### For whoever builds this

The planning and the building are done in separate sessions, so nothing needed
here should live only in a conversation.

- **Phase 1 is done**: every write is in `lib/services`. **Phase 2 is done**:
  sign-in and every read in section 2's table exist, on what every handler
  shares (`lib/api`). **Phase 3 is done**: the project, sign-in, the tab
  bar, Watching and a first show page run on the owner's iPhone. **Phase 4 is
  done**, one pull request each: marking episodes (done: `lib/api/episodes.ts`,
  `Core/Screens.swift`); the rest of the show page and the movie page (done);
  Library (done: `Core/Library.swift`); Search (done: `Core/TitleSearch.swift`);
  Lists (done: `lib/api/lists.ts`, `Core/Lists.swift`); Discover (done:
  `Core/Deck.swift`); profile and settings (`lib/api/settings.ts`,
  `Core/AppLock.swift`).
- **Read first**: `AGENTS.md`, `docs/scope-ios.md`, this doc, then the design canvas.
  The canvas is private: ask the owner for the link or for exported screens.
  Artwork, titles and numbers on it are placeholders.
- **Settled, not to be reopened**: the scope doc's "Decisions made" and "Decisions
  from the review".
- **To confirm on a phone**: the scope doc's "Choices made while drawing".
- **Phase 5's server work is done** (section 3), tested against a stand-in for
  Apple's server and never against Apple. Left: the hourly schedule, whose snippet
  and the one thing to check first are under "Scheduling"; the paid program
  (section 5); and the four `APNS_*` variables. The app's half is written and has
  never run on a phone.
- **Only the owner can do these**: apply migrations on Turso before the merge that
  needs them, build and install from Xcode, and everything in section 5.

## 7. Security read (to repeat on each pull request in phases 2 and 5)

- Every `/api/v1` handler names `requireApiSession` and scopes every query by
  the `userId` it returns. Raw SQL keeps `userId` in the join.
- Tokens: 256-bit random, stored hashed, returned once, never logged, sent
  only over HTTPS, kept in the Keychain on the phone.
- Login over the API is throttled exactly like the web form (the source is
  public: assume the attacker has read it).
- Service arguments are checked at runtime, not trusted from their types, before
  any of them reaches a Prisma filter.
- Every response is `private, no-store`.
- Device tokens are per user and deleted with the session. A push to a token
  belonging to another account is impossible by construction, because the
  notify query starts from the user.
- The APNs key is a Vercel secret. The notify route has its `CRON_SECRET`
  check and stays on the route-gates allow-list.
- No `next.config.ts` header changes are needed for a JSON API. If one is made
  anyway, it goes in both the catch-all and the `/sw.js` entry.
