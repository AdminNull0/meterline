// Minimal JSON-RPC client for a Fiber Network Node (FNN) and the CKB testnet indexer.
// Amounts on the wire are hex strings (u64/u128); this module converts to/from BigInt.

const SHANNONS_PER_CKB = 100_000_000n

export const toHex = (n) => '0x' + BigInt(n).toString(16)
export const fromHex = (h) => (h === null || h === undefined ? null : BigInt(h))
export const ckbToShannons = (ckb) => {
  const [i, f = ''] = String(ckb).split('.')
  return BigInt(i) * SHANNONS_PER_CKB + BigInt((f + '00000000').slice(0, 8))
}
export const shannonsToCkb = (s) => {
  const v = BigInt(s)
  const i = v / SHANNONS_PER_CKB
  const f = (v % SHANNONS_PER_CKB).toString().padStart(8, '0').replace(/0+$/, '')
  return f ? `${i}.${f}` : `${i}`
}

let rpcId = 0

export async function jsonRpc(url, method, params = [], { timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`)
    const body = await res.json()
    if (body.error) {
      const err = new Error(`${method}: ${body.error.message || JSON.stringify(body.error)}`)
      err.rpc = body.error
      throw err
    }
    return body.result
  } finally {
    clearTimeout(timer)
  }
}

export class FiberNode {
  constructor(name, url) {
    this.name = name
    this.url = url
  }
  call(method, params = {}) {
    // FNN takes a single params object wrapped in an array; methods without params take [].
    return jsonRpc(this.url, method, params === null ? [] : [params])
  }
  nodeInfo() { return jsonRpc(this.url, 'node_info', []) }
  listPeers() { return this.call('list_peers', null) }
  connectPeer(address) { return this.call('connect_peer', { address, save: true }) }
  listChannels(opts = {}) { return this.call('list_channels', opts) }
  openChannel(pubkey, fundingShannons, opts = {}) {
    return this.call('open_channel', { pubkey, funding_amount: toHex(fundingShannons), public: true, ...opts })
  }
  newInvoice({ amountShannons, description, expirySecs = 600 }) {
    return this.call('new_invoice', {
      amount: toHex(amountShannons),
      currency: 'Fibt',
      description,
      expiry: toHex(expirySecs),
      hash_algorithm: 'sha256',
    })
  }
  parseInvoice(invoice) { return this.call('parse_invoice', { invoice }) }
  getInvoice(paymentHash) { return this.call('get_invoice', { payment_hash: paymentHash }) }
  sendPayment(invoice, { maxFeeShannons = 100_000n, timeoutSecs = 60 } = {}) {
    return this.call('send_payment', { invoice, max_fee_amount: toHex(maxFeeShannons), timeout: toHex(timeoutSecs) })
  }
  getPayment(paymentHash) { return this.call('get_payment', { payment_hash: paymentHash }) }
}

// CKB testnet indexer: on-chain capacity of a lock script (used to show wallet funding).
export async function onchainCapacity(ckbRpcUrl, lockScript) {
  const r = await jsonRpc(ckbRpcUrl, 'get_cells_capacity', [{ script: lockScript, script_type: 'lock' }])
  return r ? BigInt(r.capacity) : 0n
}

export const stateName = (state) => (typeof state === 'string' ? state : state?.state_name || Object.keys(state || {})[0] || 'Unknown')
