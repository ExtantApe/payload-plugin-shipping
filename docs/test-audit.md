# Test audit

## 2026-12-13: the quote's rate check (0.2.1)

- Promises: since 0.2.1, a quote only considers carrier rates whose price passes the same check as the buy reply (a plain decimal with at most two places, under 1,000,000.00), so a negative, malformed or out-of-range price can never be picked as the cheapest.
- Covered already: the buy reply's price check, by `test/safety.test.ts` (the table of bad `selected_rate` prices).
- Gaps added: the quote side, now covered by `test/safety.test.ts`, "quotes only rates whose price passes the same check as the buy reply": bad prices beside a good one, every price bad (`NO_RATE`), and a numeric price. It fails when the filter is taken out. 154 tests pass and the typecheck is clean. The test was drafted by Codex, and a session read the diff.
- Gaps skipped: none.

## 2026-12-12: second round of carrier reply checks

- 2026-12-12 — Added offline coverage for decimal buy rates and their bounds, HTTPS URL credentials and ports, carrier and service fields, malformed refund tracking codes, and invalid quote rate carriers and IDs.

- Restored assertions for dotted EasyPost codes. Added coverage for malformed codes, reserved plugin codes, and quote replies with invalid shipment IDs.
- Checked that readable HTTP 409 and 499 replies keep the quote locked and that a readable refusal with a reserved code releases it.
- Covered missing and invalid refund statuses, valid refund statuses, signed webhooks with wrong field types, normalization of valid numeric timestamps, and startup rejection of non-function `beforeExternalCall` values.
- Added `keeps the quote locked after a 200 buy reply with an invalid %s`, `omits out-of-bounds carrier code %j from HTTP errors`, `preserves EasyPost code %s in HTTP errors`, `prefixes lowercase reserved carrier code %s`, and `dispatches a signed tracker with both optional fields omitted`. Extended `ignores a signed webhook with %s` for an unknown tracker status and invalid optional fields, and `refuses an invalid shipment id at quote time (%j)` to check that the error carries no shipment ID.

- Extended `keeps the quote locked after a 200 buy reply with an invalid %s` to cover label fields and rates. Added `stores a bought label with %s` and `buys a label with no carrier in the selected rate`.
- Extended `ignores a signed webhook with %s` to cover tracking code shape and invalid HTTPS URLs. Moved the null carrier and null public URL cases to `dispatches a signed tracker with %s`, which also covers both fields null.

## 2026-12-12: periodic audit (14 days)

- Promises: The README and design record promise US street, PO Box and General Delivery addresses, plain problem codes, address keys, USPS limits, and both label addresses from site records. They promise carrier quotes, buys, returns, refunds, verification, parcel rules, tracking links and notices. The site supplies credentials and approves each outside call. Live calls without approval and calls without a key fail closed. The plugin keeps personal details and credentials out of errors and logs. It exposes a signed root webhook with replay limits and retry behavior. The site supplies the handlers and sends the notices. The fake carrier is only under `/testing`.
  - The only changelog entry since the prior audit is 0.2.0 (2026-11-29). It confirms exact-true approval, one buy per shipment, a purchase-only idempotency header, and locked quotes after unclear results, including 408 and 429. It also confirms the hidden purchase collection and its closed access. The decisions add that claims stay outside caller transactions. A failed claim, bad quote, failed quote or invalid return address must stop the purchase. The handler contract adds registry order, first claim wins, and 500 on a failed or invalid answer.
