import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { targetDigest } from "../bin/lib/routines/vault-cleanup.js"
import { bindingDigest, type Binding, type createLedger } from "./ledger.ts"
import { digest } from "./request.ts"
import type { Session } from "./policy.ts"

export type Receipt = { grant: string; reference: string; tokens: number }
export type VerifyReceipt = (grant: string) => Promise<Receipt | undefined>

export function lifecycle(
  db: DatabaseSync,
  ledger: ReturnType<typeof createLedger>,
  identity: () => Session,
  owner: () => string,
  verify?: VerifyReceipt,
) {
  const { row, write, atomic, invalidate, audit, transition } = ledger
  db.exec(`
 CREATE TABLE IF NOT EXISTS cancellations (nonce TEXT PRIMARY KEY) STRICT;
 CREATE TABLE IF NOT EXISTS targets (item TEXT PRIMARY KEY, target TEXT UNIQUE, scope TEXT UNIQUE) STRICT;
 CREATE TABLE IF NOT EXISTS permissions (item TEXT,operation TEXT,PRIMARY KEY(item,operation)) STRICT;
 CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY,operation TEXT NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY,reference TEXT UNIQUE NOT NULL,tokens INTEGER NOT NULL) STRICT;
 `)
  function register(b: Binding) {
    const scope = targetDigest(b, b.version)
    write("INSERT OR REPLACE INTO targets VALUES(?,?,?)", digest(b.item), digest([scope, b.client]), scope)
  }
  function reset(now: number, user: string, item: string) {
    invalidate(now, user, item)
    write("DELETE FROM permissions WHERE item=?", item)
    write("UPDATE items SET revision=revision+1,policy='never' WHERE item=?", item)
  }
  function bind(b: Binding) {
    atomic((now) => {
      const user = owner(),
        item = digest(b.item)
      if (!row("SELECT 1 FROM items WHERE item=? AND owner=?", item, user)) throw Error("Missing item")
      reset(now, user, item)
      write("UPDATE items SET binding=? WHERE item=?", bindingDigest(b), item)
      register(b)
      audit(now, item, "bound")
    })
  }
  function stop(target: string, kind: "pause" | "purge", nonce: string = randomUUID()) {
    atomic((now) => {
      const s = identity()
      const found = row(
        "SELECT i.item FROM items i JOIN targets t ON i.item=t.item WHERE t.target=? AND i.owner=?",
        digest([target, s.client]),
        s.owner,
      )
      if (!found && row("SELECT 1 FROM targets WHERE scope=?", target)) throw Error("Cancellation unavailable")
      if (
        !found ||
        write("INSERT OR IGNORE INTO cancellations VALUES(?)", digest([s.owner, s.client, target, kind, nonce])) !== 1
      )
        return
      const item = String(found.item)
      if (kind === "purge") {
        reset(now, s.owner, item)
        write("UPDATE items SET binding='' WHERE item=?", item)
        write("DELETE FROM targets WHERE item=?", item)
      } else invalidate(now, s.owner, item)
      audit(now, item, kind)
    })
  }
  function permission(id: string, operation: string, mode: "ask" | "never") {
    if (!["editor.teach", "editor.learn", "editor.plan"].includes(operation) || !["ask", "never"].includes(mode))
      throw Error("Unsupported permission")
    atomic((now) => {
      const user = owner(),
        item = digest(id)
      if (write("UPDATE items SET revision=revision+1 WHERE owner=? AND item=? AND policy='ask'", user, item) !== 1)
        throw Error("Item unavailable")
      invalidate(now, user, item)
      if (mode === "ask") write("INSERT OR IGNORE INTO permissions VALUES(?,?)", item, operation)
      else write("DELETE FROM permissions WHERE item=? AND operation=?", item, operation)
      audit(now, item, mode, null, null, operation)
    })
  }
  function activity() {
    return atomic((now) => {
      const user = owner()
      write(
        `DELETE FROM audit WHERE at<? AND (ref=? OR ref IN (SELECT item FROM items WHERE owner=?)
          OR ref IN (SELECT id FROM schedules WHERE item IN (SELECT item FROM items WHERE owner=?))
          OR ref IN (SELECT g.id FROM grants g JOIN items i ON g.item=i.item WHERE i.owner=?)) AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.id=audit.ref AND g.state='unknown')`,
        now - 30 * 86400000,
        user,
        user,
        user,
        user,
      )
      return db
        .prepare(
          `SELECT at,ref,operation,outcome,tokens,reason FROM audit a WHERE ref=? OR
 EXISTS(SELECT 1 FROM items i WHERE i.owner=? AND (i.item=a.ref OR EXISTS(SELECT 1 FROM schedules s WHERE s.id=a.ref AND s.item=i.item) OR EXISTS(SELECT 1 FROM grants g WHERE g.id=a.ref AND g.item=i.item)))
 ORDER BY a.rowid DESC LIMIT 500`,
        )
        .all(user, user)
    })
  }
  function unresolved(id: string) {
    return row(
      "SELECT 1 FROM grants g JOIN items i ON g.item=i.item WHERE g.id=? AND i.owner=? AND g.state='unknown'",
      id,
      owner(),
    )
  }
  async function reconcile(id: string) {
    if (!verify || !unresolved(id)) return false
    const session = identity()
    try {
      const r = await verify(id)
      if (
        !r ||
        r.grant !== id ||
        typeof r.reference !== "string" ||
        !r.reference.trim() ||
        r.reference.length > 256 ||
        !Number.isSafeInteger(r.tokens) ||
        r.tokens < 0 ||
        r.tokens > 100000
      )
        return false
      return atomic((now) => {
        const s = identity()
        if (
          s.session !== session.session ||
          s.owner !== session.owner ||
          s.client !== session.client ||
          !unresolved(id)
        )
          return false
        write("INSERT INTO receipts VALUES(?,?,?)", id, digest(r.reference), r.tokens)
        transition(now, id, "unknown", "confirmed", r.tokens)
        return true
      })
    } catch {
      return false
    }
  }
  return { register, stop, owner: { bind, permission, activity, reconcile } }
}
