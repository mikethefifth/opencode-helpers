import { createPrivateKey, sign, type KeyObject } from "node:crypto"
import { readFileSync } from "node:fs"
import { connect, type OutgoingHttpHeaders } from "node:http2"

export interface PushResult {
  readonly ok: boolean
  readonly status: number
  readonly reason?: string
}

export interface PushPayload {
  readonly aps: Record<string, unknown>
  readonly sessionID?: string
  readonly kind?: string
  readonly [key: string]: unknown
}

export interface SendOptions {
  /** APNs push type: alert (default), background or liveactivity. */
  readonly pushType?: "alert" | "background" | "liveactivity"
  /** 10 for immediate (default), 5 for background/liveactivity. */
  readonly priority?: number
  /** apns-expiration in seconds; 0 (default) means deliver now or drop. */
  readonly expiration?: number
}

export function loadPrivateKey(path: string): KeyObject {
  return createPrivateKey(readFileSync(path))
}

export function createJWT(key: KeyObject, keyId: string, teamId: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: keyId }))
  const claims = base64url(JSON.stringify({ iss: teamId, iat: nowSeconds }))
  const signingInput = header + "." + claims
  const signature = sign("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" })
  return signingInput + "." + base64url(signature)
}

export class APNsClient {
  private cached?: { value: string; created: number }
  private readonly key: KeyObject
  private readonly keyId: string
  private readonly teamId: string
  private readonly origin?: string

  constructor(key: KeyObject, keyId: string, teamId: string, origin?: string) {
    this.key = key
    this.keyId = keyId
    this.teamId = teamId
    this.origin = origin
  }

  private token(now = Date.now()): string {
    if (this.cached && now - this.cached.created < 45 * 60_000) return this.cached.value
    const value = createJWT(this.key, this.keyId, this.teamId, Math.floor(now / 1000))
    this.cached = { value, created: now }
    return value
  }

  async send(
    deviceToken: string,
    topic: string,
    environment: "development" | "production",
    payload: PushPayload,
    collapseID?: string,
    options: SendOptions = {},
  ): Promise<PushResult> {
    const origin = this.origin ?? (environment === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com")
    const jwt = this.token()
    return await new Promise<PushResult>((resolve) => {
      const session = connect(origin)
      let settled = false
      const finish = (result: PushResult) => {
        if (settled) return
        settled = true
        try {
          session.close()
        } catch {
          // already closed
        }
        resolve(result)
      }
      const timer = setTimeout(() => finish({ ok: false, status: 0, reason: "timeout" }), 10_000)
      timer.unref?.()

      session.once("error", (error) => {
        clearTimeout(timer)
        finish({ ok: false, status: 0, reason: error.message })
      })

      const headers: OutgoingHttpHeaders = {
        ":method": "POST",
        ":path": "/3/device/" + deviceToken,
        "authorization": "bearer " + jwt,
        "apns-topic": topic,
        "apns-push-type": options.pushType ?? "alert",
        "apns-priority": String(options.priority ?? 10),
        "apns-expiration": String(options.expiration ?? 0),
        "content-type": "application/json",
      }
      if (collapseID) headers["apns-collapse-id"] = collapseID.slice(0, 64)
      const stream = session.request(headers)
      let status = 0
      let body = ""
      stream.setEncoding("utf8")
      stream.on("response", (responseHeaders) => {
        status = Number(responseHeaders[":status"] ?? 0)
      })
      stream.on("data", (chunk: string) => {
        if (body.length < 2_000) body += chunk
      })
      stream.on("end", () => {
        clearTimeout(timer)
        finish({ ok: status === 200, status, reason: body.trim() || undefined })
      })
      stream.on("error", (error) => {
        clearTimeout(timer)
        finish({ ok: false, status, reason: error.message })
      })
      stream.end(JSON.stringify(payload))
    })
  }
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url")
}
