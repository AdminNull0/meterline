// Meterline seller kit: charge per HTTP request over Fiber Network with the HTTP 402 pattern.
//
// Framework-agnostic. Wrap any `async (req, body) => result` handler:
//
//   const paid = meterline402({ fiber, store, price: (body) => 10_000_000n, describe: (b) => 'AI answer' })
//   const out = await paid.handle(req, body, handler)   // -> { status, headers, json }
//
// 1st call (no proof): creates a Fiber invoice on the seller node bound to a fingerprint of the
//   request body and answers 402 with the invoice.
// 2nd call (header `Authorization: Fiber <payment_hash>`): the kit asks the seller node whether that
//   invoice is Paid, checks the fingerprint matches this exact body and that the hash was never used,
//   marks it consumed, then runs the handler. No client-side flag is trusted.
import { createHash } from 'node:crypto'

const HASH_RE = /^0x[0-9a-f]{64}$/

export function fingerprint(body) {
  return createHash('sha256').update(canonical(body)).digest('hex')
}

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}'
  return JSON.stringify(v ?? null)
}

export function parseProof(headers) {
  const h = headers?.authorization || headers?.Authorization || ''
  const m = /^Fiber\s+(0x[0-9a-fA-F]{64})$/.exec(String(h).trim())
  return m ? m[1].toLowerCase() : null
}

/**
 * @param {object} o
 * @param {{ newInvoice: Function, getInvoice: Function }} o.fiber seller node client
 * @param {{ saveInvoice: Function, findInvoice: Function, consume: Function }} o.store persistence
 * @param {(body:any)=>bigint} o.price price in shannons for this body
 * @param {(body:any)=>string} [o.describe] invoice description
 * @param {number} [o.expirySecs]
 * @param {string} [o.resource] logical resource name (e.g. "POST /v1/answer")
 */
export function meterline402({ fiber, store, price, describe = () => 'Meterline request', expirySecs = 600, resource = 'request' }) {
  async function challenge(body) {
    const amount = BigInt(price(body))
    if (amount <= 0n) throw new Error('price must be positive')
    const fp = fingerprint(body)
    const r = await fiber.newInvoice({ amountShannons: amount, description: describe(body).slice(0, 120), expirySecs })
    const paymentHash = r.invoice.data.payment_hash
    const expiresAt = Date.now() + expirySecs * 1000
    store.saveInvoice({ paymentHash, invoice: r.invoice_address, amount, fingerprint: fp, resource, expiresAt })
    return {
      status: 402,
      headers: { 'www-authenticate': `Fiber invoice="${r.invoice_address}", payment_hash="${paymentHash}"` },
      json: {
        error: 'payment_required',
        payment: { network: 'fiber', currency: 'Fibt', invoice: r.invoice_address, payment_hash: paymentHash,
          amount_shannons: amount.toString(), expires_at: new Date(expiresAt).toISOString(), resource },
      },
    }
  }

  async function verify(paymentHash, body) {
    if (!HASH_RE.test(paymentHash)) return { ok: false, code: 'bad_proof' }
    const rec = store.findInvoice(paymentHash)
    if (!rec || rec.resource !== resource) return { ok: false, code: 'unknown_invoice' }
    if (rec.consumedAt) return { ok: false, code: 'already_used' }
    if (rec.fingerprint !== fingerprint(body)) return { ok: false, code: 'body_mismatch' }
    const live = await fiber.getInvoice(paymentHash)
    if (live.status !== 'Paid') return { ok: false, code: 'not_paid', status: live.status }
    if (BigInt(live.invoice.amount) < BigInt(rec.amount)) return { ok: false, code: 'underpaid' }
    if (!store.consume(paymentHash)) return { ok: false, code: 'already_used' }
    return { ok: true, rec }
  }

  return {
    challenge,
    verify,
    async handle(headers, body, handler) {
      const proof = parseProof(headers)
      if (!proof) return challenge(body)
      const v = await verify(proof, body)
      if (!v.ok) {
        const status = v.code === 'not_paid' ? 402 : 409
        return { status, headers: {}, json: { error: v.code, invoice_status: v.status || null } }
      }
      const result = await handler(body, v.rec)
      return { status: 200, headers: {}, json: { ...result, receipt: { payment_hash: proof, amount_shannons: String(v.rec.amount) } } }
    },
  }
}
