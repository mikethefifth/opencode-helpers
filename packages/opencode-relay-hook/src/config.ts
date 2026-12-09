import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

export interface PushConfig {
  readonly token: string
  readonly keyPath: string
  readonly keyId: string
  readonly teamId: string
  readonly topic: string
  readonly environment: "development" | "production"
  readonly sound: string | false
  readonly formKinds: ReadonlySet<string>
  readonly cooldownMs: number
  readonly origin?: string
  readonly debug: boolean
}

export interface ConfigResult {
  readonly config?: PushConfig
  readonly missing: readonly string[]
}

const ENV_NAMES = {
  token: "OPENCODE_APNS_TOKEN",
  keyPath: "OPENCODE_APNS_KEY_PATH",
  keyId: "OPENCODE_APNS_KEY_ID",
  teamId: "OPENCODE_APNS_TEAM_ID",
  topic: "OPENCODE_APNS_TOPIC",
  environment: "OPENCODE_APNS_ENVIRONMENT",
  origin: "OPENCODE_APNS_ORIGIN",
} as const

export function resolveConfig(options: Record<string, unknown>): ConfigResult {
  const merged = { ...readConfigFile(), ...envOptions(), ...options }
  const token = text(merged.token)
  const keyPath = expandHome(text(merged.keyPath))
  const keyId = text(merged.keyId)
  const teamId = text(merged.teamId)
  const topic = text(merged.topic)
  const missing: string[] = []
  if (!token) missing.push("token")
  if (!keyPath) missing.push("keyPath")
  if (!keyId) missing.push("keyId")
  if (!teamId) missing.push("teamId")
  if (!topic) missing.push("topic")

  if (!token || !keyPath || !keyId || !teamId || !topic) {
    return { missing }
  }
  if (!existsSync(keyPath)) {
    return { missing: ["keyPath (" + keyPath + " not found)"] }
  }
  if (!/^[0-9a-fA-F]{32,}$/.test(token)) {
    return { missing: ["token (not a hex APNs token)"] }
  }

  const environment = text(merged.environment)?.toLowerCase() === "production" ? "production" : "development"
  const soundValue = merged.sound === false ? false : text(merged.sound) ?? "default"
  const kinds = Array.isArray(merged.formKinds)
    ? merged.formKinds.map((kind) => text(kind)).filter((kind): kind is string => !!kind)
    : ["question"]
  const cooldown = typeof merged.cooldownMs === "number" && Number.isFinite(merged.cooldownMs)
    ? Math.max(0, merged.cooldownMs)
    : 3_000

  return {
    config: {
      token,
      keyPath,
      keyId,
      teamId,
      topic,
      environment,
      sound: soundValue,
      formKinds: new Set(kinds),
      cooldownMs: cooldown,
      origin: text(merged.origin),
      debug: merged.debug === true,
    },
    missing: [],
  }
}

/// The one file the Watch token and APNs credentials live in. Read on every
/// call so a token the iPhone writes takes effect without restarting OpenCode.
export function watchPushConfigPath(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config")
  return join(base, "opencode", "watch-push.json")
}

export function readConfigFile(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(watchPushConfigPath(), "utf8"))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function envOptions(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, name] of Object.entries(ENV_NAMES)) {
    const value = process.env[name]
    if (value) out[key] = value
  }
  return out
}

function expandHome(path: string | undefined): string | undefined {
  if (!path) return undefined
  if (path === "~") return homedir()
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2))
  return resolve(path)
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
