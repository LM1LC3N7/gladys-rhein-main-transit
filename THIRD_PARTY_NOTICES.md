# Third-party notices

## RMV data (Rhein-Main-Verkehrsverbund GmbH)

Data source: RMV. The integration reads, at run time, the departure board of the "RMV-Auskunft-API" (HAFAS ReST,
`https://www.rmv.de/hapi/departureBoard`) with each user's own access key, from each user's own Gladys. The use of
the data is governed by the terms of use of the RMV API, "Nutzungsbedingungen"
(https://www.rmv.de/s/de/rmv-open-data/nutzungsbedingung, read on 2026-12-03): access free of charge and revocable,
600 single requests an hour and 5,000 a day at most per key (§5 b), the RMV named as the data source (§5 f), the
access data kept confidential and never passed on (§6 b), the data for passenger information only (§6 a), no bulk
retrieval (§7 c), no warranty (§9). The terms say nothing on the name of a third-party application: the name
"Rhein-Main Transit (RMV data)" names the RMV as the data source, and its description opens with "Unofficial." No RMV logo
is shipped in this repository (see TODO.md).

No code of the RMV nor of HaCon is used: the client is written from the WADL of `departureBoard` and the schema
`rest-2.39.xsd` linked from https://www.rmv.de/hapi/, and from the error answers seen without a valid key. No RMV
data is stored in this repository: the test boards are synthetic.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.

RMV and its logo are trademarks of their respective owner. This integration is unofficial and is not affiliated with, endorsed or sponsored by the owner of RMV.
