import { inspect } from 'node:util'

import type { Config, Payload, PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import { addressKey, buy, buyLabel, buyReturn, easyPost, labelAddress, mailability, modeOf, quote, quoteReturn, refund, shippingPlugin, verifyAddress, type ShippingHandler, type ShippingOptions, type StoredAddress } from '../src/index.js'
import { fakeCarrier } from '../src/testing.js'

// The audit after 0.1.0 (docs/test-audit.md, 2026-11-26): the go-ahead, money, secrets and the webhook's refusals.
// No database and no network: the plugin's own config, the fake carrier or a made-up fetch, and made-up addresses.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const KEY = 'EZTK_made_up_for_the_audit'
const KEY_SENT = Buffer.from(`${KEY}:`).toString('base64')
const SECRET = 'a-made-up-webhook-secret'
const hub: StoredAddress = { kind: 'po-box', name: 'Made Up Hub', poBox: '123', city: 'Tucson', state: 'AZ', postalCode: '85701' }
const customer = labelAddress({ kind: 'street', name: 'A Made-Up Person', line1: '1 Example St', city: 'Portland', state: 'OR', postalCode: '97201' })
const shop = labelAddress({ kind: 'street', name: 'Made Up Shop', line1: '2 Example Ave', city: 'Tucson', state: 'AZ', postalCode: '85701' })
const parcel = { weightOz: 8, lengthIn: 6, widthIn: 6, heightIn: 2 }
const rate = { id: 'rate_1', carrier: 'USPS', service: 'GroundAdvantage', rate: '4.35' }
const aQuote = { shipmentId: 'shp_1', rate, rateCents: 435, mode: 'test' as const }

/** A site with the plugin on it, as far as the plugin looks: its config and a logger that keeps what it's given. */
const site = (opts: ShippingOptions, base: Partial<Config> = {}) => {
  const config = shippingPlugin(opts)(base as unknown as Config) as Config
  const logged: unknown[] = []
  const keep = (...args: unknown[]) => void logged.push(args)
  // The purchases collection, in memory: a unique quoteKey, as the database's index gives (docs/decisions.md, buy once).
  const rows: Doc[] = []
  let next = 0
  const db = {
    create: async ({ data }: { data: Doc }) => {
      if (rows.some((r) => r.quoteKey === data.quoteKey)) throw new Error('duplicate key')
      const row = { ...data, id: String(++next) }
      rows.push(row)
      return row
    },
    find: async ({ where, limit }: { where: Doc; limit: number }) => ({ docs: rows.filter((r) => r.quoteKey === where.quoteKey.equals).slice(0, limit) }),
    update: async ({ id, data }: { id: string; data: Doc }) => Object.assign(rows.find((r) => r.id === id)!, data),
    delete: async ({ id }: { id: string }) => rows.splice(rows.findIndex((r) => r.id === id), 1)[0],
  }
  const payload = { config, ...db, logger: { error: keep, warn: keep, info: keep, debug: keep } } as unknown as Payload
  return { payload, config, logged, rows }
}

/** Posts a raw body to the plugin's webhook endpoint. */
const post = async (payload: Payload, raw: string, headers: Record<string, string> = {}): Promise<[number, Doc]> => {
  const endpoint = (payload.config.endpoints as Doc[]).at(-1)!
  const res: Response = await endpoint.handler({ payload, headers: new Headers(headers), text: async () => raw } as unknown as PayloadRequest)
  return [res.status, await res.json()]
}
const trackerAt = (createdAt: string) => JSON.stringify({ id: 'evt_1', created_at: createdAt, description: 'tracker.updated', result: { object: 'Tracker', tracking_code: '9400abc', status: 'delivered', carrier: 'USPS' } })
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Every function that reaches the carrier, by name. */
const outsideCalls = (p: Payload): [string, () => Promise<unknown>][] => [
  ['verifyAddress', () => verifyAddress(p, customer)],
  ['quote', () => quote(p, { from: shop, to: customer, parcel, reference: 'r' })],
  ['quoteReturn', () => quoteReturn(p, { customer, hub: { address: hub }, parcel, reference: 'r' })],
  ['buy', () => buy(p, aQuote)],
  ['buyLabel', () => buyLabel(p, { from: shop, to: customer, parcel, reference: 'r' })],
  ['buyReturn', () => buyReturn(p, { customer, hub: { address: hub }, parcel, reference: 'r' })],
  ['refund', () => refund(p, 'shp_1')],
]

/** An EasyPost provider over a made-up fetch that records each request. */
const recording = (reply: (url: string) => Response | Promise<Response>, apiKey: string | null = KEY) => {
  const sent: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => (sent.push({ url: String(url), init }), reply(String(url)))) as unknown as typeof fetch
  return { provider: easyPost({ apiKey, webhookSecret: SECRET, fetchImpl }), sent }
}
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

describe('the go-ahead fails closed', () => {
  it('makes no outside call when the hook refuses by rejecting, for every function', async () => {
    const fake = fakeCarrier()
    // An async hook, as a settings lookup would be: its refusal arrives as a rejected promise.
    const { payload } = site({ provider: fake.provider, beforeExternalCall: async () => Promise.reject(new Error('side effects are off here')) })
    for (const [name, call] of outsideCalls(payload)) await expect(call(), name).rejects.toThrow(/side effects are off/)
    expect(fake.calls).toEqual([])
  })

  it('refuses with no key before asking the hook or the carrier', async () => {
    const { provider, sent } = recording(() => answer(200, {}), null)
    const asked: string[] = []
    const { payload } = site({ provider, beforeExternalCall: ({ action }) => (asked.push(action), true) })
    for (const [name, call] of outsideCalls(payload)) await expect(call(), name).rejects.toMatchObject({ code: 'NO_KEY' })
    expect([asked, sent]).toEqual([[], []])
  })

  it('takes a key for a test key only when it starts with EZTK', () => {
    expect([modeOf('EZTK_made_up'), modeOf('EZAK_made_up_EZTK'), modeOf(' EZTK_made_up'), modeOf('eztk_made_up')]).toEqual(['test', 'production', 'production', 'production'])
    expect([modeOf(''), modeOf(null), modeOf(undefined)]).toEqual([null, null, null])
  })
})

