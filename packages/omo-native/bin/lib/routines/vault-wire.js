// The Swift peer round-trips typed JSON to reject duplicate or unknown fields.
// This protocol uses only ASCII property names and safe integral numbers.
export function vaultWire(value) {
  return JSON.stringify(value, (_, entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry
    return Object.fromEntries(
      Object.keys(entry)
        .sort()
        .map((key) => [key, entry[key]]),
    )
  })
}
