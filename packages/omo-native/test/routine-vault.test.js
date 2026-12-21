import test from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openStore } from "../bin/lib/routines/store.js"
import { example } from "../bin/lib/routines/proposal.js"
import { vaultExample } from "../bin/lib/routines/vault-binding.js"
import { runOnce } from "../bin/lib/routines/run.js"

const key = "manual:sample"
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "routine-handoff-"))
  const store = openStore(home)
  t.after(() => {
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  store.activate(store.propose({ ...example, ...vaultExample }), false)
  const ref = randomUUID(),
    frames = []
  const response = { status: "waiting", id: ref }
  const exchange = async (wire) => {
    const frame = JSON.parse(wire)
    frames.push(frame)
    return JSON.stringify({ protocol: 1, correlation: frame.correlation, ...response })
  }
  const run = (opts = {}) => runOnce(store, key, { exchange, ...opts })
  return { store, home, ref, frames, response, run }
}

test("waiting releases the lease and explicit resume reuses the exact frozen attempt", async (t) => {
  const { run, frames, ref, response, store } = fixture(t)
  assert.equal((await run({ prepare: true })).status, "prepared")
  assert.equal((await run({ exchange: undefined })).status, "waiting")
  assert.equal(frames.length, 0)
  assert.equal((await run({ resume: true })).status, "waiting")
  assert.equal((await run()).status, "waiting")
  assert.equal(frames.length, 1)
  assert.equal(frames[0].kind, "propose")
  assert.equal(frames[0].request.attempt, 1)
  assert.equal(frames[0].request.version, 1)
  assert.equal(frames[0].request.payload.sources[0].url, undefined)
  delete response.id
  assert.equal((await run({ resume: true })).status, "waiting")
  assert.match(store.byKey(key).reason, /approval/)
  response.status = "denied"
  assert.equal((await run({ resume: true })).status, "denied")
  assert.equal(frames[1].id, ref)
  assert.deepEqual(frames[2].request, frames[0].request)
  assert.equal((await run()).status, "denied")
  assert.equal(frames.length, 3)
  assert.equal(store.vaultActivity()[0].kind, "denied")
})

test("changed settings, inputs and pause invalidate a waiting request", async (t) => {
  const { DatabaseSync } = await import("node:sqlite")
  for (const field of ["settings", "inputs", "pause"]) {
    const { run, frames, store, home } = fixture(t)
    assert.equal((await run()).status, "waiting")
    if (field === "pause") store.pause()
    else {
      const db = new DatabaseSync(join(home, "routines", "personal.sqlite"))
      try {
        if (field === "settings") db.exec("UPDATE versions SET body=json_set(body,'$.guide','changed')")
        else db.exec("UPDATE runs SET body=json_set(body,'$.inputs.sources[0].url','https://example.org/changed')")
      } finally {
        db.close()
      }
    }
    const result = await run({ resume: true })
    assert.equal(result.status, field === "pause" ? "cancelled" : "denied")
    assert.equal(frames.length, 1)
  }
})

test("a lost or malformed dispatch reply stays unknown and never exports or retries", async (t) => {
  for (const mode of ["lost", "extra", "protocol", "packet", "usage", "correlation"]) {
    const { run, store } = fixture(t)
    await run()
    let calls = 0,
      observed
    const before = store.vaultActivity()
    const exchange = async (wire) => {
      calls++
      observed = store.byKey(key).status
      if (mode === "lost") throw Error("untrusted diagnostic")
      const reply = {
        protocol: 1,
        correlation: JSON.parse(wire).correlation,
        status: "confirmed",
        tokens: 12,
        packet: {
          post: "news",
          reason: "selection",
          alt: "alt",
          comment: "comment",
          thumbnail: "image",
          claims: [{ claim: "x", sourceId: "s1" }],
        },
      }
      if (mode === "extra") reply.headers = "untrusted diagnostic"
      if (mode === "protocol") reply.protocol = 2
      if (mode === "packet") reply.packet.claims[0].sourceId = "wrong"
      if (mode === "usage") reply.tokens = Infinity
      if (mode === "correlation") reply.correlation = randomUUID()
      return JSON.stringify(reply)
    }
    const result = await run({ resume: true, exchange })
    assert.equal(result.status, "unknown", mode)
    assert.equal(result.packet, undefined)
    assert.doesNotMatch(JSON.stringify(store.details(result.id)), /untrusted diagnostic/)
    assert.equal((await run({ resume: true, exchange })).status, "unknown")
    assert.equal(calls, 1)
    assert.equal(observed, "dispatching")
    assert.equal(store.vaultActivity().length, before.length + 2)
  }
})

test("concurrent resume and abandoned dispatch cannot spend another use", async (t) => {
  const { run, store } = fixture(t)
  await run()
  const lease = store.claim(key, Date.now(), false, true)
  store.beginDispatch(lease)
  assert.equal((await run({ resume: true })).status, "dispatching")
  assert.equal(store.claim(key, Date.now() + 300000, false, true), null)
  assert.equal(store.byKey(key).status, "unknown")
  assert.throws(() => store.finish(lease, { status: "waiting" }))
  assert.equal((await run({ resume: true })).status, "unknown")
})

test("a plain run cannot deliver an abandoned resume", async (t) => {
  const { run, store, frames, response } = fixture(t)
  await run()
  const lease = store.claim(key, Date.now(), false, true)
  assert.equal(store.claim(key, Date.now() + 300000), null)
  assert.equal((await run()).status, "waiting")
  assert.throws(() => store.beginDispatch(lease))
  assert.equal(frames.length, 1)
  delete response.id
  response.status = "denied"
  assert.equal((await run({ resume: true })).status, "denied")
  assert.deepEqual(frames[0].request, frames[1].request)
})

test("a request exceeding the broker byte limit never enters the transport", async (t) => {
  const { store, run, frames } = fixture(t)
  store.activate(
    store.propose({ ...example, ...vaultExample, guide: "界".repeat(4000), audience: "界".repeat(500) }),
    false,
  )
  const lease = store.claim(key)
  const sources = Array.from({ length: 40 }, (_, i) => ({
    id: "s".repeat(60) + i,
    title: "界".repeat(180),
    excerpt: "界".repeat(480),
    date: null,
    url: "https://example.org/" + i,
  }))
  store.finish(lease, { status: "prepared", inputs: { sources, missing: [] } })
  assert.equal((await run()).status, "denied")
  assert.equal(frames.length, 0)
})

test("offline purge keeps only a hashed target until a matching acknowledgement", async (t) => {
  const { run, store, home } = fixture(t)
  await run()
  store.pause()
  store.purge()
  assert.deepEqual(store.history(), [])
  assert.equal(await store.cleanup.flush(undefined), 1)
  const other = openStore(home)
  try {
    const frames = []
    const exchange = async (wire) => {
      frames.push(JSON.parse(wire))
      return JSON.stringify({
        protocol: 1,
        correlation: frames.length === 1 ? randomUUID() : frames[1].correlation,
        status: "cancelled",
      })
    }
    assert.equal(await other.cleanup.flush(exchange), 1)
    assert.equal(await other.cleanup.flush(exchange), 0)
    assert.equal(frames[0].kind, "purge")
    assert.doesNotMatch(JSON.stringify(frames), /account-1|item-100|morning|product managers/)
    assert.equal(store.cleanup.remaining(), 0)
  } finally {
    other.close()
  }
})
