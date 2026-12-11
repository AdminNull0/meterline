// Live CKB/USD reference price (CoinGecko public API), cached for 10 minutes.
// Used only to show what a testnet price would cost on mainnet; never used to settle anything.
let cache = { usd: null, at: 0, source: 'coingecko' }

export async function ckbUsd() {
  if (cache.usd !== null && Date.now() - cache.at < 600_000) return cache
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=nervos-network&vs_currencies=usd', {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000),
    })
    if (!r.ok) throw new Error(String(r.status))
    const j = await r.json()
    const usd = Number(j?.['nervos-network']?.usd)
    if (!Number.isFinite(usd) || usd <= 0) throw new Error('bad price')
    cache = { usd, at: Date.now(), source: 'coingecko' }
  } catch {
    // keep the last good value (or null): the UI then hides USD figures instead of inventing one
  }
  return cache
}
