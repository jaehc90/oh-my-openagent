import { vaultSkill } from "./vault-binding.js"

// These are local runner events. Only the owner can inspect the broker's audit.
export function vaultQueue(db, atomic, save) {
  const write = (sql, ...args) => db.prepare(sql).run(...args)
  function interrupted(id) {
    save(id, { status: "unknown", reason: "Vault dispatch interrupted. Check activity before another run." }, "unknown")
  }
  function cancelPending() {
    for (const { id, status } of db
      .prepare("SELECT id,status FROM runs WHERE status IN ('waiting','dispatching')")
      .all()) {
      if (status === "dispatching") interrupted(id)
      else save(id, { status: "cancelled", reason: "Paused or replaced" }, "cancelled")
    }
  }
  function beginDispatch(lease) {
    atomic(() => {
      const now = Date.now()
      const change = write(
        `UPDATE runs SET status='dispatching'
        WHERE id=? AND version=? AND status='running' AND token=? AND expires>?
        AND version=(SELECT version FROM active WHERE id=1 AND enabled=0)
        AND version IN (SELECT id FROM versions WHERE skill=?)`,
        lease.id,
        lease.version,
        lease.token,
        now,
        vaultSkill,
      )
      if (change.changes !== 1) throw Error("Vault lease inactive")
      write("INSERT INTO events(run,kind,at) VALUES (?,'dispatching',?)", lease.id, now)
    })
  }
  function vaultActivity() {
    return db
      .prepare(
        `SELECT e.run,r.version,e.kind,e.at FROM events e
      JOIN runs r ON r.id=e.run JOIN versions v ON v.id=r.version
      WHERE v.skill=? AND e.kind IN ('waiting','denied','dispatching','unknown','cancelled','draft','skipped','failed')
      ORDER BY e.rowid DESC LIMIT 100`,
      )
      .all(vaultSkill)
  }
  function vaultStatus(inbox = false) {
    return db
      .prepare(
        `SELECT r.id,r.version,r.status FROM runs r JOIN versions v ON v.id=r.version
      WHERE v.skill=? AND (r.status IN ('waiting','dispatching','unknown') OR (?=1 AND r.status IN ('denied','review','failed')))
      ORDER BY r.id DESC LIMIT 100`,
      )
      .all(vaultSkill, Number(inbox))
  }
  function recover(now) {
    atomic(() => {
      for (const { id } of db.prepare("SELECT id FROM runs WHERE status='dispatching' AND expires<=?").all(now))
        interrupted(id)
    })
  }
  return { beginDispatch, cancelPending, interrupted, vaultActivity, vaultStatus, recover }
}
