import { createHash, randomUUID } from "node:crypto"

// Prototype boundary for a trusted connector. Actor and account must come
// from authenticated context outside the model. No live connector is installed.
function binding({ actor, account, destination, operation, run, revision, text }) {
  if (
    ![actor, account, destination, text].every((x) => typeof x === "string" && x.trim()) ||
    !Number.isSafeInteger(run) ||
    !Number.isSafeInteger(revision) ||
    operation !== "post"
  )
    throw Error("Invalid action")
  return createHash("sha256")
    .update(JSON.stringify([actor, account, destination, operation, run, revision, text]))
    .digest("hex")
}

export function actionLedger(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY, account TEXT, digest TEXT, state TEXT, expires INTEGER, receipt TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS once_per_action ON approvals(digest)
      WHERE state IN ('approved','unknown','confirmed')`)
  const status = (id) => db.prepare("SELECT state,account,receipt FROM approvals WHERE id=?").get(id)
  async function verify(id, result) {
    const grant = status(id)
    if (grant?.state !== "unknown") throw Error("No pending receipt")
    let receipt
    try {
      receipt = await result()
    } catch {
      return grant
    }
    if (
      receipt?.requestId === id &&
      receipt.account === grant.account &&
      typeof receipt.id === "string" &&
      receipt.id.trim()
    ) {
      db.prepare("UPDATE approvals SET state='confirmed',receipt=? WHERE id=? AND state='unknown'").run(receipt.id, id)
    }
    return status(id)
  }
  return {
    approve(request) {
      const id = randomUUID(),
        now = clock()
      db.prepare("UPDATE approvals SET state='expired' WHERE expires<=? AND state='approved'").run(now)
      db.prepare("INSERT INTO approvals VALUES (?,?,?,'approved',?,NULL)").run(
        id,
        request.account,
        binding(request),
        now + 300000,
      )
      return id
    },
    revoke: () => db.exec("UPDATE approvals SET state='cancelled' WHERE state='approved'"),
    async dispatch(id, request, send) {
      const snapshot = Object.freeze({ ...request })
      // Persist uncertainty before calling the provider. A crash after this
      // point must never put the same request back on the send queue.
      const changed = db
        .prepare("UPDATE approvals SET state='unknown' WHERE id=? AND digest=? AND expires>? AND state='approved'")
        .run(id, binding(snapshot), clock())
      if (changed.changes !== 1) throw Error("Action not authorized")
      return verify(id, () => send(snapshot, id))
    },
    reconcile: (id, lookup) => verify(id, () => lookup(id)),
  }
}
