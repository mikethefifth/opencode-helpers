import { Plugin } from "@opencode/plugin"
import { APNsClient, loadPrivateKey } from "./apns.ts"
import { WatchPush } from "./rpc.ts"
import { isEnabled, noteReply, noteWatchSeen, quietUntil, setEnabled } from "./state.ts"
import { resolveConfig, type PushConfig } from "./config.ts"
import { Notifier, isReplyEvent, type WatchEvent, type WatchReplyEvent } from "./notify.ts"
import { sendTestPush } from "./test-push.ts"
import { TOKEN_HINT, TOKEN_PATTERN, clearToken, hasToken, setToken } from "./token.ts"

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
      getStatus: async () => ({ enabled: isEnabled(), hasToken: hasToken(), quietUntil: quietUntil() }),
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

    const notifier = new Notifier(() => {
      try {
        return transport()
      } catch (error) {
        console.warn("[watch-push] couldn't read the APNs key: " + messageOf(error))
        return undefined
      }
    }, resolveRoot)

    const controller = new AbortController()
    const loop = (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["permission.asked", "form.created", "permission.replied", "form.replied"],
        signal: controller.signal,
      })) {
        try {
          if (isReplyEvent(event as unknown as WatchEvent | WatchReplyEvent)) {
            // Answered somewhere. The Watch said `seen` moments before its own
            // reply; a stale handshake means the desktop answered instead.
            const until = noteReply()
            if (until) console.info("[watch-push] reply on the desktop; quiet until " + new Date(until).toISOString())
          } else {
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
