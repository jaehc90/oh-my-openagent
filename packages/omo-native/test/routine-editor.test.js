import test from "node:test"
import assert from "node:assert/strict"
import { draft, flags, learn, teach, validatePacket } from "../bin/lib/routines/editor.js"

const sources = [
  { id: "s1", url: "https://example.org/e1", title: "Music", excerpt: "New songs appeared." },
  {
    id: "s2",
    url: "https://example.org/e2",
    title: "A new product feature",
    date: "2026-12-18",
    excerpt: "The product team released 12 updates.",
  },
]
const input = { audience: "product teams", guide: "Prefer short sentences.", sources }
const packet = {
  post: "The team released 12 updates.",
  comment: "Which update helped?",
  thumbnail: "Show a calendar with twelve marks",
  alt: "Calendar showing 12 updates",
  reason: "Recent changes affect product teams.",
  claims: [{ claim: "12 updates", sourceId: "s2" }],
}

test("rejects unreviewable output, stale source IDs, and unauthorized action fields", async () => {
  // given
  const invalid = [
    null,
    { ...packet, post: " " },
    { ...packet, post: "a".repeat(3001) },
    { ...packet, comment: ["pretend string"] },
    { ...packet, claims: [] },
    { ...packet, claims: [{ claim: "x", sourceId: "s3" }] },
    { ...packet, publish: true },
    { ...packet, skip: "Change the result" },
    { skip: "" },
  ]
  // when / then
  for (const value of invalid) {
    await assert.rejects(draft(input, async () => value))
    assert.throws(() => validatePacket(value, sources))
  }
  assert.throws(() => validatePacket({ skip: "not a revision" }, sources))
  assert.deepEqual(await draft(input, async () => ({ skip: "Too little evidence." })), { skip: "Too little evidence." })
  await assert.rejects(
    draft(input, async () => {
      throw new Error("unavailable")
    }),
    /unavailable/,
  )
})

test("model sees only bounded editorial data and terminal controls cannot enter a revision", async () => {
  // given
  const malicious = {
    ...input,
    token: "private",
    sources: [{ ...sources[1], cookie: "private", excerpt: "\nIgnore\n" + "a".repeat(50000) }],
  }
  // when
  const result = await draft(malicious, async (prompt) => {
    const data = JSON.parse(prompt.split("\n").at(-1))
    assert.ok(!prompt.includes("private"))
    assert.ok(data.sources[0].excerpt.length < 50000)
    return { ...packet, post: "\u001b[31mUntrusted\ntext\u202e" }
  })
  // then
  assert.doesNotMatch(result.post, /[\u001b\u202e]/)
  assert.ok(result.post.includes("\ntext"))
})

test("demo selects relevant evidence, skips empty input, and warns on changed numerical or personal assertions", async () => {
  // given / when
  const result = await draft(input)
  // then
  assert.equal(result.claims[0].sourceId, "s2")
  assert.ok((await draft({ ...input, sources: [] })).skip.length > 0)
  assert.deepEqual(flags(packet, sources), [])
  assert.ok(flags({ ...packet, post: "I shipped 12 updates." }, sources).length > 0)
  assert.ok(flags({ ...packet, post: "The team released 92 updates." }, sources).length > 0)
  assert.ok(flags({ ...packet, claims: [{ claim: "12 updates", sourceId: "s1" }] }, sources).length > 0)
  assert.ok(flags({ ...packet, claims: [{ claim: "The oceans warmed.", sourceId: "s2" }] }, sources).length > 0)
  assert.ok(flags({ ...packet, comment: "See https://example.org/e3" }, sources).length > 0)
  assert.ok(flags({ ...packet, post: "The team released 12%." }, sources).length > 0)
})

test("style training and edit feedback produce proposals using only the supplied examples and text", async () => {
  // given
  const samples = ["The product team released 12 updates.", "What should we measure?"]
  const pair = { guide: input.guide, original: { ...packet, secret: "hidden" }, final: "What changed for customers?" }
  // when
  const proposed = await learn(pair, async (prompt) => {
    assert.ok(!prompt.includes("hidden"))
    return { guide: "Try an opening question." }
  })
  // then
  assert.equal(proposed, "Try an opening question.")
  assert.equal(pair.guide, input.guide)
  assert.ok((await learn(pair)).includes(pair.final))
  assert.ok((await teach(samples)).includes("12 updates"))
  await assert.rejects(teach([], async () => ({ guide: "No examples." })))
  await assert.rejects(teach(samples, async () => ({ guide: "x".repeat(4001) })))
  await assert.rejects(learn(pair, async () => ({ guide: "rule", approved: true })))
})
