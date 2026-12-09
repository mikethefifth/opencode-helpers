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
