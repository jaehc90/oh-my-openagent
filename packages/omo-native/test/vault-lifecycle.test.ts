import assert from "node:assert/strict"
import test from "node:test"
import { binding, fixture, raw } from "./vault-fixture.ts"
import { proposal } from "./vault-input.ts"
import { targetDigest } from "../bin/lib/routines/vault-cleanup.js"

test("pause fences old grants, purge drops permissions and only the owner can rebind", async (t) => {
  const { vault, db, setup, approved, state } = await fixture()
  t.after(() => db.close())
  setup()
  const id = await approved()
  const target = targetDigest(binding, binding.version)
  state.session.client = "other"
  assert.throws(() => vault.lifecycle.stop(target, "pause"))
  state.session.client = binding.client
  assert.equal(vault.owner.activity()[0].outcome, "approved")
  vault.lifecycle.stop(target, "pause", "once")
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  const next = await approved()
  vault.lifecycle.stop(target, "pause", "once")
  assert.equal(vault.owner.activity()[0].outcome, "approved")
  vault.lifecycle.stop(target, "purge")
  vault.owner.configure(binding.item, "ask")
  assert.equal((await vault.runner.dispatch(next, raw)).status, "denied")
  assert.equal(vault.runner.propose(raw).status, "denied")
  vault.owner.bind(binding)
  assert.equal(vault.runner.propose(raw).status, "denied")
  vault.owner.configure(binding.item, "ask")
  assert.ok(await approved())
  assert.equal(state.bodies.length, 0)
})

test("verified owner receipt resolves once, retains unknown past cleanup, never refunds a use", async (t) => {
  const { vault, db, setup, approved, state, leaked } = await fixture()
  t.after(() => db.close())
  setup(1)
  const id = await approved()
  state.mode = "timeout"
  assert.equal((await vault.runner.dispatch(id, raw)).status, "unknown")
  assert.equal(await vault.owner.reconcile(id), false)
  state.now += 31 * 86400000
  assert.equal(vault.owner.activity().filter((e) => e.outcome === "unknown").length, 1)
  state.receipt = { grant: "wrong", reference: "private-reference", tokens: 25 }
  assert.equal(await vault.owner.reconcile(id), false)
  state.receipt.grant = id
  vault.owner.lock()
  assert.throws(() => vault.owner.activity())
  await assert.rejects(vault.owner.reconcile(id))
  vault.owner.unlock()
  assert.equal(await vault.owner.reconcile(id), true)
  assert.equal(await vault.owner.reconcile(id), false)
  assert.equal(vault.owner.activity()[0].tokens, 25)
  assert.equal(db.prepare("SELECT remaining FROM items").get()?.remaining, 0)
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  assert.equal(state.bodies.length, 1)
  const data = JSON.stringify(vault.owner.activity())
  assert.ok(!leaked(data))
  assert.doesNotMatch(data, /private-reference|account-1|concise/)
  state.session.owner = "other"
  assert.deepEqual(vault.owner.activity(), [])
})

test("plan, teach and learn each require independent permission, approval and validated output", async (t) => {
  for (const [operation, payload] of Object.entries({
    "editor.plan": {
      instruction: "private instruction",
      audience: "readers",
      time: "09:00",
      zone: "UTC",
      weekdays: true,
    },
    "editor.teach": { samples: ["private sample"] },
    "editor.learn": { guide: "voice", original: "draft", final: "private edit" },
  })) {
    const { vault, db, setup, approved, state } = await fixture()
    t.after(() => db.close())
    setup()
    const request = JSON.stringify({ ...proposal(), operation, payload })
    assert.equal(vault.runner.propose(request).status, "denied")
    vault.owner.permission(binding.item, operation, "ask")
    assert.equal(
      vault.runner.propose(JSON.stringify({ ...proposal(), operation, payload: { ...payload, extra: true } })).status,
      "denied",
    )
    const id = await approved(request)
    assert.equal(state.bodies.length, 0)
    assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
    state.mode = operation
    assert.equal((await vault.runner.dispatch(id, request)).status, "confirmed")
    assert.equal(vault.owner.activity()[0].operation, operation)
    assert.doesNotMatch(JSON.stringify(vault.owner.activity()), /private/)
    vault.owner.rotate(binding.item)
    vault.owner.configure(binding.item, "ask")
    assert.equal(vault.runner.propose(request.replace('"run":42', '"run":43')).status, "denied")
  }
})

test("lock during preview, sleep and stale leases cannot authorize a send", async (t) => {
  for (const event of ["lock", "sleep", "stale"]) {
    const { vault, state, db, setup } = await fixture()
    t.after(() => db.close())
    setup()
    const { id } = vault.runner.propose(raw)
    assert.ok(id)
    state.duringPrompt = () => {
      if (event === "lock") {
        vault.owner.lock()
        vault.owner.unlock()
      }
      if (event === "sleep") state.now += 300001
      if (event === "stale") state.active = false
    }
    assert.notEqual((await vault.owner.review(id, raw)).status, "approved")
    assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
    assert.equal(state.bodies.length, 0)
  }
})

test("a legacy item without a cancellation target needs fresh owner binding", async (t) => {
  const { db, vault, setup, approved, state } = await fixture()
  t.after(() => db.close())
  setup()
  const id = await approved()
  db.exec("DELETE FROM targets")
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  assert.equal(state.bodies.length, 0)
  vault.owner.bind(binding)
  vault.owner.configure(binding.item, "ask")
  assert.ok(await approved())
})
