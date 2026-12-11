// Meterline web client. Talks only to same-origin /api and /v1 endpoints.
const $ = (id) => document.getElementById(id)
const SHANNONS = 100_000_000
const EXPLORER_TX = 'https://testnet.explorer.nervos.org/transaction/'
const state = { usd: null, spentShannons: 0, paid: 0, health: null, quoteTimer: null }

const fmtCkb = (shannons, digits = 8) => {
  const v = Number(shannons) / SHANNONS
  return v.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits })
}
const fmtUsd = (usd) => (usd >= 0.01 ? '$' + usd.toFixed(2) : '$' + usd.toPrecision(2))
const shortHash = (h) => (h && h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-8)}` : h || '-')

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } })
  let body = null
  try { body = await res.json() } catch { body = null }
  return { status: res.status, body, headers: res.headers }
}

// ------------------------------------------------------------------ routing
const ROUTES = { ask: 'Ask', receipts: 'Receipts', seller: 'Seller', developers: 'Developers' }
function route() {
  const r = (location.hash || '#ask').slice(1)
  const name = ROUTES[r] ? r : 'ask'
  for (const k of Object.keys(ROUTES)) $('view-' + k).hidden = k !== name
  document.querySelectorAll('.rail nav a').forEach((a) => {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  })
  $('crumb').textContent = ROUTES[name]
  if (name === 'receipts') loadReceipts()
  if (name === 'seller') loadSeller()
}

// ------------------------------------------------------------------ health / channel
async function loadHealth() {
  const { status, body } = await api('/api/health').catch(() => ({ status: 0, body: null }))
  state.health = status === 200 ? body : null
  const dot = $('netDot')
  if (!state.health) {
    dot.className = 'dot bad'
    $('netText').textContent = 'Merchant node offline'
    $('netChannel').textContent = '-'
    $('netSpend').textContent = '-'
    return
  }
  const ch = state.health.nodes.payer?.channels?.find((c) => c.state === 'ChannelReady')
  dot.className = 'dot ' + (state.health.ready ? 'ok' : 'bad')
  $('netText').textContent = state.health.ready ? 'Nodes online, channel ready' : 'Nodes reachable, no ready channel'
  $('netChannel').textContent = ch ? ch.state.replace('Channel', '') : 'none'
  $('netSpend').textContent = ch ? fmtCkb(ch.local_shannons, 2) + ' CKB' : '-'
  if (ch) {
    const local = Number(ch.local_shannons)
    const remote = Number(ch.remote_shannons)
    $('liqLocal').textContent = fmtCkb(local, 4) + ' CKB'
    $('liqRemote').textContent = fmtCkb(remote, 4) + ' CKB'
    $('liqFill').style.transform = `scaleX(${local / Math.max(local + remote, 1)})`
    if (ch.funding_tx) {
      const a = $('fundingLink')
      a.href = EXPLORER_TX + ch.funding_tx
      a.textContent = shortHash(ch.funding_tx)
    }
  }
}

// ------------------------------------------------------------------ odometer (signature)
function renderOdometer(shannons) {
  const text = (shannons / SHANNONS).toFixed(4) // e.g. 0.0700
  const host = $('odometer')
  host.setAttribute('aria-label', `Spent this session: ${text} CKB`)
  if (host.childElementCount !== text.length) {
    host.textContent = ''
    for (const ch of text) {
      if (ch === '.') { const s = document.createElement('span'); s.className = 'sep'; s.textContent = '.'; host.append(s); continue }
      const cell = document.createElement('span'); cell.className = 'cell'
      const strip = document.createElement('span'); strip.className = 'strip'
      for (let d = 0; d <= 9; d++) { const n = document.createElement('span'); n.textContent = String(d); strip.append(n) }
      cell.append(strip); host.append(cell)
    }
  }
  let i = 0
  let afterDot = false
  for (const el of host.children) {
    const ch = text[i++]
    if (ch === '.') { afterDot = true; continue }
    el.classList.toggle('frac', afterDot)
    el.firstChild.style.transform = `translateY(${-Number(ch) * 10}%)`
  }
}

// ------------------------------------------------------------------ quote
function currentTier() { return document.querySelector('input[name="tier"]:checked').value }
async function updateQuote() {
  const chars = $('prompt').value.length
  const { status, body } = await api(`/api/quote?tier=${currentTier()}&chars=${chars}`)
  if (status !== 200) return
  $('priceCkb').textContent = fmtCkb(body.shannons)
  if (state.usd) {
    const usd = (Number(body.shannons) / SHANNONS) * state.usd
    $('priceUsd').textContent = `≈ ${fmtUsd(usd)} on mainnet`
    const cardFee = 0.3 + usd * 0.029
    $('cardFee').textContent = fmtUsd(cardFee)
    $('cardCmp').hidden = false
  }
}

// ------------------------------------------------------------------ pay & ask
function step(name, st, text) {
  const li = document.querySelector(`#pipeline li[data-step="${name}"]`)
  li.dataset.state = st
  if (text) li.querySelector('[data-t]').textContent = text
}
function resetPipeline() {
  const t = { invoice: 'Seller node issues a Fiber invoice (HTTP 402)', pay: 'Your node pays it over the channel', verify: 'Seller node confirms the invoice is Paid', answer: 'Only then the AI answer is generated' }
  for (const [k, v] of Object.entries(t)) step(k, '', v)
}
function fail(msg) {
  const e = $('formErr'); e.textContent = msg; e.hidden = false
}

