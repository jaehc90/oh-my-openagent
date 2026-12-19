import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

test("native launcher keeps proposals, review and local export separate", { timeout: 30000 }, (t) => {
  const home = mkdtempSync(join(tmpdir(), "omo-routine-cli-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const binary = fileURLToPath(new URL("../bin/omo.js", import.meta.url))
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH,
    OMO_CODING_AGENT_DIR: join(home, "agent"),
    OMO_RUNTIME: process.versions.bun ? "bun" : "node",
  }
  function call(...args) {
    return spawnSync(process.execPath, [binary, "routine", ...args], {
      env,
      cwd: home,
      encoding: "utf8",
      timeout: 10000,
    })
  }
  function ok(...args) {
    const result = call(...args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  function file(value) {
    const path = join(home, "input.json")
    writeFileSync(path, JSON.stringify(value))
    return path
  }

  const proposed = ok("propose", file(ok("example")))
  assert.equal(proposed.nextUTC.length, 3)
  assert.equal(call("run", "early").status, 2)
  assert.equal(ok("teach", "1", file(["Private opening.", "Hold me out."])).heldOut, 1)
  assert.doesNotMatch(JSON.stringify(ok("template", "2")), /Private opening/)
  ok("approve", "2")
  ok("prepare", "research")
  assert.equal(ok("run", "research").status, "review")
  assert.match(call("review", "1").stdout, /CHECK EACH CLAIM/)
  const packet = ok("packet", "1")
  packet.post = "Edited. " + packet.post
  ok("edit", "1", "1", file(packet))
  assert.equal(call("accept", "1", "1", "--verified").status, 2)
  assert.equal(call("accept", "1", "2").status, 2)
  assert.equal(call("export", "1").status, 2)
  ok("accept", "1", "2", "--verified")
  assert.deepEqual(ok("export", "1"), packet)
  assert.equal(ok("learn", "1").version, 3)
  assert.equal(ok("status").version, 2)
  assert.equal(ok("run", "again").status, "skipped")
  ok("purge", "--delete-local-data")
  assert.deepEqual(ok("history"), [])
})
