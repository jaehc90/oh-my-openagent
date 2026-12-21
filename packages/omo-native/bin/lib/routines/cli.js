import { readFileSync, statSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { escapeForDisplay } from "../display-escape.js"
import { vaultExample } from "./vault-binding.js"
import { openStore } from "./store.js"
import { example, describe, propose, style } from "./proposal.js"
import { runOnce } from "./run.js"
import { interactiveReview } from "./terminal.js"
import { review } from "./review.js"

const help = `omo routine — personal writing inbox (local export only)

  example [--vault]                    print a demo or manual vault configuration
  propose FILE                         save a disabled configuration for review
  template VERSION                     share timing only, with neutral demo inputs
  preview VERSION                      review settings and next 3 times
  teach VERSION POSTS.json [--send-examples]
  learn RUN [--send-examples]          propose a new guide from final edits
  approve VERSION                      select for manual use
  enable VERSION                       select and allow scheduling
  pause                                disable timer and cancel in-flight work
  status | tick | watch                inspect, poll once or poll every minute
  prepare REQUEST                      freeze inputs for inspection without a model call
  run REQUEST                          start a manual run or return its existing status
  resume REQUEST                       recheck one waiting vault request
  vault-sync                           retry queued broker cancellations
  inbox --vault                        list vault work needing attention
  vault-status | vault-activity         inspect pending work or recent local vault events
  inbox | history | show RUN           review packets and past decisions
  review RUN                           read the draft alongside source evidence
  packet RUN                           print editable JSON
  edit RUN REVISION FILE               submit a complete replacement packet
  reject RUN REVISION                  discard a draft
  accept RUN REVISION --verified       confirm claims and save the local export
  export RUN                           print accepted content
  record RUN REVISION FILE             record final text, URL and metrics
  purge --delete-local-data            erase this profile's local routine history

Start offline with example, propose, approve and run. No posting or chat commands.`

function jsonFile(path) {
  if (!path || !statSync(path).isFile() || statSync(path).size > 5000000) throw Error("Expected a JSON file under 5 MB")
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    throw Error("Could not read JSON file")
  }
}
function number(id) {
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw Error("Expected a positive numeric ID")
  return Number(id)
}

async function dispatch(s, [verb, a, b, c, ...extra], provider, exchange) {
  if (extra.length) throw Error("Unexpected arguments")
  switch (verb) {
    case "propose":
      return propose(s, jsonFile(a), provider)
    case "template": {
      const { time, zone, weekdays } = s.version(number(a))
      return { ...example, time, zone, weekdays }
    }
    case "preview":
      return describe(s, number(a))
    case "teach":
      return style(s, verb, number(a), jsonFile(b), provider, c === "--send-examples")
    case "learn":
      return style(s, verb, number(a), null, provider, b === "--send-examples")
    case "status":
      return s.current() ?? { enabled: 0 }
    case "enable":
    case "approve":
      if (b !== undefined) throw Error("Expected one version number")
      return s.activate(number(a), verb === "enable")
    case "pause":
      return s.pause() ?? { enabled: 0 }
    case "vault-sync":
      if (a !== undefined) throw Error("Unexpected arguments")
      return { pendingCancellations: await s.cleanup.flush(exchange) }
    case "vault-status":
    case "vault-activity":
      if (a !== undefined) throw Error("Unexpected arguments")
      return verb === "vault-status" ? { connected: !!exchange, runs: s.vaultStatus() } : s.vaultActivity()
    case "resume":
    case "prepare":
    case "run": {
      if (b !== undefined) throw Error("Unexpected arguments")
      if (!a || !/^[a-zA-Z0-9_.-]{1,80}$/.test(a)) throw Error("Give the run a short unique name")
      return runOnce(s, "manual:" + a, { provider, prepare: verb === "prepare", resume: verb === "resume", exchange })
    }
    case "tick": {
      const key = s.due()
      return key ? runOnce(s, key, { provider }) : { due: false }
    }
    case "history":
      return s.history()
    case "inbox":
      if (a === "--vault" && b === undefined) return s.vaultStatus(true)
      return s.history().filter((r) => r.status === "review")
    case "show":
      return s.details(number(a))
    case "packet": {
      const r = s.get(number(a))
      if (!r.packet) throw Error("No draft on this run")
      return r.packet
    }
    case "accept":
      if (c !== "--verified") throw Error("Review every claim and confirm with --verified")
      return review(s, number(a), number(b), verb)
    case "edit":
    case "record":
    case "reject":
      return review(s, number(a), number(b), verb, verb === "reject" ? null : jsonFile(c))
    case "export": {
      const r = s.get(number(a))
      if (r.status !== "exported") throw Error("Accept the revision before exporting")
      return r.packet
    }
    case "purge":
      if (a !== "--delete-local-data" || b !== undefined) throw Error("Confirm with purge --delete-local-data")
      s.purge()
      return { deleted: true }
    default:
      throw Error("Unknown command. See omo routine --help")
  }
}

function print(result) {
  process.stdout.write(escapeForDisplay(JSON.stringify(result, null, 2), { keepLineFeeds: true }) + "\n")
}

/**
 * @param {() => Promise<unknown>} [provider]
 * @param {(frame:string, signal:AbortSignal)=>Promise<string>} [exchange]
 */
export async function runRoutine(args, agentDir, provider = undefined, exchange = undefined) {
  if (!args.length || ["help", "--help", "-h"].includes(args[0])) {
    console.log(help)
    return 0
  }
  if (args[0] === "example") {
    if (args.length > 1 && (args.length !== 2 || args[1] !== "--vault")) {
      process.stderr.write("omo routine: expected example [--vault]\n")
      return 2
    }
    print(args[1] === "--vault" ? { ...example, ...vaultExample } : example)
    return 0
  }
  let s
  try {
    s = openStore(agentDir)
    if (args[0] === "review") {
      await interactiveReview(s, number(args[1]))
      return 0
    }
    if (args[0] === "watch") {
      while (s.current()?.enabled) {
        const run = await dispatch(s, ["tick"], provider)
        if (run.id) print({ id: run.id, status: run.status })
        await sleep(60000)
      }
      return 0
    }
    const result = await dispatch(s, args, provider, exchange)
    if (["pause", "approve", "enable", "purge", "vault-status"].includes(args[0]) && s.cleanup.remaining()) {
      const remaining = args[0] === "vault-status" ? s.cleanup.remaining() : await s.cleanup.flush(exchange)
      if (remaining) result.pendingCancellations = remaining
    }
    if (["run", "resume", "prepare"].includes(args[0]) && result.pending) {
      const { id, version, status, reason } = result
      print({ id, version, status, reason })
    } else print(args[0] === "tick" && result.id ? { id: result.id, status: result.status } : result)
    return ["failed", "denied", "unknown"].includes(result.status) ? 1 : 0
  } catch (error) {
    process.stderr.write("omo routine: " + escapeForDisplay(error.message) + "\n")
    return 2
  } finally {
    s?.close()
  }
}
