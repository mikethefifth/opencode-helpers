import { hostname } from "node:os"
import type { APNsClient, PushPayload } from "./apns.ts"
import type { PushConfig } from "./config.ts"
import { liveActivityTopicFor } from "./notify.ts"
import { setLiveActivityTokens } from "./token.ts"

/// Mirrors `SessionActivityAttributes.ContentState` in the iOS app
/// (PhoneShared/SessionActivity.swift). Swift's default JSONEncoder writes Date
/// as seconds since the Apple reference date (2001-01-01 UTC), so `updatedAt`
/// uses the same epoch.
export interface LiveActivityState {
  readonly needsYou: ReadonlyArray<{ readonly id: string; readonly title: string; readonly request: string }>
  readonly working: ReadonlyArray<{ readonly id: string; readonly title: string; readonly preview?: string }>
  readonly updatedAt: number
  readonly connected: boolean
}

export const APPLE_REFERENCE_EPOCH_SECONDS = 978_307_200

export function swiftNow(nowMs: number = Date.now()): number {
  return nowMs / 1000 - APPLE_REFERENCE_EPOCH_SECONDS
}

/** The session events that shape the Live Activity. */
export type ActivityEvent =
  | {
    readonly type: "session.status"
    readonly data: { readonly sessionID: string; readonly status?: { readonly type?: string } }
  }
  | {
    readonly type: "session.idle"
    readonly data: { readonly sessionID: string }
  }
  | {
    readonly type: "permission.asked"
    readonly data: {
      readonly sessionID: string
      readonly action?: string
      readonly resources?: readonly string[]
      readonly message?: string
    }
  }
  | {
    readonly type: "permission.replied"
    readonly data: { readonly sessionID: string }
  }
  | {
    readonly type: "form.created"
    readonly data: {
      readonly form?: {
        readonly sessionID: string
        readonly title?: string
        readonly fields?: readonly {
          readonly title?: string
          readonly description?: string
          readonly label?: string
        }[]
      }
    }
  }
  | {
    readonly type: "form.replied"
    readonly data: { readonly sessionID: string }
  }

export interface ActivityTransport {
  readonly config: PushConfig
  readonly client: APNsClient
}

export const LIVE_ACTIVITY_OPTIONS = {
  pushType: "liveactivity",
  priority: 10,
  expiration: 0,
} as const

/// How long a finished activity stays up showing "All clear" before the
/// `end` push dismisses it. Matches LiveActivityController.clearLinger in the
/// OpenWatch iPhone app.
export const DEFAULT_CLEAR_LINGER_MS = 15 * 60_000

/// Tracks which root sessions are working or need the person and pushes the
/// matching content-state to ActivityKit: `update` to every registered
/// activity token, `start` with the push-to-start token when no activity is
/// registered yet. When everything finishes it pushes a final "All clear"
/// update and schedules an `end` push after `clearLingerMs`, so the activity
/// does not vanish before the person has seen the result. Pass
/// `clearLingerMs: 0` to end immediately.
export class LiveActivityTracker {
  private readonly working = new Map<string, string>()
  private readonly needsYou = new Map<string, { title: string; request: string }>()
  private readonly titles = new Map<string, string>()
  private readonly resolveTransport
  private readonly titleFor?
  private readonly now
  private pushStarted = false
  private readonly clearLingerMs
  private clearEndTimer?: ReturnType<typeof setTimeout>

  constructor(options: {
    transport: ActivityTransport | (() => ActivityTransport | undefined)
    titleFor?: (sessionID: string) => Promise<string | undefined>
    now?: () => number
    clearLingerMs?: number
  }) {
    this.resolveTransport = options.transport
    this.titleFor = options.titleFor
    this.now = options.now ?? (() => Date.now())
    this.clearLingerMs = options.clearLingerMs ?? DEFAULT_CLEAR_LINGER_MS
  }

  /** Cancels a scheduled all-clear end push (plugin shutdown or tests). */
  dispose(): void {
    if (this.clearEndTimer) {
      clearTimeout(this.clearEndTimer)
      this.clearEndTimer = undefined
    }
  }

