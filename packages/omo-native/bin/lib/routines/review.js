import { flags, validatePacket } from "./editor.js"

export function revision(packet, sources) {
  const selected = [...new Set(packet.claims.map((claim) => sources.find((s) => s.id === claim.sourceId).url))]
  return { packet, selected, warnings: flags(packet, sources) }
}

function publication(value) {
  const { url, final, metrics = {} } = value
  const link = new URL(url)
  if (
    link.protocol !== "https:" ||
    !["www.linkedin.com", "linkedin.com"].includes(link.hostname) ||
    link.username ||
    link.password ||
    link.port ||
    url.length > 2048
  )
    throw Error("Supply a LinkedIn post URL")
  if (typeof final !== "string" || !final.trim() || final.length > 3000)
    throw Error("Supply final text up to 3000 characters")
  if (
    !metrics ||
    typeof metrics !== "object" ||
    Array.isArray(metrics) ||
    Object.entries(metrics).some(
      ([key, n]) =>
        !["impressions", "comments", "reactions", "shares"].includes(key) || !Number.isSafeInteger(n) || n < 0,
    )
  )
    throw Error("Invalid engagement metrics")
  return { url: link.origin + link.pathname, final, metrics }
}

export function review(store, id, revisionId, action, value) {
  return store.revise(id, revisionId, action, (run) => {
    switch (action) {
      case "edit":
        return { ...run, ...revision(validatePacket(value, run.sources), run.sources), revision: revisionId + 1 }
      case "accept":
        return { ...run, status: "exported" }
      case "reject":
        return { ...run, status: "rejected", reason: "Rejected by owner" }
      case "record":
        return { ...run, publication: publication(value) }
      default:
        throw Error("Unknown review action")
    }
  })
}