describe('money', () => {
  const buys = (calls: { path: string }[]) => calls.filter((c) => c.path.endsWith('/buy')).length

  it('sends one purchase request per purchase, and never sends an unclear one again', async () => {
    const ok = fakeCarrier()
    await buyLabel(site({ provider: ok.provider }).payload, { from: shop, to: customer, parcel, reference: 'r' })
    expect(ok.calls.map((c) => c.path.replace(/shp_fake\d+/, 'ID'))).toEqual(['/shipments', '/shipments/ID/buy'])

    const unclear = [fakeCarrier({ hang: (path) => path.endsWith('/buy'), timeoutMs: 30 }), fakeCarrier({ fail: (path) => (path.endsWith('/buy') ? { status: 503, code: 'UNAVAILABLE' } : null) })]
    for (const fake of unclear) {
      await expect(buyLabel(site({ provider: fake.provider }).payload, { from: shop, to: customer, parcel, reference: 'r' })).rejects.toMatchObject({ code: 'MAYBE_BOUGHT' })
      expect(buys(fake.calls)).toBe(1)
    }
  })

  it('buys nothing when the quote fails or offers no allowed rate', async () => {
    const refused = fakeCarrier({ fail: (path) => (path === '/shipments' ? { status: 422, code: 'ADDRESS.VERIFY.FAILURE' } : null) })
    await expect(buyLabel(site({ provider: refused.provider }).payload, { from: shop, to: customer, parcel, reference: 'r' })).rejects.toMatchObject({ code: 'ADDRESS.VERIFY.FAILURE' })
    // Only UPS on offer, and a PO Box takes USPS only: no rate, so no purchase.
    const upsOnly = fakeCarrier({ offer: (r) => r.carrier === 'UPS' })
    await expect(buyLabel(site({ provider: upsOnly.provider }).payload, { from: shop, to: labelAddress(hub), parcel, reference: 'r' })).rejects.toMatchObject({ code: 'NO_RATE' })
    expect([buys(refused.calls), buys(upsOnly.calls)]).toEqual([0, 0])
  })

  it('calls a redirected purchase, or a label with no shipment id, unclear', async () => {
    const replies = [answer(301, { error: { code: 'MOVED' } }), answer(200, { tracking_code: '9400111' })]
    for (const reply of replies) {
      const err = await recording(() => reply).provider.buy(aQuote).catch((e) => e)
      expect([err.code, err.message]).toEqual(['MAYBE_BOUGHT', expect.stringMatching(/may have been bought/)])
    }
  })

  it('reports the price in whole cents, and the rate the carrier charged when it differs from the quote', async () => {
    // 4.35 × 100 is 434.99999999999994 in floating point: it must come out as 435.
    const q = await recording(() => answer(201, { id: 'shp_1', rates: [rate] })).provider.quote({ from: shop, to: customer, parcel, reference: 'r' })
    expect(q.rateCents).toBe(435)
    const charged = { id: 'rate_2', carrier: 'USPS', service: 'Priority', rate: '6.10' }
    const label = await recording(() => answer(200, { id: 'shp_1', tracking_code: '9400111', selected_rate: charged })).provider.buy(q)
    expect([label.service, label.rateCents]).toEqual(['Priority', 610])
  })

  it('quotes only rates whose price passes the same check as the buy reply', async () => {
    const quote = (rates: { id: string; rate: string | number }[]) =>
      recording(() => answer(201, {
        id: 'shp_1',
        rates: rates.map((rate) => ({ ...rate, carrier: 'UPS', service: 'Ground' })),
      })).provider.quote({ from: shop, to: customer, parcel, reference: 'r' })

    await expect(quote([
      { id: 'rate_neg', rate: '-5' },
      { id: 'rate_nan', rate: 'abc' },
      { id: 'rate_hex', rate: '0x10' },
      { id: 'rate_exp', rate: '1e1' },
      { id: 'rate_ok', rate: '7.25' },
    ])).resolves.toMatchObject({ rate: { id: 'rate_ok' }, rateCents: 725 })

    await expect(quote([
      { id: 'rate_neg', rate: '-5' },
      { id: 'rate_precision', rate: '4.355' },
      { id: 'rate_limit', rate: '1000000.00' },
    ])).rejects.toMatchObject({ code: 'NO_RATE' })

    await expect(quote([
      { id: 'rate_numeric', rate: 3.1 },
      { id: 'rate_string', rate: '9.00' },
    ])).resolves.toMatchObject({ rate: { id: 'rate_numeric' }, rateCents: 310 })
  })

  it('says so when the carrier rejects a refund', async () => {
    const fake = fakeCarrier({ refund: 'rejected' })
    expect(await refund(site({ provider: fake.provider }).payload, 'shp_1')).toBe('rejected')
  })
})

