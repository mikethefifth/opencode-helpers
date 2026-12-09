import type { APNsClient, PushPayload, PushResult } from "./apns.ts"
import type { PushConfig } from "./config.ts"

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
