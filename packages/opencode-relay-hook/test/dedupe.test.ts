import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { claim } from "../src/dedupe.ts"

test("claims an event once across calls", () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-push-dedupe-"))
  process.env.XDG_CACHE_HOME = dir
  try {
    const key = "permission:" + Math.random()
    assert.equal(claim(key), true)
    assert.equal(claim(key), false)
  } finally {
    delete process.env.XDG_CACHE_HOME
    rmSync(dir, { recursive: true, force: true })
  }
})
