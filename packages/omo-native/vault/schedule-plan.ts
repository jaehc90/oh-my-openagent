import { z } from "zod/v4"
import { occurrences } from "../bin/lib/routines/schedule.js"
import { bindingDigest } from "./ledger.ts"
import { freezeDraft, type FrozenDraft } from "./request.ts"

const plan = z.strictObject({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  zone: z.string().min(1).max(80),
  weekdays: z.boolean(),
  expires: z.int().positive(),
  maxCalls: z.int().min(1).max(7),
  maxCostMicros: z.int().min(1).max(100000000),
  requests: z.array(z.unknown()).min(1).max(7),
})

// Preview includes every exact request. Only its digest is retained after review.
export function reviewPlan(raw: string, now: number, client: string, price: number) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 700000) throw Error("Invalid plan")
  const { requests, ...config } = plan.parse(JSON.parse(raw))
  const { expires, maxCalls, maxCostMicros } = config
  if (
    expires <= now ||
    expires - now > 7 * 86400000 ||
    !Number.isSafeInteger(price) ||
    price <= 0 ||
    price > maxCostMicros
  )
    throw Error("Invalid limits")
  const times = occurrences(config, now, expires - 1).map(Date.parse)
  if (times.length !== requests.length || maxCalls > times.length) throw Error("Invalid occurrence count")
  const runs = new Set<number>()
  let binding: string | undefined
  const slots = requests.map((arg, i) => {
    const draft = freezeDraft(JSON.stringify(arg))
    if (!draft || draft.scope.operation !== "editor.draft" || draft.scope.attempt !== 1 || runs.has(draft.scope.run))
      throw Error("Invalid draft")
    runs.add(draft.scope.run)
    const current = bindingDigest({ ...draft.scope, client })
    if (binding && binding !== current) throw Error("Mixed bindings")
    binding = current
    return Object.freeze({ at: times[i], draft })
  })
  return Object.freeze({ ...config, price, slots: Object.freeze(slots) })
}
export type SchedulePreview = ReturnType<typeof reviewPlan>
export type PilotHost = {
  confirm: (plan: SchedulePreview) => Promise<boolean>
  attested: () => boolean
  // Restricted to connectors with an exact, fixed USD fee per confirmed operation.
  priceMicros: () => number
}
export type Deliver = (
  draft: FrozenDraft,
  generation: number,
  id: string,
) => Promise<{ status: "unknown" } | { status: "confirmed"; packet: unknown; tokens: number }>
