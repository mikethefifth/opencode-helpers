import { Plugin } from "@opencode/plugin"
import { APNsClient, loadPrivateKey } from "./apns.ts"
import { WatchPush } from "./rpc.ts"
import { isEnabled, noteReply, noteWatchSeen, quietUntil, setEnabled } from "./state.ts"
import { resolveConfig, type PushConfig } from "./config.ts"
import { Notifier, isReplyEvent, type WatchEvent, type WatchReplyEvent } from "./notify.ts"
import { LiveActivityTracker, type ActivityEvent } from "./live-activity.ts"
import { sendPhoneTestPush, sendTestPush } from "./test-push.ts"
import {
  ACTIVITY_TOKEN_HINT,
  ACTIVITY_TOKEN_PATTERN,
  TOKEN_HINT,
  TOKEN_PATTERN,
  clearLiveActivityTokens,
  clearPhoneToken,
  clearToken,
  hasPhoneToken,
  hasToken,
  setLiveActivityTokens,
  setPhoneToken,
  setToken,
} from "./token.ts"
import { readConfigFile } from "./config.ts"

const ACTIVITY_EVENTS = new Set(["session.status", "session.idle", "permission.asked", "permission.replied", "form.created", "form.replied"])
const NOTIFICATION_EVENTS = new Set(["permission.asked", "form.created"])

const STALE_TOKEN_HINT = "open the iPhone app's Watch Push card and tap “Update Mac token”, then send the test again."