describe('secrets', () => {
  it('refuses redirects without following them', async () => {
    const operations = [
      { call: (p: ReturnType<typeof easyPost>) => p.buy(aQuote), code: 'MAYBE_BOUGHT' },
      { call: (p: ReturnType<typeof easyPost>) => p.refund(aQuote.shipmentId), code: 'MAYBE_REFUNDED' },
      { call: (p: ReturnType<typeof easyPost>) => p.quote({ from: shop, to: customer, parcel, reference: 'r' }), code: 'HTTP_ERROR' },
      { call: (p: ReturnType<typeof easyPost>) => p.verify(customer), code: 'HTTP_ERROR' },
    ]
    for (const { call, code } of operations) {
      const { provider, sent } = recording(() => new Response(null, { status: 301, headers: { Location: 'https://example.test/redirect' } }))
      await expect(call(provider)).rejects.toMatchObject({ code })
      expect(sent).toHaveLength(1)
      expect(sent[0]!.init.redirect).toBe('manual')
    }
  })

  it('keeps unsafe carrier codes and free text out of errors and webhook logs', async () => {
    const fake = fakeCarrier()
    const code = 'person@example.test'
    const message = 'Address refused for A Made-Up Person'
    const { provider } = recording(() => answer(422, { error: { code, message } }))
    await expect(provider.verify(customer)).rejects.toMatchObject({
      status: 422, code: 'unknown', message: 'EasyPost refused (HTTP 422).',
    })
    const { payload, logged } = site({ provider: fake.provider, handlers: [
      { owner: 'orders', onTracker: async () => { await provider.verify(customer); return 'handled' } },
    ] })
    const raw = trackerAt(ago(0))
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([500, { error: 'Handler failed' }])
    expect(logged).toEqual([[expect.objectContaining({ err: { name: 'CarrierError' } })]])
  })

  it('keeps the key and the webhook secret out of the provider object and the site’s config', () => {
    const provider = easyPost({ apiKey: KEY, webhookSecret: SECRET })
    const { config } = site({ provider })
    for (const shown of [inspect(provider, { depth: 10, showHidden: true }), inspect(config, { depth: 10, showHidden: true }), JSON.stringify(config)]) {
      for (const secret of [KEY, KEY_SENT, SECRET]) expect(shown).not.toContain(secret)
    }
  })

  it('sends the key only to EasyPost, in the Authorization header, whatever the shipment id says', async () => {
    const { provider, sent } = recording((url) => {
      if (url.endsWith('/shipments')) return answer(200, { id: 'shp_1', rates: [rate] })
      if (url.endsWith('/refund')) return answer(200, { refund_status: 'submitted' })
      return answer(200, { id: 'shp_1', tracking_code: '9400111' })
    })
    const oddId = 'shp_1/../../../elsewhere?to=x#y'
    await provider.verify(customer)
    await provider.quote({ from: shop, to: customer, parcel, reference: 'r' })
    await provider.buy({ ...aQuote, shipmentId: oddId })
    await provider.refund(oddId)
    expect(sent.map((s) => new URL(s.url)).map((u) => [u.origin, u.pathname, u.search, u.hash])).toEqual([
      ['https://api.easypost.com', '/v2/addresses', '', ''],
      ['https://api.easypost.com', '/v2/shipments', '', ''],
      ['https://api.easypost.com', `/v2/shipments/${encodeURIComponent(oddId)}/buy`, '', ''],
      ['https://api.easypost.com', `/v2/shipments/${encodeURIComponent(oddId)}/refund`, '', ''],
    ])
    for (const { url, init } of sent) {
      // The purchase also carries the quote's Idempotency-Key (buy once), which holds no secret.
      const extra = url.endsWith('/buy') ? { 'Idempotency-Key': expect.any(String) } : {}
      expect(init.headers).toEqual({ Authorization: `Basic ${KEY_SENT}`, 'Content-Type': 'application/json', ...extra })
      expect(JSON.stringify(init.headers)).not.toContain(KEY)
      expect(url + String(init.body)).not.toContain(KEY)
    }
  })

  it('keeps the key out of every error, even when the failure itself repeats it', async () => {
    const echo = `could not send Authorization: Basic ${KEY_SENT} for ${KEY}`
    const failing = [
      recording(() => Promise.reject(new TypeError(echo))).provider,
      recording(() => answer(401, { error: { code: 'APIKEY.INACTIVE', message: echo } })).provider,
    ]
    for (const provider of failing) {
      const calls = [() => provider.verify(customer), () => provider.quote({ from: shop, to: customer, parcel, reference: 'r' }), () => provider.buy(aQuote), () => provider.refund('shp_1')]
      for (const call of calls) {
        const err = await call().then(() => null, (e) => e as Error)
        expect(err).toBeInstanceOf(Error)
        const shown = [err!.message, err!.stack, inspect(err, { depth: 10, showHidden: true }), JSON.stringify(err)].join('\n')
        for (const secret of [KEY, KEY_SENT, SECRET]) expect(shown).not.toContain(secret)
      }
    }
  })

  it('logs only the kind of error when a webhook handler fails, and answers with no detail', async () => {
    const fake = fakeCarrier()
    const failing: ShippingHandler = { owner: 'orders', onTracker: async ({ event }) => {
      const error = new TypeError(`couldn't save ${event.tracking} for A Made-Up Person, 1 Example St`)
      error.name = 'person@example.test'
      throw error
    } }
    const { payload, logged } = site({ provider: fake.provider, handlers: [failing] })
    const raw = trackerAt(ago(0))
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([500, { error: 'Handler failed' }])
    expect(logged).toHaveLength(1)
    expect(logged).toEqual([[expect.objectContaining({ err: { name: 'TypeError' } })]])
    const shown = inspect(logged, { depth: 10 })
    for (const detail of ['9400', 'Made-Up Person', 'Example St', 'person@example.test', SECRET]) expect(shown).not.toContain(detail)
    // A refused body gets no hint of what a good signature looks like.
    expect(await post(payload, raw, { 'x-hmac-signature': 'hmac-sha256-hex=00' })).toEqual([401, { error: 'Unauthorized' }])
  })
})

