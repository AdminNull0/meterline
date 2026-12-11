import test from 'node:test'
import assert from 'node:assert/strict'
import { fingerprint, parseProof, meterline402 } from '../sdk/meterline-402.mjs'
import { quote, validateAsk, cardFeeUsd } from '../server/pricing.mjs'
import { openDb, invoiceStore, limiter } from '../server/db.mjs'
import { ckbToShannons, shannonsToCkb } from '../server/fiber.mjs'

const H = '0x' + 'ab'.repeat(32)

test('fingerprint is key-order independent and content sensitive', () => {
  assert.equal(fingerprint({ a: 1, b: 'x' }), fingerprint({ b: 'x', a: 1 }))
  assert.notEqual(fingerprint({ prompt: 'a' }), fingerprint({ prompt: 'b' }))
})

test('parseProof accepts only Fiber <32-byte hash>', () => {
  assert.equal(parseProof({ authorization: `Fiber ${H}` }), H)
  assert.equal(parseProof({ authorization: `Bearer ${H}` }), null)
  assert.equal(parseProof({ authorization: 'Fiber 0x1234' }), null)
  assert.equal(parseProof({}), null)
})

test('pricing: base fee + per 500 chars, deep costs more', () => {
  assert.equal(quote({ prompt: 'hi' }).shannons, 7_000_000n)
  assert.equal(quote({ prompt: 'x'.repeat(501) }).shannons, 9_000_000n)
  assert.ok(quote({ prompt: 'hi', tier: 'deep' }).shannons > quote({ prompt: 'hi' }).shannons)
})

test('validateAsk rejects empty, oversized, unknown fields and tiers', () => {
  assert.equal(validateAsk({ prompt: 'ok' }), null)
  assert.match(validateAsk({ prompt: '' }), /required/)
  assert.match(validateAsk({ prompt: 'x'.repeat(4001) }), /longer/)
  assert.match(validateAsk({ prompt: 'x', tier: 'max' }), /tier/)
  assert.match(validateAsk({ prompt: 'x', model: 'gpt' }), /unexpected/)
})

test('CKB unit conversion is exact', () => {
  assert.equal(ckbToShannons('0.07'), 7_000_000n)
  assert.equal(shannonsToCkb(190_000_000_000n), '1900')
  assert.equal(shannonsToCkb(7_000_000n), '0.07')
})

test('card fee model: $0.30 + 2.9%', () => {
  assert.ok(Math.abs(cardFeeUsd(1) - 0.329) < 1e-9)
})

test('invoice store consumes a payment hash exactly once', () => {
  const s = invoiceStore(openDb(':memory:'))
  s.saveInvoice({ paymentHash: H, invoice: 'fibt1...', amount: 5n, fingerprint: 'f', resource: 'r', expiresAt: Date.now() + 1000 })
  assert.equal(s.consume(H), true)
  assert.equal(s.consume(H), false)
  assert.ok(s.findInvoice(H).consumedAt)
})

test('limiter blocks after max hits in window', () => {
  const allow = limiter(openDb(':memory:'), { windowMs: 60_000, max: 2 })
  assert.equal(allow('k'), true)
  assert.equal(allow('k'), true)
  assert.equal(allow('k'), false)
  assert.equal(allow('other'), true)
})

// Seller-kit decision logic, with an in-process stand-in for the node that records what the
// real FNN returns (shape copied from the RPC docs). The live round-trip is test/live.e2e.mjs.
function fakeNode(statusByHash) {
  let n = 0
  return {
    async newInvoice({ amountShannons }) {
      const hash = '0x' + String(++n).padStart(64, '0')
      statusByHash[hash] = { status: 'Open', amount: amountShannons }
      return { invoice_address: 'fibt-test-' + n, invoice: { data: { payment_hash: hash } } }
    },
    async getInvoice(h) { const s = statusByHash[h]; return { status: s.status, invoice: { amount: '0x' + s.amount.toString(16) } } },
  }
}

test('seller kit: 402 -> not paid -> paid -> replay blocked -> body mismatch blocked', async () => {
  const st = {}
  const kit = meterline402({ fiber: fakeNode(st), store: invoiceStore(openDb(':memory:')), price: () => 10n, resource: 'r' })
  const body = { prompt: 'hello' }
  const c = await kit.handle({}, body, async () => ({ ok: 1 }))
  assert.equal(c.status, 402)
  const hash = c.json.payment.payment_hash
  const auth = { authorization: `Fiber ${hash}` }
  assert.equal((await kit.handle(auth, body, async () => ({}))).json.error, 'not_paid')
  st[hash].status = 'Paid'
  assert.equal((await kit.handle(auth, { prompt: 'other' }, async () => ({}))).json.error, 'body_mismatch')
  const ok = await kit.handle(auth, body, async () => ({ answer: 'yes' }))
  assert.equal(ok.status, 200)
  assert.equal(ok.json.answer, 'yes')
  assert.equal((await kit.handle(auth, body, async () => ({}))).json.error, 'already_used')
})
