import { validateFeed } from "./feeds.js"
import { teach, learn } from "./editor.js"
import { editorModel, limits, modelId } from "./model.js"
import { preview } from "./schedule.js"
import { skillFor, vaultSkill } from "./vault-binding.js"

export const example = {
  time: "08:00",
  zone: "Asia/Seoul",
  weekdays: true,
  feeds: [],
  model: "demo",
  audience: "product managers",
  guide: "Open with one measurable result. Keep the evidence and its limitations together.",
}

function required(value, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw Error("Missing or oversized text field")
  return value.trim()
}

export function validateConfig(input) {
  const bound = input && skillFor(input) === vaultSkill
  if (
    !input ||
    Object.keys(input).length !== Object.keys(example).length + Number(bound) ||
    Object.keys(example).some((k) => !Object.hasOwn(input, k))
  )
    throw Error("Expected exactly the fields in 'routine example'")
  const { time, zone, weekdays, feeds, model, audience, guide } = input
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || typeof weekdays !== "boolean")
    throw Error("Use HH:mm and a weekdays boolean")
  new Intl.DateTimeFormat("en", { timeZone: required(zone, 80) })
  if (!bound && !["demo", modelId].includes(model)) throw Error("Choose demo or " + modelId)
  if (!Array.isArray(feeds) || feeds.length > 32 || (!feeds.length && model !== "demo" && !bound))
    throw Error("Use 1 to 32 feeds (empty for the offline demo)")
  return {
    time,
    zone,
    weekdays,
    model,
    ...(bound ? { vault: input.vault } : {}),
    feeds: [...new Set(feeds.map(validateFeed))],
    audience: required(audience, 500),
    guide: required(guide, 4000),
  }
}

export function describe(store, id) {
  const config = store.version(id)
  return {
    version: id,
    config,
    skillVersion: skillFor(config),
    nextUTC: preview(config),
    output: "Local review only",
    limits,
    disclosure: config.vault
      ? "Manual draft only. A trusted broker must authorize the exact audience, guide and source excerpts. Live access is disabled."
      : config.model === "demo"
        ? "No model requests"
        : "OpenAI receives the guide, audience and story titles, excerpts, dates and IDs. No browsing tools.",
  }
}

export async function propose(store, input, provider) {
  const { instruction, ...rest } = input
  const config = validateConfig(rest)
  const usage = {}
  if (instruction !== undefined) {
    if (config.vault) throw Error("Vault access is limited to manual drafts")
    const complete = editorModel(config.model, usage, provider)
    if (!complete) throw Error("Natural-language proposals require the live model. Use explicit fields in demo mode.")
    const prompt = [
      "Translate this daily or weekday routine request into exactly one JSON object containing time (HH:mm), zone (IANA), weekdays (boolean), audience (string). Preserve unspecified values. Unsupported frequency or actions must return {}.",
      JSON.stringify({
        instruction: required(instruction, 1000),
        time: config.time,
        zone: config.zone,
        weekdays: config.weekdays,
        audience: config.audience,
      }),
    ].join("\n")
    const result = await complete(prompt)
    if (!result || Object.keys(result).sort().join() !== "audience,time,weekdays,zone")
      throw Error("Could not represent the proposed schedule")
    Object.assign(config, result)
  }
  return { ...describe(store, store.propose(validateConfig(config))), usage }
}

export async function style(store, command, id, samples, provider, consent) {
  const run = command === "learn" ? store.details(id) : undefined
  const config = store.version(run?.version ?? id)
  const usage = {}
  if (config.vault) throw Error("Vault access is limited to manual drafts")
  if (config.model !== "demo" && !consent)
    throw Error("Add --send-examples to authorize sending writing samples or edits to OpenAI")
  const complete = editorModel(config.model, usage, provider)
  let guide, heldOut
  if (run) {
    if (run.status !== "exported") throw Error("Accept the final revision first")
    guide = await learn(
      { guide: config.guide, original: run.revisions[0].packet, final: run.publication?.final ?? run.packet.post },
      complete,
    )
  } else {
    if (!Array.isArray(samples) || samples.length < 2 || samples.length > 100)
      throw Error("Supply 2 to 100 posts so some can be held out")
    heldOut = Math.ceil(samples.length / 10)
    guide = await teach(samples.slice(0, -heldOut), complete)
  }
  return { ...describe(store, store.propose(validateConfig({ ...config, guide }))), heldOut, usage }
}
