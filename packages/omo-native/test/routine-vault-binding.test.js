import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openStore } from "../bin/lib/routines/store.js"
import { example, propose, style, validateConfig } from "../bin/lib/routines/proposal.js"
import { vaultExample } from "../bin/lib/routines/vault-binding.js"

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "vault-binding-"))
  const store = openStore(home)
  t.after(() => {
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { home, store }
}

test("binding markers, schema and identifiers must agree before a draft can be proposed", () => {
  const config = { ...example, ...vaultExample }
  const { vault } = config
  for (const patch of [
    { vault: undefined },
    { vault: null },
    { vault: { ...vault, version: 2 } },
    { vault: { ...vault, item: "" } },
    { vault: { ...vault, profile: "a/b" } },
    { vault: { ...vault, account: null } },
    { vault: { ...vault, routine: "a".repeat(65) } },
    { vault: { ...vault, approved: true } },
    { model: "demo" },
    { model: "gpt-4.1-mini", feeds: ["https://example.org/feed"] },
    { model: "vault:other" },
    { apiKey: "unexpected" },
  ])
    assert.throws(() => validateConfig({ ...config, ...patch }))
  const { vault: removed, ...noBinding } = config
  assert.throws(() => validateConfig(noBinding))
})

test("manual vault versions refuse scheduling, planning and private writing operations", async (t) => {
  const { store } = fixture(t)
  const input = { ...example, ...vaultExample }
  const result = await propose(store, input)
  assert.equal(result.skillVersion, "brief-vault-1")
  assert.deepEqual(store.version(result.version), input)
  assert.throws(() => store.activate(result.version, true), /manual/)
  assert.equal(store.current(), undefined)
  store.activate(result.version, false)
  await assert.rejects(propose(store, { ...input, instruction: "write this" }), /draft/)
  await assert.rejects(style(store, "teach", result.version, ["one", "two"], undefined, true), /draft/)
  const lease = store.claim("manual:one")
  store.finish(lease, { status: "failed" })
  await assert.rejects(style(store, "learn", lease.id, null, undefined, true), /draft/)
  assert.equal(store.due(), null)
})

test("saved vault routines reject mismatched skill markers and damaged bindings", async (t) => {
  const { home, store } = fixture(t)
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(join(home, "routines", "personal.sqlite"))
  t.after(() => db.close())
  const { version } = await propose(store, { ...example, ...vaultExample })
  const row = db.prepare("SELECT skill FROM versions WHERE id=?").get(version)
  assert.equal(row.skill, "brief-vault-1")
  for (const [skill, config] of [
    ["brief-1", { ...example, ...vaultExample }],
    ["brief-vault-2", { ...example, ...vaultExample }],
    ["brief-vault-1", example],
    ["brief-vault-1", { ...example, ...vaultExample, vault: null }],
  ]) {
    db.prepare("UPDATE versions SET body=?,skill=? WHERE id=?").run(JSON.stringify(config), skill, version)
    assert.throws(() => store.version(version))
  }
})
