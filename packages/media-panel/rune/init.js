// Media: the session's images, videos, files and links, beside the conversation.
//
// The Rune half of ../src/gui.tsx. It reads the same transcript the Electron panel reads — the
// newest page of the session's messages from the server — and lists it in three tabs. Thumbnails
// are not drawn here yet: a tile is the file's type icon, its name and what it is. Everything else
// works: reveal in the file manager, open a link, jump back to the message it came from.
//
// The plugin's id is `jakedowns-media`, not `media`: an installed plugin may not take an id the
// app could ship (docs/rune-variants.md).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

/**
 * One thing a message carried.
 * @typedef {object} Item
 * @property {string} key
 * @property {"image" | "video" | "audio" | "file"} kind
 * @property {string} name
 * @property {string} mime
 * @property {string | undefined} path
 * @property {string | undefined} url
 * @property {string | undefined} thumb
 * @property {string | undefined} messageId
 * @property {number} createdAt
 */

/**
 * A link a message's text named.
 * @typedef {object} Link
 * @property {string} url
 * @property {string} domain
 * @property {string} path
 * @property {string | undefined} messageId
 * @property {number} createdAt
 */

const PAGE = 10;
const PAGE_LINKS = 50;
/** One page of the transcript, newest first: the same window the Electron half starts with. */
const WINDOW = 200;

// Frozen props: the host decodes a frozen object once and copies the node after that.
const WEAK = Object.freeze({ size: 11.5, color: "text-weak" });
const STRONG = Object.freeze({ size: 13, weight: "semibold" });
const NAME = Object.freeze({ size: 12.5, weight: "medium", wrap: true });
const HINT = Object.freeze({ size: 11, color: "text-weaker" });
const ROW = Object.freeze({ gap: 6, align: "center", py: 5 });
const GROW = Object.freeze({ gap: 2, grow: 1, minW: 0 });
const TILE = Object.freeze({ gap: 3, minW: 0, w: "full", cursor: "pointer", role: "button", focusable: true });
const CAPTION = Object.freeze({ size: 10.5, color: "text-weak", maxLines: 1 });
const FALLBACK = Object.freeze({
    w: "full",
    h: 84,
    radius: 8,
    align: "center",
    justify: "center",
    fill: "surface-1",
    border: "border-weak",
    borderWidth: 1,
});

