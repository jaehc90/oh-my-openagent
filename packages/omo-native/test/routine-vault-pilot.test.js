import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openStore } from "../bin/lib/routines/store.js"
import { example } from "../bin/lib/routines/proposal.js"
import { vaultExample } from "../bin/lib/routines/vault-binding.js"
import { runOnce } from "../bin/lib/routines/run.js"
import { pilotRunner } from "../vault/pilot-runner.js"
import { binding, fixture } from "./vault-fixture.ts"
import { day, due, start } from "./vault-week.ts"

test("a scheduled prepared routine still requires a live lease and separate human export", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "scheduled-inbox-"))
  const store = openStore(home)
  const { vault, db, state } = await fixture()
  t.after(() => {
    store.close()
    db.close()
    rmSync(home, { recursive: true, force: true })
  })
  const pilot = pilotRunner(store)
  const version = store.propose({ ...example, ...vaultExample, time: "08:00", zone: "UTC", weekdays: false })
  store.activate(version, false)
  const key = "manual:planned"
  await runOnce(store, key, { prepare: true })
  vault.owner.enroll({ ...binding, version }, 1)
  vault.owner.configure(binding.item, "ask")
  state.now = start
  state.checkLease = pilot.active
  const plan = {
    time: "08:00",
    zone: "UTC",
    weekdays: false,
    maxCalls: 1,
    maxCostMicros: 1000,
    expires: start + day,
    requests: [pilot.prepared(key)],
  }
  const id = await vault.owner.authorizeSchedule(JSON.stringify(plan))
  assert.ok(id)
  state.session.interactive = false
  assert.equal((await pilot.run(key, id, vault.scheduler)).status, "idle")
  assert.equal(store.byKey(key).status, "prepared")
  state.now = due(0)
  const result = await pilot.run(key, id, vault.scheduler)
  assert.equal(result.status, "review")
  assert.equal(result.usage.tokens, 12)
  assert.equal(store.history()[0].status, "review")
  await assert.rejects(pilot.run(key, id, vault.scheduler))
  assert.equal(state.bodies.length, 1)
})
