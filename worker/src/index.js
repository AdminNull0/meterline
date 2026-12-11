// Meterline edge: serves the static app and forwards /api/* and /v1/* to the merchant origin
// (the Meterline server next to the Fiber nodes, reached through a Cloudflare tunnel).
// If the origin is down the API fails closed with 503 and the UI shows "Merchant node offline".
const API = /^\/(api|v1)\//
const FORWARD_HEADERS = ['content-type', 'authorization', 'accept']

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!API.test(url.pathname)) return env.ASSETS.fetch(request)
    if (!env.ORIGIN_URL) return json(503, { error: 'merchant_offline', detail: 'origin not configured' })
    if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'method_not_allowed' })

    const headers = new Headers()
    for (const h of FORWARD_HEADERS) { const v = request.headers.get(h); if (v) headers.set(h, v) }
    const ip = request.headers.get('cf-connecting-ip')
    if (ip) headers.set('x-meterline-client', ip)
    if (env.EDGE_SECRET) headers.set('x-meterline-edge', env.EDGE_SECRET)

    const target = env.ORIGIN_URL.replace(/\/$/, '') + url.pathname + url.search
    try {
      const res = await fetch(target, {
        method: request.method,
        headers,
        body: request.method === 'POST' ? await request.arrayBuffer() : undefined,
        signal: AbortSignal.timeout(100_000),
      })
      const out = new Headers({ 'content-type': res.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' })
      const wa = res.headers.get('www-authenticate')
      if (wa) out.set('www-authenticate', wa)
      if (res.status >= 520 || res.status === 502 && !res.headers.get('content-type')?.includes('json')) return json(503, { error: 'merchant_offline' })
      return new Response(res.body, { status: res.status, headers: secure(out) })
    } catch {
      return json(503, { error: 'merchant_offline' })
    }
  },
}

function secure(h) {
  h.set('x-content-type-options', 'nosniff')
  h.set('referrer-policy', 'no-referrer')
  return h
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: secure(new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' })) })
}
