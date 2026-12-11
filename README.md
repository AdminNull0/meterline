# Meterline

**Pay for AI per answer, in fractions of a cent, over Fiber Network.** No subscription, no card.

Live app: https://meterline.admin-null0.workers.dev (CKB testnet) ·
Built for *Show Me the Use Case: Fiber Network Product Hackathon* (Nervos, Dec 2026).

Meterline has two parts:

1. **The app**: a person opens one Fiber channel, then every AI answer is paid with its own Fiber invoice
   (0.07 CKB for a quick answer). The answer is generated only after the seller's node sees the invoice as `Paid`.
2. **The seller kit** (`sdk/meterline-402.mjs`): a small wrapper that turns any HTTP handler into a
   pay-per-call endpoint using the HTTP 402 pattern and Fiber invoices. Meterline's own `/v1/answer`
   endpoint is built with it.

## Why

Card rails cannot charge small amounts: a typical online card charge costs **$0.30 + 2.9%**, so a
$0.0001 request would pay roughly 3,000× its price in fees. That is why AI tools are sold as $20/month
subscriptions, which many freelancers and students in LatAm, Southeast Asia and Africa cannot get (no
international card) or do not use enough to justify. Fiber payment channels settle off-chain in
about half a second with no per-payment card fee, so a seller can price each request at what it costs.

## What works today (all real, CKB testnet)

| Part | Status |
|---|---|
| Two Fiber nodes (FNN 0.10.1) in Docker: `merchant` (seller) and `payer` (the user's node) | running on CKB testnet |
| Public channel payer -> merchant, 2,000 CKB funding | `ChannelReady`, funding tx [`0xb81647ed…7e12b352`](https://testnet.explorer.nervos.org/transaction/0xb81647ed80fb2394e8485519d4a652a71f8746b22ae38c8ee4f828037e12b352) |
| 402 flow: invoice -> Fiber payment -> on-node verification -> answer | working, ~0.54 s settle time measured end to end |
| Replay protection (each payment hash used once) and body binding (a paid invoice cannot unlock a different request) | tested live |
| Receipts ledger (SQLite), seller stats, card-fee comparison with live CKB/USD (CoinGecko) | working |
| Hosted UI on Cloudflare Workers, API proxied to the merchant server through a Cloudflare tunnel | working; fails closed with "Merchant node offline" if the origin is down |

**Mocked or simulated:** nothing. Every price, payment, receipt and balance shown comes from the two
Fiber nodes, the CKB testnet indexer or the SQLite ledger.

**Honest limitations:**
- The user's wallet in this demo is the `payer` FNN node operated next to the server
  (labelled "your Fiber node" in the UI). The path to a browser wallet is Fiber's WASM build
  (`fiber-js`), which is still being productized upstream.
- Prices are in testnet CKB. The UI shows the mainnet USD equivalent for reference only.
- The hosted UI needs the merchant machine and tunnel online; if they are down the app says so.

## How it works

```
Browser ── Worker (workers.dev) ──tunnel──> Meterline server ──RPC──> FNN merchant ─┐
                                                   │                                 │ Fiber channel
                                                   └──────RPC──> FNN payer  <────────┘
                                                   └──> Null AI Gateway (only after Paid)
```

1. `POST /v1/answer {prompt, tier}` -> `402 Payment Required` with a Fiber invoice (`new_invoice` on the
   merchant node) bound to a SHA-256 fingerprint of the exact request body.
2. The user's node pays the invoice (`send_payment`). In the app this is `POST /api/wallet/pay`, which only
   pays invoices this server issued, capped at 1 CKB.
3. `POST /v1/answer` again with `Authorization: Fiber <payment_hash>`. The kit calls `get_invoice` on the
   merchant node, requires `Paid`, the same fingerprint and an unused hash, consumes the hash atomically
   and only then calls the AI model.

Prompt and answer text are never stored; receipts keep the hash, amount, fee, sizes and timings.

## Seller kit

```js
import { meterline402 } from './sdk/meterline-402.mjs'

const paid = meterline402({ fiber, store, resource: 'POST /v1/translate', price: () => 3_000_000n })
const out = await paid.handle(req.headers, body, async (b) => ({ text: await translate(b) }))
```

`fiber` needs `newInvoice` and `getInvoice` (see `server/fiber.mjs`), `store` needs `saveInvoice`,
`findInvoice` and `consume` (see `server/db.mjs`).

## Run it

Requirements: Docker, Node 22.13+, Python 3.11+.

```bash
# 1. nodes (creates keys in infra/data/, never committed)
python infra/nodes.py init
python infra/nodes.py up
python infra/nodes.py address      # fund both addresses at https://faucet.nervos.org/
# 2. channel (merchant peer id is printed in `docker logs meterline-merchant`)
MERCHANT_PEER_ID=Qm... node infra/open-channel.mjs open 2000
node infra/open-channel.mjs status  # wait for ChannelReady
# 3. server
cp .env.example .env               # set GATEWAY_TOKEN (any OpenAI-compatible key via AI_BASE_URL)
node --env-file=.env server/index.mjs
# 4. tests
npm test                           # unit tests
node test/live.e2e.mjs             # real Fiber payments against the running server
```

`infra/nodes.py` reads secrets from a local vault script in the original workspace; outside it, set
`FIBER_SECRET_KEY_PASSWORD` and write `infra/data/<node>/ckb/key` yourself (64 hex chars, no `0x`).

## Security notes

- FNN RPC binds only to the private Docker network and `127.0.0.1` on the host.
- The server exposes a fixed set of actions; clients never pass RPC methods or arbitrary invoices.
- Per-IP and global rate limits (SQLite), 16 KB body cap, 4,000-char prompt cap, strict JSON validation.
- Strict CSP, no inline scripts, no third-party scripts or fonts.

## License

MIT
