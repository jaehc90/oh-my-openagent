import test from "node:test"
import assert from "node:assert/strict"

import { collectFeeds, validateFeed } from "../bin/lib/routines/feeds.js"
import { requestOptions } from "../bin/lib/routines/feed-reader.js"

const rss = "https://example.org/rss"
const atom = "https://example.org/atom"
const json = "https://example.org/json"
const first = "https://example.org/one"

test("feed transport rejects unsafe origins and pins the address without losing TLS identity", () => {
  assert.equal(validateFeed("https://EXAMPLE.org:443/rss#read"), rss)
  for (const url of [
    "http://example.org/",
    "https://example.org:9999/",
    "https://x@example.org",
    "https://localhost",
    "https://lan.local/",
    "https://[::1]/",
    "https://0x7f000001/",
    "https://example.org/\r\nboom",
    "file:///tmp/story",
  ])
    assert.throws(() => validateFeed(url))
  for (const address of [
    "127.0.0.1",
    "::ffff:127.0.0.1",
    "192.168.0.3",
    "10.0.0.2",
    "172.20.1.1",
    "169.254.169.254",
    "100.64.1.1",
    "168.63.129.16",
    "198.18.0.1",
    "224.0.0.1",
    "0.0.0.0",
    "not-an-ip",
  ]) {
    assert.throws(() => requestOptions(new URL(rss), address))
  }
  const options = requestOptions(new URL(rss + "?page=2"), "93.184.216.34")
  assert.equal(options.hostname, "93.184.216.34")
  assert.equal(options.servername, "example.org")
  assert.equal(options.headers.host, "example.org")
  assert.equal(options.path, "/rss?page=2")
})

test("review sources have stable ids, no duplicates, inert text and links, and dated excerpts", async () => {
  const fixtures = new Map([
    [
      rss,
      `<rss version="2.0"><channel><item><title>One &amp; two</title>
      <link>${first}?utm_source=web#top</link><description><![CDATA[<b>Hi</b> &#27;there]]></description>
      <pubDate>Wed, 02 Oct 2002 13:00:00 GMT</pubDate></item></channel></rss>`,
    ],
    [
      atom,
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Duplicate</title><link href="${first}"/></entry>
      <entry><title>Second</title><summary>Two &lt;i&gt;stories&lt;/i&gt;</summary>
      <link rel='self' href='https://example.org/api'/><link href='/two' rel='alternate'/></entry></feed>`,
    ],
    [
      json,
      JSON.stringify({
        items: [
          { title: "Stale", url: "https://example.org/old", content_text: "Archived" },
          { title: "Malicious", url: "javascript:alert(1)", content_html: "do not follow" },
          { title: "Three", url: "https://example.org/three", content_text: "Third\u001b[31m" },
        ],
      }),
    ],
  ])
  const seen = new Set(["https://example.org/old"])
  const { sources, missing } = await collectFeeds([rss, atom, json], seen, async (url) => fixtures.get(url))
  assert.deepEqual(missing, [])
  assert.deepEqual(
    sources.map((s) => [s.id, s.url, s.title]),
    [
      ["s1", first, "One & two"],
      ["s2", "https://example.org/two", "Second"],
      ["s3", "https://example.org/three", "Three"],
    ],
  )
  assert.equal(sources[0].date, "2002-10-02T13:00:00.000Z")
  assert.equal(sources[0].excerpt, "Hi there")
  assert.equal(sources[1].excerpt, "Two stories")
  assert.doesNotMatch(sources[2].excerpt, /\x1b/)
  assert.equal(seen.size, 1)
})

test("offline, oversized, malformed or DTD feeds stay distinct from successful quiet feeds", async () => {
  const fixtures = [
    "<rss><channel></channel></rss>",
    "<html>Denied</html>",
    "<feed><entry></feed>",
    '<!DOCTYPE rss SYSTEM "file:///private"><rss><channel/></rss>',
    "{}",
    '{"items":[]}',
    "<feed/>",
    " ".repeat(2_000_000) + "<feed/>",
  ]
  const urls = fixtures.map((_, i) => rss + i)
  const result = await collectFeeds([...urls, atom], new Set(), async (url) => {
    if (url === atom) throw new Error("offline")
    return fixtures[urls.indexOf(url)]
  })
  assert.deepEqual(result, { sources: [], missing: [urls[1], urls[2], urls[3], urls[4], urls[7], atom] })
})

test("a large batch reads at most four feeds at once and gives each a turn before repeating", async () => {
  const urls = Array.from({ length: 12 }, (_, i) => rss + i)
  let active = 0,
    peak = 0
  const { sources, missing } = await collectFeeds(urls, new Set(), async (url) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return JSON.stringify({
      items: Array.from({ length: 50 }, (_, i) => ({
        url: url + "/" + i,
        title: "a".repeat(200),
        summary: "b".repeat(1000),
      })),
    })
  })
  assert.equal(peak, 4)
  assert.equal(missing.length, 0)
  assert.equal(sources.length, 40)
  assert.deepEqual(
    sources.slice(0, 12).map((s) => s.url),
    urls.map((url) => url + "/0"),
  )
  assert.equal(sources[0].title.length, 180)
  assert.equal(sources[0].excerpt.length, 480)
})
