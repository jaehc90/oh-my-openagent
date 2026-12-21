import { proposal } from "./vault-input.ts"

export const day = 86400000
export const start = Date.UTC(2026, 11, 21)
export const due = (i: number) => start + i * day + 8 * 3600000
export function week() {
  return {
    time: "08:00",
    zone: "UTC",
    weekdays: false,
    expires: start + 7 * day,
    maxCalls: 7,
    maxCostMicros: 7000,
    requests: Array.from({ length: 7 }, (_, i) => {
      const p = proposal()
      p.run += i
      p.payload.sources[0].title = "Example " + i
      return p
    }),
  }
}
