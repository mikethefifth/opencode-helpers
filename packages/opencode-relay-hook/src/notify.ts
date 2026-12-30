import type { PushConfig } from "./config.ts"
import type { APNsClient, PushPayload, PushResult } from "./apns.ts"
import { claim } from "./dedupe.ts"
import { isEnabled, isQuiet } from "./state.ts"

export interface PermissionAsked {
  readonly type: "permission.asked"
  readonly data: {
    readonly id?: string
    readonly sessionID: string
    readonly action: string
    readonly resources?: readonly string[]
    readonly message?: string
  }
}

export interface FormCreated {
  readonly type: "form.created"
  readonly data: {
    readonly form?: {
      readonly id?: string
      readonly sessionID: string
      readonly title?: string
      readonly metadata?: Record<string, unknown>
      readonly fields?: readonly {
        readonly key?: string
        readonly title?: string
        readonly description?: string
        readonly label?: string
      }[]
    }
  }
}

export interface PermissionReplied {
  readonly type: "permission.replied"
  readonly data: {
    readonly sessionID: string
    readonly requestID?: string
    readonly reply?: string
  }
}

export interface FormReplied {
  readonly type: "form.replied"
  readonly data: {
    readonly id?: string
    readonly sessionID: string
    readonly answer?: Record<string, unknown>
  }
}

export type WatchEvent = PermissionAsked | FormCreated
export type WatchReplyEvent = PermissionReplied | FormReplied

/// The server does not tag who answered, so a reply is a quiet-window signal
/// rather than a notification: only the Watch's own `seen` handshake can tell.
export function isReplyEvent(event: WatchEvent | WatchReplyEvent): event is WatchReplyEvent {
  return event.type === "permission.replied" || event.type === "form.replied"
}

export interface Notification {
  readonly key: string
  readonly sessionID: string
  readonly payload: PushPayload
}

export function notificationFor(event: WatchEvent, config: PushConfig): Notification | null {
  if (event.type === "permission.asked") {
    const data = event.data
    const action = text(data.action) ?? "permission"
    const resources = (data.resources ?? []).map(text).filter((value): value is string => !!value)
    const detail = text(data.message) ?? (resources.length > 0 ? action + ": " + resources.join(", ") : action + " needs your approval")
    return {
      key: "permission:" + (text(data.id) ?? data.sessionID + ":" + action),
      sessionID: data.sessionID,
      payload: payload("Permission needed", clip(detail, 180), data.sessionID, "permission", config.sound),
    }
  }

  const form = event.data.form
  if (!form) return null
  const kind = text(form.metadata?.kind)
  if (kind && !config.formKinds.has(kind)) return null
  const field = form.fields?.find((candidate) => text(candidate.description) || text(candidate.title) || text(candidate.label))
  const question = text(form.title) && text(form.title) !== "Questions"
    ? text(form.title)
    : text(field?.description) ?? text(field?.title) ?? text(field?.label) ?? "OpenCode has a question for you"
  return {
    key: "form:" + (text(form.id) ?? form.sessionID + ":" + (question ?? "")),
    sessionID: form.sessionID,
    payload: payload("Question", clip(question ?? "OpenCode has a question for you", 180), form.sessionID, "question", config.sound),
  }
}

export interface PushTransport {
  readonly config: PushConfig
  readonly client: APNsClient
}

export class Notifier {
  private readonly initial?: PushTransport
  private readonly resolveTransport?: () => PushTransport | undefined
  private readonly sent = new Map<string, number>()
  private readonly sessions = new Map<string, number>()
  private readonly resolveRoot?: (sessionID: string) => Promise<string>

  /// The transport can be a fixed pair or a resolver that re-reads the config
  /// for every event, so a token the iPhone just wrote is used immediately.
  constructor(
    transport: PushTransport | (() => PushTransport | undefined),
    resolveRoot?: (sessionID: string) => Promise<string>,
  ) {
    if (typeof transport === "function") {
      this.resolveTransport = transport
    } else {
      this.initial = transport
    }
    this.resolveRoot = resolveRoot
  }