describe('the webhook fails closed', () => {
  const counting = () => {
    const got: string[] = []
    const handler: ShippingHandler = { owner: 'orders', onTracker: async ({ event }) => (got.push(event.createdAt), 'handled') }
    return { got, handler }
  }

  it('answers 503 for a provider with no webhook, or one not configured, even if its check says yes', async () => {
    const { got, handler } = counting()
    const base = fakeCarrier().provider
    const providers = [{ ...base, webhook: undefined }, { ...base, webhook: { ...base.webhook!, configured: false, verify: () => true } }]
    for (const provider of providers) {
      const { payload } = site({ provider, handlers: [handler] })
      expect(await post(payload, trackerAt(ago(0)))).toEqual([503, { error: 'Not configured' }])
    }
    expect(got).toEqual([])
  })

  it('keeps to the site’s own age limit, and to ten minutes ahead', async () => {
    const { got, handler } = counting()
    const fake = fakeCarrier()
    const send = (payload: Payload, raw: string) => post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })
    const oneDay = site({ provider: fake.provider, handlers: [handler], maxEventAgeDays: 1 }).payload
    expect(await send(oneDay, trackerAt(ago(2 * DAY)))).toEqual([200, { result: 'too-old' }])
    expect(await send(oneDay, trackerAt(ago(12 * HOUR)))).toEqual([200, { result: 'handled' }])
    const sevenDays = site({ provider: fake.provider, handlers: [handler] }).payload
    expect(await send(sevenDays, trackerAt(ago(7 * DAY + HOUR)))).toEqual([200, { result: 'too-old' }])
    expect(await send(sevenDays, trackerAt(ago(7 * DAY - HOUR)))).toEqual([200, { result: 'handled' }])
    expect(await send(sevenDays, trackerAt(ago(-11 * MINUTE)))).toEqual([200, { result: 'too-new' }])
    expect(await send(sevenDays, trackerAt(ago(-5 * MINUTE)))).toEqual([200, { result: 'handled' }])
    expect(got).toHaveLength(3)
  })

  it('ignores a signed event whose date can’t be read', async () => {
    const { got, handler } = counting()
    const fake = fakeCarrier()
    const { payload } = site({ provider: fake.provider, handlers: [handler] })
    const raw = trackerAt('not a date')
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([200, { result: 'too-old' }])
    expect(got).toEqual([])
  })
})

describe('one collection of its own', () => {
  it('adds its purchases collection, one endpoint and its own settings, and leaves the site’s collections, globals and endpoints as they were', () => {
    const collections = [{ slug: 'orders', fields: [] }]
    const globals = [{ slug: 'settings', fields: [] }]
    const mine = { path: '/mine', method: 'get' as const, handler: async () => new Response('ok') }
    const { config } = site({ provider: fakeCarrier().provider }, { collections, globals, endpoints: [mine], custom: { other: 1 } })
    expect([config.collections!.slice(0, -1), config.globals]).toEqual([collections, globals])
    // The purchases record holds no name or address, and every access rule answers no.
    const purchases = config.collections!.at(-1)!
    expect([purchases.slug, purchases.fields.map((f) => (f as Doc).name)]).toEqual(['shipping-purchases', ['quoteKey', 'status', 'shipmentId', 'label']])
    for (const rule of ['read', 'create', 'update', 'delete'] as const) expect((purchases.access![rule] as () => boolean)(), rule).toBe(false)
    expect(config.endpoints!.map((e) => [e.path, e.method])).toEqual([['/mine', 'get'], ['/easypost/webhook', 'post']])
    expect(Object.keys(config.custom!).sort()).toEqual(['other', 'shipping'])
  })
})

describe('purchase claim failures', () => {
  it('keeps the quote locked after an unreadable 422', async () => {
    const replies = [
      () => new Response('{', { status: 422 }),
      () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('body read failed')) } }), { status: 422 }),
    ]
    for (const reply of replies) {
      const { provider, sent } = recording(reply)
      const { payload, rows } = site({ provider })
      await expect(buy(payload, aQuote)).rejects.toMatchObject({ code: 'MAYBE_BOUGHT' })
      expect(rows.map((row) => row.status)).toEqual(['unknown'])
      await expect(buy(payload, aQuote)).rejects.toMatchObject({ code: 'MAYBE_BOUGHT' })
      expect(sent).toHaveLength(1)
    }
  })

  it('releases the quote after a readable 422 refusal', async () => {
    const { provider, sent } = recording(() => answer(422, { error: { code: 'RATE_INVALID' } }))
    const { payload, rows } = site({ provider })
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(buy(payload, aQuote)).rejects.toMatchObject({ code: 'RATE_INVALID' })
      expect(rows).toEqual([])
    }
    expect(sent).toHaveLength(2)
  })

  it('buys nothing when the claim cannot be checked or a second claim is found', async () => {
    const fake = fakeCarrier()
    for (const duplicate of [false, true]) {
      const { payload, rows } = site({ provider: fake.provider })
      if (duplicate) rows.push({ id: 'other', quoteKey: 'fake:test:shp_1', status: 'buying' })
      // Stand in for a database where the unique index isn't ready yet.
      payload.create = (async ({ data }: Doc) => {
        const row = { ...data, id: 'mine' }
        rows.push(row)
        return row
      }) as unknown as Payload['create']
      if (!duplicate) payload.find = async () => { throw new Error('read failed') }
      await expect(buy(payload, aQuote)).rejects.toMatchObject({ code: duplicate ? 'BUY_IN_PROGRESS' : 'NOT_CLAIMED' })
      expect(rows.map((row) => row.id)).toEqual(duplicate ? ['other'] : [])
    }
    expect(fake.calls).toEqual([])
  })

  it('keeps the claim locked if recording the outcome fails', async () => {
    for (const drop of [false, true]) {
      const fake = fakeCarrier({ drop: (path) => drop && path.endsWith('/buy') })
      const { payload, rows, logged } = site({ provider: fake.provider })
      const q = await quote(payload, { from: shop, to: customer, parcel, reference: 'r' })
      payload.update = async () => {
        const error = new TypeError('write failed for A Made-Up Person, 1 Example St')
        error.name = 'person@example.test'
        throw error
      }
      if (drop) await expect(buy(payload, q)).rejects.toMatchObject({ code: 'MAYBE_BOUGHT', shipmentId: q.shipmentId })
      else expect((await buy(payload, q)).shipmentId).toBe(q.shipmentId)
      expect(rows.map((row) => row.status)).toEqual(['buying'])
      await expect(buy(payload, q)).rejects.toMatchObject({ code: 'BUY_IN_PROGRESS', shipmentId: q.shipmentId })
      expect(fake.calls.filter((call) => call.path.endsWith('/buy'))).toHaveLength(1)
      expect(logged).toEqual([[expect.objectContaining({ err: { name: 'TypeError' } })]])
    }
  })

  it('keeps the claim locked if clearing a refused purchase fails', async () => {
    const fake = fakeCarrier({ fail: (path) => path.endsWith('/buy') ? { status: 422, code: 'SHIPMENT.RATE.INVALID' } : null })
    const { payload } = site({ provider: fake.provider })
    const q = await quote(payload, { from: shop, to: customer, parcel, reference: 'r' })
    payload.delete = async () => { throw new Error('delete failed') }
    await expect(buy(payload, q)).rejects.toMatchObject({ code: 'SHIPMENT.RATE.INVALID' })
    await expect(buy(payload, q)).rejects.toMatchObject({ code: 'BUY_IN_PROGRESS' })
    expect(fake.calls.filter((call) => call.path.endsWith('/buy'))).toHaveLength(1)
  })

  it('refuses a quote with no rate before storing a claim or buying', async () => {
    const fake = fakeCarrier()
    const { payload, rows } = site({ provider: fake.provider })
    await expect(buy(payload, { ...aQuote, rate: { ...rate, id: '' } })).rejects.toMatchObject({ code: 'BAD_QUOTE' })
    expect([rows, fake.calls]).toEqual([[], []])
  })
})

