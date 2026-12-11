#!/usr/bin/env python
"""Publish Meterline: quick Cloudflare tunnel -> local server, then deploy the edge Worker.

  python infra/publish.py tunnel   # start cloudflared (background) and print the tunnel origin
  python infra/publish.py deploy   # write ORIGIN_URL into worker/wrangler.toml, set EDGE_SECRET, wrangler deploy

Runs on the hackathon-factory machine: Cloudflare credentials and the edge secret come from the vault.
"""
import os
import re
import secrets
import sqlite3
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
FACTORY = os.path.abspath(os.path.join(APP, "..", "..", ".."))
TOOLS = os.path.join(APP, "..", ".tools")
CLOUDFLARED = os.path.join(TOOLS, "cloudflared.exe")
TUNNEL_LOG = os.path.join(TOOLS, "tunnel.log")
WRANGLER = os.path.join(APP, "worker", "wrangler.toml")
VAULT = os.path.join(FACTORY, "scripts", "vault_secret.py")


def vault_get(p):
    r = subprocess.run([sys.executable, VAULT, "get", p], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else ""


def vault_set(p, v):
    subprocess.run([sys.executable, VAULT, "set", p], input=v, capture_output=True, text=True, check=True)


def tunnel():
    if not os.path.exists(CLOUDFLARED):
        raise SystemExit(f"missing {CLOUDFLARED}")
    log = open(TUNNEL_LOG, "w")
    subprocess.Popen([CLOUDFLARED, "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:8787"], stdout=log, stderr=log,
                     creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    for _ in range(60):
        time.sleep(1)
        m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", open(TUNNEL_LOG, encoding="utf-8", errors="ignore").read())
        if m:
            print(m.group(0))
            return m.group(0)
    raise SystemExit("tunnel URL not found in log")


def current_origin():
    if os.environ.get("ORIGIN_URL", "").startswith("https://"):
        return os.environ["ORIGIN_URL"]  # e.g. the tunnel running on the OCI VM
    m = re.findall(r"https://[a-z0-9-]+\.trycloudflare\.com", open(TUNNEL_LOG, encoding="utf-8", errors="ignore").read())
    if not m:
        raise SystemExit("no tunnel URL; run `tunnel` first")
    return m[-1]


def deploy():
    origin = current_origin()
    s = open(WRANGLER, encoding="utf-8").read()
    s = re.sub(r'ORIGIN_URL = "[^"]*"', f'ORIGIN_URL = "{origin}"', s)
    open(WRANGLER, "w", encoding="utf-8", newline="\n").write(s)
    edge = vault_get("meterline_edge_secret")
    if not edge:
        edge = secrets.token_urlsafe(32)
        vault_set("meterline_edge_secret", edge)
    db = sqlite3.connect(os.path.join(FACTORY, "data", "vault.db"))
    tok = db.execute("SELECT api_key FROM api_keys WHERE provider='cloudflare_workers_token'").fetchone()[0]
    acc = db.execute("SELECT api_key FROM api_keys WHERE provider='cloudflare_account'").fetchone()[0]
    db.close()
    env = {**os.environ, "CLOUDFLARE_API_TOKEN": tok, "CLOUDFLARE_ACCOUNT_ID": acc}
    wd = os.path.join(APP, "worker")
    r = subprocess.run(["npx.cmd", "wrangler", "deploy"], cwd=wd, env=env)
    if r.returncode:
        raise SystemExit(r.returncode)
    subprocess.run(["npx.cmd", "wrangler", "secret", "put", "EDGE_SECRET"], cwd=wd, env=env, input=edge, text=True, check=True)
    print("deployed with origin", origin)


if __name__ == "__main__":
    {"tunnel": tunnel, "deploy": deploy}.get(sys.argv[1] if len(sys.argv) > 1 else "", lambda: print(__doc__))()
