import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

import type { LabelAddress } from './address.js'
import { carrierCode, isCarrierCode } from './error-details.js'
import { trackerStatuses } from './types.js'
import type { CarrierProvider, Label, Mode, Parcel, Quote, Rate, RefundEvent, RefundStatus, TrackerEvent, TrackerStatus, Verification } from './types.js'

const API = 'https://api.easypost.com/v2'
/** Every EasyPost call gives up after this long. */
export const CALL_TIMEOUT_MS = 60_000

/** An error from EasyPost or the client, in plain words, with a stable code. Never carries an address or a key. */
export class CarrierError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The carrier's shipment, when the error is about one purchase: what to look up when the outcome is unknown. */
    readonly shipmentId?: string,
  ) {
    super(message)
    this.name = 'CarrierError'
  }
}

/** How to find out what happened to a purchase with no clear answer. */
export const reconcileSteps = (shipmentId: string) => `Look up shipment ${shipmentId} with the carrier. If it has a label, use that label or refund it. If it has none, get a new quote and buy that one.`

/** A purchase whose outcome isn't known: it may have been bought, so nobody should simply buy again. */
export const maybeBought = (why: string, shipmentId: string, carrier = 'EasyPost') =>
  new CarrierError(0, 'MAYBE_BOUGHT', `${carrier}’s answer was unclear (${why}). The label may have been bought anyway. ${reconcileSteps(shipmentId)}`, shipmentId)

const maybeRefunded = (why: string, shipmentId: string) =>
  new CarrierError(0, 'MAYBE_REFUNDED', `EasyPost’s answer was unclear (${why}). Check the shipment’s refund status with the carrier before retrying.`, shipmentId)

const refundStatuses: ReadonlySet<unknown> = new Set<RefundStatus>(['submitted', 'refunded', 'rejected', 'not_applicable'])
const isRefundStatus = (value: unknown): value is RefundStatus => refundStatuses.has(value)

const knownTrackerStatuses: ReadonlySet<unknown> = new Set(trackerStatuses)
const isTrackerStatus = (value: unknown): value is TrackerStatus => knownTrackerStatuses.has(value)

const isIdentifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value)

const isService = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 60 && !/\p{Cc}/u.test(value)

const buyRateCents = (rate: unknown): number | undefined => {
  if (typeof rate !== 'string' && typeof rate !== 'number') return undefined
  // Check decimal precision before rounding away floating-point multiplication error.
  if (!/^[0-9]+(\.[0-9]{1,2})?$/.test(String(rate))) return undefined
  const cents = Math.round(Number(rate) * 100)
  return Number.isSafeInteger(cents) && cents < 100_000_000 ? cents : undefined
}

const isHttpsUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
  } catch {
    return false
  }
}

type BuyReply = {
  id?: unknown
  tracking_code?: unknown
  postage_label?: { label_url?: unknown } | null
  tracker?: { public_url?: unknown } | null
  selected_rate?: { carrier?: unknown; service?: unknown; rate?: unknown; fake?: unknown } | null
}

/** The same quote always gives the same key, and a different shipment or rate gives a different one. */
export const idempotencyKey = (quote: Pick<Quote, 'shipmentId'> & { rate: Pick<Rate, 'id'> }) => createHash('sha256').update(`buy\n${quote.shipmentId}\n${quote.rate.id}`, 'utf8').digest('hex')

export const modeOf = (key?: string | null): Mode | null => (!key ? null : key.startsWith('EZTK') ? 'test' : 'production')

const toEasyPost = (a: LabelAddress) => ({ name: a.name, company: a.company, street1: a.street1, street2: a.street2, city: a.city, state: a.state, zip: a.zip, country: a.country, phone: a.phone })
const parcelBody = (p: Parcel) => ({ weight: p.weightOz, ...(p.lengthIn ? { length: p.lengthIn, width: p.widthIn, height: p.heightIn } : {}) })

/** Ground Advantage first, else the cheapest allowed rate. PO Box and General Delivery take USPS only. */
export function pickRate(rates: Rate[], carrier: 'any' | 'USPS'): Rate | null {
  const allowed = rates.filter((r) => carrier === 'any' || r.carrier.toUpperCase() === 'USPS')
  return allowed.find((r) => r.carrier.toUpperCase() === 'USPS' && r.service === 'GroundAdvantage') ?? [...allowed].sort((a, b) => Number(a.rate) - Number(b.rate))[0] ?? null
}

