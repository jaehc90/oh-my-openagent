import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { bindingDigest, type createLedger } from "./ledger.ts"
import type { Host, Session } from "./policy.ts"
import { digest, freezeDraft, type FrozenDraft } from "./request.ts"
import { scheduleQueries, windowMs } from "./schedule-ledger.ts"
import { reviewPlan, type Deliver } from "./schedule-plan.ts"

const denied = { status: "denied" } as const
function sessionKey(s: Session) {
  return digest([s.owner, s.client, s.session])
}

export function createScheduler(
  db: DatabaseSync,
  ledger: ReturnType<typeof createLedger>,
  host: Host,
  identity: () => Session,
  owner: () => string,
  deliver: Deliver,
) {
  const { atomic, row, write, audit } = ledger
  const queries = scheduleQueries(db, ledger, owner)
  function itemFor(draft: FrozenDraft, s: Session) {
    const item = row(
      `SELECT i.* FROM items i JOIN targets t ON i.item=t.item
 WHERE i.item=? AND i.owner=? AND i.binding=? AND i.policy='ask'`,
      digest(draft.scope.item),
      s.owner,
      bindingDigest({ ...draft.scope, client: s.client }),
    )
    if (!item || Number(item.remaining) < 1 || host.available(draft.scope.item, Number(item.generation)) !== true)
      return
    return item
  }
  async function authorizeSchedule(raw: string) {
    const pilot = host.pilot
    if (!pilot) return
    const id = randomUUID()
    try {
      const preview = atomic((now) => {
        owner()
        const s = identity()
        const plan = reviewPlan(raw, now, s.client, pilot.priceMicros())
        const item = itemFor(plan.slots[0].draft, s)
        if (!item) throw Error("Item unavailable")
        const prior = row("SELECT id FROM schedules WHERE item=? AND status='active'", item.item)
        if (prior) queries.advance(now, String(prior.id))
        if (row("SELECT id FROM schedules WHERE item=? AND status='active'", item.item)) return
        write(
          "INSERT INTO schedules VALUES(?,?,?,?,?,?,?,?,?,?,?,'reviewing')",
          id,
          item.item,
          sessionKey(s),
          item.generation,
          item.revision,
          now,
          plan.expires,
          now,
          plan.price,
          plan.maxCalls,
          plan.maxCostMicros,
        )
        for (const { at, draft } of plan.slots) {
          const occurrence = digest([s.owner, draft.scope.profile, draft.scope.routine, at])
          write("INSERT INTO slots VALUES(?,?,?,?,?,'pending')", randomUUID(), id, at, draft.digest, occurrence)
        }
        audit(now, id, "reviewing", null, null, "editor.schedule")
        return plan
      })
      if (!preview) return
      const accepted = await pilot.confirm(preview)
      return atomic((now) => {
        owner()
        const s = identity()
        const item = itemFor(preview.slots[0].draft, s)
        if (
          !item ||
          accepted !== true ||
          now >= preview.slots[0].at ||
          pilot.priceMicros() !== preview.price ||
          write(
            `UPDATE schedules SET status='active' WHERE id=? AND status='reviewing' AND session=? AND
 generation=? AND revision=? AND issued<=? AND issued+?>?`,
            id,
            sessionKey(s),
            item.generation,
            item.revision,
            now,
            windowMs,
            now,
          ) !== 1
        ) {
          queries.stop(now, id)
          return
        }
        audit(now, id, "approved", null, null, "editor.schedule")
        return id
      })
    } catch {
      try {
        atomic((now) => queries.stop(now, id))
      } catch {
        /* An incomplete review never authorizes dispatch. */
      }
      return
    }
  }

  function eligible(now: number, id: string, draft: FrozenDraft) {
    const pilot = host.pilot
    const s = identity()
    if (!pilot || s.interactive !== false || pilot.attested() !== true) return
    if (s.unlocked !== true || row("SELECT 1 FROM locks WHERE owner=?", s.owner)) {
      ledger.invalidate(now, s.owner, null)
      return
    }
    const schedule = row("SELECT * FROM schedules WHERE id=? AND status='active' AND session=?", id, sessionKey(s))
    if (!schedule) return
    queries.advance(now, id)
    if (now >= Number(schedule.expires)) return
    if (now < Number(schedule.last) || pilot.priceMicros() !== schedule.price) {
      queries.stop(now, id)
      return
    }
    write("UPDATE schedules SET last=? WHERE id=?", now, id)
    const slot = row(
      "SELECT * FROM slots WHERE schedule=? AND at<=? AND at+?>? AND status='pending' AND fingerprint=?",
      id,
      now,
      windowMs,
      now,
      draft.digest,
    )
    if (!slot) return
    return { slot, schedule, s }
  }
  // An early poll must not consume a prepared local run. Recheck everything
  // in the same transaction as the debit when the lease is actually acquired.
  function due(id: string, raw: string) {
    const draft = freezeDraft(raw)
    if (!draft || draft.scope.operation !== "editor.draft") return false
    try {
      return atomic((now) => !!eligible(now, id, draft))
    } catch {
      return false
    }
  }
  function reserve(now: number, id: string, draft: FrozenDraft) {
    const current = eligible(now, id, draft)
    if (!current) return
    const { slot, schedule, s } = current
    const item = itemFor(draft, s)
    if (
      !item ||
      schedule.item !== item.item ||
      item.revision !== schedule.revision ||
      item.generation !== schedule.generation ||
      row("SELECT 1 FROM grants WHERE item=? AND state='unknown'", item.item) ||
      host.active(draft.scope) !== true ||
      Number(schedule.calls) < 1 ||
      Number(schedule.budget) < Number(schedule.price)
    ) {
      queries.stop(now, id)
      return
    }
    const grant = String(slot.id)
    const run = digest([s.owner, draft.scope.profile, draft.scope.routine, draft.scope.run])
    // The same logical run index covers manual and scheduled delivery. Both
    // budgets and the uncertain receipt commit before handing off the call.
    if (
      write("UPDATE slots SET status='reserved' WHERE id=? AND status='pending'", grant) !== 1 ||
      write("UPDATE items SET remaining=remaining-1 WHERE item=? AND remaining>0", item.item) !== 1 ||
      write("UPDATE schedules SET calls=calls-1,budget=budget-price WHERE id=? AND calls>0 AND budget>=price", id) !== 1
    )
      throw Error("Reservation failed")
    if (
      write(
        "INSERT INTO grants VALUES(?,?,?,?,?,?,'unknown')",
        grant,
        item.item,
        run,
        draft.digest,
        now,
        schedule.expires,
      ) !== 1
    )
      throw Error("Missing reservation")
    write("INSERT INTO operations VALUES(?,'editor.draft')", grant)
    audit(now, grant, "unknown")
    return { grant, generation: Number(item.generation) }
  }
  async function tick(id: string, raw: string) {
    const draft = freezeDraft(raw)
    if (!draft || draft.scope.operation !== "editor.draft") return denied
    try {
      const reserved = atomic((now) => reserve(now, id, draft))
      if (!reserved) return denied
      return deliver(draft, reserved.generation, reserved.grant)
    } catch {
      return denied
    }
  }
  return { owner: { ...queries.owner, authorizeSchedule }, scheduler: { tick, due } }
}
