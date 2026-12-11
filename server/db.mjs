// SQLite ledger (node:sqlite). One file, no external dependencies.
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS invoices (
      payment_hash TEXT PRIMARY KEY,
      invoice TEXT NOT NULL,
      amount TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS receipts (
      payment_hash TEXT PRIMARY KEY,
      resource TEXT NOT NULL,
      amount TEXT NOT NULL,
      fee TEXT,
      prompt_chars INTEGER NOT NULL,
      answer_chars INTEGER NOT NULL,
      model TEXT,
      pay_ms INTEGER,
      ai_ms INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payments (
      payment_hash TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      fee TEXT,
      error TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS hits (
      bucket TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS hits_bucket_ts ON hits(bucket, ts);
  `)
  return db
}

export function invoiceStore(db) {
  const ins = db.prepare(`INSERT INTO invoices (payment_hash, invoice, amount, fingerprint, resource, created_at, expires_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`)
  const sel = db.prepare('SELECT * FROM invoices WHERE payment_hash = ?')
  const upd = db.prepare('UPDATE invoices SET consumed_at = ? WHERE payment_hash = ? AND consumed_at IS NULL')
  return {
    saveInvoice({ paymentHash, invoice, amount, fingerprint, resource, expiresAt }) {
      ins.run(paymentHash, invoice, String(amount), fingerprint, resource, Date.now(), expiresAt)
    },
    findInvoice(paymentHash) {
      const r = sel.get(paymentHash)
      return r && { paymentHash: r.payment_hash, invoice: r.invoice, amount: BigInt(r.amount), fingerprint: r.fingerprint,
        resource: r.resource, createdAt: r.created_at, expiresAt: r.expires_at, consumedAt: r.consumed_at }
    },
    consume(paymentHash) {
      return upd.run(Date.now(), paymentHash).changes === 1
    },
  }
}

// Sliding-window limiter persisted in SQLite. Returns true when the call is allowed.
export function limiter(db, { windowMs, max }) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM hits WHERE bucket = ? AND ts > ?')
  const add = db.prepare('INSERT INTO hits (bucket, ts) VALUES (?, ?)')
  const prune = db.prepare('DELETE FROM hits WHERE ts < ?')
  let lastPrune = 0
  return (bucket) => {
    const now = Date.now()
    if (now - lastPrune > 60_000) { prune.run(now - 3_600_000); lastPrune = now }
    if (count.get(bucket, now - windowMs).n >= max) return false
    add.run(bucket, now)
    return true
  }
}
