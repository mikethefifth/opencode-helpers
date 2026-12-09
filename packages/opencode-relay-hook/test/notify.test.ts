import assert from "node:assert/strict"
import test from "node:test"
import { notificationFor } from "../src/notify.ts"
import type { PushConfig } from "../src/config.ts"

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

test("permission becomes an APNs alert", () => {
  const note = notificationFor({
    type: "permission.asked",
    data: { id: "per_1", sessionID: "ses_1", action: "bash", resources: ["npm test"] },
  }, config)
  assert.ok(note)
  assert.equal(note.key, "permission:per_1")
  assert.match(String((note.payload.aps.alert as { body: string }).body), /bash: npm test/)
  assert.equal(note.payload.sessionID, "ses_1")
})

test("question forms use the field description and skip other form kinds", () => {
  const question = notificationFor({
    type: "form.created",
    data: {
      form: {
        id: "frm_1",
        sessionID: "ses_2",
        title: "Questions",
        metadata: { kind: "question" },
        fields: [{ key: "q0", description: "Which environment should I deploy to?", title: "Deploy target" }],
      },
    },
  }, config)
  assert.ok(question)
  assert.match(String((question.payload.aps.alert as { body: string }).body), /Which environment/)

  const other = notificationFor({
    type: "form.created",
    data: { form: { id: "frm_2", sessionID: "ses_2", metadata: { kind: "oauth" }, title: "Sign in" } },
  }, config)
  assert.equal(other, null)
})
