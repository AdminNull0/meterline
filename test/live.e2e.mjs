// Live end-to-end check against a running Meterline server + both FNN testnet nodes.
//   node test/live.e2e.mjs [baseUrl=http://127.0.0.1:8787]
// Makes REAL Fiber payments on CKB testnet (a few hundredths of a CKB each).
const BASE = process.argv[2] || 'http://127.0.0.1:8787'
const j = (r) => r.json()
const post = (p, body, headers = {}) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const ok = (cond, msg) => { if (!cond) { console.error('FAIL', msg); process.exit(1) } console.log('ok  ', msg) }

const health = await fetch(BASE + '/api/health').then(j)
ok(health.ready, 'both nodes online and a ChannelReady channel exists')

const body = { prompt: 'In two sentences: why do card fees make $0.001 payments impossible?', tier: 'quick' }
const r1 = await post('/v1/answer', body)
const c = await r1.json()
ok(r1.status === 402 && c.payment?.invoice?.startsWith('fibt'), `402 with Fiber invoice (${c.payment?.amount_shannons} shannons)`)
ok(r1.headers.get('www-authenticate')?.startsWith('Fiber invoice='), 'WWW-Authenticate: Fiber header present')

const early = await post('/v1/answer', body, { authorization: `Fiber ${c.payment.payment_hash}` })
ok(early.status === 402 && (await early.json()).error === 'not_paid', 'proof before paying is rejected (not_paid)')

const t0 = Date.now()
const pay = await post('/api/wallet/pay', { payment_hash: c.payment.payment_hash })
const pj = await pay.json()
ok(pay.status === 200 && pj.status === 'Success', `Fiber payment Success in ${pj.pay_ms} ms (fee ${pj.fee_shannons})`)

const mismatch = await post('/v1/answer', { ...body, prompt: body.prompt + ' (and more)' }, { authorization: `Fiber ${c.payment.payment_hash}` })
ok(mismatch.status === 409 && (await mismatch.json()).error === 'body_mismatch', 'paid proof cannot be reused for a different request')

const r2 = await post('/v1/answer', body, { authorization: `Fiber ${c.payment.payment_hash}` })
const a = await r2.json()
ok(r2.status === 200 && a.answer?.length > 20, `answer delivered after payment (${a.model}, ${Date.now() - t0} ms total)`)

const replay = await post('/v1/answer', body, { authorization: `Fiber ${c.payment.payment_hash}` })
ok(replay.status === 409 && (await replay.json()).error === 'already_used', 'replay of a used payment is rejected')

const rec = await fetch(BASE + '/api/receipts').then(j)
ok(rec.receipts.some((x) => x.payment_hash === c.payment.payment_hash), 'receipt recorded in the ledger')
console.log(JSON.stringify({ payment_hash: c.payment.payment_hash, amount_shannons: c.payment.amount_shannons, pay_ms: pj.pay_ms }))
