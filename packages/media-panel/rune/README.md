# Media panel — Rune half

Rune does not load the Electron bundle (`dist/gui-experimental.cjs`), so this folder is a
separate plugin in Rune's PsychoScript format: `plugin.toml` plus `init.js`.

- **Id**: `jakedowns-media`. It may not take `media`: an installed plugin cannot use an id the
  app could ship.
- **Panel**: one side-region tab, `Media`, with Media / Files / Links tabs and a Reveal / Open /
  Chat action per row. `⌥⇧M` (⌘⇧M) toggles it through the `Media: open the panel` command.
- **Data**: the newest 200 messages of the routed session, read through
  `Server.Resource("/api/session/<id>/message?limit=200&order=desc", version, true)` and parsed
  with the same rules as `../src/collect.ts` — user `files`, assistant `content` parts, tool
  `state.content` files, and http(s) links in text.
- **Thumbnails**: image rows draw a 34 px picture through `Images.Load(src, { maxSize: 96 })` —
  inline `data:` bytes, a `media:<hash>` ref served at `/api/experimental/media/<hash>`, or an
  http(s) URL. Anything that is not an image, or fails to decode, keeps the file's type icon.
  The memo's version carries `Images.State(...).status`, so a picture that lands redraws its row.
- **Actions**: `System.Reveal` for a local path, `System.OpenExternal` for a link,
  `Timeline.ScrollToMessage` for Chat.

## Install and check

~~~sh
sh scripts/install-rune.sh media-panel
"/Applications/OpenCode (Rune).app/Contents/MacOS/opencode-desktop" --plugin-index
~~~

`(contract 1.15, Installed, Waiting for your OK)` is healthy; `Failed` is not. Rune remembers
each plugin file's SHA-256, so every edit asks for a click in **Settings › Extensions › Plugins**.

Typecheck the JavaScript against the generated contract types:

~~~sh
node node_modules/typescript/lib/tsc.js --noEmit -p <a tsconfig with allowJs, checkJs, strict,
  lib ES2022, types [], and files: docs/psychoscript/opencode.d.ts,
  docs/psychoscript/types/{plugin,ui}.d.ts, and this init.js>
~~~
