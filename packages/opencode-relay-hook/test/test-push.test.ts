import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { createServer } from "node:http2"
import type { AddressInfo } from "node:net"
import test from "node:test"
import { APNsClient } from "../src/apns.ts"
import type { PushConfig } from "../src/config.ts"
import { sendTestPush, testPayload } from "../src/test-push.ts"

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

test("test push sends the CLI payload to the configured topic", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  let body = ""
  let topic = ""
  const server = createServer()
  server.on("stream", (stream, headers) => {
    topic = String(headers["apns-topic"])
    stream.setEncoding("utf8")
    stream.on("data", (chunk: string) => { body += chunk })
    stream.on("end", () => {
      stream.respond({ ":status": 200 })
      stream.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  const client = new APNsClient(privateKey, config.keyId, config.teamId, "http://127.0.0.1:" + port)
  const result = await sendTestPush(client, config, "ses_test")
  server.close()

  assert.equal(result.ok, true)
  assert.equal(topic, config.topic)
  const payload = JSON.parse(body)
  assert.deepEqual(payload, testPayload("ses_test"))
  assert.equal(payload.kind, "test")
})
