> Part of the [opencode-helpers](../../README.md) monorepo.

# tts-helper — system TTS for Rune

A small **Rune** plugin (PsychoScript, contract 1.15) that reads a session message aloud with
the operating system's speech engine. It uses Rune's `Audio` service — `Audio.SpeakAsync` /
`Audio.StopSpeaking` — which maps to macOS `say`, Windows `System.Speech`, and Linux
`spd-say` / `espeak-ng`. It is the Rune-side counterpart to the
[firefox-extension-basic-system-tts](https://github.com/jakedowns/firefox-extension-basic-system-tts)
idea, without a browser or a cloud voice.

## What it adds

- **Message right-click menu:** **Read aloud** and **Stop speaking** on timeline messages
  (`session.message`), alongside Copy / Quote / Copy message / Fork from here / Undo.
- **Assistant response footer:** a **Read aloud** button under each assistant turn
  (`session.message.footer`); it changes to **Stop speaking** while that message is playing.
- **Native settings page:** **Settings › TTS helper** (or the palette command **TTS helper:
  settings**) for speech rate and voice.

Starting another message cancels the current one (the host's `SpeakAsync` behaviour). The menu
uses the host's message body text; the footer button fetches the message through
`GET /api/session/:sessionID/message/:messageID` and reads its text parts.

## Settings

**Settings › TTS helper** has:

- **Speech rate** — 0.5×, 0.75×, 1× (normal), 1.25×, 1.5×, 1.75×, 2×.
- **Voice** — **System default** or any installed OS voice (loaded with `Audio.VoicesAsync`).

Both are persisted in Rune's plugin store and apply to the next **Read aloud**. Rune's settings
control is a dropdown (`ui.select`); contract 1.15 does not expose a slider.

## Selection limitation

Rune's message-menu context is `{ sessionId, messageId, role, text }` where `text` is the
**whole message body**, not the selected substring. Unlike the Firefox extension's content
script, a Rune plugin cannot read the current text selection. **Read aloud** therefore reads
the message, not a selection. Selection-aware speech would need a host API change.

## Install

```sh
sh scripts/install-rune.sh tts-helper
```

That copies `rune/` to
`~/Library/Application Support/rune-opencode/plugins/jakedowns-tts`. Reload / enable
**TTS helper** in Rune's **Settings › Extensions › Plugins**. The plugin requests no privileged
capabilities: speech output uses the host's Audio service and the footer reads the message over
the server's read-only HTTP API.

## Files

| File | What it holds |
|---|---|
| `rune/plugin.toml` | Plugin id `jakedowns-tts`, contract 1.15 |
| `rune/init.js` | Window half: message menu items, footer slot, speech state |
| `package.json` | npm/workspace metadata (private) |

## Notes

- Uses the configured voice and rate (the system defaults until changed). Changing them affects
  the next utterance, not one already playing.
- `Audio.SpeakAsync` resolves when speech finishes; `Stop speaking`, a new message, or the
  plugin going away cancels it.
- Messages with no text parts (e.g. tool-only turns) show a "no text" note instead of speaking.
