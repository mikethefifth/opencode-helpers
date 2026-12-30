import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http2"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { APNsClient } from "../src/apns.ts"
import { resolveConfig, type PushConfig } from "../src/config.ts"
import {
  LiveActivityTracker,
  endPayload,
  startPayload,
  swiftNow,
  updatePayload,
  type ActivityEvent,
} from "../src/live-activity.ts"
import { Notifier, liveActivityTopicFor, phoneTopicFor } from "../src/notify.ts"
import { noteReply, noteWatchSeen } from "../src/state.ts"
import {
  clearLiveActivityTokens,
  clearPhoneToken,
  setLiveActivityTokens,
  setPhoneToken,
} from "../src/token.ts"

const WATCH_TOKEN = "a".repeat(64)
const PHONE_TOKEN = "b".repeat(64)
const START_TOKEN = "c".repeat(64)
const ACTIVITY_TOKEN = "d".repeat(64)
const OTHER_ACTIVITY_TOKEN = "e".repeat(64)

const base: PushConfig = {
  token: WATCH_TOKEN,
  keyPath: "/tmp/key.p8",
  keyId: "ZAZP932YXT",
  teamId: "L927FYCRGJ",
  topic: "com.example.watchapp.watchkitapp",
  environment: "development",
  sound: "default",
  formKinds: new Set(["question"]),
  cooldownMs: 0,
  debug: false,
}

function sandbox(): { config: string } {
  const dir = mkdtempSync(join(tmpdir(), "watch-push-phone-"))
  process.env.XDG_CONFIG_HOME = dir
  process.env.XDG_STATE_HOME = join(dir, "state")
  process.env.XDG_CACHE_HOME = join(dir, "cache")
  mkdirSync(join(dir, "opencode"), { recursive: true })
  return { config: join(dir, "opencode", "watch-push.json") }
}

interface Captured {
  path: string
  topic: string
  pushType: string
  priority: string
  body: Record<string, unknown>
}

