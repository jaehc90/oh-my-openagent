import { createHash, randomUUID } from "node:crypto"
import { draftInputs, validatePacket } from "./editor.js"
import { limits, modelId } from "./model.js"
import { vaultSkill } from "./vault-binding.js"
import { vaultWire } from "./vault-wire.js"

const isRef = (value) =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
const denied = { status: "denied", reason: "Vault access denied" }
const unknown = { status: "unknown", reason: "Vault delivery uncertain. Check activity before another run." }

export function draftProposal(lease, inputs) {
  const { item, account, profile, routine } = lease.config.vault
  return {
    item,
    profile,
    account,
    routine,
    version: lease.version,
    skill: vaultSkill,
    run: lease.id,
    attempt: lease.attempt,
    operation: "editor.draft",
    model: modelId,
    destination: "https://api.openai.com/v1/responses",
    payload: draftInputs({ ...lease.config, sources: inputs.sources }),
  }
}

async function roundTrip(exchange, frame) {
  const controller = new AbortController()
  let timeout
  try {
    const wire = vaultWire(frame)
    if (Buffer.byteLength(wire) > 100000) throw Error("Oversized request")
    // Dispatch includes owner review and receipt prompts within the three-minute lease.
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(
        () => {
          controller.abort()
          reject(Error("Timed out"))
        },
        frame.kind === "dispatch" ? 120000 : limits.timeoutMs + 5000,
      )
    })
    const reply = await Promise.race([exchange(wire, controller.signal), deadline])
    if (typeof reply !== "string" || Buffer.byteLength(reply) > 64000) throw Error("Invalid reply")
    const value = JSON.parse(reply)
    if (value?.protocol !== 1 || value.correlation !== frame.correlation) throw Error("Unexpected reply")
    return value
  } finally {
    clearTimeout(timeout)
  }
}

// No broker discovery via environment, user paths, flags or localhost. The
// platform host must supply an authenticated exchange before any disclosure.
export async function vaultDraft(store, lease, inputs, exchange) {
  const request = draftProposal(lease, inputs)
  if (Buffer.byteLength(JSON.stringify(request)) > 96000) return denied
  const digest = createHash("sha256")
    .update(JSON.stringify([request, inputs]))
    .digest("hex")
  const prior = lease.pending
  if (prior && (prior.digest !== digest || (prior.id !== undefined && !isRef(prior.id)))) return denied
  const id = prior?.id
  const waiting = (ref, reason) => ({
    status: "waiting",
    inputs,
    pending: { digest, ...(ref ? { id: ref } : {}) },
    reason,
  })
  if (store.cleanup.remaining()) return waiting(id, "Run vault-sync to finish pending cancellations")
  if (!exchange) return waiting(id, "Vault unavailable")
  const frame = {
    protocol: 1,
    correlation: randomUUID(),
    kind: id ? "dispatch" : "propose",
    request,
    ...(id ? { id } : {}),
  }
  if (id) store.beginDispatch(lease)
  else store.assertActive(lease)
  try {
    const reply = await roundTrip(exchange, frame)
    const count = Object.keys(reply).length
    if (reply.status === "denied" && count === 3) return denied
    if (reply.status === "waiting") {
      if (count === 3) return waiting(id, id ? "Waiting for vault approval or unlock" : "Vault unavailable")
      if (!id && count === 4 && isRef(reply.id)) return waiting(reply.id, "Waiting for owner approval")
    }
    if (!id) return denied
    if (
      reply.status !== "confirmed" ||
      count !== 5 ||
      !Number.isSafeInteger(reply.tokens) ||
      reply.tokens < 0 ||
      reply.tokens > 100000
    )
      return unknown
    return { status: "confirmed", packet: validatePacket(reply.packet, request.payload.sources), tokens: reply.tokens }
  } catch {
    return id ? unknown : waiting(undefined, "Vault unavailable")
  }
}
