import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

function statePath(): string {
  const base = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")
  return join(base, "opencode", "watch-push.json")
}

/// Notifications are on until the app explicitly turns them off. The file is
/// shared by every plugin instance, so one switch controls all locations.
export function isEnabled(): boolean {
  try {
    const value: unknown = JSON.parse(readFileSync(statePath(), "utf8"))
    return !(typeof value === "object" && value !== null && (value as { enabled?: unknown }).enabled === false)
  } catch {
    return true
  }
}

export function setEnabled(enabled: boolean): boolean {
  const path = statePath()
  try {
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, JSON.stringify({ enabled, at: Date.now() }), { mode: 0o600 })
  } catch {
    // The in-memory fallback still works for this instance.
  }
  return enabled
}
