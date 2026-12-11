// Connect payer -> merchant and open a public CKB channel funded by the payer (real testnet funding tx).
//   node infra/open-channel.mjs status
//   MERCHANT_PEER_ID=Qm... node infra/open-channel.mjs open [fundingCkb=1000]
// The merchant does not announce a public address, so the payer dials it on the private docker
// network. Its peer id is printed by FNN at start-up ("Started listening tentacle ... /p2p/<id>").
import { FiberNode, onchainCapacity, shannonsToCkb, ckbToShannons, stateName } from '../server/fiber.mjs'

const CKB_RPC = process.env.CKB_RPC_URL || 'https://testnet.ckbapp.dev/'
const merchant = new FiberNode('merchant', process.env.MERCHANT_RPC || 'http://127.0.0.1:8227')
const payer = new FiberNode('payer', process.env.PAYER_RPC || 'http://127.0.0.1:8237')
const MERCHANT_P2P = '/ip4/172.28.0.10/tcp/8228/p2p/'

async function status() {
  for (const n of [merchant, payer]) {
    const info = await n.nodeInfo()
    const cap = await onchainCapacity(CKB_RPC, info.default_funding_lock_script)
    const { channels } = await n.listChannels({})
    console.log(JSON.stringify({
      node: n.name,
      pubkey: info.pubkey,
      onchain_ckb: shannonsToCkb(cap),
      peers: parseInt(info.peers_count, 16),
      channels: channels.map((c) => ({
        id: c.channel_id, state: stateName(c.state), local_ckb: shannonsToCkb(BigInt(c.local_balance)),
        remote_ckb: shannonsToCkb(BigInt(c.remote_balance)), outpoint: c.channel_outpoint,
      })),
    }))
  }
}

async function open(fundingCkb) {
  const peerId = process.env.MERCHANT_PEER_ID
  if (!peerId) throw new Error('set MERCHANT_PEER_ID')
  const m = await merchant.nodeInfo()
  await payer.connectPeer(MERCHANT_P2P + peerId)
  await new Promise((r) => setTimeout(r, 3000))
  const res = await payer.openChannel(m.pubkey, ckbToShannons(fundingCkb))
  console.log(JSON.stringify({ connected: MERCHANT_P2P + peerId, temporary_channel_id: res.temporary_channel_id }))
}

const [cmd = 'status', arg] = process.argv.slice(2)
if (cmd === 'status') await status()
else if (cmd === 'open') await open(arg || '1000')
else throw new Error('usage: status | open [fundingCkb]')