- Covered:
  - Address rules by `test/shipping.test.ts: finds each kind of address problem, and keeps PO Box and General Delivery to USPS`; recipient limits and cheapest fallback by `test/shipping.test.ts: buys only USPS for a PO Box or General Delivery, whatever the caller asked`; label addresses by `test/shipping.test.ts: sends both addresses from the caller, never the account’s defaults`; return buys by `test/shipping.test.ts: buys returns from the hub’s record, USPS only, and refuses a placeholder hub`.
  - Ground Advantage, fake rates and labels, successful buy and submitted refund by `test/shipping.test.ts: quotes Ground Advantage first, buys it, and says the label is fake`; refund refusal by `test/safety.test.ts: says so when the carrier rejects a refund`; whole cents and actual charge by `test/safety.test.ts: reports the price in whole cents, and the rate the carrier charged when it differs from the quote`; quote failure and no eligible rate by `test/safety.test.ts: buys nothing when the quote fails or offers no allowed rate`.
  - Parcel sizing, dimensional billing, size refusal and fees by `test/shipping.test.ts: works out the parcel, billable weight and what USPS says`; links and notices by `test/shipping.test.ts: links to the carrier’s tracking page and maps statuses to notices`.
  - Approval and allowed verification by `test/shipping.test.ts: runs the site’s hook before every outside call, and makes none when it refuses`; one check per purchase action by `test/shipping.test.ts: asks the site’s hook once per action for a whole purchase, and buys nothing when it refuses the purchase`; exact approval and empty carrier call log on refusal by `test/shipping.test.ts: refuses every answer but exactly true, sync or async, and sends nothing`; return quote included by `test/safety.test.ts: makes no outside call when the hook refuses by rejecting, for every function`; missing key and mode by `test/safety.test.ts: refuses with no key before asking the hook or the carrier` and `test/safety.test.ts: takes a key for a test key only when it starts with EZTK`; startup checks by `test/shipping.test.ts: refuses without a provider, or with a webhook path that isn’t a path`.
  - Purchase replay, concurrency, stored label and outside read denial by `test/shipping.test.ts: answers a second buy of a bought quote with the first label, and calls the carrier once` and `test/shipping.test.ts: holds under Promise.all: one carrier call, one label, and the others get it or are refused`; header by `test/shipping.test.ts: sends the carrier an Idempotency-Key made from the quote, on the purchase only`; claim failure, missing shipment and clear refusal by `test/shipping.test.ts: frees the quote after a clear refusal, and buys nothing when the claim can’t be stored`.
  - Unclear results, shipment ID, instructions and locked retries by `test/shipping.test.ts: reports a 408, 429, 5xx, dropped or timed-out purchase as unknown, and keeps the quote locked`; unreadable success and missing tracking by `test/shipping.test.ts: never says "nothing was bought" when a purchase’s outcome is unclear`; missing shipment in reply and a returned 301 by `test/safety.test.ts: calls a redirected purchase, or a label with no shipment id, unclear`.
  - Collection fields, four deny rules and preservation of site config by `test/safety.test.ts: adds its purchases collection, one endpoint and its own settings, and leaves the site’s collections, globals and endpoints as they were`; credential placement and error redaction by `test/safety.test.ts: keeps the key and the webhook secret out of the provider object and the site’s config`, `test/safety.test.ts: sends the key only to EasyPost, in the Authorization header, whatever the shipment id says`, and `test/safety.test.ts: keeps the key out of every error, even when the failure itself repeats it`. Address text redaction by `test/shipping.test.ts: says a timed-out purchase may have gone through, and keeps names and addresses out of errors` and `test/shipping.test.ts: returns address problems as codes only, never the carrier’s text`. Handler error redaction by `test/safety.test.ts: logs only the kind of error when a webhook handler fails, and answers with no detail`. These assertions cover ordinary error messages. See the code and error-name gaps below.
  - Root route, 503 and raw-body 401 by `test/shipping.test.ts: lives at exactly /api/easypost/webhook, as a root endpoint` and `test/shipping.test.ts: answers 503 with no secret, and 401 for an unsigned or wrongly signed body`; absent webhook and config flag by `test/safety.test.ts: answers 503 for a provider with no webhook, or one not configured, even if its check says yes`; exact signature result by `test/shipping.test.ts: accepts a body only when verify answers exactly true, sync or async; any other answer or a throw is 401 and reaches no handler`.
  - Replay window, unreadable dates, refund dispatch and retry by `test/safety.test.ts: keeps to the site’s own age limit, and to ten minutes ahead`, `test/safety.test.ts: ignores a signed event whose date can’t be read`, `test/shipping.test.ts: ignores replayed refunds and events dated ahead, and fails closed when a handler doesn’t answer`, and `test/shipping.test.ts: passes refund events to refund handlers`. Unknown, external registration and thrown handler by `test/shipping.test.ts: acknowledges an unknown tracker without writing, ignores old events, and returns 500 when a handler throws`; retry delivery by `test/shipping.test.ts: passes a signed tracker to the handler that claims it, once per event even when retried`.
