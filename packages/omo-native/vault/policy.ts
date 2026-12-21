import { createScheduler } from "./scheduler.ts"
import type { PilotHost } from "./schedule-plan.ts"
import { lifecycle, type VerifyReceipt } from "./lifecycle.ts"
import { suggestion } from "./operations.ts"
import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { validatePacket } from "../bin/lib/routines/editor.js"
import { bindingDigest, createLedger, type Binding } from "./ledger.ts"
import { digest, freezeDraft, type FrozenDraft } from "./request.ts"

export type Session = {
  owner: string
  client: string
  session: string
  interactive: boolean
  unlocked: boolean
}

// These ports belong to the trusted host. No session fields or callbacks come from the proposal.
export type Host = {
  pilot?: PilotHost
  clock: () => number
  session: () => Session
  active: (scope: FrozenDraft["scope"]) => boolean
  available: (item: string, generation: number) => boolean
  confirm: (preview: FrozenDraft & { expires: number }) => Promise<boolean | undefined>
  verifyReceipt?: VerifyReceipt
  send: (
    item: string,
    generation: number,
    call: FrozenDraft["call"],
    grant: string,
  ) => Promise<{ packet: unknown; tokens: number }>
}
type Decision = { status: "waiting" | "approved" | "denied"; id?: string }
const denied: Decision = Object.freeze({ status: "denied" })
const waiting: Decision = Object.freeze({ status: "waiting" })
const unknown = Object.freeze({ status: "unknown" } as const)

