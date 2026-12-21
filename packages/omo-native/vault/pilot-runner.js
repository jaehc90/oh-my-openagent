// Reference host only. No CLI flags, automatic timer or transport discovery.
import { draftProposal } from "../bin/lib/routines/vault-client.js"
import { validatePacket } from "../bin/lib/routines/editor.js"
import { revision } from "../bin/lib/routines/review.js"

export function pilotRunner(store) {
  const leases = new Map()
  function active(scope) {
    const lease = leases.get(scope.run)
    if (!lease || lease.version !== scope.version || lease.attempt !== scope.attempt || store.cleanup.remaining())
      return false
    try {
      store.assertActive(lease)
      return true
    } catch {
      return false
    }
  }
  function prepared(key) {
    const run = store.byKey(key)
    const config = store.version(run.version)
    if (
      !key.startsWith("manual:") ||
      !config.vault ||
      store.current()?.version !== run.version ||
      run.status !== "prepared" ||
      !run.inputs.sources.length ||
      store.cleanup.remaining()
    )
      throw Error("Prepare an active vault draft first")
    return draftProposal({ ...run, config, attempt: 1 }, run.inputs)
  }
  async function run(key, id, scheduler) {
    const snapshot = prepared(key)
    if (!scheduler.due(id, JSON.stringify(snapshot))) return { status: "idle" }
    const lease = store.claim(key)
    if (!lease || lease.id !== snapshot.run) throw Error("Inactive pilot run")
    const request = draftProposal(lease, lease.inputs)
    if (JSON.stringify(request) !== JSON.stringify(snapshot)) return store.finish(lease, { status: "denied" })
    const { sources } = lease.inputs
    const seen = store.seen()
    if (sources.some((s) => seen.has(s.url)))
      return store.finish(lease, { status: "skipped", reason: "Previously selected source" })
    store.beginDispatch(lease)
    leases.set(lease.id, lease)
    let result = { status: "unknown", reason: "Check the owner schedule report before retrying" }
    try {
      const reply = await scheduler.tick(id, JSON.stringify(request))
      if (reply.status === "denied") result = { status: "denied", reason: "Schedule unavailable" }
      if (reply.status === "confirmed") {
        const packet = validatePacket(reply.packet, sources)
        result = {
          ...lease.inputs,
          status: "review",
          revision: 1,
          ...revision(packet, sources),
          usage: { model: lease.config.model, tokens: reply.tokens, estimatedUsd: null },
        }
      }
    } catch {
      // A broken channel after dispatch leaves delivery uncertain.
    } finally {
      leases.delete(lease.id)
    }
    return store.finish(lease, result)
  }
  return { prepared, active, run }
}
