import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fixture, binding } from "./vault-fixture.ts"
import { week, start, due, day } from "./vault-week.ts"
import { targetDigest } from "../bin/lib/routines/vault-cleanup.js"

test("seven reviewed slots survive restart and reconcile one fixed charge per occurrence", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "vault-week-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const file = join(home, "ledger.db")
  const plan = week()
  const first = await fixture(file)
  first.setup(7)
  first.state.now = start
  const id = await first.vault.owner.authorizeSchedule(JSON.stringify(plan))
  assert.ok(id)
  assert.equal(first.state.schedules.length, 1)
  first.db.close()
  let calls = 0
  for (const [i, request] of plan.requests.entries()) {
    const { state, vault, db, leaked } = await fixture(file)
    try {
      state.now = due(i)
      state.session.interactive = false
      const raw = JSON.stringify(request)
      assert.equal(vault.runner.propose(raw).id, undefined)
      const outcomes: { status: string }[] = await Promise.all([
        vault.scheduler.tick(id, raw),
        vault.scheduler.tick(id, raw),
      ])
      assert.deepEqual(outcomes.map((o) => o.status).sort(), ["confirmed", "denied"])
      assert.equal(state.bodies.length, 1)
      assert.ok(!leaked(JSON.stringify([state.bodies, outcomes])))
      calls += state.bodies.length
      state.session.interactive = true
      const report = vault.owner.scheduleReport(id)
      assert.equal(report.confirmedMicros, (i + 1) * 1000)
      assert.equal(report.heldMicros, 0)
      assert.equal(report.slots.filter((s) => s.status === "confirmed").length, i + 1)
      assert.doesNotMatch(JSON.stringify(report), /concise|account-1|Example/)
      assert.equal(db.prepare("SELECT remaining FROM items").get()?.remaining, 6 - i)
      for (const f of readdirSync(home)) {
        const bytes = readFileSync(join(home, f))
        assert.ok(!leaked(bytes) && !bytes.includes("Be concise"))
      }
    } finally {
      db.close()
    }
  }
  assert.equal(calls, 7)
})

test("a schedule requires explicit separate review, exact timing and draft-only scope", async (t) => {
  const { state, vault, db, setup } = await fixture()
  t.after(() => db.close())
  setup(7)
  state.now = start
  const plan = week()
  const submit = (patch = {}) => vault.owner.authorizeSchedule(JSON.stringify({ ...plan, ...patch }))
  for (const patch of [
    { expires: start + 8 * day },
    { maxCostMicros: 0 },
    { maxCalls: 8 },
    { time: "25:00" },
    { zone: "bad" },
    { requests: plan.requests.slice(1) },
    { requests: Array(7).fill(plan.requests[0]) },
    { extra: true },
  ]) {
    assert.equal(await submit(patch), undefined)
  }
  for (const patch of [
    { version: 3 },
    { operation: "editor.teach", payload: { samples: ["private"] } },
    { account: "personal" },
    { destination: "https://example.org" },
  ]) {
    assert.equal(await submit({ requests: [{ ...plan.requests[0], ...patch }, ...plan.requests.slice(1)] }), undefined)
  }
  assert.equal(state.schedules.length, 0)
  state.scheduleDecision = false
  assert.equal(await submit(), undefined)
  state.scheduleDecision = true
  state.duringPrompt = () => {
    vault.owner.lock()
    vault.owner.unlock()
  }
  assert.equal(await submit(), undefined)
  assert.equal(state.bodies.length, 0)
})

test("lock, pause, rotation, revocation and changes to policy invalidate a pilot", async (t) => {
  for (const event of [
    "lock",
    "pause",
    "rotate",
    "revoke",
    "never",
    "observedLock",
    "session",
    "inactive",
    "attestation",
    "price",
    "unavailable",
  ]) {
    const { state, vault, db, setup } = await fixture()
    t.after(() => db.close())
    setup(7)
    state.now = start
    const plan = week()
    const id = await vault.owner.authorizeSchedule(JSON.stringify(plan))
    assert.ok(id)
    if (event === "lock") {
      vault.owner.lock()
      vault.owner.unlock()
    }
    if (event === "pause") vault.lifecycle.stop(targetDigest(binding, binding.version), "pause")
    if (event === "rotate") vault.owner.rotate(binding.item)
    if (event === "revoke") vault.owner.revokeSchedule(id)
    if (event === "never") vault.owner.configure(binding.item, "never")
    if (event === "observedLock") state.session.unlocked = false
    if (event === "session") state.session.session = "other"
    if (event === "inactive") state.active = false
    if (event === "attestation") state.attested = false
    if (event === "price") state.price = 2000
    if (event === "unavailable") state.available = false
    state.session.interactive = false
    state.now = due(0)
    assert.equal((await vault.scheduler.tick(id, JSON.stringify(plan.requests[0]))).status, "denied", event)
    assert.equal(state.bodies.length, 0)
  }
})