- Gaps added: Claim read failure and duplicate-claim cleanup by `test/safety.test.ts: buys nothing when the claim cannot be checked or a second claim is found`; outcome write failure and log redaction by `test/safety.test.ts: keeps the claim locked if recording the outcome fails`; failed delete after refusal by `test/safety.test.ts: keeps the claim locked if clearing a refused purchase fails`; missing rate by `test/safety.test.ts: refuses a quote with no rate before storing a claim or buying`.
  - Production refusal across all functions by `test/safety.test.ts: refuses every plugin call in production without the site’s go-ahead`; sender USPS limits by `test/safety.test.ts: forces USPS when the sender uses a PO Box or General Delivery`; return quote routing and hub refusals by `test/safety.test.ts: quotes USPS from the customer to the hub and refuses an unusable hub before sending`; weight refusals by `test/safety.test.ts: refuses a parcel without positive weight before sending anything` and `test/safety.test.ts: marks a parcel over 70 pounds as too heavy to mail`; address key behavior by `test/safety.test.ts: changes the address key when the delivery address changes`.
  - Signature check before parsing by `test/safety.test.ts: verifies before parsing and ignores signed invalid JSON`; cache protection by `test/safety.test.ts: marks webhook replies as no-store`; handler order and early stop by `test/safety.test.ts: reads registered handlers at dispatch and stops at the first claim or failure`; hidden admin and outside write denials by `test/shipping.test.ts: hides purchase records and refuses outside creates, updates and deletes`.
- Gaps skipped (and why): Payload routing internals, crypto internals, trivial getters, and duplicate cases already covered. For example, the unsigned test covers a signed-in request without a signature because the webhook never reads the user. Package exports and the absence of environment reads were checked in the manifest and source. The README’s install, license, peer dependency and optional adapter notes are packaging and site wiring. Site-owned address access, any child-specific policy, handler idempotency, notifications and other plugin behavior belong to each site or owner. Extra parcel fee bands and handler registry edge cases remain outside this small pass.
  - Cleanup review: The safety suite uses memory only. The integration suite starts its own Mongo replica set, uses named databases on that replica set, and destroys its Payload instances before stopping Mongo in `afterAll`, even after a test assertion fails. No test deletes external files or databases. Teardown swallows connection-close errors, and two existing spies are left attached if their tests exit early. They are attached only to their test’s Payload instance. Failed startup cleanup and any retained Mongo binaries or temp folders were unverified because the suite could not run.
- Bigger gaps for the lead: Test caller transaction rollback, restart, two server processes and other database adapters. Live EasyPost, carrier idempotency and USPS refund eligibility still need provider verification. The plugin forwards the refund request to the carrier and has no local unused-label or 30-day check. Source review also raised findings that went to the maintainer privately; they are not listed here.

## 2026-11-27: the sweep merged with buy once

Suite: 43 tests (`npx vitest run`): 27 against Payload 3.92 with an in-memory MongoDB and a fake carrier, and 16 with no database. Buy once added a purchases collection and an `Idempotency-Key` header, and the hook now has to answer exactly `true`, so three things in the sweep below changed and its 16 tests were brought up to date. No source changed.