describe('carrier refusals', () => {
  it('refuses every plugin call in production without the site’s go-ahead', async () => {
    const fake = fakeCarrier({ mode: 'production' })
    const { payload, rows } = site({ provider: fake.provider })
    for (const [name, call] of outsideCalls(payload)) await expect(call(), name).rejects.toMatchObject({ code: 'REFUSED' })
    expect([rows, fake.calls]).toEqual([[], []])
  })

  it('forces USPS when the sender uses a PO Box or General Delivery', async () => {
    const fake = fakeCarrier({ offer: (r) => r.service !== 'GroundAdvantage' })
    const { payload } = site({ provider: fake.provider })
    const generalDelivery = labelAddress({ ...hub, kind: 'general-delivery', postalCode: '85701-9999' })
    for (const from of [labelAddress(hub), generalDelivery]) {
      const input = { from, to: customer, parcel, reference: 'r', carrier: 'any' as const }
      expect((await quote(payload, input)).rate.carrier).toBe('USPS')
      expect((await buyLabel(payload, input)).carrier).toBe('USPS')
    }
  })
})

describe('return quotes and parcel refusals', () => {
  it('quotes USPS from the customer to the hub and refuses an unusable hub before sending', async () => {
    const fake = fakeCarrier({ offer: (r) => r.service !== 'GroundAdvantage' })
    const { payload } = site({ provider: fake.provider })
    const streetHub: StoredAddress = { ...hub, kind: 'street', line1: shop.street1 }
    const input = { customer, hub: { address: streetHub }, parcel, reference: 'r' }
    expect((await quoteReturn(payload, input)).rate.carrier).toBe('USPS')
    for (const badHub of [{ address: hub, placeholder: true }, { address: { ...hub, poBox: '' } }]) {
      await expect(quoteReturn(payload, { ...input, hub: badHub })).rejects.toThrow(/go on a label/)
      await expect(buyReturn(payload, { ...input, hub: badHub })).rejects.toThrow(/go on a label/)
    }
    await expect(buyReturn(payload, { ...input, carrier: 'UPS' })).rejects.toMatchObject({ code: 'USPS_ONLY' })
    expect(fake.calls.map((call) => call.path)).toEqual(['/shipments'])
    expect(fake.calls[0]!.body.shipment).toMatchObject({
      from_address: { street1: customer.street1 },
      to_address: { street1: shop.street1 },
    })
  })

  it('refuses a parcel without positive weight before sending anything', async () => {
    const fake = fakeCarrier()
    const { payload, rows } = site({ provider: fake.provider })
    await expect(buyLabel(payload, { from: shop, to: customer, parcel: { weightOz: 0 }, reference: 'r' })).rejects.toMatchObject({ code: 'NO_WEIGHT' })
    expect([rows, fake.calls]).toEqual([[], []])
  })

  it('marks a parcel over 70 pounds as too heavy to mail', () => {
    expect(mailability({ ...parcel, weightOz: 70 * 16 }).mailable).toBe(true)
    expect(mailability({ ...parcel, weightOz: 70 * 16 + 1 })).toEqual({
      mailable: false,
      notes: ['over 70 lb: too heavy to mail'],
    })
  })

  it('changes the address key when the delivery address changes', () => {
    const key = addressKey(customer)
    expect(key).toMatch(/^[0-9a-f]{16}$/)
    expect(addressKey({ ...customer, street1: '  1  EXAMPLE ST ', phone: '555-0100' })).toBe(key)
    expect(addressKey({ ...customer, street1: '3 Example St' })).not.toBe(key)
  })
})

