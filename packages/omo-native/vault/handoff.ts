import { z } from "zod/v4"
import type { createVault } from "./policy.ts"

const common = { protocol: z.literal(1), correlation: z.uuidv4(), request: z.unknown() }
const frame = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("propose") }),
  z.strictObject({ ...common, kind: z.literal("dispatch"), id: z.uuidv4() }),
])

// Broker-side contract only. The platform must authenticate the peer before
// accepting any frames. Owner review lives outside this interface.
export async function handleVaultFrame(runner: ReturnType<typeof createVault>["runner"], wire: string) {
  let correlation: string | undefined
  let dispatching = false
  try {
    if (typeof wire !== "string" || Buffer.byteLength(wire) > 100000) throw Error("Invalid frame")
    const message = frame.parse(JSON.parse(wire))
    correlation = message.correlation
    const raw = JSON.stringify(message.request)
    dispatching = message.kind === "dispatch"
    const result =
      message.kind === "dispatch"
        ? await runner.dispatch(message.id, raw, { waitForApproval: true })
        : runner.propose(raw)
    const header = { protocol: 1, correlation }
    switch (result.status) {
      case "confirmed":
        return JSON.stringify({ ...header, status: "confirmed", packet: result.packet, tokens: result.tokens })
      case "waiting":
        return JSON.stringify({ ...header, status: "waiting", id: result.id })
      case "unknown":
        return JSON.stringify({ ...header, status: "unknown" })
      default:
        return JSON.stringify({ ...header, status: "denied" })
    }
  } catch {
    return JSON.stringify({ protocol: 1, correlation, status: dispatching ? "unknown" : "denied" })
  }
}