/** Starts a local HTTP/2 "APNs" that records every request. */
async function fakeAPNs(): Promise<{ client: APNsClient; requests: Captured[]; close: () => void }> {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const requests: Captured[] = []
  const server = createServer()
  server.on("stream", (stream, headers) => {
    let body = ""
    stream.setEncoding("utf8")
    stream.on("data", (chunk: string) => { body += chunk })
    stream.on("end", () => {
      requests.push({
        path: String(headers[":path"]),
        topic: String(headers["apns-topic"]),
        pushType: String(headers["apns-push-type"]),
        priority: String(headers["apns-priority"]),
        body: JSON.parse(body) as Record<string, unknown>,
      })
      stream.respond({ ":status": 200 })
      stream.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  const client = new APNsClient(privateKey, base.keyId, base.teamId, "http://127.0.0.1:" + port)
  return { client, requests, close: () => server.close() }
}

test("phone topic is the Watch topic without .watchkitapp; Live Activity adds .push-type.liveactivity", () => {
  assert.equal(phoneTopicFor(base), "com.example.watchapp")
  assert.equal(phoneTopicFor({ ...base, phoneTopic: "com.custom.app" }), "com.custom.app")
  assert.equal(liveActivityTopicFor(base), "com.example.watchapp.push-type.liveactivity")
})

test("resolveConfig accepts a phone-only setup and validates the phone token", () => {
  const { config } = sandbox()
  writeFileSync(config, JSON.stringify({
    keyPath: config,
    keyId: "ZAZP932YXT",
    teamId: "L927FYCRGJ",
    topic: "com.example.app.watchkitapp",
    phoneToken: PHONE_TOKEN.toUpperCase(),
  }))
  const resolved = resolveConfig({})
  assert.ok(resolved.config, "expected a config: " + resolved.missing.join(", "))
  assert.equal(resolved.config.token, "")
  assert.equal(resolved.config.phoneToken, PHONE_TOKEN)
  assert.equal(resolved.config.topic, "com.example.app.watchkitapp")

  writeFileSync(config, JSON.stringify({
    keyPath: config,
    keyId: "ZAZP932YXT",
    teamId: "L927FYCRGJ",
    topic: "com.example.app.watchkitapp",
    phoneToken: "not-hex",
  }))
  const bad = resolveConfig({})
  assert.equal(bad.config, undefined)
  assert.match(bad.missing.join(","), /phoneToken/)
})

test("phone and Live Activity tokens are stored, merged, removed and cleared", () => {
  const { config } = sandbox()
  writeFileSync(config, JSON.stringify({ keyId: "keep-me", topic: base.topic }))
  setPhoneToken(" " + PHONE_TOKEN.toUpperCase() + " ")
  let saved = JSON.parse(readFileSync(config, "utf8"))
  assert.equal(saved.phoneToken, PHONE_TOKEN)
  assert.equal(saved.keyId, "keep-me")
  assert.equal(statSync(config).mode & 0o777, 0o600)

  assert.throws(() => setPhoneToken("abc"), /64 hexadecimal/)
  assert.deepEqual(clearPhoneToken(), { present: false })
  assert.equal("phoneToken" in JSON.parse(readFileSync(config, "utf8")), false)

  assert.deepEqual(setLiveActivityTokens({ startToken: START_TOKEN, tokens: { act1: ACTIVITY_TOKEN, act2: OTHER_ACTIVITY_TOKEN } }), { startToken: true, activities: 2 })
  assert.deepEqual(setLiveActivityTokens({ tokens: { act1: OTHER_ACTIVITY_TOKEN }, remove: ["act2"] }), { startToken: true, activities: 1 })
  saved = JSON.parse(readFileSync(config, "utf8"))
  assert.equal(saved.liveActivityStartToken, START_TOKEN)
  assert.deepEqual(saved.liveActivityTokens, { act1: OTHER_ACTIVITY_TOKEN })
  assert.equal(saved.keyId, "keep-me")

  assert.deepEqual(setLiveActivityTokens({ clear: true }), { startToken: false, activities: 0 })
  saved = JSON.parse(readFileSync(config, "utf8"))
  assert.equal("liveActivityStartToken" in saved, false)
  assert.equal("liveActivityTokens" in saved, false)
  assert.equal(saved.keyId, "keep-me")

  assert.deepEqual(clearLiveActivityTokens(), { cleared: false })
})

test("ActivityKit tokens (136 hex characters) are accepted for Live Activities", () => {
  const { config } = sandbox()
  writeFileSync(config, JSON.stringify({ keyId: "keep-me" }))
  const start = "ab".repeat(68)
  const update = "cd".repeat(68)
  assert.deepEqual(setLiveActivityTokens({ startToken: start, tokens: { act1: update } }), { startToken: true, activities: 1 })
  const saved = JSON.parse(readFileSync(config, "utf8"))
  assert.equal(saved.liveActivityStartToken, start)
  assert.deepEqual(saved.liveActivityTokens, { act1: update })
  assert.throws(() => setLiveActivityTokens({ startToken: "not-hex" }), /136 characters/)
})

test("alerts go to the phone too, and the wrist quiet window does not mute the phone", async () => {
  sandbox()
  const apns = await fakeAPNs()
  const config: PushConfig = { ...base, phoneToken: PHONE_TOKEN }
  const notifier = new Notifier({ config, client: apns.client })

  await notifier.handle({
    type: "permission.asked",
    data: { id: "per_phone_1", sessionID: "ses_1", action: "bash", resources: ["npm test"] },
  })
  assert.equal(apns.requests.length, 2)
  const phone = apns.requests.find((request) => request.topic === "com.example.watchapp")
  const watch = apns.requests.find((request) => request.topic === base.topic)
  assert.ok(phone && watch)
  assert.equal(phone.pushType, "alert")
  assert.equal(phone.path, "/3/device/" + PHONE_TOKEN)
  assert.equal(watch.path, "/3/device/" + WATCH_TOKEN)
  assert.equal(phone.body.sessionID, "ses_1")
  assert.equal(phone.body.kind, "permission")
  assert.equal(phone.body.aps && (phone.body.aps as { alert: { title: string } }).alert.title, "Permission needed")

  // The desktop answered: the wrist goes quiet, the phone still gets alerts.
  const now = Date.now()
  noteWatchSeen({ now: now - 60_000 })
  noteReply(now)
  await notifier.handle({
    type: "permission.asked",
    data: { id: "per_phone_2", sessionID: "ses_2", action: "bash", resources: ["ls"] },
  })
  const after = apns.requests.slice(2)
  assert.equal(after.length, 1)
  assert.equal(after[0]!.topic, "com.example.watchapp")
  apns.close()
})

test("Live Activity content-state tracks working and needs-you sessions", async () => {
  sandbox()
  const apns = await fakeAPNs()
  let now = 1_800_000_000_000
  const config: PushConfig = {
    ...base,
    liveActivityStartToken: START_TOKEN,
    liveActivityTokens: { act1: ACTIVITY_TOKEN },
  }
  const tracker = new LiveActivityTracker({
    transport: { config, client: apns.client },
    titleFor: async (sessionID) => (sessionID === "ses_work" ? "Upgrade billing API" : undefined),
    now: () => now,
    clearLingerMs: 0,
  })

  await tracker.handle({ type: "session.status", data: { sessionID: "ses_work", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 1)
  let request = apns.requests[0]!
  assert.equal(request.topic, "com.example.watchapp.push-type.liveactivity")
  assert.equal(request.pushType, "liveactivity")
  assert.equal(request.priority, "10")
  assert.equal(request.path, "/3/device/" + ACTIVITY_TOKEN)
  const aps = request.body.aps as Record<string, any>
  assert.equal(aps.event, "update")
  assert.equal(aps.timestamp, Math.floor(now / 1000))
  assert.equal(aps["stale-date"], Math.floor(now / 1000) + 180)
  assert.deepEqual(aps["content-state"].working, [{ id: "ses_work", title: "Upgrade billing API" }])
  assert.deepEqual(aps["content-state"].needsYou, [])
  assert.equal(aps["content-state"].updatedAt, swiftNow(now))
  assert.equal(aps["content-state"].connected, true)

  now += 1_000
  await tracker.handle({ type: "permission.asked", data: { sessionID: "ses_work", action: "bash", resources: ["npm run build"] } })
  assert.equal(apns.requests.length, 2)
  let state = (apns.requests[1]!.body.aps as Record<string, any>)["content-state"]
  assert.deepEqual(state.needsYou, [{ id: "ses_work", title: "Upgrade billing API", request: "bash: npm run build" }])
  assert.deepEqual(state.working, [], "a waiting session is listed under needsYou only")

  // Repeating an unchanged event sends nothing.
  await tracker.handle({ type: "permission.asked", data: { sessionID: "ses_work", action: "bash", resources: ["npm run build"] } })
  assert.equal(apns.requests.length, 2)

  now += 1_000
  await tracker.handle({ type: "permission.replied", data: { sessionID: "ses_work" } })
  // After a reply the agent carries on: the run is working again.
  await tracker.handle({ type: "session.status", data: { sessionID: "ses_work", status: { type: "busy" } } })
  await tracker.handle({ type: "session.status", data: { sessionID: "ses_other", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 5)
  state = (apns.requests[4]!.body.aps as Record<string, any>)["content-state"]
  assert.equal(state.needsYou.length, 0)
  assert.equal(state.working.length, 2)

  now += 1_000
  await tracker.handle({ type: "session.idle", data: { sessionID: "ses_work" } })
  assert.equal(apns.requests.length, 6)
  await tracker.handle({ type: "session.idle", data: { sessionID: "ses_other" } })
  assert.equal(apns.requests.length, 7)
  request = apns.requests[6]!
  assert.equal((request.body.aps as Record<string, any>).event, "end")
  assert.equal((request.body.aps as Record<string, any>)["dismissal-date"], Math.floor(now / 1000))
  assert.equal(tracker.isClear, true)
  apns.close()
})

test("push-to-start is used once when no activity token is registered yet, then updates flow to the phone's token", async () => {
  sandbox()
  const apns = await fakeAPNs()
  const config: PushConfig = { ...base, liveActivityStartToken: START_TOKEN, serverName: "Mikes-MacBook-Pro" }
  const tracker = new LiveActivityTracker({
    transport: { config, client: apns.client },
    titleFor: async () => "Watch complications",
  })

  await tracker.handle({ type: "session.status", data: { sessionID: "ses_1", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 1)
  const start = apns.requests[0]!
  assert.equal(start.topic, "com.example.watchapp.push-type.liveactivity")
  assert.equal(start.pushType, "liveactivity")
  assert.equal(start.path, "/3/device/" + START_TOKEN)
  const aps = start.body.aps as Record<string, any>
  assert.equal(aps.event, "start")
  assert.equal(aps["attributes-type"], "SessionActivityAttributes")
  assert.deepEqual(aps.attributes, { serverName: "Mikes-MacBook-Pro" })
  assert.deepEqual(aps["content-state"].working, [{ id: "ses_1", title: "Watch complications" }])
  assert.match(aps.alert.body, /Watch complications/)

  // A second change does not push-to-start again.
  await tracker.handle({ type: "session.status", data: { sessionID: "ses_2", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 1)

  // Once the phone registers the activity's own token, updates go there instead.
  const withActivity: PushConfig = { ...config, liveActivityTokens: { act9: ACTIVITY_TOKEN } }
  const tracker2 = new LiveActivityTracker({
    transport: { config: withActivity, client: apns.client },
    titleFor: async () => "Watch complications",
  })
  await tracker2.handle({ type: "session.status", data: { sessionID: "ses_1", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 2)
  assert.equal(apns.requests[1]!.path, "/3/device/" + ACTIVITY_TOKEN)
  assert.equal((apns.requests[1]!.body.aps as Record<string, any>).event, "update")
  apns.close()
})

test("a finished Live Activity shows All clear and lingers before the end push", async () => {
  sandbox()
  const apns = await fakeAPNs()
  const config: PushConfig = { ...base, liveActivityTokens: { act1: ACTIVITY_TOKEN } }
  const tracker = new LiveActivityTracker({
    transport: { config, client: apns.client },
    titleFor: async () => "Upgrade billing API",
    clearLingerMs: 50,
  })

  await tracker.handle({ type: "session.status", data: { sessionID: "ses_1", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 1)
  await tracker.handle({ type: "session.idle", data: { sessionID: "ses_1" } })
  // Not ended yet: a final "All clear" update goes out first.
  assert.equal(apns.requests.length, 2)
  const clearAps = apns.requests[1]!.body.aps as Record<string, any>
  assert.equal(clearAps.event, "update")
  assert.deepEqual(clearAps["content-state"].working, [])
  assert.deepEqual(clearAps["content-state"].needsYou, [])
  await new Promise((resolve) => setTimeout(resolve, 90))
  assert.equal(apns.requests.length, 3)
  const endAps = apns.requests[2]!.body.aps as Record<string, any>
  assert.equal(endAps.event, "end")
  apns.close()
})

test("a new run inside the grace window cancels the scheduled end", async () => {
  sandbox()
  const apns = await fakeAPNs()
  const config: PushConfig = { ...base, liveActivityTokens: { act1: ACTIVITY_TOKEN } }
  const tracker = new LiveActivityTracker({
    transport: { config, client: apns.client },
    titleFor: async () => "Upgrade billing API",
    clearLingerMs: 80,
  })

  await tracker.handle({ type: "session.status", data: { sessionID: "ses_1", status: { type: "busy" } } })
  await tracker.handle({ type: "session.idle", data: { sessionID: "ses_1" } })
  assert.equal(apns.requests.length, 2)
  await tracker.handle({ type: "session.status", data: { sessionID: "ses_2", status: { type: "busy" } } })
  assert.equal(apns.requests.length, 3)
  await new Promise((resolve) => setTimeout(resolve, 130))
  assert.equal(apns.requests.length, 3, "no end push after a new run resumed the activity")
  assert.equal(apns.requests.every((request) => (request.body.aps as Record<string, any>).event !== "end"), true)
  tracker.dispose()
  apns.close()
})

test("payload builders emit the documented fields", () => {
  const state = { needsYou: [], working: [{ id: "ses_1", title: "One" }], updatedAt: 1.5, connected: true }
  const now = 1_800_000_000_000
  const update = updatePayload(state, now).aps as Record<string, any>
  assert.equal(update.event, "update")
  assert.equal(update.timestamp, Math.floor(now / 1000))
  const start = startPayload(state, now, "Mac").aps as Record<string, any>
  assert.equal(start.event, "start")
  assert.equal(start.alert.body, "Working on One")
  assert.equal((endPayload(now).aps as Record<string, any>)["dismissal-date"], Math.floor(now / 1000))
})

test("the APNs client sends configuration push type, priority and expiration headers", async () => {
  const apns = await fakeAPNs()
  const result = await apns.client.send("f".repeat(64), "com.example.app.push-type.liveactivity", "development", { aps: { event: "update" } }, undefined, {
    pushType: "liveactivity",
    priority: 5,
    expiration: 60,
  })
  apns.close()
  assert.equal(result.ok, true)
  assert.equal(apns.requests[0]!.pushType, "liveactivity")
  assert.equal(apns.requests[0]!.priority, "5")
})

test("Live Activity events survive a form.created question", async () => {
  const sandboxed = sandbox()
  const apns = await fakeAPNs()
  const tracker = new LiveActivityTracker({
    transport: { config: { ...base, liveActivityTokens: { act1: ACTIVITY_TOKEN } }, client: apns.client },
    titleFor: async () => undefined,
  })
  const event: ActivityEvent = {
    type: "form.created",
    data: { form: { sessionID: "ses_q", title: "Questions", fields: [{ description: "Which environment?" }] } },
  }
  await tracker.handle(event)
  const state = (apns.requests[0]!.body.aps as Record<string, any>)["content-state"]
  assert.deepEqual(state.needsYou, [{ id: "ses_q", title: "ses_q", request: "Which environment?" }])
  assert.equal(sandboxed.config, join(process.env.XDG_CONFIG_HOME!, "opencode", "watch-push.json"))
  apns.close()
})
