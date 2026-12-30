import type { APNsClient, PushPayload, PushResult } from "./apns.ts"
import type { PushConfig } from "./config.ts"
import { phoneTopicFor } from "./notify.ts"

/// The payload `bun run push:test` sends, kept in one place so the iPhone's
/// "Send test notification" button and the CLI exercise the same APNs path.
export function testPayload(sessionID = "test-session"): PushPayload {
  return {
    aps: {
      alert: { title: "OpenCode", body: "Test notification from the Watch push setup." },
      sound: "default",
    },
    kind: "test",
    sessionID,
  }
}

export async function sendTestPush(
  client: APNsClient,
  config: PushConfig,
  sessionID = "test-session",
): Promise<PushResult> {
  return await client.send(config.token, config.topic, config.environment, testPayload(sessionID))
}

/// The iPhone's test alert. It carries `sessionID` like a real notification,
/// so tapping it exercises the deep link into the session screen.
export function phoneTestPayload(sessionID = "test-session"): PushPayload {
  return {
    aps: {
      alert: { title: "OpenWatch", body: "Test notification from the phone push setup." },
      sound: "default",
    },
    kind: "test",
    sessionID,
  }
}

export async function sendPhoneTestPush(
  client: APNsClient,
  config: PushConfig,
  sessionID = "test-session",
): Promise<PushResult> {
  if (!config.phoneToken) return { ok: false, status: 0, reason: "no phone token" }
  return await client.send(config.phoneToken, phoneTopicFor(config), config.environment, phoneTestPayload(sessionID))
}
