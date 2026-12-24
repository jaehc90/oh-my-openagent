import { createHash, randomUUID } from "node:crypto"
import { vaultSkill } from "./vault-binding.js"
import { vaultWire } from "./vault-wire.js"

export function targetDigest({ item, profile, account, routine }, version) {
  return createHash("sha256")
    .update(JSON.stringify([item, profile, account, routine, version, vaultSkill]))
    .digest("hex")
}

// Only retain opaque cancellation targets after a local purge. A fresh nonce
// prevents an old acknowledgement from clearing a newer cancellation.
export function cleanupQueue(db) {
  db.exec("CREATE TABLE IF NOT EXISTS vault_cleanup(target TEXT PRIMARY KEY, kind TEXT, nonce TEXT)")
  function enqueue(kind) {
    const rows = db
      .prepare(
        "SELECT id,body FROM versions WHERE skill=? AND (?='purge' OR id=(SELECT version FROM active WHERE id=1))",
      )
      .all(vaultSkill, kind)
    for (const { id, body } of rows) {
      const target = targetDigest(JSON.parse(body).vault, id)
      db.prepare("INSERT OR REPLACE INTO vault_cleanup VALUES(?,?,?)").run(target, kind, randomUUID())
    }
  }
  function remaining() {
    return db.prepare("SELECT count(*) AS n FROM vault_cleanup").get().n
  }
  async function flush(exchange) {
    if (exchange)
      for (const { target, kind, nonce } of db.prepare("SELECT * FROM vault_cleanup LIMIT 100").all()) {
        const controller = new AbortController()
        let timer
        try {
          const message = vaultWire({ protocol: 1, kind, target, correlation: nonce })
          const answer = await Promise.race([
            exchange(message, controller.signal),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                controller.abort()
                reject(Error("Disconnected"))
              }, 3000)
            }),
          ])
          if (typeof answer !== "string" || answer.length > 256) break
          const reply = JSON.parse(answer)
          if (
            reply.protocol !== 1 ||
            reply.correlation !== nonce ||
            reply.status !== "cancelled" ||
            Object.keys(reply).length !== 3
          )
            break
          db.prepare("DELETE FROM vault_cleanup WHERE nonce=?").run(nonce)
        } catch {
          break
        } finally {
          clearTimeout(timer)
        }
      }
    return remaining()
  }
  return { enqueue, remaining, flush }
}
