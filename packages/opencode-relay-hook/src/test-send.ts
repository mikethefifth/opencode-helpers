import { APNsClient, loadPrivateKey } from "./apns.ts"
import { resolveConfig } from "./config.ts"
import { sendTestPush } from "./test-push.ts"

const sessionID = process.argv[2] ?? "test-session"
const { config, missing } = resolveConfig({})
if (!config) {
  console.error("[watch-push] missing: " + missing.join(", "))
  process.exit(1)
}

const client = new APNsClient(loadPrivateKey(config.keyPath), config.keyId, config.teamId, config.origin)
const result = await sendTestPush(client, config, sessionID)
console.log(JSON.stringify(result))
process.exit(result.ok ? 0 : 1)