- **Promise 12 is now "one collection of its own".** `shipping-purchases` holds the quote key, status, shipment id and label, with no name or address, and every access rule answers no. The test (`safety: one collection of its own`) checks the site's collections, globals and endpoints are kept, the purchases fields, and that read, create, update and delete each answer no.
- **The key test allows the purchase's `Idempotency-Key`** and checks no header carries the key.
- **The no-database tests use a small in-memory purchases store** with a unique quote key, standing in for the database's index. Buying each quote once against the real database is covered by the buy-once tests below.
- **The no-key test's hook answers `true`**, as the hook's type now requires.
- **Gaps skipped below that are now covered:** a second purchase of one shipment in a later call (buy once). The plugin now writes a claim before a purchase; what happens when writing the outcome fails is listed under buy once's skipped gaps.

## 2026-11-26: buy each quote once, and the external-call hook allows only true

Suite: 21 tests before, 27 after (`npx vitest run`, Payload 3.92, in-memory MongoDB, fake carrier). All six new tests were written first and failed against the old code.

| Promise | Test |
| --- | --- |
| A second buy of a bought quote answers the first label, one carrier purchase call; `buyLabel` records its purchase too | `buying each quote once > answers a second buy…` |
| Five buys at the same moment: one carrier purchase call, one label, the rest get it or `BUY_IN_PROGRESS`; one record; the collection refuses outside reads | `buying each quote once > holds under Promise.all…` |
| The `Idempotency-Key` header: the same for the same quote, different for another, absent from other calls | `buying each quote once > sends the carrier an Idempotency-Key…` |
| 408, 429, 500, 503, a dropped connection and a timeout are `MAYBE_BOUGHT` with the shipment id and the steps; a second buy is refused with no carrier call | `buying each quote once > reports a 408, 429, 5xx…` |
| A clear refusal frees the quote; a claim that can't be stored buys nothing; a quote with no shipment is refused | `buying each quote once > frees the quote…` |
| Every hook answer but exactly `true` refuses verify, quote, buy, buyLabel, buyReturn and refund, with nothing sent; `true` and a promise of it allow | `the external-call hook allows only true > refuses every answer…` |

- **Mutation checks.** 6 mutations, each a string replace restored from a copy and compared byte for byte afterwards. All 6 fail at least one new test: the hook check made truthy; 408 and 429 treated as refusals; the unique key and the second-claim check both removed; an existing claim ignored; the claim removed after an unknown outcome; the header left out.
- **Changed tests.** Two older hook tests now end their hook with `return true`, as the new contract asks.
- **Gaps skipped.** Real EasyPost (never called, so whether it honors the header is unknown). Two server processes at once: the unique key is the database's, and one process with five concurrent calls exercises it. A failed write of the outcome after a purchase (the claim stays and locks the quote; it would need a fault injected between two writes). Databases other than MongoDB.

## 2026-11-26: sweep after 0.1.0

Suite: 21 tests before, 37 after (`npm test`). The 16 new ones are in `test/safety.test.ts` and need no database: they use the plugin's own config, the fake carrier or a made-up `fetch`, and made-up addresses. Nothing reaches EasyPost. No source changed.

- **Promises.** From the README and `docs/decisions.md`:
  1. Addresses of three kinds, with problems in plain codes; a guessed or placeholder address is refused; PO Box and General Delivery take USPS only.
  2. Both addresses on a label come from the caller's records.
  3. Quotes pick Ground Advantage first, else the cheapest allowed rate.
  4. Returns go to the hub's record, USPS only.
  5. An unused label can be refunded, and the answer is the carrier's.
  6. The site's go-ahead runs before every outside call, and a refusal stops the call. With no hook, production is refused. `buyLabel` asks once per action.
  7. Errors carry a stable code and no name, address or key. Address checks return codes only.
  8. A purchase with an unclear outcome fails as `MAYBE_BOUGHT`.
  9. Parcel size, billable and dimensional weight, mailability.
  10. Tracking links and notice mapping.
  11. The webhook sits at the exact root path and fails closed: 503, 401, the age window, unknown, and 500 for a handler that throws or doesn't answer. Handlers can come from other plugins.
  12. No collections.
  13. The fake carrier comes only from `/testing`, and its rates and labels say `fake: true`.
  14. The plugin reads no environment: the site passes the key and the secret in.
  15. Start-up refuses a missing provider or a bad webhook path.
