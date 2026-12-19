import { lookup } from "node:dns/promises"
import { get } from "node:https"
import { isIPv4 } from "node:net"

export const maxFeedBytes = 1_048_576

export function validateFeed(raw) {
  if (typeof raw !== "string" || raw.length > 2048 || /[\s\p{C}\\]/u.test(raw) || !/^https:\/\//i.test(raw))
    throw new Error("Expected an HTTPS feed URL")
  const url = new URL(raw)
  const labels = url.hostname.split(".")
  if (
    url.port ||
    url.username ||
    url.password ||
    labels.length < 2 ||
    isIPv4(url.hostname) ||
    labels.some((label) => !/^[a-z0-9-]{1,63}$/.test(label)) ||
    ["local", "localhost", "internal", "lan", "home", "arpa", "onion"].includes(labels.at(-1))
  )
    throw new Error("Expected a public HTTPS hostname on port 443 without credentials")
  url.hash = ""
  if (url.href.length > 2048) throw new Error("Feed URL too long")
  return url.href
}

// Use the checked IPv4 address as the actual connection target. A custom lookup
// callback can be ignored by non-Node runtimes, and a second lookup could rebind.
export function requestOptions(url, address) {
  if (!isIPv4(address)) throw new Error("IPv4 required")
  const [a, b, c] = address.split(".").map(Number)
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    address === "168.63.129.16" ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  )
    throw new Error("Non-public feed address")
  return {
    hostname: address,
    servername: url.hostname,
    rejectUnauthorized: true,
    agent: false,
    path: url.pathname + url.search,
    headers: { host: url.hostname, "accept-encoding": "identity", "user-agent": "OmO-FeedReader/1.0" },
  }
}

export async function readFeed(raw) {
  const url = new URL(validateFeed(raw))
  const signal = AbortSignal.timeout(8_000)
  const { address } = await Promise.race([
    lookup(url.hostname, { family: 4 }),
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  ])
  const options = requestOptions(url, address)
  return new Promise((resolve, reject) => {
    const req = get({ ...options, signal }, (response) => {
      response.on("error", reject)
      // Never follow redirects to a URL the owner did not approve.
      if (response.statusCode !== 200 || (response.headers["content-encoding"] ?? "identity") !== "identity") {
        reject(new Error("Unexpected feed response"))
        response.destroy()
        return
      }
      const chunks = []
      let bytes = 0
      response.on("data", (chunk) => {
        bytes += chunk.length
        if (bytes > maxFeedBytes) {
          reject(new Error("Oversized feed"))
          response.destroy()
        } else chunks.push(chunk)
      })
      response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
      response.on("close", () => reject(new Error("Feed closed")))
    })
    req.on("error", reject)
    req.on("upgrade", (_, socket) => {
      socket.destroy()
      reject(new Error("Unexpected feed upgrade"))
    })
  })
}
