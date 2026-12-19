import { feedItems, plainText } from "./feed-format.js"
import { maxFeedBytes, readFeed, validateFeed } from "./feed-reader.js"

export { validateFeed }

function story(item, feed) {
  if (typeof item?.url !== "string" || !item.url.trim() || item.url.length > 2048) return
  const title = plainText(item.title, 180)
  if (!title) return
  let url
  try {
    url = new URL(validateFeed(new URL(item.url, feed).href))
  } catch {
    return
  }
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.*|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key)
  }
  if (url.href.length > 2048) return
  const excerpt = plainText(item.summary || item.content_text || item.content_html, 480)
  const timestamp = Date.parse(String(item.date_published || item.date_modified || "").slice(0, 128))
  return { url: url.href, title, excerpt, date: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null }
}

async function readStories(raw, read) {
  const url = validateFeed(raw)
  const text = await read(url)
  if (typeof text !== "string" || Buffer.byteLength(text) > maxFeedBytes) throw new Error("Invalid feed size")
  const items = feedItems(text.trim())
  const stories = items
    .slice(0, 100)
    .map((item) => story(item, url))
    .filter(Boolean)
  if (items.length && !stories.length) throw new Error("No usable links in feed")
  return stories
}

export async function collectFeeds(urls, seen = new Set(), read = readFeed) {
  const results = []
  const pending = urls.entries()
  async function worker() {
    for (const [index, url] of pending) {
      try {
        results[index] = await readStories(url, read)
      } catch {
        results[index] = null
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, worker))
  const missing = urls.filter((_, index) => !results[index])
  const sources = []
  const known = new Set(seen)
  // Round-robin so a prolific first publisher cannot hide other sources.
  for (let i = 0; i < 100 && sources.length < 40; i++) {
    for (const stories of results) {
      const entry = stories?.[i]
      if (!entry || known.has(entry.url)) continue
      known.add(entry.url)
      sources.push({ id: "s" + (sources.length + 1), ...entry })
      if (sources.length === 40) break
    }
  }
  return { sources, missing }
}