async function onAsk(ev) {
  ev.preventDefault()
  $('formErr').hidden = true
  const prompt = $('prompt').value.trim()
  if (!prompt) return fail('Write a question first.')
  const body = { prompt, tier: currentTier() }
  const btn = $('askBtn'); btn.disabled = true; btn.textContent = 'Paying…'
  resetPipeline()
  $('answer').hidden = true
  const t0 = performance.now()
  try {
    step('invoice', 'active')
    const c = await api('/v1/answer', { method: 'POST', body: JSON.stringify(body) })
    if (c.status !== 402) { step('invoice', 'fail', c.body?.detail || c.body?.error || 'Seller unavailable'); return fail('The seller did not issue an invoice: ' + (c.body?.detail || c.body?.error || c.status)) }
    const pay = c.body.payment
    step('invoice', 'done', `${fmtCkb(pay.amount_shannons)} CKB · ${shortHash(pay.payment_hash)}`)

    step('pay', 'active')
    const p = await api('/api/wallet/pay', { method: 'POST', body: JSON.stringify({ payment_hash: pay.payment_hash }) })
    if (p.status !== 200) { step('pay', 'fail', p.body?.detail || p.body?.error || 'Payment failed'); return fail('Payment failed: ' + (p.body?.detail || p.body?.error)) }
    step('pay', 'done', `Settled in ${p.body.pay_ms} ms · fee ${fmtCkb(p.body.fee_shannons || 0)} CKB`)
    state.spentShannons += Number(pay.amount_shannons)
    state.paid += 1
    renderOdometer(state.spentShannons)
    $('sessionCount').textContent = `${state.paid} paid`

    step('verify', 'active'); step('answer', 'active')
    btn.textContent = 'Answering…'
    const a = await api('/v1/answer', { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Fiber ${pay.payment_hash}` } })
    if (a.status !== 200) { step('verify', 'fail', a.body?.error || 'Verification failed'); step('answer', ''); return fail('The seller refused the proof: ' + (a.body?.error || a.status)) }
    step('verify', 'done', 'Invoice Paid on the seller node')
    step('answer', 'done', `${a.body.model} · ${a.body.ai_ms} ms`)
    showAnswer(a.body, pay, p.body, Math.round(performance.now() - t0))
    loadHealth()
  } catch (e) {
    fail('Network error: ' + e.message)
  } finally {
    btn.disabled = false; btn.textContent = 'Pay & ask'
  }
}

function showAnswer(a, pay, p, totalMs) {
  $('answerBody').textContent = a.answer
  const kpis = [['Paid', fmtCkb(pay.amount_shannons) + ' CKB'], ['Settle', p.pay_ms + ' ms'], ['Answer', a.ai_ms + ' ms'], ['Total', totalMs + ' ms']]
  const dl = $('answerKpis'); dl.textContent = ''
  for (const [k, v] of kpis) { const d = document.createElement('div'); const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; d.append(dt, dd); dl.append(d) }
  $('wire').textContent = JSON.stringify({ invoice: pay.invoice, payment_hash: pay.payment_hash, amount_shannons: pay.amount_shannons, proof_header: `Authorization: Fiber ${pay.payment_hash}`, receipt: a.receipt }, null, 2)
  $('answer').hidden = false
}

// ------------------------------------------------------------------ receipts / seller
async function loadReceipts() {
  const { status, body } = await api('/api/receipts')
  const tb = $('receiptRows'); tb.textContent = ''
  const emptyRow = (msg) => { const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 7; td.className = 'muted'; td.textContent = msg; tr.append(td); tb.append(tr) }
  if (status !== 200) return emptyRow('Ledger unavailable (merchant server offline).')
  if (!body.receipts.length) return emptyRow('No paid requests yet. Ask something to create the first receipt.')
  for (const r of body.receipts) {
    const tr = document.createElement('tr')
    const cells = [new Date(r.created_at).toISOString().replace('T', ' ').slice(0, 19), null, fmtCkb(r.amount), r.fee === null ? '-' : fmtCkb(r.fee), r.pay_ms ?? '-', r.ai_ms ?? '-', r.model || '-']
    cells.forEach((v, i) => {
      const td = document.createElement('td')
      if (i === 1) { const s = document.createElement('span'); s.className = 'hash'; s.title = r.payment_hash; s.textContent = shortHash(r.payment_hash); td.append(s) } else td.textContent = String(v)
      if (i >= 2 && i <= 5) td.className = 'r'
      tr.append(td)
    })
    tb.append(tr)
  }
}

async function loadSeller() {
  const [{ body: s }, h] = [await api('/api/stats'), state.health]
  const dl = $('sellerKpis'); dl.textContent = ''
  const kp = s ? [
    ['Paid requests', String(s.paid_requests)],
    ['Revenue', fmtCkb(s.revenue_shannons, 4) + ' CKB'],
    ['Avg settle', s.avg_pay_ms ? s.avg_pay_ms + ' ms' : '-'],
    ['Card fee vs price', s.card_comparison ? Math.round(s.card_comparison.card_fee_multiple).toLocaleString('en-US') + '×' : '-'],
  ] : [['Status', 'offline']]
  for (const [k, v] of kp) { const d = document.createElement('div'); const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; d.append(dt, dd); dl.append(d) }

  const chart = $('feeChart'); chart.textContent = ''
  if (s?.card_comparison) {
    const { avg_price_usd: price, card_fee_usd: fee } = s.card_comparison
    const rows = [['Fiber price', price, 'fiber'], ['Card fee only', fee, 'card']]
    for (const [label, v, cls] of rows) {
      const row = document.createElement('div'); row.className = 'row'
      const l = document.createElement('span'); l.textContent = label
      const bar = document.createElement('div'); bar.className = 'bar'
      const fill = document.createElement('span'); fill.className = cls; fill.style.transform = `scaleX(${Math.max(v / fee, 0.004)})`; bar.append(fill)
      const val = document.createElement('span'); val.className = 'num'; val.textContent = fmtUsd(v)
      row.append(l, bar, val); chart.append(row)
    }
    $('feeNote').textContent = `Average paid request vs a typical online card charge ($0.30 + 2.9%). CKB/USD ${s.ckb_usd} from ${s.ckb_usd_source}; testnet CKB has no market value, the figure shows the mainnet equivalent.`
  } else {
    $('feeNote').textContent = 'Appears after the first paid request (needs a live CKB/USD reference price).'
  }

  const facts = $('sellerNode'); facts.textContent = ''
  const m = h?.nodes?.merchant
  const items = m?.online ? [['Node pubkey', m.pubkey], ['FNN version', m.version], ['Peers', String(m.peers)], ['Inbound channels', String(m.channels.length)], ['Earned in channels', fmtCkb(m.channels.reduce((a, c) => a + Number(c.local_shannons), 0), 4) + ' CKB']] : [['Status', 'Merchant node offline']]
  for (const [k, v] of items) { const d = document.createElement('div'); const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; d.append(dt, dd); facts.append(d) }
}

// ------------------------------------------------------------------ command palette
const COMMANDS = [
  { label: 'Ask a question', hint: 'A', run: () => { location.hash = '#ask'; $('prompt').focus() } },
  { label: 'Receipts', hint: 'R', run: () => { location.hash = '#receipts' } },
  { label: 'Seller view', hint: 'S', run: () => { location.hash = '#seller' } },
  { label: 'Developers', hint: 'D', run: () => { location.hash = '#developers' } },
  { label: 'Refresh node status', hint: '', run: () => loadHealth() },
]
let paletteIdx = 0
let paletteOpener = null
function renderPalette() {
  const q = $('paletteInput').value.toLowerCase()
  const list = $('paletteList'); list.textContent = ''
  const items = COMMANDS.filter((c) => c.label.toLowerCase().includes(q))
  paletteIdx = Math.min(paletteIdx, Math.max(items.length - 1, 0))
  items.forEach((c, i) => {
    const li = document.createElement('li'); li.setAttribute('role', 'option'); li.id = 'cmd-' + i
    li.setAttribute('aria-selected', String(i === paletteIdx))
    const l = document.createElement('span'); l.textContent = c.label
    li.append(l)
    if (c.hint) { const k = document.createElement('kbd'); k.textContent = c.hint; li.append(k) }
    li.addEventListener('click', () => { closePalette(); c.run() })
    list.append(li)
  })
  $('paletteInput').setAttribute('aria-activedescendant', items.length ? 'cmd-' + paletteIdx : '')
  return items
}
function openPalette() { paletteOpener = document.activeElement; $('paletteInput').value = ''; paletteIdx = 0; renderPalette(); $('palette').showModal(); $('paletteInput').focus() }
function closePalette() { $('palette').close(); paletteOpener?.focus?.() }

// ------------------------------------------------------------------ init
async function init() {
  window.addEventListener('hashchange', route)
  $('askForm').addEventListener('submit', onAsk)
  $('prompt').addEventListener('input', () => { clearTimeout(state.quoteTimer); state.quoteTimer = setTimeout(updateQuote, 200) })
  document.querySelectorAll('input[name="tier"]').forEach((r) => r.addEventListener('change', updateQuote))
  $('refresh').addEventListener('click', () => { loadHealth(); route() })
  $('openPalette').addEventListener('click', openPalette)
  $('paletteInput').addEventListener('input', () => { paletteIdx = 0; renderPalette() })
  $('paletteInput').addEventListener('keydown', (e) => {
    const items = renderPalette()
    if (e.key === 'ArrowDown') { paletteIdx = (paletteIdx + 1) % Math.max(items.length, 1); renderPalette(); e.preventDefault() }
    if (e.key === 'ArrowUp') { paletteIdx = (paletteIdx - 1 + items.length) % Math.max(items.length, 1); renderPalette(); e.preventDefault() }
    if (e.key === 'Enter' && items[paletteIdx]) { e.preventDefault(); closePalette(); items[paletteIdx].run() }
  })
  $('palette').addEventListener('close', () => paletteOpener?.focus?.())
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('palette').open ? closePalette() : openPalette() }
  })
  $('copyWire').addEventListener('click', () => navigator.clipboard.writeText($('wire').textContent))
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => navigator.clipboard.writeText($(b.dataset.copy).textContent)))

  renderOdometer(0)
  route()
  const stats = await api('/api/stats').catch(() => null)
  state.usd = stats?.body?.ckb_usd || null
  updateQuote()
  loadHealth()
  setInterval(loadHealth, 30_000)
}
init()