  get isClear(): boolean {
    return this.working.size === 0 && this.needsYou.size === 0
  }

  contentState(): LiveActivityState {
    return {
      needsYou: [...this.needsYou.entries()].map(([id, value]) => ({ id, title: value.title, request: value.request })),
      working: [...this.working.entries()].map(([id, title]) => ({ id, title })),
      updatedAt: swiftNow(this.now()),
      connected: true,
    }
  }

  /** Applies the event; pushes only when the state actually changed. */
  async handle(event: ActivityEvent): Promise<void> {
    const changed = await this.apply(event)
    if (!changed) return
    await this.push()
  }

  private async apply(event: ActivityEvent): Promise<boolean> {
    switch (event.type) {
      case "session.status": {
        const id = event.data.sessionID
        if (!id) return false
        const type = event.data.status?.type
        if (type === "busy" || type === "retry") return await this.startWorking(id)
        if (type === "idle") return this.stopWorking(id)
        return false
      }
      case "session.idle":
        return this.stopWorking(event.data.sessionID)
      case "permission.asked": {
        const id = event.data.sessionID
        if (!id) return false
        const title = await this.title(id)
        const action = event.data.action?.trim() || "permission"
        const resources = (event.data.resources ?? []).map((value) => value.trim()).filter(Boolean)
        const request = event.data.message?.trim()
          || (resources.length > 0 ? action + ": " + resources.join(", ") : action + " needs approval")
        return this.setNeed(id, title, request)
      }
      case "form.created": {
        const form = event.data.form
        const id = form?.sessionID
        if (!form || !id) return false
        const title = await this.title(id)
        const field = form.fields?.find((candidate) => candidate.description || candidate.title || candidate.label)
        const heading = form.title?.trim()
        const request = heading && heading !== "Questions"
          ? heading
          : field?.description?.trim() || field?.title?.trim() || field?.label?.trim() || "OpenCode has a question"
        return this.setNeed(id, title, request)
      }
      case "permission.replied":
      case "form.replied": {
        const id = event.data.sessionID
        if (!id) return false
        return this.needsYou.delete(id)
      }
    }
  }

  /// Records a pending permission or question. Returns false when the same
  /// request is already showing, so a repeated event does not push again.
  private setNeed(id: string, title: string, request: string): boolean {
    const previous = this.needsYou.get(id)
    this.working.delete(id)
    if (previous && previous.title === title && previous.request === request) return false
    this.needsYou.set(id, { title, request })
    return true
  }

  private async startWorking(id: string): Promise<boolean> {
    if (!id || this.working.has(id) || this.needsYou.has(id)) return false
    this.working.set(id, await this.title(id))
    return true
  }

  private stopWorking(id: string): boolean {
    if (!id) return false
    return this.working.delete(id)
  }

  private async title(sessionID: string): Promise<string> {
    const cached = this.titles.get(sessionID)
    if (cached) return cached
    let title: string | undefined
    try {
      title = await this.titleFor?.(sessionID)
    } catch {
      title = undefined
    }
    const resolved = title?.trim() || sessionID
    this.titles.set(sessionID, resolved)
    return resolved
  }

