import { randomUUID } from "node:crypto"
import type { FrozenDraft } from "../vault/request.ts"

// Local store and transport simulator. No network, environment, key import or read API.
export function createTestConnector(item: string) {
  const credential = randomUUID()
  const state = { available: true, mode: "ok", bodies: [] as string[] }
  const available = (id: string, generation: number) => state.available && id === item && generation === 1
  const leaked = (value: string | Buffer) => value.includes(credential)
  function provider(request: { authorization: string; body: string }) {
    if (request.authorization !== "Bearer " + credential) throw Error("Authentication failed")
    state.bodies.push(request.body)
    if (state.mode === "timeout") throw Error(request.authorization)
    if (state.mode === "editor.plan")
      return { packet: { time: "12:00", zone: "UTC", weekdays: true, audience: "writers" }, tokens: 14 }
    if (["editor.teach", "editor.learn"].includes(state.mode)) return { packet: { guide: "Keep it clear" }, tokens: 16 }
    const packet = {
      post: state.mode === "echo" ? request.authorization : "Example",
      comment: "comment",
      thumbnail: "image",
      alt: "description",
      reason: "reason",
      claims: [{ claim: "news", sourceId: state.mode === "malformed" ? "invented" : "s1" }],
    }
    return { packet, tokens: state.mode === "usage" ? -1 : 12 }
  }
  async function send(id: string, generation: number, call: FrozenDraft["call"]) {
    if (!available(id, generation) || leaked(call.body)) throw Error("Unavailable")
    const reply = provider({ authorization: "Bearer " + credential, body: call.body })
    if (leaked(JSON.stringify(reply))) throw Error("Invalid response")
    return reply
  }
  return { state, available, send, leaked }
}
