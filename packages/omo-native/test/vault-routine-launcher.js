// Test-only transport. Each invocation has a private pair of pipes to the test host.
import { createInterface } from "node:readline"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { runLauncher } from "../bin/lib/launcher.js"

async function vaultExchange(wire, signal) {
  const lines = createInterface({ input: process.stdin })
  try {
    const reply = once(lines, "line", { signal })
    process.stdout.write("FRAME " + wire + "\n")
    return (await reply)[0]
  } finally {
    lines.close()
  }
}
const [mode, ...args] = process.argv.slice(2)
if (mode === "compiled") {
  const { runCompiledLauncher } = await import("../compile-entry.ts")
  await runCompiledLauncher(
    ["routine", ...args],
    fileURLToPath(new URL("..", import.meta.url)),
    "unknown",
    undefined,
    {},
    { vaultExchange },
  )
} else {
  await runLauncher(["routine", ...args], { vaultExchange })
}
