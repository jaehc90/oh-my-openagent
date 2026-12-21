import type { Receipt } from "../vault/lifecycle.ts"
import { createTestConnector } from "./vault-connector.ts"
import { createVault, type Session } from "../vault/policy.ts"
import { proposal } from "./vault-input.ts"

export const raw = JSON.stringify(proposal())
export const binding = {
  item: "item-100",
  account: "account-1",
  profile: "work",
  routine: "morning",
  version: 2,
  skill: "brief-vault-1",
  client: "native-1",
} as const

export async function fixture(path = ":memory:") {
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(path)
  const session: Session = {
    owner: "owner-1",
    client: "native-1",
    session: "session-1",
    unlocked: true,
    interactive: true,
  }
  const { state: transport, available, send, leaked } = createTestConnector(binding.item)
  const state = Object.assign(transport, {
    session,
    receipt: undefined as Receipt | undefined,
    schedules: [] as string[],
    price: 1000,
    attested: true,
    scheduleDecision: true,
    now: 1000,
    active: true,
    checkLease: (_scope: import("../vault/request.ts").FrozenDraft["scope"]) => true,
    decision: true as boolean | undefined,
    previews: [] as string[],
    duringPrompt: () => {},
  })
  const vault = createVault(db, {
    pilot: {
      attested: () => state.attested,
      priceMicros: () => state.price,
      confirm: async (preview) => {
        state.schedules.push(JSON.stringify(preview))
        state.duringPrompt()
        return state.scheduleDecision
      },
    },
    clock: () => state.now,
    session: () => state.session,
    active: (scope) => state.active && state.checkLease(scope),
    available,
    verifyReceipt: async () => state.receipt,
    send,
    confirm: async (preview) => {
      state.previews.push(preview.call.body)
      state.duringPrompt()
      return state.decision
    },
  })
  function setup(budget = 2) {
    vault.owner.enroll(binding, budget)
    vault.owner.configure(binding.item, "ask")
  }
  async function approved(body = raw) {
    const pending = vault.runner.propose(body)
    if (pending.status !== "waiting" || !pending.id) throw Error("Expected pending")
    const result = await vault.owner.review(pending.id, body)
    if (result.status !== "approved") throw Error("Expected approval")
    return pending.id
  }
  return { db, vault, state, setup, approved, leaked }
}
