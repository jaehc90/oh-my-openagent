import { modelId } from "./model.js"

export const vaultSkill = "brief-vault-1"
export const legacySkill = "brief-1"
export const vaultExample = {
  model: "vault:" + modelId,
  vault: { version: 1, item: "item-100", profile: "work", account: "account-1", routine: "morning" },
}

// Validate both markers on import and on every read. A damaged binding must
// never select the environment-backed model.
export function skillFor(config) {
  const bound = Object.hasOwn(config, "vault")
  if (!bound && !String(config.model).startsWith("vault:")) return legacySkill
  const v = config.vault
  if (
    !bound ||
    config.model !== vaultExample.model ||
    !v ||
    v.version !== 1 ||
    Object.keys(v).length !== 5 ||
    !["item", "profile", "account", "routine"].every(
      (key) => Object.hasOwn(v, key) && typeof v[key] === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v[key]),
    )
  ) {
    throw Error("Invalid or unsupported vault binding")
  }
  return vaultSkill
}