export function createVault(db: DatabaseSync, host: Host) {
  const ledger = createLedger(db, host.clock)
  const { atomic, row, write, audit, transition } = ledger
  function identity() {
    const s = host.session()
    if (![s.owner, s.client, s.session].every((v) => typeof v === "string" && v.trim()))
      throw Error("Session unavailable")
    return { ...s, owner: digest(s.owner) }
  }
  const life = lifecycle(db, ledger, identity, owner, host.verifyReceipt)
  function owner() {
    const s = identity()
    if (s.interactive !== true || s.unlocked !== true || row("SELECT 1 FROM locks WHERE owner=?", s.owner))
      throw Error("Owner unavailable")
    return s.owner
  }
  function enroll(binding: Binding, calls: number) {
    if (!Number.isSafeInteger(calls) || calls < 1) throw Error("Invalid call limit")
    const key = digest(binding.item)
    atomic((now) => {
      write(
        "INSERT INTO items(item,owner,binding,remaining) VALUES(?,?,?,?)",
        key,
        owner(),
        bindingDigest(binding),
        calls,
      )
      life.register(binding)
      audit(now, key, "enrolled")
    })
  }

  type Step = "propose" | "preview" | "approve" | "deny" | "defer" | "reserve"
  function check(
    step: Step,
    draft: FrozenDraft | undefined,
    id: string,
    waitForApproval = false,
  ): Decision & { generation?: number; expires?: number } {
    try {
      return atomic((now) => {
        const refuse = (reason: Parameters<typeof audit>[4]) => {
          audit(now, identity().owner, "denied", null, reason, draft?.scope.operation)
          return denied
        }
        if (!draft) return refuse("invalid")
        const s = identity()
        const { scope } = draft
        const key = digest(scope.item)
        const item = row("SELECT * FROM items WHERE item=? AND owner=?", key, s.owner)
        if (
          !item ||
          !row("SELECT 1 FROM targets WHERE item=?", key) ||
          item.policy !== "ask" ||
          item.binding !== bindingDigest({ ...scope, client: s.client })
        )
          return refuse("policy")
        if (
          scope.operation !== "editor.draft" &&
          !row("SELECT 1 FROM permissions WHERE item=? AND operation=?", key, scope.operation)
        )
          return refuse("policy")
        if (s.unlocked !== true) {
          ledger.invalidate(now, s.owner, null)
          return waiting
        }
        if (s.interactive !== true || row("SELECT 1 FROM locks WHERE owner=?", s.owner)) return waiting
        const generation = Number(item.generation)
        const fingerprint = digest([draft.digest, s.owner, s.client, s.session, generation, item.revision])
        // Attempts and content can change on retry. A dispatched logical run stays spent.
        const run = digest([s.owner, scope.profile, scope.routine, scope.run])
        const previous = row(
          "SELECT * FROM grants WHERE run=? AND state IN ('waiting','reviewing','approved','unknown','confirmed')",
          run,
        )
        if (previous && (previous.state === "unknown" || previous.state === "confirmed")) return refuse("replay")
        if (previous && (now < Number(previous.issued) || now >= Number(previous.expires))) {
          transition(now, String(previous.id), String(previous.state), "expired")
          return denied
        }
        if (
          step === "reserve" &&
          waitForApproval &&
          previous?.id === id &&
          previous.fingerprint === fingerprint &&
          (previous.state === "waiting" || previous.state === "reviewing")
        )
          return waiting
        if (
          step !== "propose" &&
          (!previous ||
            previous.id !== id ||
            previous.fingerprint !== fingerprint ||
            previous.state !== (step === "reserve" ? "approved" : step === "preview" ? "waiting" : "reviewing"))
        )
          return refuse("mismatch")
        if (step === "deny") {
          transition(now, id, "reviewing", "denied")
          return denied
        }
        if (step === "defer") {
          transition(now, id, "reviewing", "waiting")
          return waiting
        }
        if (host.active(scope) !== true || Number(item.remaining) < 1) {
          if (previous && previous.id === id) transition(now, id, String(previous.state), "cancelled")
          return refuse(Number(item.remaining) < 1 ? "budget" : "inactive")
        }
        if (host.available(scope.item, generation) !== true) {
          if (step === "approve") transition(now, id, "reviewing", "waiting")
          return waiting
        }
        if (step === "propose") {
          if (previous) return refuse("replay")
          write("INSERT INTO grants VALUES(?,?,?,?,?,?,'waiting')", id, key, run, fingerprint, now, now + 300000)
          write("INSERT INTO operations VALUES(?,?)", id, scope.operation)
          audit(now, id, "waiting", null, null, scope.operation)
          return { status: "waiting", id }
        }
        if (step === "preview") {
          transition(now, id, "waiting", "reviewing")
          return { status: "waiting", id, expires: Number(previous?.expires) }
        }
        if (step === "approve") {
          transition(now, id, "reviewing", "approved")
          return { status: "approved" }
        }
        if (write("UPDATE items SET remaining=remaining-1 WHERE item=? AND remaining>0", key) !== 1)
          return refuse("budget")
        transition(now, id, "approved", "unknown")
        return { status: "approved", generation }
      })
    } catch {
      return denied
    }
  }
  async function review(id: string, raw: string): Promise<Decision> {
    const draft = freezeDraft(raw)
    const preview = check("preview", draft, id)
    if (!draft || preview.expires === undefined) return preview
    try {
      const answer = await host.confirm(Object.freeze({ ...draft, expires: preview.expires }))
      if (answer === undefined) return check("defer", draft, id)
      return check(answer === true ? "approve" : "deny", draft, id)
    } catch {
      return check("defer", draft, id)
    }
  }
  async function dispatch(id: string, raw: string, { waitForApproval = false } = {}) {
    const draft = freezeDraft(raw)
    const reservation = check("reserve", draft, id, waitForApproval)
    if (!draft || reservation.generation === undefined) return reservation
    return deliver(draft, reservation.generation, id)
  }
  async function deliver(draft: FrozenDraft, generation: number, id: string) {
    // There is no await between the durable reservation and initiating the call.
    try {
      const { packet, tokens } = await host.send(draft.scope.item, generation, draft.call, id)
      if (!Number.isSafeInteger(tokens) || tokens < 0 || tokens > 100000) return unknown
      const validated =
        draft.scope.operation !== "editor.draft"
          ? suggestion(draft.scope.operation, packet)
          : validatePacket(
              packet,
              draft.sources.map((id) => ({ id })),
            )
      atomic((now) => transition(now, id, "unknown", "confirmed", tokens))
      return { status: "confirmed" as const, packet: validated, tokens }
    } catch {
      return unknown
    }
  }
  const pilot = createScheduler(db, ledger, host, identity, owner, deliver)
  return {
    scheduler: pilot.scheduler,
    lifecycle: { stop: life.stop },
    runner: { propose: (raw: string): Decision => check("propose", freezeDraft(raw), randomUUID()), dispatch },
    owner: {
      ...life.owner,
      ...pilot.owner,
      enroll,
      review,
      configure: (id: string, mode: "ask" | "never") => ledger.settings(owner(), digest(id), mode),
      rotate: (id: string) => ledger.settings(owner(), digest(id), "rotate"),
      cancel: (id: string) => ledger.cancel(owner(), id),
      lock: () => ledger.lock(owner(), true),
      unlock: () => {
        const s = identity()
        if (s.interactive !== true || s.unlocked !== true) throw Error("Owner unavailable")
        ledger.lock(s.owner, false)
      },
    },
  }
}
