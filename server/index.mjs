// Meterline server: pay-per-answer AI over Fiber Network.
//   POST /v1/answer            402-protected (seller kit). 1st call -> invoice, 2nd call with proof -> answer
//   POST /api/wallet/pay       pays an invoice that THIS server issued, from the payer node ("your Fiber node")
//   GET  /api/health           node + channel status (live from both FNN nodes)
//   GET  /api/receipts         latest paid requests (no prompt or answer text is stored)
//   GET  /api/stats            seller revenue, latency, card-fee comparison
//   GET  /api/quote?tier=&chars=
import http from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FiberNode, onchainCapacity, stateName } from './fiber.mjs'
import { openDb, invoiceStore, limiter } from './db.mjs'
import { meterline402 } from '../sdk/meterline-402.mjs'
import { quote, validateAsk, TIERS, cardFeeUsd } from './pricing.mjs'
import { answer } from './ai.mjs'
import { ckbUsd } from './rates.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PORT = Number(process.env.PORT || 8787)
const HOST = process.env.HOST || '127.0.0.1'
const CKB_RPC = process.env.CKB_RPC_URL || 'https://testnet.ckbapp.dev/'
const MAX_BODY = 16 * 1024
const MAX_PAYMENT_SHANNONS = 100_000_000n // safety cap per wallet payment: 1 CKB

const merchant = new FiberNode('merchant', process.env.MERCHANT_RPC || 'http://127.0.0.1:8227')
const payer = new FiberNode('payer', process.env.PAYER_RPC || 'http://127.0.0.1:8237')
const db = openDb(process.env.DB_FILE || path.join(ROOT, 'data', 'meterline.db'))
const store = invoiceStore(db)

const perIp = limiter(db, { windowMs: 60_000, max: 20 })
const payPerIp = limiter(db, { windowMs: 60_000, max: 8 })
const payGlobal = limiter(db, { windowMs: 3_600_000, max: 300 })

const paid = meterline402({
  fiber: merchant,
  store,
  resource: 'POST /v1/answer',
  price: (b) => quote(b).shannons,
  describe: (b) => `Meterline ${quote(b).tier} answer`,
  expirySecs: 600,
})