const IMAGE = ["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "svg", "bmp", "tif", "tiff"];
const VIDEO = ["mp4", "mov", "webm", "mkv", "avi", "m4v"];
const AUDIO = ["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus"];

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'\x60]+/gi;

/** @param {string} value */
function tail(value) {
    const cut = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
    return value.slice(cut + 1);
}

/** @param {string} name */
function extension(name) {
    const base = tail(name.split(/[?#]/)[0]);
    const dot = base.lastIndexOf(".");
    return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

/**
 * @param {string} mime
 * @param {string} name
 * @returns {"image" | "video" | "audio" | "file"}
 */
function kindOf(mime, name) {
    const declared = String(mime || "").toLowerCase();
    const ext = extension(name);
    if (declared.startsWith("image/") || (declared === "" || declared === "application/octet-stream") && IMAGE.includes(ext)) {
        return "image";
    }
    if (declared.startsWith("video/") || (declared === "" || declared === "application/octet-stream") && VIDEO.includes(ext)) {
        return "video";
    }
    if (declared.startsWith("audio/") || (declared === "" || declared === "application/octet-stream") && AUDIO.includes(ext)) {
        return "audio";
    }
    return "file";
}

/**
 * A local path, from a `file://` URI or an absolute name. The host engine has no URL class, so
 * the scheme is taken off by hand.
 * @param {string | undefined} value
 * @returns {string | undefined}
 */
function pathOf(value) {
    if (!value) {
        return undefined;
    }
    if (value.startsWith("file://")) {
        const rest = value.slice("file://".length);
        const path = rest.startsWith("/") ? rest : "/" + rest.replace(/^[^/]*/, "");
        try {
            return decodeURIComponent(path);
        } catch (error) {
            return path;
        }
    }
    if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) {
        return value;
    }
    return undefined;
}

/** @param {string} value */
function isAbsolute(value) {
    return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

/** @param {string} value */
function trimUrl(value) {
    let out = value;
    for (;;) {
        const last = out.slice(-1);
        if (last === "" || !".,;:!?'\"".includes(last)) {
            return out;
        }
        out = out.slice(0, -1);
    }
}

/**
 * @param {any} part
 * @param {number} at
 * @param {string | undefined} messageId
 * @param {Item[]} out
 */
function addFile(part, at, messageId, out) {
    if (!part || typeof part !== "object") {
        return;
    }
    const source = part.source && typeof part.source === "object" ? part.source : undefined;
    const sourceUri = source && source.type === "uri" ? source.uri : undefined;
    const rawUri = part.uri || part.url;
    const declaredName = part.name || part.filename || part.fileName || "";
    const path = pathOf(sourceUri) || pathOf(rawUri) || (isAbsolute(declaredName) ? declaredName : undefined);
    const mime = String(part.mime || part.mediaType || "").toLowerCase();
    const name = (path ? tail(path) : "") || declaredName || (rawUri ? tail(rawUri) : "") || "Attachment";
    const kind = kindOf(mime, name);
    const key = path ? "path:" + path : rawUri ? "url:" + rawUri : "inline:" + mime + ":" + name;
    // What Images.Load can read: inline bytes, a server media ref, or an http(s) URL.
    const inline = typeof part.data === "string" ? part.data : typeof rawUri === "string" && rawUri.startsWith("data:") ? rawUri : undefined;
    let thumb;
    if (inline) {
        thumb = inline.startsWith("data:") ? inline : "data:" + (mime || "application/octet-stream") + ";base64," + inline;
    } else if (typeof rawUri === "string" && rawUri.startsWith("media:")) {
        thumb = "/api/experimental/media/" + rawUri.slice("media:".length);
    } else if (typeof rawUri === "string" && (rawUri.startsWith("http://") || rawUri.startsWith("https://"))) {
        thumb = rawUri;
    }
    out.push({
        key,
        kind,
        name,
        mime,
        path,
        url: typeof rawUri === "string" ? rawUri : sourceUri,
        thumb,
        messageId,
        createdAt: at,
    });
}

/**
 * @param {string} text
 * @param {number} at
 * @param {string | undefined} messageId
 * @param {Link[]} out
 */
function linksFromText(text, at, messageId, out) {
    const matches = text.match(URL_PATTERN) || [];
    for (const match of matches) {
        const url = trimUrl(match);
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            continue;
        }
        let host = "";
        try {
            host = url.slice(url.indexOf("//") + 2).split("/")[0];
        } catch (error) {
            host = "";
        }
        const path = url.slice(url.indexOf("//") + 2 + host.length) || "/";
        out.push({ url, domain: host, path, messageId, createdAt: at });
    }
}

/**
 * @param {any} part
 * @param {number} at
 * @param {string | undefined} messageId
 * @param {Item[]} items
 * @param {Link[]} links
 */
function collectPart(part, at, messageId, items, links) {
    if (!part || typeof part !== "object") {
        return;
    }
    const type = part.type;
    if (type === "reasoning") {
        return;
    }
    if (type === "text" || (type == null && typeof part.text === "string")) {
        if (typeof part.text === "string") {
            linksFromText(part.text, at, messageId, links);
        }
        return;
    }
    if (type === "file" || type === "image" || type === "video" || type === "audio" || type === "document") {
        addFile(part, at, messageId, items);
        return;
    }
    if (type === "tool") {
        const state = part.state && typeof part.state === "object" ? part.state : {};
        const content = Array.isArray(state.content) ? state.content : [];
        for (const entry of content) {
            if (!entry || typeof entry !== "object") {
                continue;
            }
            if (entry.type === "text") {
                if (typeof entry.text === "string") {
                    linksFromText(entry.text, at, messageId, links);
                }
            } else if (entry.type === "file") {
                addFile(entry, at, messageId, items);
            } else {
                collectPart(entry, at, messageId, items, links);
            }
        }
        return;
    }
    if (typeof part.text === "string") {
        linksFromText(part.text, at, messageId, links);
    }
    if (part.data != null || part.uri != null || part.mime != null) {
        addFile(part, at, messageId, items);
    }
    const nested = Array.isArray(part.content) ? part.content : [];
    for (const entry of nested) {
        collectPart(entry, at, messageId, items, links);
    }
}

/**
 * @param {any} message
 * @param {Item[]} items
 * @param {Link[]} links
 */
function collectMessage(message, items, links) {
    if (!message || typeof message !== "object") {
        return;
    }
    const at = (message.time && message.time.created) || 0;
    const messageId = typeof message.id === "string" ? message.id : undefined;
    if (typeof message.text === "string") {
        linksFromText(message.text, at, messageId, links);
    }
    const files = Array.isArray(message.files) ? message.files : [];
    for (const file of files) {
        addFile(file, at, messageId, items);
    }
    const content = Array.isArray(message.content) ? message.content : [];
    for (const part of content) {
        collectPart(part, at, messageId, items, links);
    }
    const parts = Array.isArray(message.parts) ? message.parts : [];
    for (const part of parts) {
        collectPart(part, at, messageId, items, links);
    }
}

/**
 * @param {Item[]} items
 * @returns {Item[]}
 */
function newestFirst(items) {
    /** @type {Record<string, boolean>} */
    const seen = {};
    const out = [];
    items.sort((a, b) => b.createdAt - a.createdAt);
    for (const item of items) {
        if (seen[item.key]) {
            continue;
        }
        seen[item.key] = true;
        out.push(item);
    }
    return out;
}

/**
 * @param {Link[]} links
 * @returns {Link[]}
 */
function uniqueLinks(links) {
    /** @type {Record<string, boolean>} */
    const seen = {};
    const out = [];
    links.sort((a, b) => b.createdAt - a.createdAt);
    for (const link of links) {
        if (seen[link.url]) {
            continue;
        }
        seen[link.url] = true;
        out.push(link);
    }
    return out;
}

/** @param {string} name */
function iconFor(name) {
    return "file:" + name;
}

/** @param {string} kind */
function kindLabel(kind) {
    if (kind === "image") {
        return "Image";
    }
    if (kind === "video") {
        return "Video";
    }
    if (kind === "audio") {
        return "Audio";
    }
    return "File";
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Images = ctx.GetService("Images");
    const Sessions = ctx.GetService("Sessions");
    const System = ctx.GetService("System");
    const Timeline = ctx.GetService("Timeline");
    const Dialog = ctx.GetService("Dialog");
    const Store = ctx.GetService("Store");

    /** Grid or list; kept in the store so the choice survives a reload. */
    const prefsStore = Store.Value("prefs", { mode: "grid" });

    /** @returns {"grid" | "list"} */
    function mode() {
        const prefs = prefsStore.Get();
        return prefs && prefs.mode === "list" ? "list" : "grid";
    }

    /** @param {"grid" | "list"} next */
    function setMode(next) {
        if (mode() === next) {
            return;
        }
        prefsStore.Set({ ...prefsStore.Get(), mode: next });
        changed.Fire();
    }

    const changed = ctx.CreateSignal();
    /** @type {"media" | "files" | "links"} */
    let tab = "media";
    let mediaLimit = PAGE;
    let fileLimit = 50;
    let linkLimit = PAGE_LINKS;

    Sessions.Changed.Connect(() => {
        changed.Fire();
    });
    Timeline.Changed.Connect(() => {
        changed.Fire();
    });

    /** @type {Record<string, ImageId | null | undefined>} */
    const thumbCache = {};

    /**
     * The decoded thumbnail for an item, shared by source: the same image named twice is one
     * decode. Undefined when the item has no image source.
     * @param {Item} item
     * @returns {ImageId | null | undefined}
     */
    function thumbFor(item) {
        if (item.kind !== "image" || !item.thumb) {
            return undefined;
        }
        if (item.thumb in thumbCache) {
            return thumbCache[item.thumb];
        }
        const image = Images.Load(item.thumb, { maxSize: 96 });
        thumbCache[item.thumb] = image;
        return image;
    }

    /**
     * The thumbnail of a row: the picture when it decodes, the file's type icon otherwise.
     * @param {Item} item
     * @returns {UiNode}
     */
    function thumbNode(item) {
        const image = thumbFor(item);
        if (!image) {
            return ui.icon(iconFor(item.name));
        }
        return ui.image({ image, w: 34, h: 34, radius: 7, fit: "cover" });
    }

    /**
     * The statuses of the thumbnails a page draws. Inside a memo this is how a landing image
     * reaches the render: the memo's version changes when a decode finishes.
     * @param {Item[]} items
     */
    function thumbKey(items) {
        let key = "";
        for (const item of items) {
            const image = thumbFor(item);
            if (image) {
                key += String(Images.State(image).status).slice(0, 1);
            }
        }
        return key;
    }

    /** @type {Record<string, ImageId | null | undefined>} */
    const bigCache = {};

    /**
     * The full-size picture for the lightbox, decoded once per source.
     * @param {Item} item
     * @returns {ImageId | null | undefined}
     */
    function bigFor(item) {
        if (item.kind !== "image" || !item.thumb) {
            return undefined;
        }
        if (item.thumb in bigCache) {
            return bigCache[item.thumb];
        }
        const image = Images.Load(item.thumb, { maxSize: 1600 });
        bigCache[item.thumb] = image;
        return image;
    }

    /**
     * One answer split into the three lists the tabs show.
     * @param {{ items: Item[], links: Link[] }} found
     * @returns {{ media: Item[], files: Item[], links: Link[] }}
     */
    function splitMedia(found) {
        /** @type {Item[]} */
        const media = [];
        /** @type {Item[]} */
        const files = [];
        for (const item of newestFirst(found.items)) {
            if (item.kind === "file") {
                files.push(item);
            } else {
                media.push(item);
            }
        }
        return { media, files, links: uniqueLinks(found.links) };
    }

    /** @param {string} sid @param {number} index */
    function openLightbox(sid, index) {
        Dialog.Open("lightbox", { sessionId: sid, index });
    }

    /** @param {string} status */
    function statusLetter(status) {
        return String(status || "?").slice(0, 1);
    }

    /**
     * One tile of the media grid: the picture with its name under it. A press opens the
     * lightbox, as a row does.
     * @param {View} view @param {string} sid @param {Item} item @param {number} index
     * @returns {UiNode}
     */
    function gridTile(view, sid, item, index) {
        const image = thumbFor(item);
        const picture = image
            ? ui.image({ image, w: "full", h: 84, radius: 8, fit: "cover" })
            : ui.col(FALLBACK, [ui.icon(iconFor(item.name))]);
        return ui.col(TILE, { key: item.key, onPress: view.Handler(() => openLightbox(sid, index)) }, [
            picture,
            ui.text(item.name, CAPTION),
        ]);
    }

    /**
     * One row of the media list.
     * @param {View} view @param {string} sid @param {Item} item @param {number} index
     * @returns {UiNode}
     */
    function listMediaRow(view, sid, item, index) {
        return ui.row(
            ROW,
            { key: item.key, cursor: "pointer", role: "button", focusable: true, onPress: view.Handler(() => openLightbox(sid, index)) },
            [
                thumbNode(item),
                ui.col(GROW, [
                    ui.text(item.name, NAME),
                    ui.text(kindLabel(item.kind) + " · " + (item.path || item.url || ""), HINT),
                ]),
                ui.button({
                    text: "Reveal",
                    size: "small",
                    variant: "ghost-muted",
                    onPress: view.Handler(() => reveal(item)),
                }),
                ui.button({
                    text: "Chat",
                    size: "small",
                    variant: "ghost-muted",
                    onPress: view.Handler(() => jump(sid, item.messageId)),
                }),
            ]
        );
    }

    /**
     * The routed session, or the one the panel's tab opened on.
     * @param {{ sessionId?: string }} props
     */
    function sessionFor(props) {
        if (props && typeof props.sessionId === "string" && props.sessionId !== "") {
            return props.sessionId;
        }
        const routed = Sessions.Routed();
        return routed && routed.id ? routed.id : undefined;
    }

    let readKey = "";
    /** @type {{ ready: boolean, items: Item[], links: Link[], error: string | undefined, generation: number }} */
    let readValue = { ready: false, items: [], links: [], error: undefined, generation: -1 };

    /**
     * The newest page of a session's messages, parsed once per answer.
     * @param {string} sid
     * @param {number} version
     */
    function read(sid, version) {
        const res = Server.Resource(`/api/session/${Server.EncodeUri(sid)}/message?limit=${WINDOW}&order=desc`, version, true);
        const key = sid + ":" + res.status + ":" + res.generation;
        if (key === readKey) {
            return readValue;
        }
        /** @type {Item[]} */
        const items = [];
        /** @type {Link[]} */
        const links = [];
        if (res.status !== "ready") {
            readKey = key;
            readValue = { ready: false, items, links, error: res.error, generation: res.generation };
            return readValue;
        }
        const listed = res.items || [];
        for (const entry of listed) {
            if (typeof entry.text !== "string" || entry.text === "") {
                continue;
            }
            try {
                collectMessage(JSON.parse(entry.text), items, links);
            } catch (error) {
                // A message the parser cannot read is skipped, not fatal to the panel.
            }
        }
        readKey = key;
        readValue = { ready: true, items, links, error: undefined, generation: res.generation };
        return readValue;
    }

    /** @param {Item} item */
    function reveal(item) {
        if (item.path) {
            System.Reveal(item.path);
        } else if (item.url && (item.url.startsWith("http://") || item.url.startsWith("https://"))) {
            System.OpenExternal(item.url);
        }
    }

    /** @param {string} sid @param {string | undefined} messageId */
    function jump(sid, messageId) {
        if (messageId) {
            Timeline.ScrollToMessage(sid, messageId, { highlight: true });
        }
    }

    ctx.AddCommand({
        id: "open",
        title: "Media: open the panel",
        description: "Images, files and links from this session",
        keywords: "media images videos files links attachments",
        group: "Media",
        section: "navigation",
        bind: "mod+shift+m",
        run: () => {
            ctx.GetService("Layout").TogglePanel("main");
        },
    });

    ctx.AddDialog({
        id: "lightbox",
        title: "Media",
        size: "x-large",
        render: (view, props) => {
            const data = (props && props.data) || {};
            const sid = typeof data.sessionId === "string" ? data.sessionId : "";
            if (sid === "") {
                return ui.col({ pad: 12 }, [ui.text("Nothing to show.", WEAK)]);
            }
            const found = read(sid, changed.Version());
            const lists = splitMedia(found);
            const media = lists.media;
            if (media.length === 0) {
                return ui.col({ pad: 12 }, [ui.text("No media to show.", WEAK)]);
            }
            const index = Math.max(0, Math.min(media.length - 1, Number(data.index) || 0));
            const item = media[index];
            const image = bigFor(item);
            const status = image ? statusLetter(Images.State(image).status) : "-";
            return view.Memo("lightbox", sid + ":" + index + ":" + found.generation + ":" + status, () => {
                /** @type {UiNode[]} */
                const children = [];
                if (image) {
                    children.push(ui.image({ image, w: "full", h: 420, fit: "contain", preview: true, label: item.name }));
                } else if (item.kind === "video" && item.thumb && !item.thumb.startsWith("data:")) {
                    children.push(ui.video({ src: item.thumb, controls: true, h: 380, radius: 8 }));
                } else {
                    children.push(ui.col(FALLBACK, [ui.icon(iconFor(item.name), { size: 42 })]));
                }
                children.push(
                    ui.row({ align: "center", gap: 8 }, [
                        ui.text(item.name, { size: 14, weight: "semibold" }),
                        ui.spacer({}),
                        ui.text(index + 1 + " / " + media.length, WEAK),
                    ])
                );
                children.push(ui.text(kindLabel(item.kind) + " · " + (item.path || item.url || ""), HINT));
                /** @type {UiNode[]} */
                const actions = [];
                actions.push(
                    ui.button({
                        text: "Previous",
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => openLightbox(sid, (index - 1 + media.length) % media.length)),
                    })
                );
                actions.push(
                    ui.button({
                        text: "Next",
                        size: "small",
                        variant: "ghost",
                        onPress: view.Handler(() => openLightbox(sid, (index + 1) % media.length)),
                    })
                );
                actions.push(ui.spacer({}));
                actions.push(
                    ui.button({
                        text: "Reveal",
                        size: "small",
                        variant: "neutral",
                        onPress: view.Handler(() => reveal(item)),
                    })
                );
                const link = item.url;
                if (link && (link.startsWith("http://") || link.startsWith("https://"))) {
                    actions.push(
                        ui.button({
                            text: "Open",
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => System.OpenExternal(link)),
                        })
                    );
                }
                if (item.messageId) {
                    actions.push(
                        ui.button({
                            text: "Jump to chat",
                            size: "small",
                            variant: "ghost",
                            onPress: view.Handler(() => {
                                Dialog.Close();
                                jump(sid, item.messageId);
                            }),
                        })
                    );
                }
                children.push(ui.row({ align: "center", gap: 6 }, actions));
                return ui.col({ w: "full", h: "full", gap: 8, pad: 12, scrollY: true }, children);
            });
        },
    });

    ctx.AddPanel({
        id: "main",
        title: "Media",
        description: "Images, files and links from this session",
        icon: "photo",
        order: 125,
        width: 380,
        render: (view, props) => {
            const sid = sessionFor(props);
            if (!sid) {
                return ui.col({ w: "full", h: "full", pad: 12, gap: 6 }, [
                    ui.text("Media", { size: 15, weight: "semibold" }),
                    ui.text("Open a session to see its media.", WEAK),
                ]);
            }
            // Parsed and decoded before the memo so the memo's version can carry the
            // image states: a thumbnail that lands changes the version and redraws.
            const found = read(sid, changed.Version());
            const lists = splitMedia(found);
            const media = lists.media;
            const files = lists.files;
            const links = lists.links;
            const viewMode = mode();
            const thumbs =
                thumbKey(media.slice(0, mediaLimit)) + "|" + thumbKey(files.slice(0, fileLimit));
            const version =
                `${changed.Version()}:${sid}:${found.generation}:${tab}:${viewMode}:${prefsStore.Version()}:${mediaLimit}:${fileLimit}:${linkLimit}:${thumbs}`;
            return view.Memo(`media-${sid}`, version, () => {

                /** @type {UiNode[]} */
                const children = [];
                children.push(
                    ui.row({ align: "center", gap: 8 }, [
                        ui.text("Media", { size: 15, weight: "semibold" }),
                        ui.text(`${media.length} media · ${files.length} files · ${links.length} links`, WEAK),
                        ui.spacer({}),
                        ui.button({
                            text: "Grid",
                            size: "small",
                            variant: tab === "media" && viewMode === "grid" ? "neutral" : "ghost",
                            onPress: view.Handler(() => setMode("grid")),
                        }),
                        ui.button({
                            text: "List",
                            size: "small",
                            variant: tab === "media" && viewMode === "list" ? "neutral" : "ghost",
                            onPress: view.Handler(() => setMode("list")),
                        }),
                        ui.button({
                            text: "Refresh",
                            size: "small",
                            variant: "ghost-muted",
                            onPress: view.Handler(() => {
                                changed.Fire();
                            }),
                        }),
                    ])
                );

                children.push(
                    ui.row({ align: "center", gap: 4 }, [
                        ui.button({
                            text: `Media ${media.length}`,
                            size: "small",
                            variant: tab === "media" ? "neutral" : "ghost",
                            onPress: view.Handler(() => {
                                tab = "media";
                                changed.Fire();
                            }),
                        }),
                        ui.button({
                            text: `Files ${files.length}`,
                            size: "small",
                            variant: tab === "files" ? "neutral" : "ghost",
                            onPress: view.Handler(() => {
                                tab = "files";
                                changed.Fire();
                            }),
                        }),
                        ui.button({
                            text: `Links ${links.length}`,
                            size: "small",
                            variant: tab === "links" ? "neutral" : "ghost",
                            onPress: view.Handler(() => {
                                tab = "links";
                                changed.Fire();
                            }),
                        }),
                    ])
                );
                children.push(ui.divider({}));

                if (!found.ready) {
                    children.push(
                        ui.row({ align: "center", gap: 8 }, [
                            ui.loader({ size: 14 }),
                            ui.text(found.error ? String(found.error) : "Reading messages…", WEAK),
                        ])
                    );
                    return ui.col({ w: "full", h: "full", gap: 8, pad: 10 }, children);
                }

                if (tab === "media") {
                    if (media.length === 0) {
                        children.push(ui.text("No images, videos, or audio yet.", WEAK));
                    }
                    const shown = media.slice(0, mediaLimit);
                    if (viewMode === "grid") {
                        /** @type {UiNode[]} */
                        const tiles = [];
                        for (let index = 0; index < shown.length; index += 1) {
                            tiles.push(gridTile(view, sid, shown[index], index));
                        }
                        children.push(ui.col({ cols: 3, gap: 6, w: "full" }, tiles));
                    } else {
                        for (let index = 0; index < shown.length; index += 1) {
                            children.push(listMediaRow(view, sid, shown[index], index));
                        }
                    }
                    if (media.length > mediaLimit) {
                        children.push(
                            ui.button({
                                text: `Show ${media.length - mediaLimit} more`,
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    mediaLimit += PAGE;
                                    changed.Fire();
                                }),
                            })
                        );
                    }
                }

                if (tab === "files") {
                    if (files.length === 0) {
                        children.push(ui.text("No files yet.", WEAK));
                    }
                    for (const item of files.slice(0, fileLimit)) {
                        children.push(
                            ui.row(ROW, [
                                thumbNode(item),
                                ui.col(GROW, [
                                    ui.text(item.name, NAME),
                                    ui.text(item.path || item.url || item.mime, HINT),
                                ]),
                                ui.button({
                                    text: "Reveal",
                                    size: "small",
                                    variant: "ghost-muted",
                                    onPress: view.Handler(() => {
                                        reveal(item);
                                    }),
                                }),
                            ])
                        );
                    }
                    if (files.length > fileLimit) {
                        children.push(
                            ui.button({
                                text: `Show ${files.length - fileLimit} more`,
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    fileLimit += 50;
                                    changed.Fire();
                                }),
                            })
                        );
                    }
                }

                if (tab === "links") {
                    if (links.length === 0) {
                        children.push(ui.text("No links yet.", WEAK));
                    }
                    for (const link of links.slice(0, linkLimit)) {
                        children.push(
                            ui.row(ROW, [
                                ui.col(GROW, [
                                    ui.text(link.domain, NAME),
                                    ui.text(link.path, HINT),
                                ]),
                                ui.button({
                                    text: "Open",
                                    size: "small",
                                    variant: "ghost-muted",
                                    onPress: view.Handler(() => {
                                        System.OpenExternal(link.url);
                                    }),
                                }),
                                ui.button({
                                    text: "Chat",
                                    size: "small",
                                    variant: "ghost-muted",
                                    onPress: view.Handler(() => {
                                        jump(sid, link.messageId);
                                    }),
                                }),
                            ])
                        );
                    }
                    if (links.length > linkLimit) {
                        children.push(
                            ui.button({
                                text: `Show ${links.length - linkLimit} more`,
                                size: "small",
                                variant: "ghost",
                                onPress: view.Handler(() => {
                                    linkLimit += PAGE_LINKS;
                                    changed.Fire();
                                }),
                            })
                        );
                    }
                }

                return ui.col({ w: "full", h: "full", gap: 6, pad: 10, scrollY: true }, children);
            });
        },
    });
});