describe('webhook dispatch', () => {
  it('ignores a correctly signed JSON null body', async () => {
    const fake = fakeCarrier()
    const { payload, logged } = site({ provider: fake.provider })
    const raw = 'null'
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([200, { result: 'ignored' }])
    expect(logged).toEqual([])
  })

  it('verifies before parsing and ignores signed invalid JSON', async () => {
    const fake = fakeCarrier()
    const parsed: string[] = []
    const handled: string[] = []
    const hook = fake.provider.webhook!
    const provider = { ...fake.provider, webhook: { ...hook, parse: (raw: string) => (parsed.push(raw), hook.parse(raw)) } }
    const { payload } = site({ provider, handlers: [{ owner: 'orders', onTracker: async ({ event }) => (handled.push(event.id), 'handled') }] })
    expect(await post(payload, trackerAt(ago(0)))).toEqual([401, { error: 'Unauthorized' }])
    expect(parsed).toEqual([])
    const malformed = '{'
    expect(await post(payload, malformed, { 'x-hmac-signature': fake.sign(malformed) })).toEqual([200, { result: 'ignored' }])
    expect(parsed).toEqual([malformed])
    expect(handled).toEqual([])
  })

  it('marks webhook replies as no-store', async () => {
    const fake = fakeCarrier()
    const { payload } = site({ provider: fake.provider })
    const endpoint = (payload.config.endpoints as Doc[]).at(-1)!
    const raw = trackerAt(ago(0))
    const res: Response = await endpoint.handler({
      payload, text: async () => raw, headers: new Headers({ 'x-hmac-signature': fake.sign(raw) }),
    } as unknown as PayloadRequest)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('reads registered handlers at dispatch and stops at the first claim or failure', async () => {
    const fake = fakeCarrier()
    const called: string[] = []
    let result: unknown = 'unknown'
    const { payload, config } = site({ provider: fake.provider, handlers: [
      { owner: 'option', onTracker: async () => (called.push('option'), result as never) },
    ] })
    config.custom!.shippingHandlers = [
      { owner: 'first', onTracker: async () => (called.push('first'), 'unknown') },
      { owner: 'second', onTracker: async () => (called.push('second'), 'handled') },
      { owner: 'last', onTracker: async () => (called.push('last'), 'handled') },
    ]
    const raw = trackerAt(ago(0))
    const send = () => post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })
    expect(await send()).toEqual([200, { result: 'handled' }])
    expect(called).toEqual(['option', 'first', 'second'])
    called.length = 0
    result = true
    expect(await send()).toEqual([500, { error: 'Handler failed' }])
    expect(called).toEqual(['option'])
  })
})

