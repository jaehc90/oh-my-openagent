const entities = { amp: "&", apos: "'", gt: ">", lt: "<", quot: '"', nbsp: " " }

function decode(text) {
  return text.replace(/&(amp|apos|gt|lt|quot|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g, (_, entity) => {
    if (entity[0] !== "#") return entities[entity]
    const n = Number(entity.slice(1).replace(/^x/, "0x"))
    return n <= 0x10ffff ? String.fromCodePoint(n) : " "
  })
}

export function plainText(value, limit) {
  if (typeof value !== "string") return ""
  return decode(value.slice(0, 8192))
    .replace(/<[^<>]{0,1024}>/g, " ")
    .replace(/[\s\p{C}]+/gu, " ")
    .trim()
    .slice(0, limit)
}

const fields = new Set([
  "title",
  "link",
  "description",
  "summary",
  "content",
  "content:encoded",
  "updated",
  "published",
  "pubdate",
  "dc:date",
])

// Narrow RSS 2.0 and Atom subset. Consume the entire document with a bounded
// stack. Reject DTDs and declarations rather than expanding arbitrary entities.
function xmlItems(text) {
  const tokens =
    /([^<]+)|<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[([^]*?)\]\]>|<(\/?)([\w:.-]{1,128})(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>/y
  const stack = []
  const items = []
  let item,
    depth,
    root,
    channel = false
  let count = 0
  function invalid() {
    throw new Error("Invalid RSS or Atom")
  }
  while (tokens.lastIndex < text.length) {
    const token = tokens.exec(text)
    if (!token || ++count > 100000) invalid()
    const [, raw, data, closing, name, attributes] = token
    if (!name) {
      if (!stack.length && (data !== undefined || raw?.trim())) invalid()
      const field = stack[depth]
      if (item && fields.has(field) && (item[field]?.length ?? 0) < 8192) {
        item[field] = (item[field] ?? "") + (data ?? decode(raw ?? "")).slice(0, 8192)
      }
      continue
    }
    const tag = name.toLowerCase()
    if (!closing) {
      if (!stack.length) {
        if (root || !["rss", "feed"].includes(tag)) invalid()
        root = tag
      }
      if (stack.length >= 32) invalid()
      if (root === "rss" && stack.length === 1 && tag === "channel") channel = true
      if ((tag === "item" && stack.join("/") === "rss/channel") || (tag === "entry" && stack.join("/") === "feed")) {
        item = Object.create(null)
        depth = stack.length + 1
      }
      if (item && stack.length === depth && tag === "link" && root === "feed") {
        const attrs = Object.create(null)
        for (const [, key, value] of attributes.matchAll(/\s([\w:.-]{1,128})\s*=\s*("[^"]*"|'[^']*')/g))
          attrs[key] = decode(value.slice(1, -1))
        if ((!attrs.rel || attrs.rel === "alternate") && attrs.href) item.link = attrs.href
      }
      stack.push(tag)
      if (!attributes.endsWith("/")) continue
    }
    if (item && stack.length === depth) {
      items.push({
        url: item.link?.trim(),
        title: item.title,
        summary: item.summary || item.description || item["content:encoded"] || item.content,
        date_published: item.published || item.pubdate || item["dc:date"] || item.updated,
      })
      item = undefined
    }
    if (stack.pop() !== tag) invalid()
  }
  if (!root || stack.length || (root === "rss" && !channel)) invalid()
  return items
}

export function feedItems(text) {
  if (text.startsWith("<")) return xmlItems(text)
  const { items } = JSON.parse(text)
  if (!Array.isArray(items)) throw new Error("Invalid JSON Feed")
  return items
}
