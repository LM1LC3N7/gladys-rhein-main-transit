# Rhein-Main Transit (RMV data) for Gladys Assistant

An unofficial [Gladys Assistant](https://gladysassistant.com) integration: the
next departures (S-Bahn, U-Bahn, tram, bus, regional trains) at up to four
stops of the Rhein-Main-Verkehrsverbund area, and the disruption messages the
RMV attaches to them, from the RMV timetable API ("RMV-Auskunft-API", HAFAS
ReST at `www.rmv.de/hapi`). Data source: RMV.

It is not affiliated with, endorsed nor sponsored by the
Rhein-Main-Verkehrsverbund, and it is not an official source. It was **never
tested with a real key** nor on a real Gladys installation: the API is
simulated in the tests from its published schema (`rest-2.39.xsd`) and from the
error answers it gives without a valid key (read live on 2026-12-03).

- User documentation: [English](docs/en.md), [français](docs/fr.md).
- Key: free, personal and revocable, asked on the
  [RMV Open Data page](https://www.rmv.de/s/de/rmv-open-data). The terms of use
  allow 600 requests an hour and 5,000 a day per key; the integration counts
  its requests per Berlin day and hour, keeps the counts in `/data`, and stays
  within its own daily budget (4,000 by default) and 540 requests an hour. An
  optional reading window (Berlin time, may pass midnight) sends no request
  outside it.
- Terms: [Nutzungsbedingungen of the RMV API](https://www.rmv.de/s/de/rmv-open-data/nutzungsbedingung)
  (German). Each user holds their own key and, by asking for it, accepts these
  terms and their obligations. Data source: RMV, named in text (no RMV logo).
  See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Development

```bash
npm install
npm test
npm run lint
npm run format:check
node scripts/mutants.mjs      # mutation check of the guards (slow; use memcap)
node scripts/cover.mjs        # regenerates cover.png
```

The rules of the project are in [CLAUDE.md](CLAUDE.md), the decisions in
[TODO.md](TODO.md).

## License

Apache-2.0 for the code of this repository. The RMV data read at run time is
not covered by it (see the notices).

RMV and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with, endorsed or sponsored by the owner of RMV.
