// TTS helper: read a session message aloud with the system speech engine.
//
// Rune's Audio service is the OS synthesizer (macOS say, Windows
// System.Speech, Linux spd-say/espeak-ng) and cancels the previous utterance
// when a new one starts. The message context menu supplies the whole message
// body; the footer button fetches the message by id because that slot does
// not receive its text.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
    const Audio = ctx.GetService("Audio");
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Toast = ctx.GetService("Toast");
    const Store = ctx.GetService("Store");
    const Layout = ctx.GetService("Layout");

    const changed = ctx.CreateSignal();
    /** @type {string | null} */
    let speakingId = null;
    let generation = 0;

    // Speech preferences, persisted in Rune's plugin store.
    const speakRate = Store.Value("speakRate", 1);
    const speakVoice = Store.Value("speakVoice", "");
    const RATE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

    /** @type {Array<{ id: string, name: string, locale?: string }>} */
    let voices = [];
    let voicesLoaded = false;

    function normalizeRate(value) {
        const n = Number(value);
        if (!Number.isFinite(n)) {
            return 1;
        }
        return Math.min(2, Math.max(0.5, Math.round(n * 100) / 100));
    }

    if (typeof Audio.VoicesAsync === "function") {
        Audio.VoicesAsync()
            .then((list) => {
                voices = Array.isArray(list)
                    ? list.filter((item) => item && typeof item.id === "string")
                    : [];
            })
            .catch(() => {
                voices = [];
            })
            .finally(() => {
                voicesLoaded = true;
                changed.Fire();
            });
    } else {
        voicesLoaded = true;
    }

    /** Extract the readable text parts from a session message record. */
    function messageText(message) {
        if (!message || typeof message !== "object") {
            return "";
        }
        const parts = Array.isArray(message.content)
            ? message.content
            : Array.isArray(message.parts)
              ? message.parts
              : [];
        const chunks = [];
        for (const part of parts) {
            if (part && part.type === "text" && typeof part.text === "string") {
                const text = part.text.trim();
                if (text) {
                    chunks.push(text);
                }
            }
        }
        if (chunks.length === 0 && typeof message.text === "string") {
            const text = message.text.trim();
            if (text) {
                chunks.push(text);
            }
        }
        return chunks.join("\n\n").trim();
    }

    function stopSpeaking() {
        generation += 1;
        speakingId = null;
        Audio.StopSpeaking();
        changed.Fire();
    }

    /**
     * Speak one message body. A newer call supersedes this one; the Audio
     * service cancels the previous utterance itself.
     * @param {string} text
     * @param {string | null | undefined} messageId
     */
    async function speak(text, messageId) {
        const body = String(text ?? "").trim();
        if (!body) {
            Toast.Info("Read aloud", "There is no text to read.");
            return;
        }
        const mine = ++generation;
        speakingId = messageId ?? null;
        changed.Fire();
        const options = { rate: normalizeRate(speakRate.Get()) };
        const picked = String(speakVoice.Get() || "").trim();
        if (picked) {
            options.voice = picked;
        }
        let completed = false;
        try {
            completed = await Audio.SpeakAsync(body, options);
        } catch (error) {
            if (mine === generation) {
                speakingId = null;
                changed.Fire();
                Toast.Error("Read aloud", String(error));
            }
            return;
        }
        if (mine !== generation) {
            return;
        }
        speakingId = null;
        changed.Fire();
        if (!completed) {
            Toast.Info("Read aloud", "System speech is unavailable.");
        }
    }

    /**
     * Fetch one message by id, then speak its text parts.
     * @param {string | undefined} sessionId
     * @param {string} messageId
     */
    async function speakMessage(sessionId, messageId) {
        if (!sessionId || !messageId) {
            return;
        }
        if (speakingId === messageId) {
            stopSpeaking();
            return;
        }
        const path =
            "/api/session/" +
            Server.EncodeUri(sessionId) +
            "/message/" +
            Server.EncodeUri(messageId);
        let response;
        try {
            response = await Server.RequestAsync("GET", path);
        } catch (error) {
            Toast.Error("Read aloud", String(error));
            return;
        }
        if (!response || !response.ok) {
            Toast.Error(
                "Read aloud",
                (response && response.error) || "Could not load that message."
            );
            return;
        }
        const json = response.json;
        const message =
            json && typeof json === "object" && "data" in json ? json.data : json;
        const text = messageText(message);
        if (!text) {
            Toast.Info("Read aloud", "That message has no text to read.");
            return;
        }
        await speak(text, messageId);
    }

    // Native Settings page: system voice and speed for Read aloud.
    function renderSettings(view) {
        return view.Memo(
            "tts-settings",
            changed.Version() + ":" + speakRate.Version() + ":" + speakVoice.Version(),
            () => {
                const rateOptions = RATE_PRESETS.map((value) => ({
                    value: String(value),
                    label: value === 1 ? "1× (normal)" : value + "×",
                }));
                const voiceOptions = [{ value: "", label: "System default" }];
                for (const item of voices) {
                    const label = item.locale
                        ? item.name + " (" + item.locale + ")"
                        : item.name;
                    voiceOptions.push({ value: item.id, label });
                }
                return ui.col({ w: "full", gap: 16 }, [
                    ui.settingsList({ title: "Read aloud" }, [
                        ui.settingsRow(
                            {
                                id: "rate",
                                title: "Speech rate",
                                description:
                                    "Speed of the system voice; applies to the next Read aloud.",
                            },
                            ui.select({
                                value: String(normalizeRate(speakRate.Get())),
                                options: rateOptions,
                                onChange: view.Handler((event) => {
                                    const value =
                                        event && typeof event === "object"
                                            ? event.value
                                            : event;
                                    if (value !== undefined) {
                                        speakRate.Set(normalizeRate(value));
                                        changed.Fire();
                                    }
                                }),
                            })
                        ),
                        ui.settingsRow(
                            {
                                id: "voice",
                                title: "Voice",
                                description: voicesLoaded
                                    ? "The installed system voice used for Read aloud."
                                    : "Loading installed voices…",
                            },
                            ui.select({
                                value: String(speakVoice.Get() || ""),
                                options: voiceOptions,
                                placeholder: "System default",
                                disabled: !voicesLoaded,
                                onChange: view.Handler((event) => {
                                    const value =
                                        event && typeof event === "object"
                                            ? event.value
                                            : event;
                                    if (typeof value === "string") {
                                        speakVoice.Set(value);
                                        changed.Fire();
                                    }
                                }),
                            })
                        ),
                    ]),
                ]);
            }
        );
    }

    ctx.AddSettingsPage({
        id: "tts",
        title: "TTS helper",
        description: "System speech rate and voice for Read aloud",
        icon: "checklist",
        entries: [
            { id: "rate", title: "Speech rate" },
            { id: "voice", title: "Voice" },
        ],
        render: (view) => renderSettings(view),
    });

    ctx.AddCommand({
        id: "settings",
        title: "TTS helper: settings",
        description: "Choose the Read aloud speech rate and voice",
        keywords: "tts read aloud speech rate speed voice settings",
        group: "TTS helper",
        section: "general",
        run: () => {
            Layout.OpenSettings("tts");
        },
    });

    // Right-click menu on a timeline message: read it or stop.
    ctx.AddMenuItem({
        menu: "session.message",
        id: "read-aloud",
        title: "Read aloud",
        order: 100,
        run: (messageId, context) => {
            const text =
                context && typeof context.text === "string" ? context.text.trim() : "";
            if (text) {
                void speak(text, messageId ?? null);
                return;
            }
            const sessionId =
                (context && context.sessionId) ||
                (Sessions.Routed() ? Sessions.Routed().id : undefined);
            if (sessionId && messageId) {
                void speakMessage(sessionId, messageId);
            } else {
                Toast.Info("Read aloud", "There is no text to read.");
            }
        },
    });

    ctx.AddMenuItem({
        menu: "session.message",
        id: "stop-speaking",
        title: "Stop speaking",
        order: 110,
        run: () => {
            stopSpeaking();
        },
    });

    // A Read aloud / Stop control under every assistant turn.
    ctx.AddSlot({
        id: "read-aloud",
        at: "session.message.footer",
        order: 50,
        render: (view, props) => {
            const messageId = props.messageId;
            if (!messageId) {
                return null;
            }
            const active = speakingId === messageId;
            return view.Memo(
                "tts-footer:" + messageId,
                changed.Version() + ":" + (active ? "1" : "0"),
                () =>
                    ui.button({
                        text: active ? "Stop speaking" : "Read aloud",
                        size: "small",
                        variant: "ghost-muted",
                        onPress: view.Handler(() => {
                            if (speakingId === messageId) {
                                stopSpeaking();
                                return;
                            }
                            void speakMessage(props.sessionId, messageId);
                        }),
                    })
            );
        },
    });
});