describe('carrier reply and setup validation', () => {
  it.each(['A Made-Up Person, 1 Example St', '', 123, 'a'.repeat(81)])('refuses an invalid shipment id at quote time (%j)', async (id) => {
    const { provider, sent } = recording(() => answer(200, { id, rates: [rate] }))
    const { payload, rows } = site({ provider })
    await expect(buyLabel(payload, { from: shop, to: customer, parcel, reference: 'r' })).rejects.toMatchObject({
      code: 'BAD_REPLY',
      shipmentId: undefined,
      message: 'EasyPost’s quote reply had an invalid shipment id. Nothing was bought.',
    })
    expect(sent).toHaveLength(1)
    expect(rows).toEqual([])
  })

  it.each([{ carrier: {} }, { id: 'rate 1' }, { id: 123 }])('skips an invalid quote rate with %j', async (fields) => {
    const valid = { ...rate, id: 'rate_2' }
    const { provider } = recording(() => answer(200, { id: aQuote.shipmentId, rates: [{ ...rate, ...fields }, valid] }))
    await expect(provider.quote({ from: shop, to: customer, parcel, reference: 'r', carrier: 'USPS' })).resolves.toMatchObject({ rate: valid })
  })

  it.each(['.CODE', 'CODE.', 'A..B', 'a'.repeat(61), 'free text, here'])('rejects malformed carrier code %j', async (code) => {
    const { provider } = recording(() => answer(422, { error: { code } }))
    await expect(provider.verify(customer)).rejects.toMatchObject({ code: 'unknown' })
  })

  it.each(['A.Made-Up.Person.1.Example.St', 'A'.repeat(31) + '.B'])('omits out-of-bounds carrier code %j from HTTP errors', async (code) => {
    const { provider } = recording(() => answer(422, { error: { code } }))
    await expect(provider.verify(customer)).rejects.toMatchObject({
      code: 'unknown', message: 'EasyPost refused (HTTP 422).',
    })
  })

  it.each(['SHIPMENT.POSTAGE.FAILURE', 'E.ADDRESS.NOT_FOUND'])('preserves EasyPost code %s in HTTP errors', async (code) => {
    const { provider } = recording(() => answer(422, { error: { code } }))
    await expect(provider.verify(customer)).rejects.toMatchObject({
      code, message: `EasyPost refused (HTTP 422, ${code}).`,
    })
  })

  it.each(['buy_in_progress', 'maybe_bought'])('prefixes lowercase reserved carrier code %s', async (code) => {
    const { provider } = recording(() => answer(422, { error: { code } }))
    await expect(provider.buy(aQuote)).rejects.toMatchObject({ code: 'CARRIER_' + code })
  })

  it.each<[string, { id: string; tracking_code: string } & Record<string, unknown>]>([
    ['shipment id', { id: 'reply id, invalid', tracking_code: 'TRACKING_123' }],
    ['tracking code', { id: 'shp_reply', tracking_code: 'invalid tracking' }],
    ...Object.entries({
      'JavaScript label URL': { postage_label: { label_url: 'javascript:alert(1)' } },
      'HTTP label URL': { postage_label: { label_url: 'http://x.example/a' } },
      'malformed label URL': { postage_label: { label_url: '/label' } },
      'object tracker URL': { tracker: { public_url: {} } },
      'label URL with credentials': { postage_label: { label_url: 'https://name:password@x.example/label' } },
      'tracker URL with a non-default port': { tracker: { public_url: 'https://x.example:8443/track' } },
      'object carrier': { selected_rate: { ...rate, carrier: {} } },
      'carrier with spaces': { selected_rate: { ...rate, carrier: 'US Postal' } },
      'long carrier': { selected_rate: { ...rate, carrier: 'A'.repeat(61) } },
      'non-numeric rate': { selected_rate: { ...rate, rate: 'abc' } },
      'hex rate': { selected_rate: { ...rate, rate: '0x10' } },
      'exponent rate': { selected_rate: { ...rate, rate: '1e300' } },
      'rate with whitespace': { selected_rate: { ...rate, rate: '16.00\n' } },
      'rate with a plus sign': { selected_rate: { ...rate, rate: '+7' } },
      'numeric sub-cent rate': { selected_rate: { ...rate, rate: 1.005 } },
      'rate at the upper limit': { selected_rate: { ...rate, rate: '1000000.00' } },
      'negative rate': { selected_rate: { ...rate, rate: '-5' } },
      'negative sub-cent rate': { selected_rate: { ...rate, rate: '-0.001' } },
      'null rate': { selected_rate: { ...rate, rate: null } },
      'infinite rate': { selected_rate: { ...rate, rate: 'Infinity' } },
      'object service': { selected_rate: { ...rate, service: {} } },
      'long service': { selected_rate: { ...rate, service: 'A'.repeat(61) } },
      'service with a control character': { selected_rate: { ...rate, service: 'Ground\u0085Advantage' } },
      'non-boolean fake flag': { selected_rate: { ...rate, fake: 'false' } },
    }).map(([field, fields]): [string, { id: string; tracking_code: string } & Record<string, unknown>] => [
      field, { id: 'shp_reply', tracking_code: 'TRACKING_123', ...fields },
    ]),
  ])('keeps the quote locked after a 200 buy reply with an invalid %s', async (_field, body) => {
    const { provider, sent } = recording(() => answer(200, body))
    const { payload, rows } = site({ provider })
    const purchase = buy(payload, aQuote)
    await expect(purchase).rejects.toMatchObject({
      code: 'MAYBE_BOUGHT', shipmentId: aQuote.shipmentId,
      message: expect.stringContaining(aQuote.shipmentId),
    })
    await expect(purchase).rejects.not.toThrow(body.id)
    await expect(purchase).rejects.not.toThrow(body.tracking_code)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'unknown', shipmentId: aQuote.shipmentId })
    expect(rows[0]!.label).toBeFalsy()
    const retry = buy(payload, aQuote)
    await expect(retry).rejects.toMatchObject({ code: 'MAYBE_BOUGHT', shipmentId: aQuote.shipmentId })
    await expect(retry).rejects.not.toThrow(body.id)
    await expect(retry).rejects.not.toThrow(body.tracking_code)
    expect(sent).toHaveLength(1)
  })

  it.each([
    ['HTTPS URLs', { label_url: 'https://x.example/label' }, { public_url: 'https://x.example/track' }, 'https://x.example/label', 'https://x.example/track'],
    ['no tracker URL', { label_url: 'https://x.example/label' }, {}, 'https://x.example/label', undefined],
    ['null URLs', { label_url: null }, { public_url: null }, undefined, undefined],
  ])('stores a bought label with %s', async (_name, postage_label, tracker, labelUrl, trackerUrl) => {
    const { provider } = recording(() => answer(200, { id: aQuote.shipmentId, tracking_code: 'TRACKING_123', postage_label, tracker }))
    const { payload, rows } = site({ provider })
    const label = await buy(payload, aQuote)
    expect(label).toMatchObject({ labelUrl, trackerUrl, carrier: rate.carrier, rateCents: 435 })
    expect(rows[0]).toMatchObject({ status: 'bought', label })
  })

  it.each([['16.00', 1600], ['7', 700], [0.29, 29], [999999.99, 99999999]])('converts a buy rate of %j to %i cents', async (price, rateCents) => {
    const labelUrl = 'https://x.example:443/label'
    const { provider } = recording(() => answer(200, {
      id: aQuote.shipmentId, tracking_code: 'TRACKING_123', selected_rate: { ...rate, rate: price },
      postage_label: { label_url: labelUrl },
    }))
    await expect(provider.buy(aQuote)).resolves.toMatchObject({ rateCents, labelUrl })
  })

  it('buys a label with no carrier in the selected rate', async () => {
    const { provider } = recording(() => answer(200, {
      id: aQuote.shipmentId, tracking_code: 'TRACKING_123', selected_rate: { rate: '0', service: rate.service },
    }))
    await expect(provider.buy(aQuote)).resolves.toMatchObject({ carrier: undefined, rateCents: 0 })
  })

  it('treats a carrier using a plugin code as an ordinary refusal and frees the quote', async () => {
    const reserved = ['BUY_IN_PROGRESS', 'NOT_CLAIMED', 'REFUSED', 'MAYBE_BOUGHT', 'MAYBE_REFUNDED', 'NO_KEY', 'BAD_QUOTE', 'USPS_ONLY', 'NETWORK', 'TIMEOUT', 'HTTP_ERROR', 'BAD_REPLY', 'NO_WEIGHT', 'NO_RATE']
    let code = ''
    const { provider, sent } = recording(() => code
      ? answer(422, { error: { code } })
      : answer(200, { id: 'shp_1', tracking_code: '9400111' }))
    const { payload, rows } = site({ provider })
    for (const reservedCode of reserved) {
      code = reservedCode
      await expect(buy(payload, aQuote)).rejects.toMatchObject({ status: 422, code: 'CARRIER_' + code })
      expect(rows).toEqual([])
    }
    code = ''
    await expect(buy(payload, aQuote)).resolves.toMatchObject({ shipmentId: aQuote.shipmentId })
    expect(sent).toHaveLength(reserved.length + 1)
  })

  it.each([409, 499])('keeps the quote locked after a readable HTTP %i', async (status) => {
    const { provider, sent } = recording(() => answer(status, { error: { code: 'REQUEST.INTERRUPTED' } }))
    const { payload, rows } = site({ provider })
    await expect(buy(payload, aQuote)).rejects.toMatchObject({ code: 'MAYBE_BOUGHT' })
    expect(rows.map((row) => row.status)).toEqual(['unknown'])
    await expect(buy(payload, aQuote)).rejects.toMatchObject({ code: 'MAYBE_BOUGHT' })
    expect(sent).toHaveLength(1)
  })

  it.each([{}, { refund_status: 'lol' }, { refund_status: { a: 1 } }])('reports an unknown refund outcome for %j', async (body) => {
    const { provider } = recording(() => answer(200, body))
    await expect(provider.refund(aQuote.shipmentId)).rejects.toMatchObject({ code: 'MAYBE_REFUNDED', shipmentId: aQuote.shipmentId })
  })

  it.each(['submitted', 'refunded', 'rejected', 'not_applicable'])('returns the valid refund status %s', async (status) => {
    const { provider } = recording(() => answer(200, { refund_status: status }))
    await expect(provider.refund(aQuote.shipmentId)).resolves.toBe(status)
  })

  it.each([
    ['object tracking_code', {}, { tracking_code: {} }],
    ['numeric tracking_code', {}, { tracking_code: 123 }],
    ['object id', { id: {} }, {}],
    ['object status', {}, { status: {} }],
    ['unknown tracker status', {}, { status: 'unsupported' }],
    ['numeric tracker carrier', {}, { carrier: 123 }],
    ['tracker carrier with spaces', {}, { carrier: 'US Postal' }],
    ['tracker public_url with credentials', {}, { public_url: 'https://name@x.example/track' }],
    ['tracker public_url with a non-default port', {}, { public_url: 'https://x.example:8443/track' }],
    ['refund tracking_code with spaces', { description: 'refund.successful' }, { object: 'Refund', status: 'refunded', tracking_code: '9400 abc' }],
    ['object tracker public_url', {}, { public_url: {} }],
    ['empty tracking_code', {}, { tracking_code: '' }],
    ['tracking_code with spaces', {}, { tracking_code: '9400 abc' }],
    ['tracking_code with unsupported characters', {}, { tracking_code: '9400.abc' }],
    ['tracking_code over 80 characters', {}, { tracking_code: 'A'.repeat(81) }],
    ['tracker public_url with JavaScript scheme', {}, { public_url: 'javascript:alert(1)' }],
    ['tracker public_url with HTTP scheme', {}, { public_url: 'http://x.example/a' }],
    ['malformed tracker public_url', {}, { public_url: '/track' }],
    ['out-of-range numeric created_at', { created_at: 1e20 }, {}],
  ])('ignores a signed webhook with %s', async (_name, bodyFields, resultFields) => {
    const fake = fakeCarrier()
    const handled: string[] = []
    const { payload } = site({ provider: fake.provider, handlers: [
      { owner: 'orders', onTracker: async ({ event }) => (handled.push(event.id), 'handled') },
      { owner: 'refunds', onRefund: async ({ event }) => (handled.push(event.id), 'handled') },
    ] })
    const body = JSON.parse(trackerAt(ago(0)))
    const raw = JSON.stringify({ ...body, ...bodyFields, result: { ...body.result, ...resultFields } })
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([200, { result: 'ignored' }])
    expect(handled).toEqual([])
  })

  it('dispatches a signed tracker with both optional fields omitted', async () => {
    const fake = fakeCarrier()
    const handled: unknown[] = []
    const { payload } = site({ provider: fake.provider, handlers: [
      { owner: 'orders', onTracker: async ({ event }) => (handled.push(event), 'handled') },
    ] })
    const body = JSON.parse(trackerAt(ago(0)))
    delete body.result.carrier
    const raw = JSON.stringify(body)
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([200, { result: 'handled' }])
    expect(handled).toEqual([expect.objectContaining({ carrier: null, publicUrl: null })])
  })

  it.each([
    ['null carrier', null, 'https://x.example/track'],
    ['null public URL', 'USPS', null],
    ['both optional fields null', null, null],
  ])('dispatches a signed tracker with %s', async (_name, carrier, publicUrl) => {
    const fake = fakeCarrier()
    const handled: unknown[] = []
    const { payload } = site({ provider: fake.provider, handlers: [
      { owner: 'orders', onTracker: async ({ event }) => (handled.push(event), 'handled') },
    ] })
    const body = JSON.parse(trackerAt(ago(0)))
    const tracking = 'a-_' + '1'.repeat(77)
    Object.assign(body.result, { carrier, public_url: publicUrl, tracking_code: tracking })
    const raw = JSON.stringify(body)
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([200, { result: 'handled' }])
    expect(handled).toEqual([expect.objectContaining({ carrier, publicUrl, tracking: tracking.toUpperCase() })])
  })

  it('passes a valid numeric webhook timestamp to handlers as an ISO string', async () => {
    const fake = fakeCarrier()
    const handled: string[] = []
    const { payload } = site({ provider: fake.provider, handlers: [
      { owner: 'orders', onTracker: async ({ event }) => (handled.push(event.createdAt), 'handled') },
    ] })
    const createdAt = new Date(ago(0))
    const raw = JSON.stringify({ ...JSON.parse(trackerAt(ago(0))), created_at: createdAt.getTime() })
    expect(await post(payload, raw, { 'x-hmac-signature': fake.sign(raw) })).toEqual([200, { result: 'handled' }])
    expect(handled).toEqual([createdAt.toISOString()])
  })

  it.each([true, false, 'yes', {}, 1])('rejects beforeExternalCall value %j at setup', (value) => {
    expect(() => site({ provider: fakeCarrier().provider, beforeExternalCall: value as unknown as ShippingOptions['beforeExternalCall'] })).toThrow(/beforeExternalCall/)
  })
})
