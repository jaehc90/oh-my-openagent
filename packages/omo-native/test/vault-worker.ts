import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { fixture, raw } from "./vault-fixture.ts"

const path = process.argv[2]
const { db, vault, state, leaked } = fixture(new DatabaseSync(path))
process.stdout.write("ready\n")
const id = readFileSync(0, "utf8").trim()
const result = await vault.runner.dispatch(id, raw)
db.close()
if (leaked(JSON.stringify([process.argv, process.env, state.bodies, result])) || leaked(readFileSync(path))) {
  throw Error("Unexpected credential exposure")
}
process.stdout.write(result.status + ":" + state.bodies.length + "\n")
