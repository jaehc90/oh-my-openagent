import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { actionLedger } from "../bin/lib/routines/actions.js"

const request = {
  actor: "alice",
  account: "test-user",
  destination: "test-feed",
  operation: "post",
  run: 2,
  revision: 1,
  text: "A reviewed draft.",
}
function fixture(t) {
  const db = new DatabaseSync(":memory:")
  t.after(() => db.close())
  let now = 0
  const ledger = actionLedger(db, () => now)
  const grant = ledger.approve(request)
  return {
    ledger,
    grant,
    expire: () => {
      now += 3600000
    },
  }
}
test("account, actor, destination, operation, revision and content are bound to a single approval", async (t) => {
  const { ledger, grant } = fixture(t)
  let count = 0
  const send = async (_, id) => {
    count++
    return { id: "post-1", requestId: id, account: request.account }
  }
  for (const key of Object.keys(request)) {
    await assert.rejects(() => ledger.dispatch(grant, { ...request, [key]: "changed" }, send))
  }
  assert.equal(count, 0)
  const delivered = await ledger.dispatch(grant, request, send)
  assert.equal(delivered.state, "confirmed")
  assert.equal(delivered.receipt, "post-1")
  await assert.rejects(() => ledger.dispatch(grant, request, send))
  assert.throws(() => ledger.approve(request))
  assert.equal(count, 1)
})
test("expired or cancelled grants cannot dispatch", async (t) => {
  for (const method of ["expire", "cancel"]) {
    const { ledger, grant, expire } = fixture(t)
    if (method === "expire") expire()
    else ledger.revoke()
    let count = 0
    await assert.rejects(() =>
      ledger.dispatch(grant, request, async () => {
        count++
      }),
    )
    assert.equal(count, 0)
  }
})
test("lost responses and mismatched receipts require reconciliation, never a blind retry", async (t) => {
  const { ledger, grant } = fixture(t)
  let calls = 0
  const timeout = async () => {
    calls++
    throw Error("lost response")
  }
  assert.equal((await ledger.dispatch(grant, request, timeout)).state, "unknown")
  await assert.rejects(() => ledger.dispatch(grant, request, timeout))
  assert.throws(() => ledger.approve(request))
  assert.equal(calls, 1)
  const verify = async () => ({ account: "different", requestId: grant, id: "bad" })
  assert.equal((await ledger.reconcile(grant, verify)).state, "unknown")
  assert.equal(
    (await ledger.reconcile(grant, async () => ({ account: request.account, requestId: grant, id: "post-2" }))).state,
    "confirmed",
  )
})
