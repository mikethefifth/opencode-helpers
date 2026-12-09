import { createHash } from "node:crypto"
import { mkdirSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const TTL_MS = 10 * 60_000

/// Cross-process claim: OpenCode may load the plugin once per location, and
/// each instance sees the same permission/form event. A file created with
/// O_EXCL is the only shared lock we need.
export function claim(key: string): boolean {
  const dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "opencode", "watch-push-dedupe")
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    return true
  }
  const file = join(dir, createHash("sha256").update(key).digest("hex") + ".json")
  const payload = JSON.stringify({ key, at: Date.now() })
  try {
    const stat = statSync(file)
    if (Date.now() - stat.mtimeMs < TTL_MS) return false
    writeFileSync(file, payload, { mode: 0o600 })
    return true
  } catch {
    try {
      writeFileSync(file, payload, { flag: "wx", mode: 0o600 })
      return true
    } catch {
      return false
    }
  }
}
