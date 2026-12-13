# Changelog

## 0.2.1 (2026-12-12)

**Security release: yes. Host action: check `beforeExternalCall`.** Setup now refuses a `beforeExternalCall` that is not a function, and carrier codes, prices and URLs in carrier replies are checked more strictly.

- The `Label` type now allows missing `carrier`, `labelUrl` and `trackerUrl`. Hosts reading `label.labelUrl` must handle `undefined`.

- Unclear carrier answers keep the quote locked, including HTTP 409 and 499. The plugin does not follow carrier redirects.
- The plugin limits carrier codes to four segments, 30 characters per segment, and 60 characters total. It matches reserved codes case-insensitively when adding the `CARRIER_` prefix and omits invalid codes from HTTP error text. It refuses quotes with invalid shipment IDs.
- A buy reply with an invalid shipment ID or tracking number gives `MAYBE_BOUGHT` with the quote’s shipment ID and keeps the quote locked.
- The plugin checks refund statuses and webhook field types before returning or dispatching them. It ignores signed tracker events with an unknown status or a non-string carrier or public URL. Both tracker fields may be omitted.
- When supplied, `beforeExternalCall` must be a function.
- Invalid EasyPost buy reply URLs, carrier, service, rate or fake flag give `MAYBE_BOUGHT` with the quote's shipment ID, keep the quote locked and leave it without a stored label. Label and tracker URLs must use HTTPS when supplied. Missing or null URLs become undefined.
- Signed tracker events accept null carrier and public URL fields as absent. A malformed tracking code or a supplied public URL that fails HTTPS validation returns 200 `ignored` without calling a handler.

## 0.2.0 (2026-11-29)

**This is a security release. If you use `beforeExternalCall`, make it return `true` (or a promise of `true`) for every call you allow, before you upgrade. If your site uses migrations or seed data, add the new `shipping-purchases` collection.**

- **The external-call hook allows only `true`.** The call goes ahead only on an exact `true` or a promise of it. Every other answer, a throw or a rejected promise refuses it. Its type is now `boolean | Promise<boolean>`.
- **Buy each quote once.** `buy` and `buyLabel` claim the quote in a new `shipping-purchases` collection before the carrier is called. A second `buy` of a bought quote answers the first label. One that arrives mid-purchase is refused with `BUY_IN_PROGRESS`. If the claim can't be stored the answer is `NOT_CLAIMED`. The purchase request also carries an `Idempotency-Key` header made from the quote; EasyPost's documentation doesn't describe that header, so nothing relies on it.
- **A 408 or 429 on a purchase is an unknown outcome**, like a timeout, a dropped connection or a 5xx. `MAYBE_BOUGHT` carries `shipmentId` and says how to settle it, and the quote stays locked against another purchase.
- **New collection:** `shipping-purchases` (quote key, status, shipment id, the label). No name or address, hidden from the admin, closed to every outside read and write.

Tested: 43 tests with the fake carrier, a made-up `fetch` and an in-memory MongoDB, including two buys in a row, five at the same moment (one carrier purchase call each time), each hook answer, and 408, 429, 500, 503, a dropped connection and a timeout. 16 of the tests came from a test audit that changed no source. Not tested: EasyPost itself, which has never been called, so whether it honors the `Idempotency-Key` header is unknown; databases other than MongoDB; two server instances at once.

## 0.1.0 (2026-11-13)

First version, moved from the first site's `src/lib/shipping` and its box ladder's parcel rules, with the platform team's five review changes: a root webhook endpoint, the HMAC over the raw body, idempotent handlers, `beforeExternalCall` before every outside call (production refused without it), and the fake carrier only at `/testing`.

After the security read: purchases with an unclear outcome fail as `MAYBE_BOUGHT`; PO Box and General Delivery force USPS; the webhook's age window covers refunds and refuses events dated ahead; a handler that doesn't answer gives 500.
