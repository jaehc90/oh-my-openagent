import test from "node:test"
import assert from "node:assert/strict"
import { fixture, binding, raw } from "./vault-fixture.ts"
import { proposal } from "./vault-input.ts"

test("default Never, unattended and unavailable prompts cannot dispatch", async (t) => {
  const { db, vault, state } = await fixture()
  t.after(() => db.close())
  const { runner, owner } = vault
  assert.deepEqual(Object.keys(runner).sort(), ["dispatch", "propose"])
  owner.enroll(binding, 1)
  assert.equal(runner.propose(raw).status, "denied")
  owner.configure(binding.item, "ask")
  state.session.interactive = false
  assert.equal(runner.propose(raw).status, "waiting")
  state.session.interactive = true
  const pending = runner.propose(raw)
  assert.ok(pending.id)
  assert.equal((await runner.dispatch(pending.id, raw)).status, "denied")
  state.decision = undefined
  assert.equal((await owner.review(pending.id, raw)).status, "waiting")
  state.decision = false
  assert.equal((await owner.review(pending.id, raw)).status, "denied")
  state.decision = true
  assert.equal((await owner.review(pending.id, raw)).status, "denied")
  assert.equal((await runner.dispatch(pending.id, raw)).status, "denied")
  assert.equal(state.bodies.length, 0)
})

test("only the precise owner, client, session and frozen proposal can consume the approval", async (t) => {
  const { db, vault, state, setup, approved, leaked } = await fixture()
  t.after(() => db.close())
  setup()
  const id = await approved()
  const { runner } = vault
  const input = proposal()
  for (const patch of [
    { profile: "personal" },
    { account: "other" },
    { item: "item-101" },
    { routine: "daily" },
    { version: 3 },
    { run: 44 },
    { attempt: 2 },
    { operation: "post" },
    { skill: "brief-1" },
    { destination: "https://example.test" },
    { payload: { ...input.payload, guide: "new" } },
  ]) {
    assert.equal((await runner.dispatch(id, JSON.stringify({ ...input, ...patch }))).status, "denied")
  }
  for (const key of ["owner", "client", "session"] as const) {
    const previous = state.session[key]
    state.session[key] = "other"
    assert.equal((await runner.dispatch(id, raw)).status, "denied")
    state.session[key] = previous
  }
  assert.equal(state.bodies.length, 0)
  const result = await runner.dispatch(id, raw)
  assert.equal(result.status, "confirmed")
  assert.deepEqual(state.bodies, state.previews)
  assert.equal((await runner.dispatch(id, raw)).status, "denied")
  assert.equal(runner.propose(raw).status, "denied")
  assert.equal(state.bodies.length, 1)
  const audit = db.prepare("SELECT * FROM audit").all()
  assert.equal(leaked(JSON.stringify([audit, state.bodies, result])), false)
  for (const value of [input.account, input.payload.guide, input.payload.sources[0].excerpt])
    assert.equal(JSON.stringify(audit).includes(value), false)
})

test("check expiry, pause, lock, rotation and revocation again before sending", async (t) => {
  for (const change of [
    "expire",
    "rollback",
    "lease",
    "locked",
    "lock",
    "rotate",
    "revoke",
    "offline",
    "cancel",
    "scheduled",
  ]) {
    const { db, vault, state, setup, approved } = await fixture()
    t.after(() => db.close())
    setup()
    const id = await approved()
    switch (change) {
      case "expire":
        state.now += 300000
        break
      case "rollback":
        state.now--
        break
      case "lease":
        state.active = false
        break
      case "locked":
        state.session.unlocked = false
        break
      case "lock":
        vault.owner.lock()
        vault.owner.unlock()
        break
      case "rotate":
        vault.owner.rotate(binding.item)
        vault.owner.configure(binding.item, "ask")
        break
      case "revoke":
        vault.owner.configure(binding.item, "never")
        vault.owner.configure(binding.item, "ask")
        break
      case "offline":
        state.available = false
        break
      case "cancel":
        vault.owner.cancel(id)
        break
      case "scheduled":
        state.session.interactive = false
        break
    }
    assert.notEqual((await vault.runner.dispatch(id, raw)).status, "confirmed", change)
    assert.equal(state.bodies.length, 0, change)
  }
})

test("revocation while the trusted prompt is open wins", async (t) => {
  const { db, vault, state, setup } = await fixture()
  t.after(() => db.close())
  setup()
  const { id } = vault.runner.propose(raw)
  assert.ok(id)
  assert.equal((await vault.owner.review(id, raw.replace("concise", "different"))).status, "denied")
  assert.deepEqual(state.previews, [])
  state.duringPrompt = () => vault.owner.configure(binding.item, "never")
  assert.equal((await vault.owner.review(id, raw)).status, "denied")
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  assert.equal(state.bodies.length, 0)
})

test("concurrent reviews cannot open two prompts for one request", async (t) => {
  const { db, vault, state, setup } = await fixture()
  t.after(() => db.close())
  setup()
  const { id } = vault.runner.propose(raw)
  assert.ok(id)
  const decisions = await Promise.all([vault.owner.review(id, raw), vault.owner.review(id, raw)])
  assert.equal(state.previews.length, 1)
  assert.deepEqual(decisions.map((d) => d.status).sort(), ["approved", "denied"])
})

test("a second approval cannot overdraft the last call or reset quota by changing policy", async (t) => {
  const { db, vault, state, setup, approved } = await fixture()
  t.after(() => db.close())
  setup(1)
  const other = JSON.stringify({ ...proposal(), run: 43 })
  const a = await approved()
  const b = await approved(other)
  assert.equal((await vault.runner.dispatch(a, raw)).status, "confirmed")
  assert.equal((await vault.runner.dispatch(b, other)).status, "denied")
  vault.owner.configure(binding.item, "ask")
  assert.equal(vault.runner.propose(other).status, "denied")
  assert.equal(state.bodies.length, 1)
})

test("an observed session lock invalidates approval even after the same session unlocks", async (t) => {
  const { db, vault, state, setup, approved } = await fixture()
  t.after(() => db.close())
  setup()
  const id = await approved()
  state.session.unlocked = false
  assert.equal((await vault.runner.dispatch(id, raw)).status, "waiting")
  state.session.unlocked = true
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  assert.equal(state.bodies.length, 0)
})

test("storage lost during the prompt requires a fresh decision after recovery", async (t) => {
  const { db, vault, state, setup } = await fixture()
  t.after(() => db.close())
  setup()
  const { id } = vault.runner.propose(raw)
  assert.ok(id)
  state.duringPrompt = () => {
    state.available = false
  }
  assert.equal((await vault.owner.review(id, raw)).status, "waiting")
  state.available = true
  state.duringPrompt = () => {}
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  assert.equal((await vault.owner.review(id, raw)).status, "approved")
  assert.equal((await vault.runner.dispatch(id, raw)).status, "confirmed")
  assert.equal(state.previews.length, 2)
})