const insReceipt = db.prepare(`INSERT OR IGNORE INTO receipts (payment_hash, resource, amount, fee, prompt_chars, answer_chars, model, pay_ms, ai_ms, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
const selPayment = db.prepare('SELECT * FROM payments WHERE payment_hash = ?')
const upsertPayment = db.prepare(`INSERT INTO payments (payment_hash, status, fee, error, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?)
                                  ON CONFLICT(payment_hash) DO UPDATE SET status=excluded.status, fee=excluded.fee, error=excluded.error, finished_at=excluded.finished_at`)

// ---------------------------------------------------------------------------------------------
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
}

function send(res, status, json, headers = {}) {
  const body = JSON.stringify(json, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...headers })
  res.end(body)
}

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw Object.assign(new Error('content-type must be application/json'), { status: 415 })
  let size = 0
  const chunks = []
  for await (const c of req) {
    size += c.length
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(c)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }) }
}

// The edge Worker forwards the visitor IP with a shared secret; without the secret the header is ignored.
const EDGE_SECRET = process.env.EDGE_SECRET || ''
const clientIp = (req) => {
  const viaEdge = EDGE_SECRET && req.headers['x-meterline-edge'] === EDGE_SECRET
  return String((viaEdge && req.headers['x-meterline-client']) || req.headers['cf-connecting-ip'] || req.socket.remoteAddress || 'unknown').slice(0, 64)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------------------------------------
async function handleAnswer(req, res) {
  if (!perIp('answer:' + clientIp(req))) return send(res, 429, { error: 'rate_limited' })
  const body = await readJson(req)
  const bad = validateAsk(body)
  if (bad) return send(res, 400, { error: 'invalid_request', detail: bad })
  const out = await paid.handle(req.headers, body, async (b, rec) => {
    const q = quote(b)
    const tier = TIERS[q.tier]
    const ai = await answer(b.prompt, { route: tier.model, maxTokens: tier.maxTokens })
    const p = selPayment.get(rec.paymentHash)
    insReceipt.run(rec.paymentHash, rec.resource, String(rec.amount), p?.fee ?? null, b.prompt.length, ai.text.length, ai.model,
      p && p.finished_at ? p.finished_at - p.started_at : null, ai.ms, Date.now())
    return { answer: ai.text, model: ai.model, tier: q.tier, ai_ms: ai.ms }
  })
  return send(res, out.status, out.json, out.headers)
}

async function handleWalletPay(req, res) {
  const ip = clientIp(req)
  if (!payPerIp('pay:' + ip) || !payGlobal('pay:global')) return send(res, 429, { error: 'rate_limited' })
  const body = await readJson(req)
  const hash = String(body?.payment_hash || '').toLowerCase()
  if (!/^0x[0-9a-f]{64}$/.test(hash)) return send(res, 400, { error: 'invalid_request', detail: 'payment_hash required' })
  const rec = store.findInvoice(hash)
  // The demo wallet only pays invoices issued by this server's own seller endpoint (no arbitrary payouts).
  if (!rec) return send(res, 404, { error: 'unknown_invoice' })
  if (rec.amount > MAX_PAYMENT_SHANNONS) return send(res, 400, { error: 'amount_above_wallet_cap' })
  if (Date.now() > rec.expiresAt) return send(res, 410, { error: 'invoice_expired' })
  const prev = selPayment.get(hash)
  if (prev && prev.status === 'Success') return send(res, 200, { status: 'Success', fee_shannons: prev.fee, pay_ms: prev.finished_at - prev.started_at, reused: true })

  const started = Date.now()
  upsertPayment.run(hash, 'Created', null, null, started, null)
  let p
  try {
    p = await payer.sendPayment(rec.invoice, { timeoutSecs: 60 })
  } catch (e) {
    upsertPayment.run(hash, 'Failed', null, String(e.message).slice(0, 300), started, Date.now())
    return send(res, 502, { error: 'payment_failed', detail: String(e.message).slice(0, 300) })
  }
  let status = p.status
  let fee = p.fee
  let error = p.failed_error || null
  for (let i = 0; i < 60 && (status === 'Created' || status === 'Inflight'); i++) {
    await sleep(500)
    const g = await payer.getPayment(hash)
    status = g.status; fee = g.fee; error = g.failed_error || null
  }
  const finished = Date.now()
  const feeStr = fee !== undefined && fee !== null ? BigInt(fee).toString() : null
  upsertPayment.run(hash, status, feeStr, error, started, finished)
  if (status !== 'Success') return send(res, 502, { error: 'payment_failed', status, detail: error })
  return send(res, 200, { status, fee_shannons: feeStr, pay_ms: finished - started })
}

async function channelView(node) {
  const { channels } = await node.listChannels({})
  return channels.map((c) => ({
    channel_id: c.channel_id,
    state: stateName(c.state),
    local_shannons: BigInt(c.local_balance).toString(),
    remote_shannons: BigInt(c.remote_balance).toString(),
    funding_tx: c.channel_outpoint ? c.channel_outpoint.slice(0, 66) : null,
    public: c.is_public,
  }))
}

async function handleHealth(_req, res) {
  const out = { network: 'CKB testnet (Fiber Fibt)', checked_at: new Date().toISOString(), nodes: {} }
  for (const n of [merchant, payer]) {
    try {
      const info = await n.nodeInfo()
      const onchain = await onchainCapacity(CKB_RPC, info.default_funding_lock_script).catch(() => null)
      out.nodes[n.name] = {
        online: true, pubkey: info.pubkey, version: info.version, peers: parseInt(info.peers_count, 16),
        onchain_shannons: onchain === null ? null : onchain.toString(), channels: await channelView(n),
      }
    } catch (e) {
      out.nodes[n.name] = { online: false, error: e.name === 'AbortError' ? 'timeout' : 'unreachable' }
    }
  }
  out.ready = Boolean(out.nodes.merchant?.online && out.nodes.payer?.online &&
    out.nodes.payer.channels?.some((c) => c.state === 'ChannelReady'))
  return send(res, 200, out)
}

function handleReceipts(_req, res) {
  const rows = db.prepare('SELECT payment_hash, amount, fee, prompt_chars, answer_chars, model, pay_ms, ai_ms, created_at FROM receipts ORDER BY created_at DESC LIMIT 25').all()
  return send(res, 200, { receipts: rows })
}

async function handleStats(_req, res) {
  const s = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount AS INTEGER)),0) AS total, AVG(pay_ms) AS pay_ms, AVG(ai_ms) AS ai_ms FROM receipts').get()
  const rate = await ckbUsd()
  const avgShannons = s.n ? Number(s.total) / s.n : null
  let cmp = null
  if (rate.usd && avgShannons) {
    const avgUsd = (avgShannons / 1e8) * rate.usd
    cmp = { avg_price_usd: avgUsd, card_fee_usd: cardFeeUsd(avgUsd), card_fee_multiple: cardFeeUsd(avgUsd) / avgUsd }
  }
  return send(res, 200, {
    paid_requests: s.n, revenue_shannons: String(s.total), avg_pay_ms: s.pay_ms ? Math.round(s.pay_ms) : null,
    avg_ai_ms: s.ai_ms ? Math.round(s.ai_ms) : null, ckb_usd: rate.usd, ckb_usd_source: rate.usd ? rate.source : null, card_comparison: cmp,
  })
}

function handleQuote(req, res) {
  const u = new URL(req.url, 'http://x')
  const tier = u.searchParams.get('tier') || 'quick'
  const chars = Math.min(Math.max(Number(u.searchParams.get('chars') || 0), 0), 4000)
  if (!TIERS[tier]) return send(res, 400, { error: 'invalid_request', detail: 'unknown tier' })
  const q = quote({ tier, prompt: 'x'.repeat(chars) })
  return send(res, 200, { tier, shannons: q.shannons.toString(), tiers: Object.fromEntries(Object.entries(TIERS).map(([k, v]) => [k, { label: v.label, max_tokens: v.maxTokens, base_shannons: v.baseShannons.toString() }])) })
}

// ---------------------------------------------------------------------------------------------
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/app.css': 'app.css', '/app.js': 'app.js', '/logo.svg': 'logo.svg', '/favicon.svg': 'favicon.svg' }
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' }

async function serveStatic(req, res) {
  const f = STATIC[new URL(req.url, 'http://x').pathname]
  if (!f) return send(res, 404, { error: 'not_found' })
  const buf = await readFile(path.join(ROOT, 'web', f))
  res.writeHead(200, { 'content-type': MIME[path.extname(f)], 'cache-control': 'no-cache', ...SECURITY_HEADERS })
  res.end(buf)
}

const routes = {
  'POST /v1/answer': handleAnswer,
  'POST /api/wallet/pay': handleWalletPay,
  'GET /api/health': handleHealth,
  'GET /api/receipts': handleReceipts,
  'GET /api/stats': handleStats,
  'GET /api/quote': handleQuote,
}

export const server = http.createServer(async (req, res) => {
  const key = `${req.method} ${new URL(req.url, 'http://x').pathname}`
  try {
    if (routes[key]) return await routes[key](req, res)
    if (req.method === 'GET') return await serveStatic(req, res)
    return send(res, 405, { error: 'method_not_allowed' })
  } catch (e) {
    const status = e.status || 500
    if (status === 500) console.error(new Date().toISOString(), key, e.message)
    return send(res, status, { error: status === 500 ? 'internal_error' : 'bad_request', detail: status === 500 ? 'see server log' : e.message })
  }
})

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`meterline listening on http://${HOST}:${PORT}`))
}
