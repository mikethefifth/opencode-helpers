# opencode-relay-hook

Sends an APNs alert to the Apple Watch when OpenCode asks for permission or asks a
question. It runs inside the OpenCode server on the Mac and talks to APNs
directly — no Cloudflare Worker, DreamHost endpoint or public callback URL.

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
