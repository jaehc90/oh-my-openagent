import assert from "node:assert/strict"
import test from "node:test"
import { freezeDraft } from "../vault/request.ts"
import { proposal } from "./vault-input.ts"

test("only bounded draft data enters the fixed request, including hostile story text", () => {
  const input = proposal()
  const frozen = freezeDraft(JSON.stringify(input))
  assert.ok(frozen)
  assert.equal(frozen.call.url, "https://api.openai.com/v1/responses")
  assert.equal(frozen.call.method, "POST")
  assert.equal(frozen.call.redirect, "error")
  const body = JSON.parse(frozen.call.body)
  assert.deepEqual(JSON.parse(body.input), input.payload)
  assert.equal(body.model, "gpt-4.1-mini")
  assert.equal(body.max_output_tokens, 2048)
  assert.equal(body.tools, undefined)
  assert.equal(JSON.stringify(body).includes(input.item), false)
  const { audience, guide, sources } = input.payload
  assert.equal(freezeDraft(JSON.stringify({ ...input, payload: { sources, guide, audience } }))?.digest, frozen.digest)
  input.payload.sources[0].excerpt = "replacement"
  assert.notEqual(freezeDraft(JSON.stringify(input))?.digest, frozen.digest)
  assert.equal(frozen.call.body.includes("replacement"), false)
})

test("reject malformed, over-budget or extensible connector requests", () => {
  const input = proposal()
  const { payload } = input
  const source = payload.sources[0]
  for (const extra of [
    { headers: {} },
    { tools: [] },
    { owner: "self" },
    { approved: true },
    { redirect: "follow" },
    { method: "GET" },
    { budget: 9999 },
    { operation: "editor.teach" },
    { model: "other" },
    { destination: input.destination + "?extra" },
    { run: 0 },
    { attempt: 1.1 },
    { version: null },
    { skill: "brief-1" },
    { payload: { ...payload, sources: [] } },
    { payload: { ...payload, guide: " " } },
    { payload: { ...payload, sources: [{ ...source, url: "https://example.test" }] } },
    { payload: { ...payload, sources: [source, source] } },
    {
      payload: {
        ...payload,
        sources: Array.from({ length: 40 }, (_, i) => ({
          ...source,
          id: String(i),
          title: "한".repeat(180),
          excerpt: "글".repeat(480),
        })),
      },
    },
  ])
    assert.equal(freezeDraft(JSON.stringify({ ...input, ...extra })), undefined)
  for (const raw of ["null", "{}", "{", " ".repeat(100000)]) assert.equal(freezeDraft(raw), undefined)
})
