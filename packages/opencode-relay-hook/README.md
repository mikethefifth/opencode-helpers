# opencode-relay-hook

Sends APNs alerts to the Apple Watch and the iPhone when OpenCode asks for
permission or asks a question, and keeps the iPhone's sessions Live Activity
up to date while runs start and finish. It runs inside the OpenCode server on
the Mac and talks to APNs directly — no Cloudflare Worker, DreamHost endpoint
or public callback URL.

## iPhone and Live Activity

The same config file carries the extra tokens; all of them are optional.

| Key | Env | Meaning |
| --- | --- | --- |
| `phoneToken` | `OPENCODE_APNS_PHONE_TOKEN` | iPhone APNs token. Alerts go to the phone as well as the Watch. |
| `phoneTopic` | `OPENCODE_APNS_PHONE_TOPIC` | iPhone bundle id. Default: `topic` with a trailing `.watchkitapp` removed. |
| `liveActivityStartToken` | `OPENCODE_APNS_LIVE_ACTIVITY_START_TOKEN` | ActivityKit push-to-start token. |
| `liveActivityTokens` | — | `{ "<activity id>": "<update token>" }`, written by the phone over RPC. |
| `serverName` | `OPENCODE_APNS_SERVER_NAME` | Shown on a Live Activity started by push. Default: the Mac's hostname. |

A config with only a phone token (no Watch `token`) is valid.

- **Phone alerts** use the phone topic and the same payload as the Watch
  (`aps.alert`, `sessionID`, `kind`). The wrist quiet window does not mute the
  phone.
- **Live Activity** events are tracked in `src/live-activity.ts`:
  - `session.status` (`busy`/`retry` → working, `idle` → done) and
    `session.idle` update the working list.
  - `permission.asked` / `form.created` move the session to `needsYou`;
    `permission.replied` / `form.replied` clear it.
  - With registered activity tokens, every change sends an ActivityKit
    `update` push (`apns-push-type: liveactivity`, topic
    `<phoneTopic>.push-type.liveactivity`). When everything finishes it sends
    a final "All clear" `update` and keeps the activity up for a grace period
    (`DEFAULT_CLEAR_LINGER_MS`, 15 minutes) before the `end` push — a new run
    inside that window cancels the scheduled end. Tokens throwing 410 /
    `BadDeviceToken` are dropped so the next run can push-to-start. With no
    activity tokens yet, the push-to-start token gets one `start` push when a
    run begins.
  - `content-state` matches `SessionActivityAttributes.ContentState` in the
    OpenWatch app (`needsYou`, `working`, `updatedAt`, `connected`), with
    `updatedAt` in seconds since the Apple reference date.
- **New `watch-push` RPC methods** (called by the OpenWatch iPhone app):
  `setPhoneToken`, `clearPhoneToken`, `setLiveActivity` (`startToken`,
  `tokens`, `remove`, `clear`), `clearLiveActivity`, `testPhone`.
  `getStatus` now also returns `hasPhoneToken`, `hasLiveActivityStartToken`
  and `activities`.

## Why

The existing notify relay sends "session finished" alerts. This hook fills the
"needs you" gap with a direct push from the machine that has the event.

## Configure

Create `~/.config/opencode/watch-push.json` (or pass the same fields as plugin
`options`):

```json
{
  "token": "<watch APNs token, hex>",
  "keyPath": "/Users/you/Downloads/AuthKey_XXXXXXXXXX.p8",
  "keyId": "XXXXXXXXXX",
  "teamId": "YOURTEAMID",
  "topic": "com.jakedowns.ocwatch.watchkitapp",
  "environment": "development"
}
```

Environment variables with the same names (`OPENCODE_APNS_TOKEN`, `OPENCODE_APNS_KEY_PATH`,
`OPENCODE_APNS_KEY_ID`, `OPENCODE_APNS_TEAM_ID`, `OPENCODE_APNS_TOPIC`,
`OPENCODE_APNS_ENVIRONMENT`) also work.

Add the package to `opencode.json`:

```jsonc
{
  "plugins": [
    { "package": "./opencode-helpers/packages/opencode-relay-hook" }
  ]
}
```

The Watch must register with APNs first; its token is shown on the iPhone after
enabling notifications.

## Development push

No App Store Connect record is needed. Use the APNs sandbox
(`environment: "development"`) and a development-signed Watch build. Production
tokens use `environment: "production"` and need a TestFlight/App Store profile.

## Security

The `.p8` key is read from disk; the token and key are never logged. Keep the key
outside the repository and set its mode to `600`.

## Test

```sh
bun run --cwd packages/opencode-relay-hook test
bun run --cwd packages/opencode-relay-hook typecheck
```