- **Covered.** By file and test (`shipping` is `test/shipping.test.ts`, `safety` is `test/safety.test.ts`):
  - 1: `shipping: addresses and parcels > finds each kind…`; `shipping: what the security read found > buys only USPS for a PO Box…`
  - 2: `shipping: buying postage > sends both addresses…`
  - 3: `shipping: buying postage > quotes Ground Advantage first…`; the cheapest rate by `…buys only USPS for a PO Box…` (its control)
  - 4: `shipping: buying postage > buys returns…`
  - 5: `shipping: buying postage > quotes Ground Advantage first…`; `safety: money > says so when the carrier rejects a refund`
  - 6: `shipping: buying postage > runs the site's hook…`, `…refuses production mode…`, `shipping: what the security read found > asks the site's hook once per action…`; `safety: the go-ahead fails closed` (all 3)
  - 7: `shipping: buying postage > says a timed-out purchase…`, `shipping: what the security read found > returns address problems as codes only…`; `safety: secrets > keeps the key out of every error…`, `…logs only the kind of error…`
  - 8: `shipping: what the security read found > never says "nothing was bought"…`; `safety: money > sends one purchase request per purchase…`, `…calls a redirected purchase, or a label with no shipment id, unclear`
  - 9, 10: `shipping: addresses and parcels` (the other 2)
  - 11: `shipping: the webhook` (all 6), `shipping: what the security read found > ignores replayed refunds…`; `safety: the webhook fails closed` (all 3)
  - 12: `safety: one collection of its own` (renamed 2026-11-27, see above)
  - 13: `shipping: buying postage > quotes Ground Advantage first…` (`fake: true`); the `/testing` entry is `package.json`'s `exports`
  - 14: `safety: secrets > keeps the key and the webhook secret out of the provider object and the site's config`, `…sends the key only to EasyPost…`
  - 15: `shipping: start-up`
- **Gaps added.** 16 tests, each shown to fail under a one-line change to the source, which was then restored byte for byte (SHA-256 checked) and the tests passed again. 22 changes in all:
  - The go-ahead: a hook that refuses by rejecting a promise stops every function, with no outside call (the hook left unawaited). With no key, every function refuses before the hook or the carrier is asked (the check removed). Only a key starting with `EZTK` counts as a test key (`includes` for `startsWith`).
  - Money: one purchase request per purchase, and an unclear one isn't sent again (a retry added). A failed quote, or no allowed rate, buys nothing (any rate used when none is allowed). A redirected purchase and a label with no shipment id are unclear (each condition removed). 4.35 comes out as 435 cents, and the label shows the rate the carrier charged (`floor` for `round`; the quoted rate used). A rejected refund is reported as rejected (always `submitted`).
  - Secrets: the key and the webhook secret aren't on the provider object or in the site's config (the key added to the object). The key goes only to `api.easypost.com`, in the Authorization header, and a shipment id with slashes or a query stays one path segment (encoding removed, for buy and for refund). Errors don't repeat the key even when the failure does (the network error's text passed on; the carrier's message passed on). A failing handler logs only the error's name, and the 500 and 401 answers carry no detail (the message logged).
  - The webhook: a provider with no webhook, or one that isn't configured, gets 503 even when its check says yes (two changes to the check). `maxEventAgeDays` is honored, with an hour either side of the limit, and 5 minutes ahead passes where 11 doesn't (the limit fixed at 7; the window widened). A signed event with an unreadable date reaches no handler (the comparison rewritten).
  - One collection of its own: the site's collections, globals and endpoints stay as they were, with the `shipping-purchases` collection and the webhook endpoint added (the site's endpoints dropped). The purchases record's fields are checked, and each of its access rules answers no.
