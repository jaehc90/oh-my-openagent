import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { handleVaultFrame } from "../vault/handoff.ts"
import { binding, fixture, raw } from "./vault-fixture.ts"

test("the runner channel rejects owner actions, forged scope and caller-controlled authority", async (t) => {
  const { vault, setup, db, state } = await fixture()
  t.after(() => db.close())
  setup()
  const frame = { protocol: 1, kind: "propose", correlation: randomUUID(), request: JSON.parse(raw) }
  const send = async (value: unknown) => JSON.parse(await handleVaultFrame(vault.runner, JSON.stringify(value)))
  for (const change of [
    { kind: "approve" },
    { kind: "dispatch" },
    { owner: true },
    { session: "session-1" },
    { protocol: 2 },
    { correlation: "bad" },
    { request: { ...frame.request, account: "other" } },
    { request: { ...frame.request, destination: "https://example.org" } },
  ]) {
    assert.equal((await send({ ...frame, ...change })).status, "denied")
  }
  for (const wire of ["{", "x".repeat(100001)])
    assert.equal(JSON.parse(await handleVaultFrame(vault.runner, wire)).status, "denied")
  const { id } = await send(frame)
  assert.ok(id)
  assert.equal((await send({ ...frame, kind: "dispatch", id: randomUUID() })).status, "denied")
  state.now += 300001
  assert.equal((await send({ ...frame, kind: "dispatch", id })).status, "denied")
  assert.equal(state.bodies.length + state.previews.length, 0)
})

test(
  "separate Native launcher waits, respects denial and revocation, then exports one reviewed draft",
  { timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "omo-vault-cli-"))
    const { db, vault, state, leaked } = await fixture(join(home, "ledger.sqlite"))
    t.after(() => {
      db.close()
      rmSync(home, { recursive: true, force: true })
    })
    vault.owner.enroll({ ...binding, version: 1 }, 5)
    vault.owner.configure(binding.item, "ask")
    const driver = fileURLToPath(new URL("./vault-routine-launcher.js", import.meta.url))
    const env = {
      HOME: home,
      USERPROFILE: home,
      PATH: process.env.PATH,
      OMO_CODING_AGENT_DIR: join(home, "agent"),
      OMO_RUNTIME: process.versions.bun ? "bun" : "node",
    }
    assert.ok(!leaked(JSON.stringify(env)))
    let pending = { id: "", raw: "" }
    let frames = 0
    async function cli(args: string, code = 0, compiled = false) {
      const child = spawn(process.execPath, [driver, compiled ? "compiled" : "source", ...args.split(" ")], {
        cwd: home,
        env,
        timeout: 10000,
      })
      const done = once(child, "close")
      let output = "",
        errors = ""
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        errors += chunk
      })
      for await (const line of createInterface({ input: child.stdout })) {
        if (!line.startsWith("FRAME ")) {
          output += line + "\n"
          continue
        }
        frames++
        const wire = line.slice(6)
        const reply = await handleVaultFrame(vault.runner, wire, vault.lifecycle)
        assert.ok(!leaked(wire + reply))
        const { id } = JSON.parse(reply)
        if (id) pending = { id, raw: JSON.stringify(JSON.parse(wire).request) }
        if (args === "resume interrupted" && JSON.parse(reply).status === "confirmed") {
          // Kill after broker confirmation but before the launcher gets a receipt.
          child.kill("SIGKILL")
        } else child.stdin.end(reply + "\n")
      }
      const [status, signal] = await done
      assert.ok(!leaked(output + errors))
      if (signal === "SIGKILL" && args === "resume interrupted") return { status: "killed" }
      assert.equal(status, code, args + " " + errors)
      return JSON.parse(output)
    }
    writeFileSync(join(home, "input.json"), JSON.stringify(await cli("example --vault")))
    await cli("propose input.json")
    await cli("approve 1")
    assert.equal((await cli("run refused")).status, "waiting")
    assert.equal((await cli("resume refused")).status, "waiting")
    state.decision = false
    assert.equal((await vault.owner.review(pending.id, pending.raw)).status, "denied")
    assert.equal((await cli("resume refused", 1)).status, "denied")
    state.decision = true
    await cli("run revoked")
    assert.equal((await vault.owner.review(pending.id, pending.raw)).status, "approved")
    vault.owner.configure(binding.item, "never")
    assert.equal((await cli("resume revoked", 1)).status, "denied")
    assert.equal(state.bodies.length, 0)
    vault.owner.configure(binding.item, "ask")
    const interrupted = await cli("run interrupted")
    assert.equal((await vault.owner.review(pending.id, pending.raw)).status, "approved")
    assert.equal((await cli("resume interrupted")).status, "killed")
    assert.equal(state.bodies.length, 1)
    const { DatabaseSync } = await import("node:sqlite")
    const store = new DatabaseSync(join(env.OMO_CODING_AGENT_DIR, "routines", "personal.sqlite"))
    try {
      assert.equal(store.prepare("UPDATE runs SET expires=0 WHERE status='dispatching'").run().changes, 1)
    } finally {
      store.close()
    }
    const before = frames
    assert.equal((await cli("resume interrupted", 1)).status, "unknown")
    assert.equal((await cli("run interrupted", 1)).status, "unknown")
    assert.equal(frames, before)
    const final = await cli("prepare final")
    assert.equal((await cli("run final")).status, "waiting")
    assert.deepEqual((await cli("vault-status")).runs, [
      { id: final.id, version: 1, status: "waiting" },
      { id: interrupted.id, version: 1, status: "unknown" },
    ])
    assert.equal((await vault.owner.review(pending.id, pending.raw)).status, "approved")
    const result = await cli("resume final", 0, !!process.versions.bun)
    assert.equal(result.status, "review")
    assert.equal(result.usage.tokens, 12)
    const count = frames
    assert.equal((await cli("resume final")).status, "review")
    assert.equal(frames, count)
    assert.equal((await cli("inbox")).length, 1)
    await cli(`accept ${final.id} 1 --verified`)
    assert.equal((await cli(`export ${final.id}`)).post, "Example")
    const events = await cli("vault-activity")
    assert.equal(events[0].kind, "draft")
    assert.doesNotMatch(JSON.stringify(events), /account-1|item-100|Example|payload/)
    assert.equal(state.bodies.length, 2)
    assert.ok((await cli("inbox --vault")).some((r: { status: string }) => r.status === "unknown"))
    await cli("pause")
    assert.equal(vault.owner.activity()[0].outcome, "pause")
    await cli("purge --delete-local-data")
    assert.equal(vault.owner.activity()[0].outcome, "purge")
    assert.deepEqual(await cli("history"), [])
    assert.ok(!leaked(JSON.stringify(state)))
    assert.ok(state.bodies.at(-1) === state.previews.at(-1))
    for (const entry of readdirSync(home, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) assert.ok(!leaked(readFileSync(join(entry.parentPath, entry.name))))
    }
  },
)