export default Plugin.define({
  id: "opencode-relay-hook",
  async setup(ctx) {
    // Everything is resolved from disk per call: the iPhone rewrites the token
    // in ~/.config/opencode/watch-push.json, and that edit has to apply without
    // restarting OpenCode.
    const configured = (): PushConfig | undefined => resolveConfig(ctx.options).config

    const transport = (): { config: PushConfig; client: APNsClient } | undefined => {
      const config = configured()
      if (!config) return undefined
      const key = loadPrivateKey(config.keyPath)
      return { config, client: new APNsClient(key, config.keyId, config.teamId, config.origin) }
    }

    const registration = await ctx.rpc.register(WatchPush, {
      setEnabled: async (input) => {
        const enabled = setEnabled((input as { enabled?: boolean }).enabled === true)
        console.info("[watch-push] " + (enabled ? "enabled" : "disabled") + " from the iPhone")
        return { enabled }
      },
      getStatus: async () => {
        const file = readConfigFile()
        const activities = file.liveActivityTokens
        return {
          enabled: isEnabled(),
          hasToken: hasToken(),
          quietUntil: quietUntil(),
          hasPhoneToken: hasPhoneToken(),
          hasLiveActivityStartToken: typeof file.liveActivityStartToken === "string" && file.liveActivityStartToken.length > 0,
          activities: activities && typeof activities === "object" && !Array.isArray(activities) ? Object.keys(activities).length : 0,
        }
      },
      seen: async (input) => {
        const opening = (input as { opening?: unknown }).opening === true
        const result = noteWatchSeen({ opening })
        if (opening) console.info("[watch-push] Watch opened; quiet window cleared")
        return result
      },
      setToken: async (input, rpc) => {
        const token = (input as { token?: unknown }).token
        if (typeof token !== "string" || !TOKEN_PATTERN.test(token.trim())) {
          return rpc.error("invalid", "That doesn't look like a Watch push token", { reason: TOKEN_HINT })
        }
        try {
          setToken(token)
        } catch (error) {
          return rpc.error("failed", "Couldn't save the Watch token", { reason: messageOf(error) })
        }
        console.info("[watch-push] token updated from the iPhone")
        return { saved: true }
      },
      clearToken: async (_input, rpc) => {
        try {
          clearToken()
        } catch (error) {
          return rpc.error("failed", "Couldn't clear the Watch token", { reason: messageOf(error) })
        }
        console.info("[watch-push] token cleared from the iPhone")
        return { cleared: true }
      },
      setPhoneToken: async (input, rpc) => {
        const token = (input as { token?: unknown }).token
        if (typeof token !== "string" || !TOKEN_PATTERN.test(token.trim())) {
          return rpc.error("invalid", "That doesn't look like an iPhone push token", { reason: TOKEN_HINT })
        }
        try {
          setPhoneToken(token)
        } catch (error) {
          return rpc.error("failed", "Couldn't save the iPhone token", { reason: messageOf(error) })
        }
        console.info("[watch-push] phone token updated from the iPhone")
        return { saved: true }
      },
      clearPhoneToken: async (_input, rpc) => {
        try {
          const result = clearPhoneToken()
          return { cleared: result.present === false }
        } catch (error) {
          return rpc.error("failed", "Couldn't clear the iPhone token", { reason: messageOf(error) })
        }
      },
      setLiveActivity: async (input, rpc) => {
        const raw = input as { startToken?: unknown; tokens?: unknown; remove?: unknown; clear?: unknown }
        const tokens: Record<string, string> = {}
        if (raw.tokens !== undefined) {
          if (typeof raw.tokens !== "object" || raw.tokens === null || Array.isArray(raw.tokens)) {
            return rpc.error("invalid", "tokens must be an object of activity id to token", { reason: "expected { [activityId]: token }" })
          }
          for (const [id, value] of Object.entries(raw.tokens as Record<string, unknown>)) {
            if (typeof value !== "string" || !ACTIVITY_TOKEN_PATTERN.test(value.trim())) {
              return rpc.error("invalid", "That doesn't look like a Live Activity token", { reason: ACTIVITY_TOKEN_HINT })
            }
            tokens[id] = value
          }
        }
        if (raw.startToken !== undefined && (typeof raw.startToken !== "string" || !ACTIVITY_TOKEN_PATTERN.test(raw.startToken.trim()))) {
          return rpc.error("invalid", "That doesn't look like a Live Activity start token", { reason: ACTIVITY_TOKEN_HINT })
        }
        const remove = Array.isArray(raw.remove) ? raw.remove.filter((id): id is string => typeof id === "string") : []
        try {
          const result = setLiveActivityTokens({
            startToken: typeof raw.startToken === "string" ? raw.startToken : undefined,
            tokens,
            remove,
            clear: raw.clear === true,
          })
          console.info("[watch-push] live activity tokens updated (" + result.activities + " activities)")
          return { saved: true, startToken: result.startToken, activities: result.activities }
        } catch (error) {
          return rpc.error("failed", "Couldn't save the Live Activity tokens", { reason: messageOf(error) })
        }
      },
      clearLiveActivity: async (_input, rpc) => {
        try {
          return clearLiveActivityTokens()
        } catch (error) {
          return rpc.error("failed", "Couldn't clear the Live Activity tokens", { reason: messageOf(error) })
        }
      },
      testPhone: async (_input, rpc) => {
        const { config, missing } = resolveConfig(ctx.options)
        if (!config || !config.phoneToken) {
          const reason = missing.length > 0
            ? "missing " + missing.join(", ") + " in ~/.config/opencode/watch-push.json"
            : "no iPhone token on this Mac; enable notifications in the OpenWatch app first"
          return rpc.error("unavailable", "Phone push isn't configured on this Mac", { reason })
        }
        let client: APNsClient
        try {
          const key = loadPrivateKey(config.keyPath)
          client = new APNsClient(key, config.keyId, config.teamId, config.origin)
        } catch (error) {
          return rpc.error("unavailable", "Couldn't read the APNs key", { reason: messageOf(error) })
        }
        try {
          const result = await sendPhoneTestPush(client, config)
          if (result.ok) return { sent: true }
          return rpc.error("failed", "APNs rejected the phone test notification", { reason: result.reason ?? "status " + result.status })
        } catch (error) {
          return rpc.error("failed", "Couldn't send the phone test notification", { reason: messageOf(error) })
        }
      },
      test: async (_input, rpc) => {
        const { config, missing } = resolveConfig(ctx.options)
        if (!config) {
          const reason = missing.length === 1 && missing[0] === "token"
            ? "no Watch token on this Mac; open the iPhone app's Watch Push card and tap “Update Mac token”"
            : "missing " + missing.join(", ") + " in ~/.config/opencode/watch-push.json"
          return rpc.error("unavailable", "Watch push isn't configured on this Mac", { reason })
        }
        let client: APNsClient
        try {
          const key = loadPrivateKey(config.keyPath)
          client = new APNsClient(key, config.keyId, config.teamId, config.origin)
        } catch (error) {
          return rpc.error("unavailable", "Couldn't read the APNs key", { reason: messageOf(error) })
        }
        try {
          const result = await sendTestPush(client, config)
          if (result.ok) return { sent: true }
          const reason = result.reason ?? "status " + result.status
          if (result.status === 410 || reason.includes("Unregistered")) {
            return rpc.error("failed", "This Mac is holding an old Watch token", { reason: STALE_TOKEN_HINT })
          }
          return rpc.error("failed", "APNs rejected the test notification", { reason })
        } catch (error) {
          return rpc.error("failed", "Couldn't send the test notification", { reason: messageOf(error) })
        }
      },
    })
    void registration

    const initial = resolveConfig(ctx.options)
    if (!initial.config) {
      // Still start the event loop: the iPhone can hand over a token later and
      // pushes begin working without a restart.
      console.info("[watch-push] waiting for credentials: missing " + initial.missing.join(", "))
    } else {
      try {
        loadPrivateKey(initial.config.keyPath)
      } catch (error) {
        console.warn("[watch-push] couldn't read the APNs key: " + messageOf(error))
      }
      console.info("[watch-push] ready for " + initial.config.topic + " (" + initial.config.environment + ")")
    }

    // A subagent raises its permission under the child session; the Watch only
    // lists roots, so send the notification with the family's root id.
    const resolveRoot = async (sessionID: string): Promise<string> => {
      let current = sessionID
      for (let depth = 0; depth < 6; depth++) {
        if (!current || current === "global") return current
        try {
          const session = await ctx.session.get({ sessionID: current as never })
          if (!session.parentID) return current
          current = session.parentID
        } catch {
          return current
        }
      }
      return current
    }

    const safeTransport = () => {
      try {
        return transport()
      } catch (error) {
        console.warn("[watch-push] couldn't read the APNs key: " + messageOf(error))
        return undefined
      }
    }

    const notifier = new Notifier(safeTransport, resolveRoot)

    // The Live Activity content-state mirrors what the phone shows: working
    // sessions and the ones waiting on a permission or question.
    const liveActivity = new LiveActivityTracker({
      transport: safeTransport,
      titleFor: async (sessionID) => {
        try {
          const session = await ctx.session.get({ sessionID: sessionID as never })
          const title = (session as { title?: unknown }).title
          return typeof title === "string" ? title : undefined
        } catch {
          return undefined
        }
      },
    })

    const controller = new AbortController()
    const loop = (async () => {
      for await (const event of ctx.event.subscribe({
        types: [
          "permission.asked",
          "form.created",
          "permission.replied",
          "form.replied",
          "session.status",
          "session.idle",
        ],
        signal: controller.signal,
      })) {
        try {
          const type = (event as { type?: string }).type
          if (type && ACTIVITY_EVENTS.has(type)) {
            await liveActivity.handle(event as unknown as ActivityEvent)
          }
          if (isReplyEvent(event as unknown as WatchEvent | WatchReplyEvent)) {
            // Answered somewhere. The Watch said `seen` moments before its own
            // reply; a stale handshake means the desktop answered instead.
            const until = noteReply()
            if (until) console.info("[watch-push] reply on the desktop; quiet until " + new Date(until).toISOString())
          } else if (type && NOTIFICATION_EVENTS.has(type)) {
            await notifier.handle(event as unknown as WatchEvent)
          }
        } catch (error) {
          console.warn("[watch-push] " + messageOf(error))
        }
      }
    })().catch((error) => {
      if (!controller.signal.aborted) console.warn("[watch-push] event stream ended: " + messageOf(error))
    })

    return async () => {
      controller.abort()
      await loop.catch(() => {})
    }
  },
})

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
