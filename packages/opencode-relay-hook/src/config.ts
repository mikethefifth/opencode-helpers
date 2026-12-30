import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

/** Any APNs device token: 64+ hex characters. */
const HEX_TOKEN = /^[0-9a-fA-F]{32,}$/

export interface PushConfig {
  /** Watch APNs token; "" when only the phone or a Live Activity is configured. */
  readonly token: string
  readonly keyPath: string
  readonly keyId: string
  readonly teamId: string
  /** Watch topic, e.g. com.example.ocwatch.watchkitapp. */
  readonly topic: string
  readonly environment: "development" | "production"
  readonly sound: string | false
  readonly formKinds: ReadonlySet<string>
  readonly cooldownMs: number
  readonly origin?: string
  readonly debug: boolean
  /** iPhone APNs token; alerts are sent here too when present. */
  readonly phoneToken?: string
  /** iPhone topic; defaults to `topic` with a trailing ".watchkitapp" removed. */
  readonly phoneTopic?: string
  /** Push-to-start token for the sessions Live Activity. */
  readonly liveActivityStartToken?: string
  /** Per-activity update tokens, keyed by ActivityKit activity id. */
  readonly liveActivityTokens?: Readonly<Record<string, string>>
  /** Shown as the attribute on a Live Activity started by push. */
  readonly serverName?: string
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
  phoneToken: "OPENCODE_APNS_PHONE_TOKEN",
  phoneTopic: "OPENCODE_APNS_PHONE_TOPIC",
  liveActivityStartToken: "OPENCODE_APNS_LIVE_ACTIVITY_START_TOKEN",
  serverName: "OPENCODE_APNS_SERVER_NAME",
} as const

export function resolveConfig(options: Record<string, unknown>): ConfigResult {
  const merged = { ...readConfigFile(), ...envOptions(), ...options }
  const token = text(merged.token)
  const keyPath = expandHome(text(merged.keyPath))
  const keyId = text(merged.keyId)
  const teamId = text(merged.teamId)
  const topic = text(merged.topic)
  const rawPhoneToken = text(merged.phoneToken)
  const rawStartToken = text(merged.liveActivityStartToken)
  const phoneToken = hexToken(rawPhoneToken)
  const phoneTopic = text(merged.phoneTopic)
  const startToken = hexToken(rawStartToken)
  const activityTokens = tokenMap(merged.liveActivityTokens)
  const serverName = text(merged.serverName)

  const missing: string[] = []
  if (!token && !phoneToken && !startToken && Object.keys(activityTokens).length === 0) {
    if (rawPhoneToken && !phoneToken) missing.push("phoneToken (not a hex APNs token)")
    else if (rawStartToken && !startToken) missing.push("liveActivityStartToken (not a hex APNs token)")
    else missing.push("token")
  }
  if (!keyPath) missing.push("keyPath")
  if (!keyId) missing.push("keyId")
  if (!teamId) missing.push("teamId")
  if (!topic) missing.push("topic")
  if (missing.length > 0 || !keyPath || !keyId || !teamId || !topic) {
    return { missing }
  }
  if (!existsSync(keyPath)) {
    return { missing: ["keyPath (" + keyPath + " not found)"] }
  }
  if (token && !HEX_TOKEN.test(token)) {
    return { missing: ["token (not a hex APNs token)"] }
  }
  if (text(merged.phoneToken) && !phoneToken) {
    return { missing: ["phoneToken (not a hex APNs token)"] }
  }
  if (text(merged.liveActivityStartToken) && !startToken) {
    return { missing: ["liveActivityStartToken (not a hex APNs token)"] }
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
      token: token ?? "",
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
      ...(phoneToken ? { phoneToken } : {}),
      ...(phoneTopic ? { phoneTopic } : {}),
      ...(startToken ? { liveActivityStartToken: startToken } : {}),
      ...(Object.keys(activityTokens).length > 0 ? { liveActivityTokens: activityTokens } : {}),
      ...(serverName ? { serverName } : {}),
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

function hexToken(value: string | undefined): string | undefined {
  if (!value || !HEX_TOKEN.test(value)) return undefined
  return value.toLowerCase()
}

function tokenMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isRecord(value)) return out
  for (const [id, token] of Object.entries(value)) {
    const hex = typeof token === "string" && HEX_TOKEN.test(token.trim()) ? token.trim().toLowerCase() : undefined
    if (id.trim() && hex) out[id.trim()] = hex
  }
  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