  async handle(event: WatchEvent): Promise<void> {
    if (!isEnabled()) return
    const transport = this.resolveTransport ? this.resolveTransport() : this.initial
    if (!transport) return
    const { config, client } = transport
    // A reply landed on the desktop, so the person is already looking at the
    // work: stay quiet on the wrist instead of buzzing it for what comes next.
    // The phone is not part of the wrist quiet window, so it still gets the
    // alert when it has a token.
    const quiet = isQuiet()
    if (quiet && !config.phoneToken) {
      if (config.debug) console.info("[watch-push] quiet; skipped " + event.type)
      return
    }
    const notification = notificationFor(event, config)
    if (!notification) return
    if (!claim(notification.key)) return
    const now = Date.now()
    const previous = this.sent.get(notification.key)
    if (previous && now - previous < 10 * 60_000) return
    const lastSession = this.sessions.get(notification.sessionID)
    if (lastSession && now - lastSession < config.cooldownMs) return
    this.sent.set(notification.key, now)
    this.sessions.set(notification.sessionID, now)
    prune(this.sent, now)
    prune(this.sessions, now)

    const root = this.resolveRoot ? await this.resolveRoot(notification.sessionID) : notification.sessionID
    if (!root || root === "global") return
    const body: PushPayload = { ...notification.payload, sessionID: root }

    if (config.phoneToken) {
      const result = await client.send(
        config.phoneToken,
        phoneTopicFor(config),
        config.environment,
        body,
        notification.key,
      )
      this.log("phone", notification.key, result, config)
    }
    if (quiet) return
    if (config.token) {
      const result = await client.send(
        config.token,
        config.topic,
        config.environment,
        body,
        notification.key,
      )
      this.log("watch", notification.key, result, config)
    }
  }

  private log(target: "watch" | "phone", key: string, result: PushResult, config: PushConfig): void {
    if (result.ok) {
      if (config.debug) console.info("[watch-push] sent " + target + " " + key)
      return
    }
    console.warn("[watch-push] APNs " + target + " " + result.status + " " + (result.reason ?? "failed"))
    if (result.reason?.includes("BadDeviceToken")) {
      console.warn("[watch-push] " + target + " token/environment mismatch; re-register the device token")
    }
    if (result.status === 410) {
      console.warn("[watch-push] " + target + " token is no longer valid; re-register the device token")
    }
  }
}

/// The iPhone topic. A Watch topic ends in ".watchkitapp"; the companion app
/// is the same bundle id without that suffix. `phoneTopic` overrides it.
export function phoneTopicFor(config: Pick<PushConfig, "topic" | "phoneTopic">): string {
  if (config.phoneTopic) return config.phoneTopic
  const suffix = ".watchkitapp"
  return config.topic.endsWith(suffix) ? config.topic.slice(0, -suffix.length) : config.topic
}

/// ActivityKit pushes use the app's bundle id plus ".push-type.liveactivity".
export function liveActivityTopicFor(config: Pick<PushConfig, "topic" | "phoneTopic">): string {
  return phoneTopicFor(config) + ".push-type.liveactivity"
}

export function payload(title: string, body: string, sessionID: string, kind: string, sound: string | false): PushPayload {
  const aps: Record<string, unknown> = {
    alert: { title, body },
  }
  if (sound) aps.sound = sound
  return { aps, sessionID, kind }
}

export function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim()
  if (flat.length <= max) return flat
  return flat.slice(0, Math.max(1, max - 1)).replace(/[\s.,;:!?-]+$/, "") + "…"
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.replace(/\s+/g, " ").trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function prune(map: Map<string, number>, now: number): void {
  for (const [key, at] of map) {
    if (now - at > 10 * 60_000) map.delete(key)
  }
}