test("no catch-up or replay after sleep, tampering or uncertain spend, even after reconciliation", async (t) => {
  const { state, vault, db, setup } = await fixture()
  t.after(() => db.close())
  setup(7)
  state.now = start
  const plan = week()
  plan.maxCostMicros = 1000
  const id = await vault.owner.authorizeSchedule(JSON.stringify(plan))
  assert.ok(id)
  state.session.interactive = false
  const tick = (i: number) => vault.scheduler.tick(id, JSON.stringify(plan.requests[i]))
  state.now = due(0) - 1
  assert.equal((await tick(0)).status, "denied")
  state.now = due(1)
  assert.equal((await tick(0)).status, "denied")
  const changed = structuredClone(plan.requests[1])
  changed.payload.guide = "attacker"
  assert.equal((await vault.scheduler.tick(id, JSON.stringify(changed))).status, "denied")
  state.mode = "timeout"
  assert.equal((await tick(1)).status, "unknown")
  assert.equal((await tick(1)).status, "denied")
  state.session.interactive = true
  const report = vault.owner.scheduleReport(id)
  assert.equal(report.slots[0].status, "missed")
  assert.equal(report.heldMicros, 1000)
  const grant = report.slots[1].id
  state.receipt = { grant, reference: "receipt-test", tokens: 10 }
  assert.equal(await vault.owner.reconcile(grant), true)
  assert.equal(vault.owner.scheduleReport(id).confirmedMicros, 1000)
  state.session.interactive = false
  state.now = due(2)
  assert.equal((await tick(2)).status, "denied")
  state.now = plan.expires
  assert.equal((await tick(6)).status, "denied")
  assert.equal(state.bodies.length, 1)
})

test("manual and scheduled paths share one debit, audit failure rolls back and a one-call limit stops tomorrow", async (t) => {
  for (const mode of ["manual", "audit", "limit", "rollback", "unknown"]) {
    const { vault, state, setup, db, approved } = await fixture()
    t.after(() => db.close())
    setup(7)
    const plan = week()
    if (mode === "limit") plan.maxCalls = 1
    const raw = JSON.stringify(plan.requests[0])
    state.now = start
    const id = await vault.owner.authorizeSchedule(JSON.stringify(plan))
    assert.ok(id)
    assert.equal((await vault.scheduler.tick(id, raw)).status, "denied")
    state.now = due(0)
    if (mode === "manual") assert.equal((await vault.runner.dispatch(await approved(raw), raw)).status, "confirmed")
    if (mode === "audit")
      db.exec(
        "CREATE TRIGGER fail BEFORE INSERT ON audit WHEN NEW.outcome='unknown' BEGIN SELECT RAISE(ABORT,'failure'); END",
      )
    state.session.interactive = false
    if (mode === "rollback") {
      state.now = due(0) + 100
      await vault.scheduler.tick(id, JSON.stringify(plan.requests[1]))
      state.now = due(0)
    }
    if (mode === "unknown") state.mode = "timeout"
    const result = await vault.scheduler.tick(id, raw)
    assert.equal(result.status, mode === "limit" ? "confirmed" : mode === "unknown" ? "unknown" : "denied")
    if (mode === "limit" || mode === "unknown") {
      state.now = due(1)
      assert.equal((await vault.scheduler.tick(id, JSON.stringify(plan.requests[1]))).status, "denied")
    }
    assert.equal(state.bodies.length, ["audit", "rollback"].includes(mode) ? 0 : 1)
    assert.equal(db.prepare("SELECT remaining FROM items").get()?.remaining, 7 - state.bodies.length)
  }
})

test("a manual grant cannot start a timer and an expired review cannot create a schedule", async (t) => {
  const { vault, state, db, setup, approved } = await fixture()
  t.after(() => db.close())
  const plan = week()
  state.now = start
  setup(7)
  const input = JSON.stringify(plan.requests[0])
  const manual = await approved(input)
  state.session.interactive = false
  assert.equal(await vault.owner.authorizeSchedule(JSON.stringify(plan)), undefined)
  assert.equal((await vault.scheduler.tick(manual, input)).status, "denied")
  state.session.interactive = true
  vault.owner.cancel(manual)
  state.duringPrompt = () => {
    state.now += 300000
  }
  assert.equal(await vault.owner.authorizeSchedule(JSON.stringify(plan)), undefined)
  state.duringPrompt = () => {}
  const id = await vault.owner.authorizeSchedule(JSON.stringify(plan))
  assert.ok(id)
  assert.equal(await vault.owner.authorizeSchedule(JSON.stringify(plan)), undefined)
  state.session.owner = "different"
  assert.throws(() => vault.owner.scheduleReport(id))
  assert.throws(() => vault.owner.revokeSchedule(id))
  state.now = due(0)
  state.session.interactive = false
  assert.equal((await vault.scheduler.tick(id, input)).status, "denied")
  assert.equal(state.bodies.length, 0)
})