- **Gaps skipped.**
  - Who can see whose addresses and shipments, and signed-out requests: the `shipping-purchases` record holds a quote key, status, shipment id and label, with no name or address, and every access rule answers no. Rules for the addresses themselves belong to the site and the plugin that stores them, and their tests. The one endpoint is the webhook, whose refusals are covered.
  - A second purchase of one shipment in a later call: the record is kept per shipment, so a later buy returns the stored label without a carrier call. That case is in the table above (`answers a second buy…`), so it isn't a gap.
  - Half-written records after a carrier error: a clear refusal removes the purchase record, and an unclear one is kept as `unknown` (the `MAYBE_BOUGHT` tests above). A crash between those writes isn't tested.
  - A `parse` that throws: Payload turns it into a 500 and no handler runs. That is framework behavior.
  - A signed-in user posting to the webhook without a signature: the handler never reads the user, and the unsigned 401 already covers it.
  - Real EasyPost: it costs money and needs a key. The request shapes follow its documentation.
  - The handlers' own idempotency: each owner tests its own.
  - `quote` with no weight, and the remaining `mailability` notes: small, with no money or privacy at stake.

## 2026-11-11: the webhook's signature check must say exactly `true`

Suite: 20 tests before, 21 after (`npx vitest run`, Payload 3.92, in-memory MongoDB, fake carrier). From an access sweep.

- **The change.** The webhook read `!hook.verify(raw, headers)` without awaiting, so a custom provider with an async `verify` returned a promise, which is truthy, and every body was accepted, unsigned ones included. Now the answer is awaited and only exactly `true` passes; a throw or rejection is a 401. EasyPost's own `verify` is sync and returns a boolean, and its tests are unchanged. `verify`'s type now allows `Promise<boolean>`.
- **Test.** "accepts a body only when verify answers exactly true, sync or async…": a custom provider answering a promise of `false`, `1`, `'yes'`, `{ valid: false }`, a promise of that, a throw and a rejection gets 401 every time and no handler runs; `true` and a promise of `true` are handled. The EasyPost tests (unsigned, wrong signature, a signature over other bytes) still pass.
- **Mutation checks.** 3 mutations, each a Python string replace restored byte for byte (SHA-256 checked). All 3 fail the new test: the old unawaited check put back; awaited but truthy; a throw rethrown.
- **Skipped.** `configured` and `parse` weren't in the sweep's findings; a `parse` that throws still answers 500.

## 2026-11-10: 0.1.0

| Promise | Test |
| --- | --- |
| Address problems for each kind; placeholders refused; PO Box and General Delivery to USPS only | `addresses and parcels > finds each kind…` |
| Parcel size, billable and dimensional weight, mailability | `addresses and parcels > works out the parcel…` |
| Tracking links and notice mapping | `addresses and parcels > links…` |
| Quote and buy (Ground Advantage first, `fake: true`), refund | `buying postage > quotes…` |
| Both addresses from the caller | `buying postage > sends both addresses…` |
| Returns from the hub's record, USPS only, placeholder refused | `buying postage > buys returns…` |
| The hook before every outside call; none made when it refuses | `buying postage > runs the site's hook…` |
| Production refused without a hook | `buying postage > refuses production…` |
| A timed-out buy says it may have gone through; no address in errors | `buying postage > says a timed-out purchase…` |
| The exact root path | `the webhook > lives at exactly…` |
| 503, 401 (unsigned, wrong, different bytes) | `the webhook > answers 503…` |
| A claimed event handled once when retried | `the webhook > passes a signed tracker…` |
| Unknown 200, too old ignored, a throwing handler 500, nothing in logs; handlers from other plugins | `the webhook > acknowledges…` |
| Refund events | `the webhook > passes refund events…` |
| Start-up refusals | `start-up` |

Gaps skipped: real EasyPost (it costs money and needs a key; recorded shapes follow its docs), and the handlers' own idempotency (each owner tests its own).