  private async push(): Promise<void> {
    const transport = typeof this.resolveTransport === "function" ? this.resolveTransport() : this.resolveTransport
    if (!transport) return
    const { config, client } = transport
    const topic = liveActivityTopicFor(config)
    const now = this.now()
    const tokens = Object.entries(config.liveActivityTokens ?? {})

    if (tokens.length > 0) {
      if (this.isClear) {
        this.pushStarted = false
        if (this.clearLingerMs <= 0) {
          for (const [id, token] of tokens) {
            const result = await client.send(token, topic, config.environment, endPayload(now), undefined, LIVE_ACTIVITY_OPTIONS)
            if (!result.ok) warn("end", result.status, result.reason, config)
            this.forgetActivity(id)
          }
          return
        }
        // Show "All clear" first, then let the activity sit for the grace
        // period before ending it.
        const clearPayload = updatePayload(this.contentState(), now)
        for (const [, token] of tokens) {
          const result = await client.send(token, topic, config.environment, clearPayload, undefined, LIVE_ACTIVITY_OPTIONS)
          if (!result.ok) warn("update", result.status, result.reason, config)
        }
        this.scheduleClearEnd(tokens, topic, config, client)
        return
      }
      this.cancelClearEnd()
      const payload = updatePayload(this.contentState(), now)
      for (const [id, token] of tokens) {
        const result = await client.send(token, topic, config.environment, payload, undefined, LIVE_ACTIVITY_OPTIONS)
        if (result.ok) continue
        warn("update", result.status, result.reason, config)
        // The activity is gone (dismissed or ended): forget its token so the
        // next run can push-to-start instead of updating a dead token.
        if (result.status === 410 || result.reason?.includes("BadDeviceToken") || result.reason?.includes("Unregistered")) {
          this.forgetActivity(id)
        }
      }
      return
    }

    if (!config.liveActivityStartToken || this.pushStarted || this.isClear) return
    const payload = startPayload(this.contentState(), now, config.serverName ?? hostname())
    const result = await client.send(config.liveActivityStartToken, topic, config.environment, payload, undefined, LIVE_ACTIVITY_OPTIONS)
    if (result.ok) this.pushStarted = true
    else warn("start", result.status, result.reason, config)
  }

  private forgetActivity(id: string): void {
    try {
      setLiveActivityTokens({ remove: [id] })
    } catch {
      // The config file may be read-only in tests; the token still expires.
    }
  }

  private cancelClearEnd(): void {
    if (this.clearEndTimer) {
      clearTimeout(this.clearEndTimer)
      this.clearEndTimer = undefined
    }
  }

  /// Sends `end` to every token left from the finished run once the grace
  /// period is over, unless a new run cancelled the timer.
  private scheduleClearEnd(
    tokens: ReadonlyArray<readonly [string, string]>,
    topic: string,
    config: PushConfig,
    client: APNsClient,
  ): void {
    if (this.clearEndTimer) return
    this.clearEndTimer = setTimeout(() => {
      this.clearEndTimer = undefined
      void (async () => {
        const now = this.now()
        for (const [id, token] of tokens) {
          const result = await client.send(token, topic, config.environment, endPayload(now), undefined, LIVE_ACTIVITY_OPTIONS)
          if (!result.ok && config.debug) warn("end", result.status, result.reason, config)
          this.forgetActivity(id)
        }
      })()
    }, this.clearLingerMs)
    this.clearEndTimer.unref?.()
  }
}

export function updatePayload(state: LiveActivityState, nowMs: number = Date.now()): PushPayload {
  const timestamp = Math.floor(nowMs / 1000)
  return {
    aps: {
      timestamp,
      event: "update",
      "content-state": state,
      "stale-date": timestamp + 180,
    },
  }
}

export function startPayload(state: LiveActivityState, nowMs: number = Date.now(), serverName: string = "OpenWatch"): PushPayload {
  const timestamp = Math.floor(nowMs / 1000)
  return {
    aps: {
      timestamp,
      event: "start",
      "attributes-type": "SessionActivityAttributes",
      attributes: { serverName },
      "content-state": state,
      "stale-date": timestamp + 180,
      alert: { title: "OpenWatch", body: summary(state) },
    },
  }
}

export function endPayload(nowMs: number = Date.now()): PushPayload {
  const timestamp = Math.floor(nowMs / 1000)
  return {
    aps: {
      timestamp,
      event: "end",
      "dismissal-date": timestamp,
    },
  }
}

export function summary(state: LiveActivityState): string {
  if (state.needsYou.length === 1) return "1 session needs you"
  if (state.needsYou.length > 1) return state.needsYou.length + " sessions need you"
  if (state.working.length === 1) return "Working on " + state.working[0]!.title
  if (state.working.length > 1) return state.working.length + " sessions working"
  return "All clear"
}

function warn(event: string, status: number, reason: string | undefined, config: PushConfig): void {
  console.warn("[watch-push] APNs liveactivity " + event + " " + status + " " + (reason ?? "failed"))
}
