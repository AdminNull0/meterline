#!/usr/bin/env python
"""Manage the two Fiber (FNN) testnet nodes used by Meterline: `merchant` and `payer`.

  python infra/nodes.py init      # create data dirs, configs and node keys (keys go to the vault, never printed)
  python infra/nodes.py up        # docker compose up -d (password injected from the vault)
  python infra/nodes.py down
  python infra/nodes.py info      # node_info summary for both nodes (public data only)
  python infra/nodes.py address   # CKB testnet funding address of each node (public)
  python infra/nodes.py logs <node>

Secrets: the node private keys and the key-encryption password are stored in the hackathon-factory
vault (providers fiber_merchant_key, fiber_payer_key, fiber_node_password) and written only into the
gitignored data dir that FNN reads on first start (FNN then encrypts the key file with the password).
"""
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
FACTORY = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
VAULT = os.path.join(FACTORY, "scripts", "vault_secret.py")
NODES = {"merchant": 8227, "payer": 8237}
RPC_IPS = {"merchant": "172.28.0.10", "payer": "172.28.0.11"}  # private docker IPs (see docker-compose.yml)
TEMPLATE = os.path.join(HERE, "testnet-config.yml")


def vault(cmd, provider, value=None):
    r = subprocess.run([sys.executable, VAULT, cmd, provider], input=value, capture_output=True, text=True)
    if cmd == "get":
        if r.returncode != 0:
            raise SystemExit(f"vault: missing {provider}")
        return r.stdout.strip()
    return r


def has(provider):
    return vault("has", provider).stdout.strip() == "yes"


def init():
    if not has("fiber_node_password"):
        vault("set", "fiber_node_password", secrets.token_urlsafe(24))
    tpl = open(TEMPLATE, encoding="utf-8").read()
    for name in NODES:
        d = os.path.join(DATA, name)
        os.makedirs(os.path.join(d, "ckb"), exist_ok=True)
        cfg = tpl.replace('listening_addr: "127.0.0.1:8227"', f'listening_addr: "{RPC_IPS[name]}:8227"')
        cfg = cfg.replace('# announced_node_name: "my-fiber-node"', f'announced_node_name: "meterline-{name}"')
        with open(os.path.join(d, "config.yml"), "w", encoding="utf-8", newline="\n") as f:
            f.write(cfg)
        prov = f"fiber_{name}_key"
        if not has(prov):
            vault("set", prov, secrets.token_hex(32))
        key_path = os.path.join(d, "ckb", "key")
        if not os.path.exists(key_path) and not os.path.exists(os.path.join(d, "ckb", "key.enc")):
            with open(key_path, "w", encoding="ascii", newline="\n") as f:
                f.write(vault("get", prov) + "\n")
        print(f"{name}: data dir ready ({'key present' if os.listdir(os.path.join(d, 'ckb')) else 'no key'})")


def compose(*args):
    env = dict(os.environ, FIBER_SECRET_KEY_PASSWORD=vault("get", "fiber_node_password"))
    return subprocess.run(["docker", "compose", "-f", os.path.join(HERE, "docker-compose.yml"), *args], env=env)


def rpc(port, method, params=None):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or []}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}", body, {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        out = json.load(r)
    if "error" in out:
        raise RuntimeError(out["error"])
    return out["result"]


# --- CKB full address (bech32m, RFC 0021) -------------------------------------------------------
CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _polymod(values):
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for v in values:
        b = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if ((b >> i) & 1) else 0
    return chk


def _convertbits(data, frm, to):
    acc = bits = 0
    out = []
    for v in data:
        acc = (acc << frm) | v
        bits += frm
        while bits >= to:
            bits -= to
            out.append((acc >> bits) & ((1 << to) - 1))
    if bits:
        out.append((acc << (to - bits)) & ((1 << to) - 1))
    return out


def ckb_address(script, hrp="ckt"):
    ht = {"data": 0, "type": 1, "data1": 2, "data2": 4}[script["hash_type"]]
    payload = bytes([0x00]) + bytes.fromhex(script["code_hash"][2:]) + bytes([ht]) + bytes.fromhex(script["args"][2:])
    data = _convertbits(payload, 8, 5)
    hrp_exp = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    pm = _polymod(hrp_exp + data + [0] * 6) ^ 0x2BC830A3
    chk = [(pm >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(CHARSET[d] for d in data + chk)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "info"
    if cmd == "init":
        init()
    elif cmd == "up":
        compose("up", "-d")
    elif cmd == "down":
        compose("down")
    elif cmd == "logs":
        compose("logs", "--tail", "60", sys.argv[2])
    elif cmd in ("info", "address"):
        for name, port in NODES.items():
            try:
                i = rpc(port, "node_info")
            except Exception as e:  # node not up yet
                print(f"{name}: unreachable ({e.__class__.__name__})")
                continue
            if cmd == "address":
                print(f"{name}: {ckb_address(i['default_funding_lock_script'])}")
            else:
                print(json.dumps({"node": name, "pubkey": i["pubkey"], "version": i["version"],
                                  "addresses": i["addresses"], "channels": int(i["channel_count"], 16),
                                  "pending": int(i["pending_channel_count"], 16), "peers": int(i["peers_count"], 16)}))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
