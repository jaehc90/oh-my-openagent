import { cleanupQueue } from "./vault-cleanup.js"
import { randomUUID } from "node:crypto"
import { mkdirSync, lstatSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { vaultQueue } from "./vault-queue.js"
import { occurrences } from "./schedule.js"

import { skillFor } from "./vault-binding.js"
export { legacySkill as skillVersion } from "./vault-binding.js"
const leaseMs = 180000

// A private OS account owns one routine. No application-level owner selector.
export function openStore(agentDir) {
  const dir = join(agentDir, "routines")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const folder = lstatSync(dir)
  if (!folder.isDirectory() || (process.getuid && (folder.uid !== process.getuid() || folder.mode & 0o077)))
    throw Error("Use a private routines directory (0700)")
  const path = join(dir, "personal.sqlite")
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (file && (!file.isFile() || file.nlink !== 1)) throw Error("Expected a local database file")
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT, skill TEXT);
    CREATE TABLE IF NOT EXISTS active (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER, enabled INTEGER, cursor INTEGER);
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request TEXT UNIQUE, version INTEGER, status TEXT, token TEXT,
      expires INTEGER, attempts INTEGER DEFAULT 0, body TEXT DEFAULT '{}', created INTEGER);
    CREATE TABLE IF NOT EXISTS revisions (run INTEGER, revision INTEGER, body TEXT, PRIMARY KEY(run,revision));
    CREATE TABLE IF NOT EXISTS events (run INTEGER, kind TEXT, at INTEGER, revision INTEGER);
  `)
  const row = (sql, ...args) => db.prepare(sql).get(...args)
  const write = (sql, ...args) => db.prepare(sql).run(...args)
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE")
    try {
      const value = fn()
      db.exec("COMMIT")
      return value
    } catch (e) {
      db.exec("ROLLBACK")
      throw e
    }
  }
  function version(id) {
    const v = row("SELECT * FROM versions WHERE id=?", id)
    const config = v && JSON.parse(v.body)
    if (!config || v.skill !== skillFor(config)) throw Error("Propose a new version with the current skill first")
    return config
  }
  function get(id) {
    const r = row("SELECT id,request,version,status,created,body FROM runs WHERE id=?", id)
    if (!r) throw Error("Unknown run")
    const { body, ...metadata } = r
    return { ...JSON.parse(body), ...metadata }
  }
  const current = () => row("SELECT version,enabled,cursor FROM active")
  const cleanup = cleanupQueue(db)
  function cancel() {
    cleanup.enqueue("pause")
    vault.cancelPending()
    write(
      "UPDATE runs SET status='cancelled',token=NULL,body=? WHERE status IN ('running','queued','prepared')",
      JSON.stringify({ reason: "Paused or replaced" }),
    )
  }
  function leased({ id, token }, now) {
    if (
      !row(
        "SELECT 1 FROM runs WHERE id=? AND token=? AND status IN ('running','dispatching') AND expires>?",
        id,
        token,
        now,
      )
    )
      throw Error("Run cancelled or lease expired")
  }
  function save(id, body, kind) {
    write("UPDATE runs SET status=?,body=?,token=NULL WHERE id=?", body.status, JSON.stringify(body), id)
    if (kind === "draft" || kind === "edit")
      write("INSERT INTO revisions VALUES(?,?,?)", id, body.revision, JSON.stringify(body.packet))
    write("INSERT INTO events VALUES (?,?,?,?)", id, kind, Date.now(), body.revision ?? null)
    return get(id)
  }
  const vault = vaultQueue(db, atomic, save)
  vault.recover(Date.now())
  return {
    cleanup,
    beginDispatch: vault.beginDispatch,
    vaultActivity: vault.vaultActivity,
    vaultStatus: vault.vaultStatus,
    close: () => db.close(),
    current,
    get,
    version,
    propose: (config) =>
      Number(
        write("INSERT INTO versions(body,skill) VALUES(?,?)", JSON.stringify(config), skillFor(config)).lastInsertRowid,
      ),
    activate: (id, enabled, now = Date.now()) =>
      atomic(() => {
        if (version(id).vault && enabled) throw Error("Vault drafts require manual approval")
        const old = current()
        if (old?.version === id && old.enabled === Number(enabled)) return old
        cancel()
        write("INSERT OR REPLACE INTO active VALUES (1,?,?,?)", id, Number(enabled), now)
        return current()
      }),
    pause: () =>
      atomic(() => {
        cancel()
        write("UPDATE active SET enabled=0")
        return current()
      }),
    due: (now = Date.now()) =>
      atomic(() => {
        const cfg = current()
        if (!cfg?.enabled) return null
        const config = version(cfg.version)
        if (config.vault) throw Error("Vault drafts require manual approval")
        const times = occurrences(config, cfg.cursor, now)
        if (times.length)
          write(
            "UPDATE runs SET status='skipped',token=NULL,body=? WHERE request LIKE 'scheduled:%' AND (status='queued' OR (status='running' AND expires<=?))",
            JSON.stringify({ reason: "Superseded on wake" }),
            now,
          )
        for (const when of times) {
          const latest = when === times.at(-1)
          write(
            "INSERT OR IGNORE INTO runs(request,version,status,created,body) VALUES (?,?,?,?,?)",
            "scheduled:" + when,
            cfg.version,
            latest ? "queued" : "skipped",
            now,
            latest ? "{}" : JSON.stringify({ reason: "Superseded on wake" }),
          )
        }
        write("UPDATE active SET cursor=max(cursor,?)", now)
        return (
          row(
            "SELECT request FROM runs WHERE request LIKE 'scheduled:%' AND (status='queued' OR (status='running' AND expires<=?)) ORDER BY id DESC LIMIT 1",
            now,
          )?.request ?? null
        )
      }),
    claim: (key, now = Date.now(), prepare = false, resume = false) =>
      atomic(() => {
        const cfg = current()
        if (!cfg) throw Error("Approve a version first")
        if (!resume && key.startsWith("manual:"))
          write(
            "INSERT OR IGNORE INTO runs(request,version,status,created) VALUES (?,?,'queued',?)",
            key,
            cfg.version,
            now,
          )
        const r = row("SELECT * FROM runs WHERE request=?", key)
        if (!r) throw Error("Unknown run")
        if (r.status === "dispatching" && r.expires <= now) {
          vault.interrupted(r.id)
          return null
        }
        const retry = r.status === "running" && r.expires <= now
        const body = JSON.parse(r.body)
        // Recover an abandoned resume without turning a plain run into dispatch.
        if (retry && body.pending) {
          save(r.id, { ...body, status: "waiting" }, "waiting")
          if (!resume) return null
        }
        const pending = r.status === "waiting" || (retry && !!body.pending)
        if (resume ? !pending : !(retry || r.status === "queued" || (r.status === "prepared" && !prepare))) return null
        const attempt = r.attempts + Number(!pending)
        if (attempt > 3) {
          save(r.id, { status: "failed", reason: "Lease expired three times" }, "failed")
          return null
        }
        const config = version(r.version)
        if (config.vault && (!key.startsWith("manual:") || cfg.enabled || cfg.version !== r.version))
          throw Error("Vault drafts require manual approval")
        if (pending && (!config.vault || !body.inputs || !body.pending)) throw Error("Invalid pending vault run")
        const token = randomUUID()
        write(
          "UPDATE runs SET token=?,expires=?,attempts=?,status='running' WHERE id=?",
          token,
          now + leaseMs,
          attempt,
          r.id,
        )
        return { id: r.id, token, config, version: r.version, attempt, inputs: body.inputs, pending: body.pending }
      }),
    byKey: (key) => get(row("SELECT id FROM runs WHERE request=?", key)?.id ?? 0),
    assertActive: (lease) => leased(lease, Date.now()),
    pin: (lease, inputs) =>
      atomic(() => {
        leased(lease, Date.now())
        write("UPDATE runs SET body=? WHERE id=?", JSON.stringify({ inputs }), lease.id)
      }),
    finish: (lease, body, now = Date.now()) =>
      atomic(() => {
        leased(lease, now)
        if (body.status === "prepared") write("UPDATE runs SET attempts=0 WHERE id=?", lease.id)
        if (
          body.status === "review" &&
          body.selected.some((url) =>
            row(
              "SELECT 1 FROM runs, json_each(body, '$.selected') AS selected WHERE status IN ('review','rejected','exported') AND selected.value=?",
              url,
            ),
          )
        )
          return save(
            lease.id,
            {
              status: "skipped",
              reason: "Story selected by another run",
              usage: body.usage,
              durationMs: body.durationMs,
            },
            "skipped",
          )
        return save(lease.id, body, body.status === "review" ? "draft" : body.status)
      }),
    seen: () =>
      new Set(
        db
          .prepare(
            "SELECT value FROM runs,json_each(body,'$.selected') WHERE status IN ('review','exported','rejected')",
          )
          .all()
          .map((r) => r.value),
      ),
    revise: (id, revision, action, fn) =>
      atomic(() => {
        const run = get(id)
        if (run.revision !== revision || run.status !== (action === "record" ? "exported" : "review"))
          throw Error("Review the current open revision first")
        return save(id, fn(run), action)
      }),
    details: (id) => ({
      ...get(id),
      revisions: db
        .prepare("SELECT revision,body FROM revisions WHERE run=? ORDER BY revision")
        .all(id)
        .map((r) => ({ revision: r.revision, packet: JSON.parse(r.body) })),
      events: db.prepare("SELECT kind,at,revision FROM events WHERE run=? ORDER BY rowid").all(id),
    }),
    history: () =>
      db
        .prepare("SELECT id,request,version,status,created,body FROM runs ORDER BY id DESC")
        .all()
        .map(({ body, ...r }) => {
          const { revision, reason, missing, usage, durationMs } = JSON.parse(body)
          return { ...r, revision, reason, missing: missing?.length, usage, durationMs }
        }),
    purge: () =>
      atomic(() => {
        cleanup.enqueue("purge")
        db.exec("DELETE FROM active;DELETE FROM versions;DELETE FROM runs;DELETE FROM revisions;DELETE FROM events;")
      }),
  }
}
