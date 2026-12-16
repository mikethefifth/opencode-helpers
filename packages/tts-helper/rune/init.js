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

    const changed = ctx.CreateSignal();
    /** @type {string | null} */
    let speakingId = null;
    let generation = 0;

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
        let completed = false;
        try {
            completed = await Audio.SpeakAsync(body);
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
