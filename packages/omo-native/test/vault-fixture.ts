import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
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

export function fixture(db = new DatabaseSync(":memory:")) {
  const session: Session = {
    owner: "owner-1",
    client: "native-1",
    session: "session-1",
    unlocked: true,
    interactive: true,
  }
  const secret = randomUUID()
  const state = {
    session,
    now: 1000,
    active: true,
    available: true,
    decision: true as boolean | undefined,
    mode: "ok",
    bodies: [] as string[],
    previews: [] as string[],
    duringPrompt: () => {},
  }
  const vault = createVault(db, {
    clock: () => state.now,
    session: () => state.session,
    active: () => state.active,
    available: () => state.available,
    confirm: async (preview) => {
      state.previews.push(preview.call.body)
      state.duringPrompt()
      return state.decision
    },
    // Simulate transport authentication locally. Only the model body is captured.
    send: async (item, generation, call) => {
      if (item !== binding.item || generation !== 1 || !state.available) throw Error("Unavailable")
      const transport = { authorization: "Bearer " + secret, body: call.body }
      state.bodies.push(transport.body)
      if (state.mode === "timeout") throw Error(transport.authorization)
      const packet = {
        post: "Example",
        comment: "comment",
        thumbnail: "image",
        alt: "description",
        reason: "reason",
        claims: [{ claim: "news", sourceId: "s1" }],
      }
      if (state.mode === "echo") packet.post = secret
      if (state.mode === "malformed") packet.claims[0].sourceId = "invented"
      if (JSON.stringify(packet).includes(secret)) throw Error("Invalid response")
      return { packet, tokens: state.mode === "usage" ? -1 : 12 }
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
  return { db, vault, state, setup, approved, leaked: (value: string | Buffer) => value.includes(secret) }
}
