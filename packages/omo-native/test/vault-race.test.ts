import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { fixture, raw } from "./vault-fixture.ts"
import { proposal } from "./vault-input.ts"

function worker(path: string) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./vault-worker.ts", import.meta.url)), path], {
    env: { PATH: process.env.PATH, HOME: join(path, "..") },
    timeout: 10000,
  })
  const ready = once(child.stdout, "data")
  const finished = once(child, "close")
  let output = ""
  child.stdout.on("data", (data) => {
    output += data
  })
  return {
    ready: Promise.race([
      ready,
      finished.then(() => {
        throw Error("Worker failed before dispatch")
      }),
    ]),
    async dispatch(id: string) {
      child.stdin.end(id + "\n")
      const [code] = await finished
      assert.equal(code, 0)
      assert.ok(/^ready\n(confirmed:1|denied:0)\n$/.test(output))
      return output.trim().split("\n")[1]
    },
    stop: () => child.kill(),
  }
}

test("two isolated processes race the same grant and a restart cannot repeat the operation", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "vault-race-"))
  const path = join(home, "ledger.sqlite")
  const { db, setup, approved } = fixture(new DatabaseSync(path))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  setup(2)
  const id = await approved()
  db.close()
  const workers = [worker(path), worker(path)]
  try {
    await Promise.all(workers.map((w) => w.ready))
    const outcomes = await Promise.all(workers.map((w) => w.dispatch(id)))
    assert.deepEqual(outcomes.sort(), ["confirmed:1", "denied:0"])
  } finally {
    for (const w of workers) w.stop()
  }
  const next = fixture(new DatabaseSync(path))
  try {
    assert.equal(next.db.prepare("SELECT remaining FROM items").get()?.remaining, 1)
    assert.equal(next.db.prepare("SELECT count(*) AS n FROM audit WHERE outcome='unknown'").get()?.n, 1)
    assert.equal((await next.vault.runner.dispatch(id, raw)).status, "denied")
    assert.equal(next.vault.runner.propose(JSON.stringify({ ...proposal(), attempt: 2 })).status, "denied")
  } finally {
    next.db.close()
  }
})

test("a missing audit write rolls back the reservation before any send", async (t) => {
  const { db, vault, state, setup, approved } = fixture()
  t.after(() => db.close())
  setup(1)
  const id = await approved()
  db.exec(`CREATE TRIGGER no_audit BEFORE INSERT ON audit WHEN NEW.outcome='unknown'
    BEGIN SELECT RAISE(ABORT,'unavailable'); END`)
  assert.equal((await vault.runner.dispatch(id, raw)).status, "denied")
  assert.equal(state.bodies.length, 0)
  assert.equal(db.prepare("SELECT remaining FROM items").get()?.remaining, 1)
  assert.equal(db.prepare("SELECT state FROM grants").get()?.state, "approved")
})

test("lost, malformed and credential-bearing responses remain spent after restart with no plaintext artifacts", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "vault-unknown-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const mode of ["timeout", "echo", "malformed", "usage", "receipt"]) {
    const path = join(home, mode + ".sqlite")
    const { db, vault, setup, approved, state, leaked } = fixture(new DatabaseSync(path))
    setup()
    const id = await approved()
    state.mode = mode
    if (mode === "receipt")
      db.exec(`CREATE TRIGGER no_receipt BEFORE INSERT ON audit WHEN NEW.outcome='confirmed'
      BEGIN SELECT RAISE(ABORT,'unavailable'); END`)
    const result = await vault.runner.dispatch(id, raw)
    assert.equal(leaked(JSON.stringify([result, state.previews, state.bodies])), false)
    assert.deepEqual(result, { status: "unknown" })
    assert.equal(state.bodies.length, 1)
    db.close()
    const next = fixture(new DatabaseSync(path))
    try {
      assert.equal(next.db.prepare("SELECT state FROM grants").get()?.state, "unknown")
      assert.equal(next.db.prepare("SELECT remaining FROM items").get()?.remaining, 1)
      assert.equal(next.vault.runner.propose(raw).status, "denied")
      assert.equal((await next.vault.runner.dispatch(id, raw)).status, "denied")
      assert.equal(next.state.bodies.length, 0)
      for (const file of readdirSync(home)) {
        const data = readFileSync(join(home, file))
        assert.equal(leaked(data), false)
        assert.equal(data.includes(proposal().payload.sources[0].excerpt), false)
      }
    } finally {
      next.db.close()
    }
  }
})
