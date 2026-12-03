# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- The next departures at up to four RMV stops (RMV-Auskunft-API, departure
  board): one device each, with the next and following departure (real-time
  time, delay, track), the departures within 30 minutes, a summary, the
  disruption messages count and the most important message.
- An optional line filter per stop; cancelled departures counted apart, never
  as departures.
- The scene trigger "New RMV disruption at a stop".
- A daily budget (4,000 by default, 5,000 at most) and an hourly cap (540)
  counted per Berlin day and hour and kept in `/data`; the read interval
  stretched to fit them; the pauses the RMV asks for (`API_QUOTA`, 429, 5xx);
  a refused key never sent again until it changes or the button's retry
  succeeds.
