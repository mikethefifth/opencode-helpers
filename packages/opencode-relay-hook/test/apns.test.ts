import assert from "node:assert/strict"
import { generateKeyPairSync, verify } from "node:crypto"
import { unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:http2"
import type { AddressInfo } from "node:net"
import test from "node:test"
import { APNsClient, createJWT, loadPrivateKey } from "../src/apns.ts"

test("JWT is ES256 and verifies with the public key", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString()
  const key = loadPrivateKeyFromPEM(pem)
  const jwt = createJWT(key, "ZAZP932YXT", "L927FYCRGJ", 1_700_000_000)
  const [header, claims, signature] = jwt.split(".")
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "ES256", kid: "ZAZP932YXT" })
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: "L927FYCRGJ", iat: 1_700_000_000 })
  assert.equal(
    verify("sha256", Buffer.from(header + "." + claims), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")),
    true,
  )
})

test("APNs request carries the topic, bearer token and payload", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  let seen: { path?: string; topic?: string; authorization?: string; body?: string } = {}
  const server = createServer()
  server.on("stream", (stream, headers) => {
    let body = ""
    stream.setEncoding("utf8")
    stream.on("data", (chunk: string) => { body += chunk })
    stream.on("end", () => {
      seen = {
        path: String(headers[":path"]),
        topic: String(headers["apns-topic"]),
        authorization: String(headers.authorization),
        body,
      }
      stream.respond({ ":status": 200 })
      stream.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  const client = new APNsClient(privateKey, "ZAZP932YXT", "L927FYCRGJ", "http://127.0.0.1:" + port)
  const result = await client.send("a".repeat(64), "com.example.watch", "development", {
    aps: { alert: { title: "OpenCode", body: "Permission needed" } },
  })
  server.close()
  assert.equal(result.ok, true)
  assert.equal(seen.path, "/3/device/" + "a".repeat(64))
  assert.equal(seen.topic, "com.example.watch")
  assert.match(seen.authorization ?? "", /^bearer [^.]+.[^.]+.[^.]+$/)
  assert.match(seen.body ?? "", /Permission needed/)
})

function loadPrivateKeyFromPEM(pem: string) {
  const file = join(tmpdir(), "watch-push-test-" + process.pid + ".p8")
  writeFileSync(file, pem, { mode: 0o600 })
  try {
    return loadPrivateKey(file)
  } finally {
    unlinkSync(file)
  }
}
