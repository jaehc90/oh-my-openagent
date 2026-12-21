import { createSchedules } from "./schedule-ledger.ts"
import type { DatabaseSync, SQLInputValue } from "node:sqlite"
import { digest } from "./request.ts"

export type Binding = {
  item: string
  profile: string
  account: string
  routine: string
  version: number
  skill: "brief-vault-1"
  client: string
}

export function bindingDigest(b: Binding) {
  return digest([b.item, b.profile, b.account, b.routine, b.version, b.skill, b.client])
}

type Outcome =
  | "bound"
  | "pause"
  | "purge"
  | "enrolled"
  | "ask"
  | "never"
  | "rotate"
  | "lock"
  | "unlock"
  | "waiting"
  | "reviewing"
  | "approved"
  | "cancelled"
  | "denied"
  | "expired"
  | "unknown"
  | "confirmed"

export function createLedger(db: DatabaseSync, clock: () => number) {
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS items (
      item TEXT PRIMARY KEY, owner TEXT NOT NULL, binding TEXT NOT NULL,
      policy TEXT NOT NULL DEFAULT 'never' CHECK(policy IN ('never','ask')),
      generation INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1,
      remaining INTEGER NOT NULL CHECK(remaining >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS locks (owner TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS grants (
      id TEXT PRIMARY KEY, item TEXT NOT NULL, run TEXT NOT NULL, fingerprint TEXT NOT NULL,
      issued INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_draft ON grants(run)
      WHERE state IN ('waiting','reviewing','approved','unknown','confirmed');
    CREATE TABLE IF NOT EXISTS audit (
      at INTEGER NOT NULL, ref TEXT, operation TEXT NOT NULL, outcome TEXT NOT NULL, tokens INTEGER, reason TEXT
    ) STRICT;
  `)
  createSchedules(db)
  const write = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args).changes
  const row = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args)
  function atomic<T>(fn: (now: number) => T): T {
    db.exec("BEGIN IMMEDIATE")
    try {
      const now = clock()
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + 300000)) throw Error("Clock unavailable")
      const value = fn(now)
      db.exec("COMMIT")
      return value
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }
  function audit(
    now: number,
    ref: string | null,
    outcome: Outcome,
    tokens: number | null = null,
    reason: "invalid" | "policy" | "replay" | "mismatch" | "inactive" | "budget" | null = null,
    operation = "editor.draft",
  ) {
    if (write("INSERT INTO audit VALUES(?,?,?,?,?,?)", now, ref, operation, outcome, tokens, reason) !== 1)
      throw Error("Audit unavailable")
  }
  function transition(now: number, id: string, from: string, to: Outcome, tokens: number | null = null) {
    if (write("UPDATE grants SET state=? WHERE id=? AND state=?", to, id, from) !== 1) throw Error("Stale state")
    audit(
      now,
      id,
      to,
      tokens,
      null,
      String(row("SELECT operation FROM operations WHERE id=?", id)?.operation ?? "editor.draft"),
    )
  }
  function stopSchedule(now: number, id: string) {
    if (write("UPDATE schedules SET status='revoked' WHERE id=? AND status IN ('active','reviewing')", id)) {
      write("UPDATE slots SET status='cancelled' WHERE schedule=? AND status='pending'", id)
      audit(now, id, "cancelled", null, null, "editor.schedule")
    }
  }
  function invalidate(now: number, owner: string, item: string | null) {
    const schedules = db
      .prepare(
        `SELECT id FROM schedules WHERE status IN ('active','reviewing')
      AND item IN (SELECT item FROM items WHERE owner=? AND (? IS NULL OR item=?))`,
      )
      .all(owner, item, item)
    for (const s of schedules) stopSchedule(now, String(s.id))
    const grants = db
      .prepare(
        `SELECT id,state FROM grants WHERE state IN ('waiting','reviewing','approved')
      AND item IN (SELECT item FROM items WHERE owner=? AND (? IS NULL OR item=?))`,
      )
      .all(owner, item, item)
    for (const g of grants) transition(now, String(g.id), String(g.state), "cancelled")
  }
  function settings(owner: string, item: string, change: "ask" | "never" | "rotate") {
    atomic((now) => {
      const updated = write(
        `UPDATE items SET revision=revision+1, generation=generation+?,
        policy=? WHERE owner=? AND item=?`,
        Number(change === "rotate"),
        change === "rotate" ? "never" : change,
        owner,
        item,
      )
      if (updated !== 1) throw Error("No matching item")
      invalidate(now, owner, item)
      if (change !== "ask") write("DELETE FROM permissions WHERE item=?", item)
      audit(now, item, change)
    })
  }
  function lock(owner: string, locked: boolean) {
    atomic((now) => {
      if (locked) write("INSERT OR IGNORE INTO locks VALUES(?)", owner)
      else write("DELETE FROM locks WHERE owner=?", owner)
      invalidate(now, owner, null)
      audit(now, owner, locked ? "lock" : "unlock")
    })
  }
  function cancel(owner: string, id: string) {
    atomic((now) => {
      const grant = row(
        `SELECT state FROM grants WHERE id=? AND state IN ('waiting','reviewing','approved')
        AND item IN (SELECT item FROM items WHERE owner=?)`,
        id,
        owner,
      )
      if (grant) transition(now, id, String(grant.state), "cancelled")
    })
  }
  return { atomic, row, write, audit, transition, settings, lock, cancel, invalidate, stopSchedule }
}
