import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import type { APNsClient } from "../src/apns.ts"
import type { PushConfig } from "../src/config.ts"
import { Notifier, type WatchEvent } from "../src/notify.ts"
import {
  QUIET_MS,
  WATCH_SEEN_FRESH_MS,
  isEnabled,
  isQuiet,
  noteReply,
  noteWatchSeen,
  quietUntil,
  readState,
  setEnabled,
} from "../src/state.ts"

const T0 = 1_800_000_000_000

/// A fresh state + dedupe home per test, so one test's window can't leak into
/// the next one's.
function sandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), "watch-push-state-"))
  process.env.XDG_STATE_HOME = dir
  process.env.XDG_CACHE_HOME = join(dir, "cache")
  return join(dir, "opencode", "watch-push.json")
}

const config: PushConfig = {
  token: "a".repeat(64),
  keyPath: "/tmp/key.p8",
  keyId: "ZAZP932YXT",
  teamId: "L927FYCRGJ",
  topic: "com.example.watch",
  environment: "development",
  sound: "default",
  formKinds: new Set(["question"]),
  cooldownMs: 0,
  debug: false,
}

function permission(id: string): WatchEvent {
  return {
    type: "permission.asked",
    data: { id, sessionID: "ses_1", action: "bash", resources: ["npm test"] },
  }
}

function fakeClient(): { keys: string[]; client: APNsClient } {
  const keys: string[] = []
  const client = {
    send: async (_token: string, _topic: string, _environment: string, _payload: unknown, key?: string) => {
      if (key) keys.push(key)
      return { ok: true, status: 200 }
    },
  }
  return { keys, client: client as unknown as APNsClient }
}

test("a reply right after the Watch says seen is not quiet", () => {
  sandbox()
  noteWatchSeen({ now: T0 })
  assert.equal(noteReply(T0 + 1_000), null)
  assert.equal(noteReply(T0 + WATCH_SEEN_FRESH_MS), null)
  assert.equal(isQuiet(T0 + WATCH_SEEN_FRESH_MS), false)
})

test("a reply with a stale Watch handshake starts a ten-minute quiet window", () => {
  sandbox()
  noteWatchSeen({ now: T0 })
  const replyAt = T0 + WATCH_SEEN_FRESH_MS + 1
  const until = noteReply(replyAt)
  assert.equal(until, replyAt + QUIET_MS)
  assert.equal(quietUntil(replyAt), until)
  assert.equal(isQuiet(replyAt), true)
  assert.equal(isQuiet(until - 1), true)
  assert.equal(isQuiet(until), false)
})

test("opening the Watch clears the quiet window", () => {
  sandbox()
  noteWatchSeen({ now: T0 })
  const replyAt = T0 + WATCH_SEEN_FRESH_MS + 1
  noteReply(replyAt)
  assert.equal(isQuiet(replyAt), true)

  const opened = noteWatchSeen({ opening: true, now: replyAt + 1_000 })
  assert.equal(opened.at, replyAt + 1_000)
  assert.equal(opened.quietUntil, null)
  assert.equal(quietUntil(replyAt + 1_000), null)
  assert.equal(isQuiet(replyAt + 1_000), false)
})

test("a reply with no Watch ever seen does not quiet anything", () => {
  sandbox()
  assert.equal(noteReply(T0), null)
  assert.equal(isQuiet(T0), false)
})

test("writes preserve other keys, the enabled switch and 0600", () => {
  const path = sandbox()
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, JSON.stringify({ enabled: true, lastWatchSeenAt: T0, custom: "keep me" }), { mode: 0o600 })

  assert.equal(isEnabled(), true)
  setEnabled(false)
  let saved = readState()
  assert.equal(saved.enabled, false)
  assert.equal(saved.lastWatchSeenAt, T0)
  assert.equal(saved.custom, "keep me")
  assert.equal(statSync(path).mode & 0o777, 0o600)

  noteWatchSeen({ now: T0 + 5_000 })
  saved = readState()
  assert.equal(saved.enabled, false, "seen must not turn notifications back on")
  assert.equal(saved.lastWatchSeenAt, T0 + 5_000)
  assert.equal(saved.custom, "keep me")
  assert.equal(statSync(path).mode & 0o777, 0o600)
})

test("the notifier sends again once the window is cleared, and still honours enabled", async () => {
  sandbox()
  const now = Date.now()
  noteWatchSeen({ now: now - WATCH_SEEN_FRESH_MS - 1_000 })
  noteReply(now)
  assert.equal(isQuiet(now), true)

  const { keys, client } = fakeClient()
  const notifier = new Notifier({ config, client })

  await notifier.handle(permission("per_quiet"))
  assert.deepEqual(keys, [], "a quiet window must skip the push and leave it unclaimed")

  noteWatchSeen({ opening: true, now })
  assert.equal(isQuiet(now), false)
  await notifier.handle(permission("per_quiet"))
  assert.deepEqual(keys, ["permission:per_quiet"])

  setEnabled(false)
  await notifier.handle(permission("per_off"))
  assert.deepEqual(keys, ["permission:per_quiet"], "the enabled switch still wins")
})

test("the state file keeps a JSON object", () => {
  const path = sandbox()
  noteWatchSeen({ now: T0 })
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  assert.equal(typeof parsed, "object")
  assert.equal(readState().lastWatchSeenAt, T0)
})
