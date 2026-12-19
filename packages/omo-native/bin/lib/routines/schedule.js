const day = 86400000

// Test both offsets around a transition. Missing wall times are skipped and a
// repeated minute belongs to the earlier instant, even after a restart.
export function occurrences({ time, zone, weekdays }, after, until) {
  const clock = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
  function wall(instant) {
    const parts = Object.fromEntries(clock.formatToParts(instant).map(({ type, value }) => [type, value]))
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute)
  }
  const [hour, minute] = time.split(":").map(Number)
  const result = []
  for (let d = Math.floor(after / day) * day - day; d <= until + day; d += day) {
    if (weekdays && [0, 6].includes(new Date(d).getUTCDay())) continue
    const target = d + (hour * 60 + minute) * 60000
    const candidates = [target - day, target, target + day]
      .map((t) => target - (wall(t) - t))
      .filter((t) => wall(t) === target)
    const first = Math.min(...candidates)
    if (first > after && first <= until) result.push(new Date(first).toISOString())
  }
  return result
}

export function preview(config, now = Date.now()) {
  return occurrences(config, now, now + 10 * day).slice(0, 3)
}
