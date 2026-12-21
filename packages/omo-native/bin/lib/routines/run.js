import { draft } from "./editor.js"
import { collectFeeds } from "./feeds.js"
import { editorModel } from "./model.js"
import { vaultDraft } from "./vault-client.js"
import { revision } from "./review.js"

const sample = {
  id: "s1",
  url: "https://example.org/product/preview",
  date: "2026-01-12T00:00:00.000Z",
  title: "A shorter path to a first dashboard",
  excerpt:
    "In a fictional product trial, 42 of 100 new users saved a dashboard after seeing a preview. Previously 31 of 100 did.",
}

export async function runOnce(store, key, { read, provider, prepare = false, resume = false, exchange } = {}) {
  const start = Date.now()
  const lease = store.claim(key, start, prepare, resume)
  if (!lease) return store.byKey(key)
  const { config } = lease
  const usage = { model: config.model, tokens: 0, estimatedUsd: config.vault ? null : 0 }
  const finish = (body) => store.finish(lease, { ...body, usage, durationMs: Date.now() - start })
  let result
  let inputs = lease.inputs
  let failure = "Collection failed"
  try {
    if (!inputs) {
      const seen = store.seen()
      inputs = config.feeds.length
        ? await collectFeeds(config.feeds, seen, read)
        : { sources: seen.has(sample.url) ? [] : [sample], missing: [] }
      store.pin(lease, inputs)
    }
    const { sources, missing } = inputs
    if (config.feeds.length && missing.length === config.feeds.length)
      return finish({ status: "failed", reason: "All feeds failed", missing })
    if (prepare) return finish({ status: "prepared", inputs, guide: config.guide, audience: config.audience })
    let answer
    if (config.vault) {
      if (!sources.length) return finish({ status: "skipped", reason: "No new sources to review.", ...inputs })
      failure = "Invalid vault request"
      const reply = await vaultDraft(store, lease, inputs, exchange)
      if (reply.status !== "confirmed") return finish(reply)
      usage.tokens = reply.tokens
      answer = reply.packet
    } else {
      failure = "Missing editor credentials"
      const complete = editorModel(config.model, usage, provider, { beforeSend: () => store.assertActive(lease) })
      failure = "Editor failed or returned an invalid packet"
      answer = await draft({ ...config, sources }, complete)
    }
    result = answer.skip
      ? { status: "skipped", reason: answer.skip, ...inputs }
      : { status: "review", revision: 1, ...inputs, ...revision(answer, sources) }
  } catch {
    result = { status: "failed", reason: failure, ...inputs }
  }
  return finish(result)
}
