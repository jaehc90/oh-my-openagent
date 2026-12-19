import { createInterface } from "node:readline/promises"
import { escapeForDisplay } from "../display-escape.js"
import { review } from "./review.js"

export function renderReview(run) {
  if (run.status !== "review") throw Error("Choose an open draft from the inbox")
  const { packet, sources } = run
  const sections = [
    "OmO  /  Writing inbox     #" + run.id + "   ·   revision " + run.revision + "   ·   " + run.usage.model,
    "POST\n" + packet.post,
    "FIRST COMMENT\n" + packet.comment,
    "THUMBNAIL\n" + packet.thumbnail + "\nAlt text: " + packet.alt,
    "WHY THIS STORY\n" + packet.reason,
    "CHECK EACH CLAIM",
  ]
  for (const { claim, sourceId } of packet.claims) {
    const s = sources.find((item) => item.id === sourceId)
    sections.push(
      "[" + s.id + "] " + claim + "\n" + s.title + "  ·  " + (s.date ?? "undated") + "\n" + s.url + "\n" + s.excerpt,
    )
  }
  if (run.missing.length) sections.push("UNAVAILABLE FEEDS\n" + run.missing.join("\n"))
  if (run.warnings.length) sections.push("REVIEW FLAGS\n" + run.warnings.join("\n"))
  return escapeForDisplay(sections.join("\n\n"), { keepLineFeeds: true })
}

export async function interactiveReview(store, id) {
  const run = store.get(id)
  console.log(renderReview(run))
  if (!process.stdin.isTTY || !process.stdout.isTTY) return
  const ui = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const action = await ui.question(
      "\nType verified to accept for local export, reject to discard, or Enter to leave open. ",
    )
    if (action === "verified" || action === "reject") {
      const result = review(store, id, run.revision, action === "verified" ? "accept" : "reject")
      console.log("Run " + id + " · " + result.status)
    }
  } finally {
    ui.close()
  }
}
