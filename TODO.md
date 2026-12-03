# TODO

## Before announcing (questions for Louis)

- [ ] **RMV logo.** The terms (§5 f) ask to name the RMV as the data source "with logo". Gladys shows no logo of a
      data source on a device; the name, the descriptions and the docs say "Data source: RMV". Adding the RMV logo
      (press page "Fotos, Grafiken und Logos") to the cover or the docs uses a trademark: Louis decides. Not done.
- [ ] **Test version to the RMV.** §4 d and §5 g ask the licensee to hand the RMV a working test version, free of
      charge, before the first use or distribution. Here each user is the licensee with their own key (§4 c: access
      per user); whether the RMV expects something from the author of the integration is unclear: Louis decides
      (one e-mail to the RMV Open Data contact, or nothing).
- [ ] **Polling.** §4 e says "Fahrplanauskünfte nur auf Anfrage" (timetable information on request). A departure
      board read every 2 minutes for one household's display is one request per need, within the quotas; but the RMV
      may read it otherwise. An option "read only between HH:MM and HH:MM" would cut the requests further (not done).
- [ ] Try it with a real key: the answers with a key were only simulated from the schema `rest-2.39.xsd`.
- [ ] Install it on a real Gladys 5.3+ and add a stop: device creation, texts, the scene trigger.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Store metadata kept out of the manifest (no `keywords`): Frankfurt, RMV, Hessen, S-Bahn, U-Bahn, bus,
      Abfahrt, departures.

## To confirm with a real key

- [ ] The JSON shape of the board: `Departure` a list (an object for one is read too), `Product` a list,
      `Messages.Message` per departure, `Message` at the root for the board; `tz`/`rtTz` the offset of Berlin
      (60/120) or absent (another value refuses the board, the safe side).
- [ ] The code of an unknown stop (`SVC_LOC` assumed, HTTP 400) and of an empty board (`SVC_NO_RESULT` or an answer
      without `Departure`); the HTTP status of `API_QUOTA`.
- [ ] Whether the RMV checks the key before the stop id (an unknown stop never lifts a refusal, the safe side).
- [ ] `planRtTs` at night: a real-time stamp older than 15 minutes publishes nothing (frozen feed). If the RMV stops
      its real-time updates at night, the status will say so at night only.
- [ ] Whether the 600 an hour are per clock hour or a sliding hour (the cap of 540 per clock hour and the interval
      stretched to 90 % of the daily budget keep under 190 an hour in practice).

## Decisions

- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (`ghcr.io/lm1lc3n7/gladys-rhein-main-transit:0.1.0`).
- **SDK `^0.16.1`**, the latest published (npm registry, 2026-12-02). `gladys_version >=5.3.0` for
  `countries: ["DE"]`.
- **Name**: "Rhein-Main Transit (RMV data)" (the store takes 30 characters at most: "(RMV data, unofficial)" did
  not fit; "Unofficial." opens the description, the config section and the docs), repository `gladys-rhein-main-transit` (proposition of the
  lot, question 3). The terms of use say nothing on the name of a third-party application; "RMV" is not its first
  word and only names the data source, as §5 f asks.
- **One request per stop and per read**, `departureBoard` with `duration=90`, `maxJourneys=30`, `format=json`, `lang`
  de or en (setting). The disruptions are the HIM messages of the board and of its departures (no `himsearch`: no
  extra request, and its filters by stop are not documented in the WADL beyond their names).
- **Quotas**: daily budget 4,000 by default (200 to 5,000), hourly cap 540 per Berlin clock hour, both counted per key
  print and written to /data before each request; a later date or hour in /data (clock gone back) keeps counting on
  it, a date after tomorrow is not believed. Interval 120 s by default (60 to 900), stretched to fit 90 % of the
  budget and of the hourly cap.
- **Errors**: `errorCode` only (the `errorText` repeats the key, seen live). `API_AUTH` with HTTP 401/403 (seen live: 401) or in a 200 = refused key; with 400/5xx = a pause. `API_QUOTA` = pause 1 h doubled (6 h at most). `SVC_LOC*` =
  unknown stop, asked again after 30 min, no pause. `SVC_NO_RESULT` = empty board. Other `SVC_*`/`INT_*` = server
  pause; other codes = pause "the RMV refused the request".
- **Refused key**: two salted 8-bit prints under two labels in /data (never the key; another key typed while stopped
  is wrongly held once in 65,536, the fiche rule of lot 26), cleared by another key, by a successful answer of
  the button's retry (one request, 60 s at least after the previous one), and in-process by any key change.
- **Times**: local Berlin date and time, placed with the Europe/Berlin rules (the skipped spring hour read in CET, the
  repeated fall hour the first one); `tz`/`rtTz` checked against that offset. An answer is used only when its `Date`
  is within 5 minutes of the local clock, and its `planRtTs` within 15 minutes of its `Date`. Minutes counted against
  the answer's `Date`, rounded down; 1 minute in the past = now.
- **Departures**: the real-time time when present, else the timetable time said as such; cancelled or unreachable
  departures are not departures (counted apart in the summary); line filter on `Product.line` and the departure
  `name`, normalised (no spaces, upper case).
- **Texts, not numbers** for the next and following departure (as gladys-chicago-transit): Gladys cannot clear a
  number. Counter "departures within 30 minutes".
- **Stop confirmation**: "no departure" is published for a stop only once a departure was seen in its board
  (salted fingerprint in /data).
- **Scene trigger**: new message id at a stop, active, its start or its last change known and within 24 h; the first
  read only learns; 10 events per read at most; ids kept 7 days (500 at most) in /data and saved before the events.
- **Mutation** (milestone 1): 43 mutants of the guards (51 after review r1) in `scripts/mutants.json`, run one at a time with
  `scripts/mutants.mjs` (copy of the repository, node_modules copied, baseline first): all killed. The 7 survivors of
  the first run got a test (a quota day after tomorrow, the last pause check before a request, the button without a
  refusal 60 s after a request, a key change with the same refused print, a shorter pause, a refusal held in memory
  only through the merge of /data).
- **Review r1** (lot 26): a `planRtTs` that is there but unreadable (text, Unix number) refuses the board
  (`format`); without any `planRtTs` nothing proves the feed is old and the board is published. A 200 without
  `Departure` is an empty board only with `SVC_NO_RESULT` or a HAFAS mark (`serverVersion`, `dialectVersion`,
  `planRtTs`), else `format`, never an answer of the RMV (no `answered()`). The count of a key used before comes
  back the same day (A, B, A; 4 kept in `quota.others`). A count out of bounds in /data = /data unreadable; while
  it is, a reserve of 200 a day and 40 an hour (the status says so). API_AUTH/API_QUOTA in a 200 without `Date`
  count. A 400 with a code other than `SVC_LOC` (`SVC_*`, `API_*`) holds that stop only (30 min), no pause of the
  key; to confirm with the real code. 8 mutants added (51 in all).
- **Audit**: `ws` 8.23.1 in the lock (advisory GHSA-37g9-w4hg-h9qr on ws < 8.22.3, through the SDK).
- **Not done in 0.1.0**: `himsearch`, the location search in the configuration, arrivals, journey details.
- **Base**: the structure and the guards of gladys-chicago-transit 0.1.1 (same author), adapted.

## Next patch

- (none yet)

## Next patch

- Review r2 minors (`_lots/lot26/reviews/rhein-main-transit-r2.md`): rewrite mutants #0, #1, #7 of `scripts/mutants.json` (BADMATCH); a /data `quota` without an integer `count` is read as unreadable for ever (fallback reserve until the file is removed); `adopt` does not take the maximum of `others` between file and memory.
