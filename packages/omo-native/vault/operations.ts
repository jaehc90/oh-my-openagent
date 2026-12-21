import { z } from "zod/v4"
const text = (n: number) => z.string().max(n).regex(/\S/u)
const plan = z.strictObject({
  audience: text(500),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  zone: text(80).refine((zone) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone })
      return true
    } catch {
      return false
    }
  }),
  weekdays: z.boolean(),
})
export const planning = plan.extend({ instruction: text(1000) })
export const teaching = z.strictObject({
  samples: z
    .array(text(10000))
    .min(1)
    .max(100)
    .refine((samples) => samples.join("").length <= 34000),
})
export const learning = z
  .strictObject({ guide: text(4000), original: text(3000), final: text(3000) })
  .refine((p) => p.original !== p.final)
const guide = z.strictObject({ guide: text(4000) })
export function suggestion(operation: string, value: unknown) {
  if (operation === "editor.plan") return plan.parse(value)
  if (operation === "editor.teach" || operation === "editor.learn") return guide.parse(value)
  throw Error("Unknown operation")
}
export const instructions = {
  "editor.draft":
    "Draft one post as JSON with strings post, comment, thumbnail, alt and reason plus claims [{claim, sourceId}] citing the supplied sources.",
  "editor.plan":
    "Return only JSON fields time (HH:mm), zone, weekdays (boolean) and audience for the requested daily or weekday schedule.",
  "editor.teach": "Return only JSON with a guide describing style without quoting private examples.",
  "editor.learn": "Return only JSON with an updated guide inferred from final edits without quoting the samples.",
}