/**
 * EasyPost, by plain REST (no SDK). The site reads its environment and passes the key and the webhook secret in:
 * the plugin reads no environment. A test key (EZTK…) makes free test labels; any other key is production.
 */
export function easyPost(opts: { apiKey?: string | null; webhookSecret?: string | null; fetchImpl?: typeof fetch; timeoutMs?: number }): CarrierProvider {
  const key = opts.apiKey ?? null
  const mode = modeOf(key)
  /** Buys and refunds can change postage. A buy also carries the quote's key. */
  const call = async <T>(method: 'GET' | 'POST', path: string, body: unknown, write?: { shipmentId: string; key?: string }): Promise<T> => {
    if (!key) throw new CarrierError(0, 'NO_KEY', 'EasyPost isn’t set up here.')
    const unknown = (why: string, write: { shipmentId: string; key?: string }) => write.key
      ? maybeBought(why, write.shipmentId)
      : maybeRefunded(why, write.shipmentId)
    let res: Response
    try {
      res = await (opts.fetchImpl ?? fetch)(`${API}${path}`, {
        signal: AbortSignal.timeout(opts.timeoutMs ?? CALL_TIMEOUT_MS),
        method,
        redirect: 'manual',
        // EasyPost's documentation (read 2026-11-26) doesn't describe an Idempotency-Key header, so nothing here relies
        // on it being honored: the plugin's own purchase record is what keeps a quote to one purchase.
        headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`, 'Content-Type': 'application/json', ...(write?.key ? { 'Idempotency-Key': write.key } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch (error) {
      const name = (error as Error)?.name
      // A purchase whose request may have left this machine may still have gone through: say so, never "nothing was bought".
      if (write) throw unknown(name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', write)
      if (name !== 'TimeoutError' && name !== 'AbortError') throw new CarrierError(0, 'NETWORK', 'EasyPost couldn’t be reached. Nothing was bought; try again.')
      throw new CarrierError(0, 'TIMEOUT', 'EasyPost didn’t answer in time. Nothing was bought; try again.')
    }
    if (res.status >= 300 && res.status < 400) {
      if (write) throw unknown(`HTTP_${res.status}`, write)
      throw new CarrierError(res.status, 'HTTP_ERROR', `EasyPost returned a redirect (HTTP ${res.status}).`)
    }
    const json = (await res.json().catch(() => null)) as ({ error?: { code?: unknown } } & T) | null
    const readable = json !== null && typeof json === 'object' && !Array.isArray(json)
    if (write && (!readable || res.status >= 500 || [408, 409, 429, 499].includes(res.status) || res.status < 200))
      throw unknown(`HTTP_${res.status}`, write)
    if (!res.ok) {
      const code = carrierCode(json?.error?.code)
      throw new CarrierError(res.status, code ?? 'unknown', `EasyPost refused (HTTP ${res.status}${code ? `, ${code}` : ''}).`)
    }
    if (!readable) throw new CarrierError(res.status, 'BAD_REPLY', 'EasyPost’s reply couldn’t be read. Nothing was bought; try again.')
    return json
  }
  const asLabel = (b: BuyReply, fallback: Rate, shipmentId: string): Label => {
    const { carrier, service, rate, fake } = b.selected_rate ?? fallback
    const labelUrl = b.postage_label?.label_url
    const trackerUrl = b.tracker?.public_url
    const rateCents = buyRateCents(rate)
    if (!isIdentifier(b.id) || !isIdentifier(b.tracking_code) ||
        (labelUrl != null && !isHttpsUrl(labelUrl)) ||
        (trackerUrl != null && !isHttpsUrl(trackerUrl)) ||
        (carrier !== undefined && !isCarrierCode(carrier)) ||
        !isService(service) || (fake !== undefined && typeof fake !== 'boolean') ||
        rateCents === undefined)
      throw maybeBought('INCOMPLETE', shipmentId)
    return {
      shipmentId: b.id, tracking: b.tracking_code, carrier, service, rateCents,
      labelUrl: labelUrl ?? undefined, trackerUrl: trackerUrl ?? undefined, mode: mode!,
      ...(fake ? { fake: true } : {}),
    }
  }
  return {
    name: 'easypost',
    mode,
    verify: async (a): Promise<Verification> => {
      const r = await call<{ street1?: string; zip?: string; verifications?: { delivery?: { success?: boolean; errors?: { code?: string; message?: string }[] } } }>('POST', '/addresses', { address: { ...toEasyPost(a), verify: true } })
      const v = r.verifications?.delivery
      return { ok: Boolean(v?.success), errors: (v?.errors ?? []).map((e) => carrierCode(e.code) ?? 'unknown'), corrected: v?.success && (r.street1 !== a.street1 || r.zip !== a.zip) ? { street1: r.street1, zip: r.zip } : null }
    },
    quote: async (input): Promise<Quote> => {
      if (!(input.parcel.weightOz > 0)) throw new CarrierError(0, 'NO_WEIGHT', 'The parcel needs a weight.')
      const shipment = await call<{ id?: unknown; rates?: Rate[] }>('POST', '/shipments', { shipment: { from_address: toEasyPost(input.from), to_address: toEasyPost(input.to), parcel: parcelBody(input.parcel), reference: input.reference, options: { label_format: 'PDF' } } })
      if (!isIdentifier(shipment.id))
        throw new CarrierError(0, 'BAD_REPLY', 'EasyPost’s quote reply had an invalid shipment id. Nothing was bought.')
      const rates = Array.isArray(shipment.rates) ? shipment.rates.filter((r) => typeof r?.carrier === 'string' && isIdentifier(r.id) && buyRateCents(r.rate) !== undefined) : []
      const rate = pickRate(rates, input.carrier ?? 'any')
      if (!rate) throw new CarrierError(0, 'NO_RATE', input.carrier === 'USPS' ? 'EasyPost offered no USPS rate for this parcel.' : 'EasyPost offered no rate for this parcel.')
      return { shipmentId: shipment.id, rate, rateCents: buyRateCents(rate.rate)!, mode: mode!, ...(rate.fake ? { fake: true } : {}) }
    },
    buy: async (quote) => asLabel(await call('POST', `/shipments/${encodeURIComponent(quote.shipmentId)}/buy`, { rate: { id: quote.rate.id } }, { shipmentId: quote.shipmentId, key: idempotencyKey(quote) }), quote.rate, quote.shipmentId),
    refund: async (shipmentId): Promise<RefundStatus> => {
      const { refund_status: status } = await call<{ refund_status?: unknown }>('POST', `/shipments/${encodeURIComponent(shipmentId)}/refund`, {}, { shipmentId })
      if (!isRefundStatus(status)) throw maybeRefunded('INCOMPLETE', shipmentId)
      return status
    },
    webhook: {
      configured: Boolean(opts.webhookSecret),
      // EasyPost signs the raw body: `X-Hmac-Signature: hmac-sha256-hex=<HMAC>`, the secret NFKD-normalized.
      verify: (raw, headers) => {
        const secret = opts.webhookSecret
        const header = headers.get('x-hmac-signature')
        if (!secret || !header) return false
        const expected = `hmac-sha256-hex=${createHmac('sha256', secret.normalize('NFKD')).update(raw, 'utf8').digest('hex')}`
        const a = Buffer.from(header.trim())
        const b = Buffer.from(expected)
        return a.length === b.length && timingSafeEqual(a, b)
      },
      parse: (raw) => {
        let body: { id?: unknown; created_at?: unknown; description?: string; result?: { object?: string; tracking_code?: unknown; status?: unknown; carrier?: unknown; service?: unknown; public_url?: unknown } } | null
        try {
          body = JSON.parse(raw)
        } catch {
          return null
        }
        if (!body || typeof body.id !== 'string' || !body.id) return null
        const r = body.result
        if (!r || !isIdentifier(r.tracking_code)) return null
        let createdAt = body.created_at
        if (typeof createdAt === 'number') {
          const date = new Date(createdAt)
          if (Number.isNaN(date.getTime())) return null
          createdAt = date.toISOString()
        }
        if (typeof createdAt !== 'string' || !createdAt) return null
        if (/^refund\./.test(body.description ?? '') && r.object === 'Refund' && isRefundStatus(r.status))
          return { refund: { id: body.id, createdAt, tracking: r.tracking_code.toUpperCase(), status: r.status } satisfies RefundEvent }
        if (/^tracker\./.test(body.description ?? '') && r.object === 'Tracker') {
          if (!isTrackerStatus(r.status)) return null
          if (r.carrier != null && !isCarrierCode(r.carrier)) return null
          if (r.service !== undefined && !isService(r.service)) return null
          if (r.public_url != null && !isHttpsUrl(r.public_url)) return null
          return { tracker: { id: body.id, createdAt, tracking: r.tracking_code.toUpperCase(), status: r.status, carrier: r.carrier ?? null, publicUrl: r.public_url ?? null } satisfies TrackerEvent }
        }
        return null
      },
    },
  }
}
