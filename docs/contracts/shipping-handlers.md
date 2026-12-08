# Shipping handler registry

`config.custom.shippingHandlers` is an array of webhook handlers. Other Payload plugins register entries through `config.custom`. A site can also supply handlers through the Shipping plugin's `handlers` option.

## Entry shape

From [src/types.ts](../../src/types.ts).

```ts
export type ShippingHandler = {
  owner: string
  onTracker?: (args: { event: TrackerEvent; req: PayloadRequest; payload: Payload }) => Promise<'handled' | 'unknown'>
  onRefund?: (args: { event: RefundEvent; req: PayloadRequest; payload: Payload }) => Promise<'handled' | 'unknown'>
}
```

- `owner` identifies the registering owner. Shipping leaves it unchecked and never uses it to route events.
- `onTracker` handles tracker events.
- `onRefund` handles refund events.

The webhook passes the selected event as `event` and the incoming request as `req`. It passes `req.payload` as `payload`. If the parsed event contains both kinds, the tracker takes precedence. Callback arguments receive no runtime shape check at dispatch. See [the callback calls](../../src/plugin.ts).

## Reading and dispatch

The webhook reads the registry from `req.payload.config.custom` at dispatch time. This happens on each request that passes signature verification, parsing and the event age checks. The exported `handlersOf(payload)` also reads the registry whenever called. It builds a fresh list with the option handlers first, followed by the registry entries in array order. See [the registry read](../../src/plugin.ts) and [the webhook](../../src/plugin.ts).

An absent or non-array registry is silently ignored. Shipping does no entry validation up front. An entry with a missing or falsy callback for the current event is silently skipped. A null or undefined entry fails dispatch if reached. A truthy callback that cannot be called also fails dispatch.

Shipping awaits the callback. Exactly `'handled'` stops dispatch with HTTP 200 and result `'handled'`. Exactly `'unknown'` continues to the next entry. If the list ends, the webhook returns HTTP 200 with result `'unknown'`. The runtime accepts either exact string as a synchronous return too.

A callback that throws, rejects, or yields any other value fails dispatch. Shipping logs the failure and returns HTTP 500 with error `'Handler failed'`. Later entries are skipped. Handlers must be idempotent because carriers can retry. Shipping leaves idempotency to the handler. See [the dispatch loop](../../src/plugin.ts).

Shipping keeps duplicate entries and duplicate owners. The same callback can run more than once for one webhook if it is registered more than once and returns `'unknown'` on its earlier calls.

## Example

A Payload plugin can append its handler while preserving prior registrations.

```ts
import type { Plugin } from 'payload'
import type { ShippingHandler } from '@extantape/payload-plugin-shipping'

const handler: ShippingHandler = {
  owner: 'orders',
  onTracker: async () => 'unknown',
}

export const registerOrderShipping: Plugin = (config) => {
  const existing = config.custom?.shippingHandlers
  return {
    ...config,
    custom: {
      ...config.custom,
      shippingHandlers: [...(Array.isArray(existing) ? existing : []), handler],
    },
  }
}
```
