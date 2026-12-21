import type { DatabaseSync } from "node:sqlite"
import type { createLedger } from "./ledger.ts"
export const windowMs = 300000

export function createSchedules(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS schedules(
 id TEXT PRIMARY KEY,item TEXT NOT NULL,session TEXT NOT NULL,generation INTEGER NOT NULL,
 revision INTEGER NOT NULL,issued INTEGER NOT NULL,expires INTEGER NOT NULL,last INTEGER NOT NULL,
 price INTEGER NOT NULL,calls INTEGER NOT NULL,budget INTEGER NOT NULL,status TEXT NOT NULL
 ) STRICT;
 CREATE UNIQUE INDEX IF NOT EXISTS one_schedule ON schedules(item) WHERE status='active';
 CREATE TABLE IF NOT EXISTS slots(
 id TEXT PRIMARY KEY,schedule TEXT NOT NULL,at INTEGER NOT NULL,fingerprint TEXT NOT NULL,
 occurrence TEXT NOT NULL,status TEXT NOT NULL,UNIQUE(schedule,at)
 ) STRICT;
 CREATE UNIQUE INDEX IF NOT EXISTS one_delivery ON slots(occurrence) WHERE status='reserved';
 `)
}

export function scheduleQueries(db: DatabaseSync, ledger: ReturnType<typeof createLedger>, owner: () => string) {
  const { atomic, write, row, stopSchedule: stop } = ledger
  function advance(now: number, id: string) {
    write(
      "UPDATE slots SET status='missed' WHERE schedule=? AND status='pending' AND (at+?<=? OR schedule IN (SELECT id FROM schedules WHERE expires<=?))",
      id,
      windowMs,
      now,
      now,
    )
    write("UPDATE schedules SET status='expired' WHERE id=? AND expires<=? AND status='active'", id, now)
  }
  function owned(id: string) {
    const schedule = row(
      "SELECT s.* FROM schedules s JOIN items i ON i.item=s.item WHERE s.id=? AND i.owner=?",
      id,
      owner(),
    )
    if (!schedule) throw Error("Schedule unavailable")
    return schedule
  }
  function revokeSchedule(id: string) {
    atomic((now) => {
      owned(id)
      stop(now, id)
    })
  }
  function scheduleReport(id: string) {
    return atomic((now) => {
      const schedule = owned(id)
      advance(now, id)
      const slots = db
        .prepare(
          `SELECT s.id,s.at,coalesce(g.state,s.status) AS status,
  (SELECT a.tokens FROM audit a WHERE a.ref=s.id AND a.outcome='confirmed' LIMIT 1) AS tokens
 FROM slots s LEFT JOIN grants g ON g.id=s.id WHERE s.schedule=? ORDER BY s.at`,
        )
        .all(id)
        .map((r) => ({
          id: String(r.id),
          at: Number(r.at),
          status: String(r.status),
          tokens: r.tokens,
        }))
      const cost = (status: string) => slots.filter((s) => s.status === status).length * Number(schedule.price)
      return {
        slots,
        status: String(owned(id).status),
        confirmedMicros: cost("confirmed"),
        heldMicros: cost("unknown"),
        remainingCalls: Number(schedule.calls),
        remainingMicros: Number(schedule.budget),
      }
    })
  }
  return { advance, stop, owner: { scheduleReport, revokeSchedule } }
}
