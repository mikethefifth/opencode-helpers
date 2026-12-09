import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { TOKEN_HINT, clearToken, hasToken, setToken } from "../src/token.ts"

const TOKEN = "0123456789abcdef".repeat(4)

const OTHER = {
  keyPath: "/tmp/AuthKey.p8",
  keyId: "ZAZP932YXT",
  teamId: "L927FYCRGJ",
  topic: "com.example.watch",
  environment: "development",
} as const

function sandbox(config: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "watch-push-token-"))
  mkdirSync(join(dir, "opencode"), { recursive: true })
  const path = join(dir, "opencode", "watch-push.json")
  writeFileSync(path, JSON.stringify(config))
  process.env.XDG_CONFIG_HOME = dir
  return path
}

test("setToken keeps every other key and leaves the file 0600", () => {
  const path = sandbox({ ...OTHER })
  setToken(TOKEN.toUpperCase())

  const saved = JSON.parse(readFileSync(path, "utf8"))
  assert.equal(saved.token, TOKEN)
  for (const [key, value] of Object.entries(OTHER)) {
    assert.equal(saved[key], value, key + " should be preserved")
  }
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(hasToken(), true)
})

test("setToken rejects anything that is not 64 hex characters", () => {
  const path = sandbox({ ...OTHER })
  const rejected = ["", "abc", "z".repeat(64), "a".repeat(63), "a".repeat(65), "not a token"]

  for (const bad of rejected) {
    assert.throws(() => setToken(bad), new RegExp(TOKEN_HINT), JSON.stringify(bad))
  }

  const saved = JSON.parse(readFileSync(path, "utf8"))
  assert.equal("token" in saved, false)
  assert.equal(hasToken(), false)
})

test("setToken trims surrounding whitespace before saving", () => {
  const path = sandbox({ ...OTHER })
  setToken("  " + TOKEN + "\n")
  assert.equal(JSON.parse(readFileSync(path, "utf8")).token, TOKEN)
})

test("clearToken removes only the token", () => {
  const path = sandbox({ ...OTHER, token: TOKEN })
  assert.equal(hasToken(), true)

  assert.deepEqual(clearToken(), { present: false })
  const saved = JSON.parse(readFileSync(path, "utf8"))
  assert.equal("token" in saved, false)
  for (const [key, value] of Object.entries(OTHER)) {
    assert.equal(saved[key], value, key + " should be preserved")
  }
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(hasToken(), false)
})

test("clearToken on a config without a token touches nothing", () => {
  const path = sandbox({ ...OTHER })
  assert.deepEqual(clearToken(), { present: false })
  assert.equal("token" in JSON.parse(readFileSync(path, "utf8")), false)
})

test("clearToken on a missing config doesn't create one", () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-push-empty-"))
  process.env.XDG_CONFIG_HOME = dir
  assert.deepEqual(clearToken(), { present: false })
  assert.equal(existsSync(join(dir, "opencode", "watch-push.json")), false)
})
