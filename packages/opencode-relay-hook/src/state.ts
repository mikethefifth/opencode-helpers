import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

/// How long the Watch counts as "here" after it announces itself. A reply
/// inside this window came from the wrist; anything later came from the Mac.
export const WATCH_SEEN_FRESH_MS = 5_000

/// How long pushes stay quiet after a reply landed on the desktop.
export const QUIET_MS = 10 * 60_000

type State = Record<string, unknown>

function statePath(): string {
  const base = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")
  return join(base, "opencode", "watch-push.json")
}

/// The whole file is shared by every plugin instance, so read it fresh on each
/// call. Unknown keys belong to someone else (the iPhone, an older build) and
/// are preserved by the writers.
export function readState(): State {
  try {
    const parsed: unknown = JSON.parse(readFileSync(statePath(), "utf8"))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/// Atomic-ish replace: a fresh 0600 temp file then a rename, so a reader never
/// sees half a JSON document and the file stays private.
function writeState(state: State): void {
  const path = statePath()
  const temporary = path + ".tmp-" + process.pid
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temporary, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 })
    chmodSync(temporary, 0o600)
    renameSync(temporary, path)
    chmodSync(path, 0o600)
  } catch {
    // The read path still works; the shared switch just won't move.
  }
}

function update(mutate: (state: State) => void): State {
  const state = readState()
  mutate(state)
  writeState(state)
  return state
}

/// Notifications are on until the app explicitly turns them off.
export function isEnabled(): boolean {
  return readState().enabled !== false
}

export function setEnabled(enabled: boolean): boolean {
  update((state) => {
    state.enabled = enabled
    state.at = Date.now()
  })
  return enabled
}

/// True when the file currently carries a non-expired quiet window.
export function isQuiet(now: number = Date.now()): boolean {
  return quietUntil(now) !== null
}

/// The end of the active quiet window, or null when pushes would go out.
export function quietUntil(now: number = Date.now()): number | null {
  return activeQuietUntil(readState(), now)
}

/// The Watch announces that it is awake. `opening` means the app was just
/// opened — the person is back on the wrist, so any quiet window ends.
export function noteWatchSeen(options: { opening?: boolean; now?: number } = {}): { at: number; quietUntil: number | null } {
  const now = options.now ?? Date.now()
  const state = update((next) => {
    next.lastWatchSeenAt = now
    if (options.opening) delete next.quietUntil
  })
  return { at: now, quietUntil: activeQuietUntil(state, now) }
}

/// A permission or question was answered. If the Watch did not announce itself
/// in the last few seconds, the reply came from the desktop: stay quiet for a
/// while so the wrist isn't buzzed about work happening in front of the person.
/// With no Watch seen at all there is no wrist to quiet, so nothing changes.
export function noteReply(now: number = Date.now()): number | null {
  const seen = readState().lastWatchSeenAt
  if (typeof seen !== "number" || now - seen <= WATCH_SEEN_FRESH_MS) return null
  const until = now + QUIET_MS
  update((state) => {
    state.quietUntil = until
  })
  return until
}

function activeQuietUntil(state: State, now: number): number | null {
  const until = state.quietUntil
  return typeof until === "number" && until > now ? until : null
}

function isRecord(value: unknown): value is State {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
