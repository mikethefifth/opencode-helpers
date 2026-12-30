import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { watchPushConfigPath } from "./config.ts"

/// A Watch APNs token, as WatchConnectivity hands it over and APNs expects it.
export const TOKEN_PATTERN = /^[0-9a-fA-F]{64}$/

export const TOKEN_HINT = "a Watch push token is 64 hexadecimal characters"

export interface TokenWriteResult {
  /// Whether the config now holds a token (false after a clear).
  readonly present: boolean
}

/// True when the file currently carries a non-empty token, without exposing it.
export function hasToken(): boolean {
  const token: unknown = readConfigFile().token
  return typeof token === "string" && token.trim().length > 0
}

/// Stores the token the iPhone passes over, keeping every other key (key path,
/// key id, topic, environment) exactly as it was. The file stays 0600.
export function setToken(token: string): TokenWriteResult {
  const trimmed = token.trim()
  assertToken(trimmed)
  const config = readConfigFile()
  writeConfigFile({ ...config, token: trimmed.toLowerCase() })
  return { present: true }
}

/// Drops the token so a stale one can't keep failing APNs. Other settings stay.
export function clearToken(): TokenWriteResult {
  const config = readConfigFile()
  if (!("token" in config)) return { present: false }
  delete config.token
  writeConfigFile(config)
  return { present: false }
}

export function assertToken(token: string): void {
  if (!TOKEN_PATTERN.test(token)) throw new Error(TOKEN_HINT)
}

/// ActivityKit push tokens are not 32-byte APNs device tokens: the
/// push-to-start and per-activity tokens Apple issues are longer (68 bytes /
/// 136 hex characters today). Accept any hex token of at least 32 characters.
export const ACTIVITY_TOKEN_PATTERN = /^[0-9a-fA-F]{32,}$/
export const ACTIVITY_TOKEN_HINT = "a Live Activity token is hexadecimal; ActivityKit's are 136 characters"

export function assertActivityToken(token: string): void {
  if (!ACTIVITY_TOKEN_PATTERN.test(token)) throw new Error(ACTIVITY_TOKEN_HINT)
}

// MARK: Phone and Live Activity tokens

export function hasPhoneToken(): boolean {
  const token: unknown = readConfigFile().phoneToken
  return typeof token === "string" && token.trim().length > 0
}

/// Stores the iPhone's APNs token, keeping every other key intact.
export function setPhoneToken(token: string): TokenWriteResult {
  const trimmed = token.trim().toLowerCase()
  assertToken(trimmed)
  writeConfigFile({ ...readConfigFile(), phoneToken: trimmed })
  return { present: true }
}

export function clearPhoneToken(): TokenWriteResult {
  const config = readConfigFile()
  if (!("phoneToken" in config)) return { present: false }
  delete config.phoneToken
  writeConfigFile(config)
  return { present: false }
}

export interface LiveActivityRegistration {
  /** Push-to-start token for the Live Activity type. */
  readonly startToken?: string
  /** Per-activity update tokens keyed by activity id. */
  readonly tokens?: Readonly<Record<string, string>>
  /** Activity ids whose tokens should be dropped (ended activities). */
  readonly remove?: readonly string[]
  /** Drop every Live Activity token before applying the rest. */
  readonly clear?: boolean
}

/// Merges ActivityKit's push tokens into the config file. Tokens are not
/// secrets, but the file also holds the Watch token, so it stays 0600.
export function setLiveActivityTokens(input: LiveActivityRegistration): { startToken: boolean; activities: number } {
  const config = readConfigFile()
  if (input.clear) {
    delete config.liveActivityStartToken
    delete config.liveActivityTokens
  }
  if (typeof input.startToken === "string" && input.startToken.trim().length > 0) {
    const token = input.startToken.trim().toLowerCase()
    assertActivityToken(token)
    config.liveActivityStartToken = token
  }
  const current: Record<string, string> = isRecord(config.liveActivityTokens)
    ? { ...(config.liveActivityTokens as Record<string, string>) }
    : {}
  for (const id of input.remove ?? []) delete current[id]
  for (const [id, token] of Object.entries(input.tokens ?? {})) {
    const key = id.trim()
    if (!key) continue
    const trimmed = token.trim().toLowerCase()
    assertActivityToken(trimmed)
    current[key] = trimmed
  }
  if (Object.keys(current).length > 0) config.liveActivityTokens = current
  else delete config.liveActivityTokens
  if (!(input.clear === true && input.startToken === undefined && input.tokens === undefined && input.remove === undefined && Object.keys(config).length === 0)) {
    writeConfigFile(config)
  }
  return {
    startToken: typeof config.liveActivityStartToken === "string",
    activities: Object.keys(current).length,
  }
}

export function clearLiveActivityTokens(): { cleared: boolean } {
  const config = readConfigFile()
  const had = "liveActivityStartToken" in config || "liveActivityTokens" in config
  if (!had) return { cleared: false }
  delete config.liveActivityStartToken
  delete config.liveActivityTokens
  writeConfigFile(config)
  return { cleared: true }
}

function readConfigFile(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(watchPushConfigPath(), "utf8"))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/// Atomic-ish replace: write a fresh 0600 temp file, then rename over the old
/// one so a crash can't leave a half-written config behind.
function writeConfigFile(value: Record<string, unknown>): void {
  const path = watchPushConfigPath()
  const temporary = path + ".tmp-" + process.pid
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
  chmodSync(temporary, 0o600)
  renameSync(temporary, path)
  chmodSync(path, 0o600)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
