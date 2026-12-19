import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { preview, occurrences } from "../bin/lib/routines/schedule.js"
import { openStore } from "../bin/lib/routines/store.js"
import { runOnce } from "../bin/lib/routines/run.js"
import { review } from "../bin/lib/routines/review.js"

const start = Date.parse("2026-12-17T12:00Z")
const config = {
  time: "08:00",
  zone: "Asia/Seoul",
  weekdays: true,
  feeds: [],
  guide: "Lead with evidence.",
  audience: "product managers",
  model: "demo",
}
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "routine-test-"))
  const store = openStore(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const version = store.propose(config)
  store.activate(version, true, start)
  return store
}

test("preview matches weekday catch-up across a weekend", () => {
  const times = preview(config, start)
  assert.deepEqual(times, ["2026-12-17T23:00:00.000Z", "2026-12-20T23:00:00.000Z", "2026-12-21T23:00:00.000Z"])
  assert.deepEqual(occurrences(config, start, Date.parse(times[1])), times.slice(0, 2))
})

test("skip a nonexistent DST minute and run a repeated minute once", () => {
  const ny = { ...config, zone: "America/New_York", time: "02:30", weekdays: false }
  assert.deepEqual(occurrences(ny, Date.parse("2026-03-08T00:00Z"), Date.parse("2026-03-09T00:00Z")), [])
  assert.deepEqual(
    occurrences({ ...ny, time: "01:30" }, Date.parse("2026-11-01T00:00Z"), Date.parse("2026-11-02T00:00Z")),
    ["2026-11-01T05:30:00.000Z"],
  )
})

test("replays and late workers cannot overwrite a decision", async (t) => {
  const s = setup(t)
  const first = await runOnce(s, "manual:x")
  assert.equal(first.status, "review")
  assert.equal((await runOnce(s, "manual:x")).id, first.id)
  const change = { ...first.packet, post: first.packet.post + " Edited." }
  const edited = review(s, first.id, 1, "edit", change)
  assert.equal(edited.revision, 2)
  assert.throws(() => review(s, first.id, 1, "accept"))
  assert.equal(review(s, first.id, 2, "accept").status, "exported")
  assert.throws(() => review(s, first.id, 2, "reject"))
  assert.equal(s.history().length, 1)
})

test("wake coalesces missed runs and pause invalidates an in-flight lease", async (t) => {
  const s = setup(t)
  const now = Date.parse("2026-12-21T00:00Z")
  const key = s.due(now)
  assert.equal(s.history().filter((r) => r.status === "skipped").length, 1)
  assert.equal(s.due(now), key)
  const token = s.claim(key, now)
  assert.equal(s.claim(key, now), null)
  const next = s.claim(key, now + 600000)
  assert.ok(next)
  assert.throws(() => s.finish(token, { status: "failed" }, now + 600001))
  s.pause()
  assert.throws(() => s.finish(next, { status: "failed" }, now + 600002))
  assert.equal(s.due(now + 600003), null)
})

test("prepared sources are frozen, a quiet repeated read differs from an outage", async (t) => {
  const s = setup(t)
  s.activate(s.propose({ ...config, feeds: ["https://example.org/feed", "https://example.org/outage"] }), false)
  let requests = 0
  const read = async (url) => {
    requests++
    if (url.endsWith("outage")) throw Error("unavailable")
    return JSON.stringify({ items: [{ title: "News", summary: "Evidence", url: "https://example.org/1" }] })
  }
  const key = "manual:check"
  const prepared = await runOnce(s, key, { read, prepare: true })
  assert.equal(prepared.status, "prepared")
  assert.equal(prepared.inputs.missing.length, 1)
  assert.equal((await runOnce(s, key, { read })).status, "review")
  assert.equal(requests, 2)
  assert.equal((await runOnce(s, "manual:again", { read })).status, "skipped")
  const down = await runOnce(s, "manual:down", {
    read: async () => {
      throw Error("oops")
    },
  })
  assert.equal(down.status, "failed")
  assert.equal(down.missing.length, 2)
})

test("separate homes isolate histories and version grants", async (t) => {
  const s = setup(t),
    other = setup(t)
  const packet = await runOnce(s, "manual:owned")
  assert.throws(() => other.get(packet.id))
  s.purge()
  assert.equal(s.current(), undefined)
  assert.ok(other.current().enabled)
  assert.equal(s.history().length, 0)
  assert.throws(() => s.activate(1, true))
})

test("a concurrent selection produces only one packet and wake discards older abandoned jobs", async (t) => {
  const store = setup(t)
  const results = await Promise.all([runOnce(store, "manual:concurrent"), runOnce(store, "manual:other")])
  assert.deepEqual(results.map((r) => r.status).sort(), ["review", "skipped"])
  const first = store.due(Date.parse("2026-12-18T00:00Z"))
  assert.ok(store.claim(first, Date.parse("2026-12-18T00:00Z")))
  const next = store.due(Date.parse("2026-12-21T00:00Z"))
  assert.notEqual(first, next)
  assert.equal(store.byKey(first).status, "skipped")
  assert.equal(store.byKey(next).status, "queued")
})
