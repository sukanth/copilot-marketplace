"use strict";

const $ = id => document.getElementById(id);
const key = document.querySelector('meta[name="desk-key"]').content;
const builtIn = [
    { name: "Inbox", query: "in:inbox", icon: "inbox" }, { name: "Unread", query: "in:inbox is:unread", icon: "mail" },
    { name: "Starred", query: "is:starred", icon: "star" }, { name: "Important", query: "is:important", icon: "flag" },
];
const snippetsText = ["Thanks — got it!", "Sounds good, I'll take a look today.", "Can we discuss this in our next 1:1?"];
const goalMs = 5 * 60_000;

let status, retired = false, configuring = false, busy = false, polling = false, lastRefresh = 0;
let view = "catchup", queue = builtIn[0], saved = [], userLabels = [];
let threads = [], selected = new Set(), activeId, conversation, nextPage, listLoading = false, listVersion = 0, threadVersion = 0, listError;
let attention, cleanupData, cleanupLoading = false, cleanupVersion = 0, cleanupError, senderPick = new Set(), openMenu;
/** Open "all emails from this sender" drawer in Clean up (independent of the Unread / Already read / All tab). */
let ml;
let lastAction = null, purgeSeen = 0, viewSeq;
let counts, countsAt = 0, countsTimer, cuQueue = Promise.resolve(), cuPending = 0, attentionFilter = "all", cleanupTab = "unread", cleanupJob;
const primaryQuery = "in:inbox category:primary is:unread";
const categoryQueues = [
    { key: "primary", name: "Primary", query: primaryQuery, icon: "person" },
    { key: "promotions", name: "Promotions", query: "category:promotions is:unread", icon: "tag" },
    { key: "social", name: "Social", query: "category:social is:unread", icon: "users" },
    { key: "updates", name: "Updates", query: "category:updates is:unread", icon: "bell" },
    { key: "forums", name: "Forums", query: "category:forums is:unread", icon: "users" },
];
// Labels for Catch up follow the server's single catchupAction setting (catchup.mjs).
const actionVerbs = {
    read: { done: "Mark read", group: "Mark group read", all: "Mark all read", past: "marked read", icon: "mailOpen", note: " It stays in your inbox." },
    archive: { done: "Archive", group: "Mark read & archive", all: "Archive all", past: "archived", icon: "archive", note: "" },
    unread: { done: "Mark unread", group: "Mark group unread", all: "Mark all unread", past: "marked unread", icon: "mail", note: "" },
};
const verbs = () => actionVerbs[cu.plan?.catchupAction] ?? actionVerbs.read;
const cu = {};

/* ---------- small DOM helpers ---------- */
const NS = "http://www.w3.org/2000/svg";
const paths = {
    zap: "M13 2 4 14h7l-1 8 9-12h-7z", radar: "M12 3a9 9 0 1 0 9 9 M12 7.5a4.5 4.5 0 1 0 4.5 4.5 M12 12l6.5-6.5",
    broom: "M15 3l6 6-7.5 7.5-6-6z M7.5 10.5 3 21l10.5-4.5", inbox: "M3 13h5l2 3h4l2-3h5 M5.5 5h13L21 13v6H3v-6z",
    mail: "M3 6h18v12H3z M3 7l9 6 9-6", star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z",
    flag: "M5 21V4 M5 4h11l-2 4 2 4H5", search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4",
    refresh: "M20 12a8 8 0 1 1-2.3-5.7 M20 4v5h-5", lock: "M6 11h12v10H6z M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11",
    archive: "M3 4h18v4H3z M5 8v12h14V8 M10 12h4", check: "M5 12.5l4.5 4.5L19 7.5", trash: "M4 7h16 M9.5 7V4h5v3 M6 7l1 13h10l1-13",
    tag: "M3 12V3h9l9 9-9 9z M7.5 7.5h.01", reply: "M9 14l-5-5 5-5 M4 9h10a6 6 0 0 1 6 6v4", more: "M5 12h.01 M12 12h.01 M19 12h.01",
    crown: "M3 18h18 M4 8l4 4 4-7 4 7 4-4-2 10H6z", undo: "M9 14L4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3",
    clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7.5V12l3 2", open: "M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6",
    chevron: "M9 6l6 6-6 6", down: "M6 9l6 6 6-6", shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
    shieldCheck: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M8.5 12l2.5 2.5 4.5-4.5", calendar: "M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4",
    bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z M10 21h4", truck: "M2 6h12v10H2z M14 10h4l3 3v3h-7 M6 19.5h.01 M17 19.5h.01",
    receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6", users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2.5 21a6.5 6.5 0 0 1 13 0 M16 3.5a4 4 0 0 1 0 7.5 M21.5 21a6.5 6.5 0 0 0-4-6",
    list: "M8 6h13 M8 12h13 M8 18h13 M3.5 6h.5 M3.5 12h.5 M3.5 18h.5",
    person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0", grid: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
    sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z",
    send: "M4 12l16-8-6 16-2.5-5.5z M11.5 14.5 20 4", mailOpen: "M3 9l9-6 9 6v11H3z M3 9l9 6 9-6", x: "M6 6l12 12 M18 6 6 18",
    help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9.5 9.2a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1 1-1.1 1.8 M12 17h.01",
    keyboard: "M3 6h18v12H3z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10", edit: "M4 20h4L19 9l-4-4L4 16z", plus: "M12 5v14 M5 12h14",
    unsubscribe: "M3 6h18v12H3z M3 7l9 6 9-6 M16 16l5 5 M21 16l-5 5", arrowRight: "M5 12h14 M13 6l6 6-6 6", pull: "M12 19V5 M6 11l6-6 6 6",
};
function icon(name) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("icon");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", paths[name]);
    svg.append(path);
    return svg;
}
function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    if (className) element.className = className;
    return element;
}
function el(tag, className, ...children) {
    const element = node(tag, undefined, className);
    element.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return element;
}
function btn(label, { icon: name, kbd, cls, title, onClick, iconOnly, disabled, pressed, busy: forced } = {}) {
    const button = node("button", undefined, iconOnly ? `icon-btn ${cls ?? ""}` : cls);
    button.type = "button";
    if (name) button.append(icon(name));
    if (iconOnly) button.setAttribute("aria-label", label); else button.append(node("span", label));
    if (kbd && !iconOnly) button.append(node("kbd", kbd));
    button.title = title ?? (kbd ? `${label} (${kbd})` : label);
    if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
    button.dataset.label = label;
    button.dataset.disabled = String(Boolean(disabled));
    if (onClick) button.onclick = event => {
        event.stopPropagation();
        if (button.dataset.busy === "true") return;
        clickText = undefined; clicking = true;
        let result;
        try { result = onClick(event); } finally { clicking = false; }
        if (result && typeof result.then === "function") trackBusy(button, result);
    };
    button.disabled = Boolean(disabled);
    if (forced) { button.dataset.forced = "true"; setButtonBusy(button, forced); }
    return button;
}

/* ---------- busy feedback: button spinners, top progress bar, "working" chip ---------- */
// A clicked button stays busy until its handler's promise settles. Entries are matched by label + row, so the
// spinner survives re-renders of the same row but never jumps to a different card or row.
const busyEntries = new Set();
let inflight = 0, opNote = "", clicking = false, clickText;
const rowSelector = ".thread, .sender, .group, .sm-row, .card, .item, .rule, .notice-card, .sm-head, .sm-toolbar, .reader-head, .composer";
const anchorOf = button => {
    const row = button.closest(rowSelector);
    return row ? `${row.className}|${(row.querySelector(".who span, .text strong, h2, strong")?.textContent ?? "").trim().slice(0, 160)}` : "";
};
const busyVerbs = [[/unread/i, "Marking unread…"], [/^Mark/i, "Marking read…"], [/^Archive/i, "Archiving…"], [/Trash|Clean up|Delete|^Run$/i, "Counting…"],
    [/^Send/i, "Sending…"], [/^Save/i, "Saving…"], [/^Undo/i, "Undoing…"], [/^Summarize/i, "Summarizing…"], [/^Load|^Retry/i, "Loading…"],
    [/^Not spam/i, "Moving to inbox…"], [/^Refresh/i, "Refreshing…"], [/^Continue with Google/i, "Opening Google…"], [/Unsubscribe|^Open/i, "Opening…"],
    [/^Select all/i, "Selecting…"], [/catch-up|^Finish/i, "Loading…"], [/^Auto-file|rule/i, "Saving…"], [/^Star|^Unstar|^Later/i, "Saving…"],
    [/^Needs you/i, "Moving…"], [/^Lock/i, "Locking…"]];
const busyLabel = label => busyVerbs.find(([pattern]) => pattern.test(label))?.[1] ?? "Working…";
function setButtonBusy(button, text) {
    const label = button.querySelector(":scope > span:not(.spinner)");
    if (button.dataset.busy !== "true") {
        button.dataset.busy = "true";
        button.setAttribute("aria-busy", "true");
        button.disabled = true;
        button.querySelector(":scope > svg")?.setAttribute("hidden", "");
        button.prepend(node("span", "", "spinner"));
        if (label) label.dataset.orig = label.textContent;
        button.dataset.origTitle = button.title;
    }
    if (label) label.textContent = text; else button.title = text;
}
function clearButtonBusy(button) {
    if (button.dataset.busy !== "true") return;
    button.dataset.busy = "false";
    button.removeAttribute("aria-busy");
    button.querySelector(":scope > .spinner")?.remove();
    button.querySelector(":scope > svg")?.removeAttribute("hidden");
    const label = button.querySelector(":scope > span[data-orig]");
    if (label) { label.textContent = label.dataset.orig; delete label.dataset.orig; }
    button.title = button.dataset.origTitle ?? button.title;
    button.disabled = button.dataset.disabled === "true";
}
const matches = (entry, button) => button.dataset.label === entry.label && anchorOf(button) === entry.anchor;
function trackBusy(button, promise) {
    const entry = { label: button.dataset.label, anchor: anchorOf(button), text: clickText ?? busyLabel(button.dataset.label) };
    busyEntries.add(entry);
    setButtonBusy(button, entry.text);
    updateWorking();
    const done = () => {
        busyEntries.delete(entry);
        document.querySelectorAll("button[data-busy='true']").forEach(other => {
            if (other.dataset.forced !== "true" && matches(entry, other) && ![...busyEntries].some(rest => matches(rest, other))) clearButtonBusy(other);
        });
        updateWorking();
    };
    promise.then(done, done);
}
/** Switch every busy button (and the chip) to a more specific verb, e.g. "Trashing 12…" once the user confirms. */
function busyText(text) {
    if (!busyEntries.size) return;
    busyEntries.forEach(entry => { entry.text = text; });
    document.querySelectorAll("button[data-busy='true']").forEach(button => {
        if ([...busyEntries].some(entry => matches(entry, button))) setButtonBusy(button, text);
    });
    updateWorking();
}
let reapplyQueued = false;
new MutationObserver(() => {
    if (!busyEntries.size || reapplyQueued) return;
    reapplyQueued = true;
    requestAnimationFrame(() => {
        reapplyQueued = false;
        document.querySelectorAll("button[data-label]:not([data-busy='true'])").forEach(button => {
            const entry = [...busyEntries].find(candidate => matches(candidate, button));
            if (entry) setButtonBusy(button, entry.text);
        });
    });
}).observe(document.body, { childList: true, subtree: true });
// Batches over 25 messages report "X of N" from the server while they run.
let batchProgress = null;
const progressOps = new Set(["catchup_apply", "sender_apply", "mail_apply", "cleanup_trash", "cleanup_mark_read", "undo"]);
const progressText = progress => `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`;
function updateWorking() {
    const waiting = status?.pending ? "Waiting for Google sign-in…" : status?.purge?.state === "waiting" ? "Waiting for Google approval…" : "";
    const job = cu.loading ? "Loading your inbox…" : cleanupLoading && view === "cleanup" ? "Scanning bulk mail…" : "";
    const latest = [...busyEntries].at(-1)?.text;
    const active = inflight > 0 || busyEntries.size > 0 || cuPending > 0 || Boolean(waiting) || Boolean(job);
    const progress = batchProgress ?? (status?.purge?.state === "waiting" ? status.progress : null);
    $("topbar").hidden = !active;
    $("topbar").classList.toggle("determinate", Boolean(active && progress));
    if (progress) {
        $("topbar").style.setProperty("--pct", `${Math.round(100 * progress.done / progress.total)}%`);
        $("topbar").setAttribute("aria-valuenow", String(progress.done));
        $("topbar").setAttribute("aria-valuemax", String(progress.total));
    } else { $("topbar").removeAttribute("aria-valuenow"); $("topbar").removeAttribute("aria-valuemax"); }
    $("working").hidden = !active;
    const text = waiting || (cuPending ? "Saving to Gmail…" : "") || latest || (inflight ? opNote : "") || job || "Working…";
    $("working-text").textContent = progress ? `${text.replace(/\s*\d[\d,]* of [\d,]+…$/, "").replace(/…$/, "")} ${progressText(progress)}…` : text;
    document.body.dataset.busy = String(active);
}
const quietOps = new Set(["status", "counts", "labels", "queues", "vips"]);
function opText(operation, body) {
    const n = (body.threadIds ?? body.ids ?? []).length;
    const count = n > 1 ? ` ${n.toLocaleString()}` : "";
    switch (operation) {
        case "modify": return [{ archive: `Archiving${count}…`, read: `Marking${count} read…`, unread: `Marking${count} unread…`, star: "Starring…", unstar: "Removing star…",
            add_label: "Applying label…", remove_label: "Removing label…", trash: `Moving${count} to Trash…` }[body.operation] ?? "Saving…", true];
        case "catchup_apply": return [body.action === "later" ? "Saving for later…" : `Marking${count} read…`, true];
        case "sender_apply": case "mail_apply": return [{ read: `Marking${count} read…`, unread: `Marking${count} unread…`, archive: `Archiving${count}…` }[body.operation] ?? "Saving…", true];
        case "cleanup_trash": return [`Trashing ${Number(body.count).toLocaleString()}…`, true];
        case "cleanup_mark_read": return ["Marking read…", true];
        case "not_spam": return ["Moving to inbox…", true];
        case "spam_purge": return ["Opening Google…", true];
        case "send": return ["Sending…", true];
        case "draft": return ["Saving draft…", true];
        case "undo": return ["Undoing…", true];
        case "cleanup_preview": return ["Counting…", true];
        case "summarize": return ["Summarizing…", false];
        case "signin": return ["Opening Google…", false];
        case "thread": return ["Opening…", false];
        case "sender_mail": case "mail_list": return ["Loading emails…", false];
        case "catchup": return ["Loading your inbox…", false];
        case "cleanup": return ["Scanning bulk mail…", false];
        case "list": case "attention": return ["Loading…", false];
        case "unsubscribe": return ["Opening…", false];
        case "lock": return ["Locking…", false];
        default: return ["Saving…", false];
    }
}
function parseFrom(from = "") {
    const match = from.match(/^\s*"?([^"<]*?)"?\s*<([^<>]+)>\s*$/);
    const value = from.trim();
    return match ? { name: match[1].trim() || match[2], email: match[2] } : { name: value || "(Unknown sender)", email: value };
}
function avatar(name, email, size = "") {
    const element = node("span", ((name || email || "?").match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase(), `avatar ${size}`);
    let hash = 0;
    for (const char of (email || name || "")) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
    element.style.setProperty("--hue", String(hash % 360));
    element.setAttribute("aria-hidden", "true");
    return element;
}
function ago(date) {
    if (!date) return "";
    const value = new Date(date), now = new Date(), diff = now - value;
    if (!Number.isFinite(diff)) return "";
    if (diff < 60_000) return "now";
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
    if (value.toDateString() === now.toDateString()) return `${Math.floor(diff / 3_600_000)}h`;
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (value.toDateString() === yesterday.toDateString()) return "Yesterday";
    if (diff < 6 * 86_400_000) return value.toLocaleDateString([], { weekday: "short" });
    return value.toLocaleDateString([], { month: "short", day: "numeric", ...(value.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}
const fullDate = date => date ? new Date(date).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
const plural = (count, word, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;
const duration = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function skeleton(rows = 6) {
    return el("div", "skeleton", ...Array.from({ length: rows }, (_, i) => el("div", "skel-row", node("span", "", "skel circle"),
        el("div", "skel-lines", Object.assign(node("span", "", "skel"), { style: `width:${40 + (i * 13) % 35}%` }),
            Object.assign(node("span", "", "skel"), { style: `width:${70 + (i * 7) % 25}%` })))));
}
function emptyState(name, title, copy, tone = "", ...actions) {
    const badge = el("div", `badge-icon ${tone}`, icon(name));
    return el("div", "empty-state", badge, node("h3", title), copy ? node("p", copy) : null, actions.length ? el("div", "row", ...actions) : null);
}
const errorState = (message, retry) => emptyState("x", "Couldn't load Gmail", message, "bad", btn("Try again", { icon: "refresh", cls: "primary", onClick: retry }));

/* ---------- toasts ---------- */
function toast(text, { error = false, undo = false } = {}) {
    if (!text) return;
    const item = el("div", "toast", node("span", text));
    item.dataset.error = String(error);
    item.setAttribute("role", error ? "alert" : "status");
    if (undo) item.append(btn("Undo", { cls: "undo", kbd: "z", onClick: () => { item.remove(); undoLast(); } }));
    item.append(btn("Dismiss", { icon: "x", iconOnly: true, onClick: () => item.remove() }));
    if (undo) $("toasts").querySelectorAll(".undo").forEach(button => button.remove());
    $("toasts").append(item);
    while ($("toasts").children.length > 2) $("toasts").firstChild.remove();
    setTimeout(() => item.remove(), error ? 10_000 : 7_000);
}
const explain = error => toast(error.message, { error: true });

async function api(operation, body = {}) {
    const loud = !quietOps.has(operation) && !(["catchup", "cleanup"].includes(operation) && body.start !== true);
    if (!loud) return request(operation, body);
    const [text, specific] = opText(operation, body);
    inflight++; opNote = text;
    if (specific) { if (clicking) clickText = text; busyText(text); }
    updateWorking();
    const poll = progressOps.has(operation) ? watchProgress(text) : undefined;
    try { return await request(operation, body); }
    finally { poll?.(); inflight--; updateWorking(); }
}
/** Poll the server's batch counter so big batches show a filling bar and "X of N" on the clicked button. */
function watchProgress(text) {
    let stopped = false, timer;
    const tick = async () => {
        if (stopped) return;
        try {
            const { progress } = await request("progress", {});
            if (stopped) return;
            if (progress?.total > 25) {
                batchProgress = progress;
                busyText(`${text.replace(/…$/, "")} ${progressText(progress)}…`);
                updateWorking();
            }
        } catch {}
        if (!stopped) timer = setTimeout(tick, 250);
    };
    timer = setTimeout(tick, 150);
    return () => { stopped = true; clearTimeout(timer); batchProgress = null; };
}
async function request(operation, body) {
    let response, result;
    try {
        response = await fetch(`/api/${operation}`, {
            method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", "X-Desk-Key": key }, body: JSON.stringify(body),
        });
        result = await response.json();
    } catch { throw new Error("Can't reach the local canvas. Reopen Gmail Triage Desk to reconnect."); }
    if (response.status === 401 || response.status === 403) {
        retired ||= response.status === 403;
        if (status?.signedIn) { status = { configured: status.configured, signedIn: false }; showStatus(); }
    }
    if (!response.ok) throw new Error(result.error || `Local canvas error (${response.status}).`);
    return result;
}

/* ---------- dialogs ---------- */
function decision(title, copy, accept, { labels, danger = false } = {}) {
    const dialog = $("decision");
    if (dialog.open) return Promise.resolve({ value: "cancel" });
    busyText("Waiting for you to confirm…");
    $("decision-title").textContent = title;
    $("decision-copy").textContent = copy;
    $("accept-decision").textContent = accept;
    $("accept-decision").className = danger ? "danger solid" : "primary";
    $("label-field").hidden = $("remove-label").hidden = !labels;
    $("label-select").replaceChildren(...(labels ?? []).map(label => Object.assign(node("option", label.name), { value: label.id })));
    dialog.returnValue = "cancel";
    return new Promise(resolve => {
        dialog.addEventListener("close", () => resolve({ value: dialog.returnValue, labelId: $("label-select").value }), { once: true });
        dialog.showModal();
    });
}
const anyDialogOpen = () => [...document.querySelectorAll("dialog")].some(dialog => dialog.open);
function closeDialogs() { for (const dialog of document.querySelectorAll("dialog")) if (dialog.open) dialog.close("cancel"); }

function showHelp() {
    const groups = [
        ["Catch up", [["Enter", "Start / next step"], ["e", "Done (mark read, keep in inbox)"], ["r", "Reply"], ["l", "Later (star, keep in inbox)"], ["o", "Open full thread"],
            ["m", "Summarize card"], ["j / k", "Next / previous"], ["a", "Mark group / all bulk read"], ["x", "Expand group"], ["p", "Pull item into Needs you"], ["⌘ Enter", "Send reply"]]],
        ["Lists & reader", [["j / k", "Next / previous"], ["e", "Done (mark read, keep in inbox)"], ["s", "Star"], ["u", "Read / unread"], ["#", "Trash"], ["r", "Reply"], ["x", "Select"], ["/", "Search"]]],
        ["Anywhere", [["1 2 3", "Catch up · Needs attention · Clean up"], ["z", "Undo last change"], ["?", "This cheat sheet"], ["Esc", "Close or cancel"]]],
    ];
    $("help-body").replaceChildren(...groups.map(([title, rows]) => el("section", "", node("h3", title),
        el("ul", "", ...rows.map(([keys, label]) => el("li", "", node("span", label), node("kbd", keys)))))));
    if (!anyDialogOpen()) $("help-dialog").showModal();
}

/* ---------- counts vs Gmail ---------- */
async function showCounts() {
    let dialog = $("counts-dialog");
    if (!dialog) {
        dialog = el("dialog", "counts-dialog");
        dialog.id = "counts-dialog";
        dialog.setAttribute("aria-labelledby", "counts-title");
        document.body.append(dialog);
    }
    try { counts = await api("counts"); countsAt = Date.now(); } catch (error) { explain(error); return; }
    const n = (value, more) => value == null ? "—" : `${value.toLocaleString()}${more ? "+" : ""}`;
    const row = (label, value, match, strong) => el("tr", strong ? "match" : "", node("th", label), node("td", value), node("td", match, "muted small"));
    const c = counts.categories;
    const table = el("table", "counts-table",
        el("thead", "", el("tr", "", node("th", "From Gmail (labels.get, live)"), node("th", "Count"), node("th", "Which Gmail number this is"))),
        el("tbody", "",
            row("Inbox · unread conversations", n(counts.inbox.threadsUnread), "Gmail on the web: the Inbox number in the left sidebar when inbox tabs are off. Gmail app: Inbox in the menu.", counts.countLike === "inbox"),
            row("Inbox · unread messages", n(counts.inbox.messagesUnread), "Only matches Gmail when Conversation view is off (each message counted). Higher than conversations when threads have several unread replies."),
            row("Primary · unread conversations", n(counts.primary.threadsUnread, counts.primary.more), "Gmail on the web with inbox tabs on: the sidebar Inbox number counts Primary only. Gmail app: Primary in the menu.", counts.countLike === "primary"),
            row("Promotions · unread", n(c.promotions), "The Promotions tab / menu entry."),
            row("Social · unread", n(c.social), "The Social tab / menu entry."),
            row("Updates · unread", n(c.updates), "The Updates tab / menu entry."),
            row("Forums · unread", n(c.forums), "The Forums tab / menu entry.")));
    const listing = counts.catchup
        ? `This catch-up listed ${counts.catchup.listedConversations.toLocaleString()} unread conversations and sorted the newest ${counts.catchup.sortedConversations.toLocaleString()} ` +
          `(limit ${counts.catchup.limitConversations.toLocaleString()} per catch-up${counts.catchup.more ? "; the rest stay unread for the next one" : ""}). The headline always uses Gmail's own number above, never the listing.`
        : "Catch up hasn't loaded yet. The headline uses Gmail's own number above, never a capped listing.";
    const mode = (value, label, hint) => {
        const input = Object.assign(document.createElement("input"), { type: "radio", name: "count-like", value, checked: counts.countLike === value });
        input.onchange = async () => {
            try { counts = await api("save_prefs", { countLike: value }); countsAt = Date.now(); drawHeader(); drawRail(); if (view === "catchup" && cu.step === "brief") drawCatchup(); showCounts(); }
            catch (error) { explain(error); }
        };
        return el("label", "radio", input, el("span", "", node("strong", label), node("span", hint, "muted small")));
    };
    dialog.replaceChildren(node("h2", "Counts vs Gmail"),
        node("p", "Gmail counts conversations, not messages. Compare the highlighted row with the number next to Inbox in Gmail.", "muted small"),
        table, node("p", listing, "muted small"),
        el("fieldset", "count-like", node("legend", "Count like Gmail"),
            mode("inbox", "Inbox (all)", "Pick this if your Gmail number matches the Inbox row above."),
            mode("primary", "Primary only", "Pick this if your Gmail number matches the Primary row above.")),
        el("div", "row end", btn("Close", { cls: "primary", onClick: () => dialog.close() })));
    if (!dialog.open) { closeDialogs(); dialog.showModal(); }
}
function drawBuild() {
    let stamp = $("build-stamp");
    if (!stamp) { stamp = el("footer", "build-stamp"); stamp.id = "build-stamp"; document.body.append(stamp); }
    if (!status?.build) return;
    stamp.dataset.stale = String(Boolean(status.stale));
    stamp.replaceChildren(node("span", `Build ${status.build}`),
        status.stale ? node("strong", " · A newer version is installed. Close this canvas and reopen it (or reload extensions in this chat) to use it.") : "");
    stamp.title = `Running build ${status.build}, started ${new Date(status.builtAt).toLocaleString()}`;
}

/* ---------- gate / status ---------- */
function showStatus() {
    const unlocked = Boolean(status?.signedIn);
    $("gate").hidden = unlocked;
    $("desk").hidden = $("account-actions").hidden = $("live").hidden = !unlocked;
    $("account").textContent = unlocked ? status.account : "";
    if (unlocked) { $("gate-actions").replaceChildren(); return; }
    closeDialogs();
    resetDesk();
    const setupOpen = Boolean(status && (!status.configured || configuring));
    $("setup").hidden = !setupOpen;
    $("back").hidden = !status?.configured;
    const actions = [];
    if (status && !setupOpen && !retired) {
        actions.push(btn("Continue with Google", { icon: "mail", cls: "primary google",
            disabled: status.pending, busy: status.pending ? "Waiting for Google sign-in…" : undefined, onClick: signIn }));
        if (!status.pending) actions.push(btn("Change OAuth client", { cls: "ghost", onClick: () => { configuring = true; showStatus(); } }));
    }
    $("gate-actions").replaceChildren(...actions);
    $("gate-title").textContent = retired ? "This panel was replaced" : setupOpen ? "Connect your Google OAuth client"
        : status?.pending ? "Finish signing in" : status ? "Catch up on your inbox" : "Connecting…";
    $("gate-description").textContent = retired ? "Gmail Triage Desk is open in a newer panel. Use that one."
        : setupOpen ? "One-time setup. Your client ID and secret stay on this computer."
        : status?.pending ? "Choose your account in the browser window. This panel unlocks automatically."
        : status ? "Hundreds of emails, sorted into what needs you, what's FYI, and what's bulk — in about five minutes." : "";
}
async function signIn() {
    try {
        await api("signin");
        // Show the waiting state right away; the next status poll would otherwise lag behind the browser hand-off.
        if (status && !status.signedIn) { status = { ...status, pending: true }; showStatus(); updateWorking(); }
        await sync();
    } catch (error) { explain(error); }
}
function resetDesk() {
    listVersion++; threadVersion++; cleanupVersion++; cu.version = (cu.version ?? 0) + 1;
    Object.assign(cu, { plan: null, job: null, loading: false, error: null, step: "brief", index: 0, gone: new Set(), pulled: new Set(), startedAt: 0, finishedAt: 0,
        stats: { done: 0, later: 0, replied: 0, read: 0, archived: 0, trashed: 0 }, focus: 0, expanded: new Set(), summaries: new Map(), composing: false, finished: false });
    threads = []; selected.clear(); activeId = conversation = nextPage = undefined; attention = cleanupData = undefined; senderPick.clear();
    saved = []; userLabels = []; lastAction = null; view = "catchup"; viewSeq = undefined; counts = undefined; countsAt = 0; attentionFilter = "all";
    for (const id of ["catchup", "threads", "reader", "cleanup", "rail", "bulk", "header-buttons"]) $(id).replaceChildren();
}

/* ---------- rail and views ---------- */
function drawRail() {
    const item = (label, name, current, onClick, count) => {
        const button = btn(label, { icon: name, cls: "rail-item", onClick, title: label });
        button.querySelector("span").className = "label";
        if (count) button.append(node("span", String(count), "count"));
        if (current) button.setAttribute("aria-current", "true");
        return button;
    };
    const remaining = cu.plan ? needsList().length : 0;
    $("rail").replaceChildren(
        item("Catch up", "zap", view === "catchup", () => setView("catchup"), remaining || null),
        item("Needs attention", "radar", view === "attention", () => setView("attention"), attention?.counts.total || null),
        item("Clean up", "broom", view === "cleanup", () => setView("cleanup"), cleanupData?.unread.messages || null),
        node("div", "Queues", "rail-heading"),
        ...[...builtIn, ...saved].map(entry => item(entry.name, entry.icon ?? "search", view === "queue" && queue.name === entry.name && queue.query === entry.query,
            () => setView("queue", entry), entry.query === "in:inbox is:unread" ? counts?.inbox.threadsUnread : null)),
        counts ? node("div", "Unread by tab", "rail-heading") : null,
        ...(counts ? categoryQueues.filter(entry => categoryCount(entry.key) !== null).map(entry => item(entry.name, entry.icon,
            view === "queue" && queue.query === entry.query, () => setView("queue", entry), categoryCount(entry.key))) : []),
        node("div", "", "rail-spacer"),
        Object.assign(item("Edit queues", "edit", false, editQueues), { className: "rail-item minor" }),
        Object.assign(item("VIP senders", "crown", false, editVips), { className: "rail-item minor" }),
        Object.assign(item("Shortcuts", "keyboard", false, showHelp), { className: "rail-item minor" }),
    );
}
const categoryCount = key => key === "primary" ? counts?.primary.threadsUnread ?? null : counts?.categories[key] ?? null;
/** Gmail's own count for a queue, when the queue is exactly one of Gmail's counters. */
function queueTotal(query) {
    if (!counts) return null;
    if (query === "in:inbox is:unread") return counts.inbox.threadsUnread;
    if (query === "in:inbox") return counts.inbox.threadsTotal;
    const entry = categoryQueues.find(candidate => candidate.query === query);
    return entry ? categoryCount(entry.key) : null;
}
async function refreshCounts() {
    if (!status?.signedIn) return;
    countsAt = Date.now();
    try { counts = await api("counts"); } catch { return; }
    drawHeader(); drawRail();
    if (view === "attention" || view === "queue") drawListHead();
    if (view === "catchup" && cu.step === "brief") drawCatchup();
}
function scheduleCounts() { clearTimeout(countsTimer); countsTimer = setTimeout(refreshCounts, 500); }
function drawHeader() {
    const unread = counts ? btn(`${counts.countLike === "primary" ? "Primary" : "Inbox"} ${counts.headline.toLocaleString()}${counts.countLike === "primary" && counts.primary.more ? "+" : ""} unread`,
        { icon: "mail", cls: "count-pill", title: "Counts vs Gmail: see exactly which Gmail number each count matches", onClick: showCounts }) : null;
    $("header-buttons").replaceChildren(unread ?? "",
        btn("Refresh", { icon: "refresh", iconOnly: true, title: "Refresh", onClick: () => refreshView(true) }),
        btn("Keyboard shortcuts", { icon: "help", iconOnly: true, title: "Keyboard shortcuts (?)", onClick: showHelp }),
        btn("Lock", { icon: "lock", iconOnly: true, title: "Lock and forget this sign-in", onClick: lockDesk }));
}
function setLive(text) { $("live-text").textContent = text; }
function setView(name, entry) {
    view = name;
    if (entry) queue = entry;
    $("catchup").hidden = name !== "catchup";
    $("lists").hidden = name !== "attention" && name !== "queue";
    $("cleanup").hidden = name !== "cleanup";
    openMenu = undefined;
    if (ml && ml.host !== name) ml = undefined;
    drawRail();
    if (name === "catchup") { if (!cu.plan && !cu.loading && !cu.error) startCatchup(); else drawCatchup(); }
    else if (name === "cleanup") loadCleanup();
    else { activeId = conversation = undefined; threads = []; selected.clear(); nextPage = undefined; $("query").value = queue.name === "Search results" ? queue.query : ""; drawReader(); loadList(); }
}
async function refreshView(manual = false) {
    if (view === "catchup") {
        if (!manual) return;
        if (cu.plan && !["brief", "done"].includes(cu.step) &&
            (await decision("Start a new catch-up?", "Everything you've done so far is already saved in Gmail. The new catch-up reloads what's still new or unread.", "Start over")).value !== "accept") return;
        startCatchup();
        return;
    }
    if (view === "cleanup") return loadCleanup();
    return loadList(false, true);
}

/* ---------- Catch up ---------- */
const needsList = () => (cu.plan?.needs ?? []).filter(item => !cu.gone.has(item.id));
const groupItems = group => group.items.filter(item => !cu.gone.has(item.id) && !cu.pulled.has(item.id));
const bulkSenders = () => (cu.plan?.bulk.senders ?? []).map(group => ({ ...group, live: group.threadIds.filter(id => !cu.gone.has(id)) })).filter(group => group.live.length);
const bulkLiveIds = () => bulkSenders().flatMap(group => group.live);
const steps = [["brief", "Brief"], ["needs", "Needs you"], ["fyi", "FYI"], ["bulk", "Bulk"], ["done", "Done"]];

async function startCatchup() {
    const version = ++cu.version;
    resetCatchup();
    cu.loading = true;
    drawCatchup();
    drawRail();
    try {
        let snapshot = await api("catchup", { start: true });
        while (snapshot.state === "listing" || snapshot.state === "loading") {
            cu.job = snapshot;
            if (version !== cu.version) return;
            drawCatchup();
            await sleep(200);
            if (version !== cu.version || !status?.signedIn) return;
            snapshot = await api("catchup");
        }
        if (version !== cu.version) return;
        if (snapshot.state === "failed") throw new Error(snapshot.error);
        adoptPlan(snapshot);
    } catch (error) {
        if (version !== cu.version) return;
        cu.error = error.message;
    } finally {
        if (version === cu.version) { cu.loading = false; drawCatchup(); drawRail(); }
    }
}
function resetCatchup() {
    Object.assign(cu, { plan: null, job: null, error: null, step: "brief", index: 0, gone: new Set(), pulled: new Set(), startedAt: 0, finishedAt: 0,
        stats: { done: 0, later: 0, replied: 0, read: 0, archived: 0, trashed: 0 }, focus: 0, expanded: new Set(), summaries: new Map(), composing: false, finished: false });
}
function adoptPlan(snapshot) {
    cu.plan = snapshot.result;
    cu.firstScreenMs = snapshot.readyAt - snapshot.startedAt;
    lastRefresh = Date.now();
    setLive(`Live · updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
}
function go(step) {
    if (!cu.plan) return;
    if (step !== "brief" && step !== "done" && !cu.startedAt) cu.startedAt = Date.now();
    cu.step = step;
    cu.focus = 0;
    cu.composing = false;
    if (step === "done" && !cu.finished) {
        cu.finished = true;
        cu.finishedAt = Date.now();
        if (!cu.startedAt) cu.startedAt = cu.finishedAt;
        api("catchup_finish").catch(explain);
    }
    drawCatchup();
    $("catchup").scrollTop = 0;
}
function nextStep() {
    const order = ["brief", "needs", "fyi", "bulk", "done"];
    let index = order.indexOf(cu.step) + 1;
    while (order[index] === "fyi" && !cu.plan.fyi.some(group => groupItems(group).length) ||
        order[index] === "bulk" && !bulkSenders().length || order[index] === "needs" && !needsList().length) index++;
    go(order[Math.min(index, order.length - 1)]);
}
function drawCatchup() {
    updateWorking();
    if (view !== "catchup") return;
    const root = $("catchup");
    const body = el("div", "cu-body");
    if (cu.error && !cu.plan) {
        root.replaceChildren(el("div", "cu-body", el("div", "panel", errorState(cu.error, startCatchup))));
        return;
    }
    if (!cu.plan) {
        const job = cu.job ?? { state: "listing", loaded: 0, total: 0 };
        const pct = job.total ? Math.round(100 * job.loaded / job.total) : 4;
        const bar = el("div", "bar", Object.assign(node("span"), { style: `width:${pct}%` }));
        body.append(el("div", "panel brief", node("p", "CATCHING UP", "eyebrow"),
            node("p", job.total ? `Sorting ${plural(job.total, "conversation")}…` : "Listing every unread conversation in your inbox…", "headline"),
            el("div", "progress-line", bar, node("span", job.total ? `${job.loaded} of ${job.total} read from headers and labels — no message bodies needed.` : "Paging through all unread inbox mail…", "muted small"))),
        el("div", "panel", skeleton(4)));
        root.replaceChildren(body);
        return;
    }
    root.replaceChildren(drawTop(), body);
    if (cu.step === "brief") body.append(drawBrief());
    else if (cu.step === "needs") body.append(...drawNeeds());
    else if (cu.step === "fyi") body.append(...drawFyi());
    else if (cu.step === "bulk") body.append(...drawBulk());
    else body.append(drawDone());
    tickTimer();
}
function drawTop() {
    const counts = { needs: needsList().length, fyi: cu.plan.fyi.reduce((sum, group) => sum + groupItems(group).length, 0), bulk: bulkLiveIds().length };
    const order = steps.map(([id]) => id);
    const stepper = el("nav", "stepper", ...steps.map(([id, label]) => {
        const button = btn(label, { onClick: () => go(id), title: `Go to ${label}` });
        if (counts[id] !== undefined) button.append(node("span", String(counts[id]), "count"));
        if (cu.step === id) button.setAttribute("aria-current", "step");
        if (order.indexOf(id) < order.indexOf(cu.step) && (counts[id] === 0 || counts[id] === undefined)) button.dataset.done = "true";
        return button;
    }));
    stepper.setAttribute("aria-label", "Catch-up steps");
    const meter = el("div", "meter", node("span"));
    meter.id = "cu-meter";
    const timer = el("div", "timer", icon("clock"), Object.assign(node("span", "0:00 / 5:00"), { id: "cu-clock" }), meter);
    timer.title = "Your 5-minute catch-up goal";
    const saving = node("span", cuPending ? "Saving to Gmail…" : "", "saving");
    saving.setAttribute("role", "status");
    return el("div", "cu-top", stepper, saving, timer);
}
function tickTimer() {
    const label = $("cu-clock"), meter = $("cu-meter");
    if (!label || !cu.plan) return;
    const elapsed = cu.startedAt ? (cu.finishedAt || Date.now()) - cu.startedAt : 0;
    label.textContent = `${clock(elapsed)} / 5:00`;
    meter.firstChild.style.width = `${Math.min(100, 100 * elapsed / goalMs)}%`;
    meter.dataset.over = String(elapsed > goalMs);
}
function drawBrief() {
    const plan = cu.plan, totals = plan.totals;
    const coverage = plan.coverage;
    const gmailUnread = (counts?.headline ?? coverage.gmailUnread) ?? totals.conversations;
    const scope = counts?.countLike === "primary" ? "PRIMARY" : "INBOX";
    const inboxUnread = coverage.gmailUnread ?? totals.conversations;
    const missing = Math.max(0, inboxUnread - coverage.sorted);
    const tile = (cls, count, label, step) => {
        const tileButton = node("button", undefined, `tile ${cls}`);
        tileButton.type = "button";
        tileButton.append(node("strong", count.toLocaleString()), node("span", label));
        tileButton.onclick = () => go(step);
        return tileButton;
    };
    const panel = el("div", "panel brief",
        node("p", `${scope} · ${plural(gmailUnread, "unread conversation").toUpperCase()} IN GMAIL${counts ? ` · ${plural(counts.inbox.messagesUnread, "unread message").toUpperCase()} IN INBOX` : ""}`, "eyebrow"),
        el("p", "headline", document.createTextNode(`${gmailUnread.toLocaleString()} unread `), node("span", "→", "arrow"),
            document.createTextNode(` ${totals.needs} need you`)),
        el("div", "tiles", tile("need", totals.needs, totals.needs === 1 ? "needs you" : "need you", "needs"),
            tile("", totals.fyi, `FYI in ${plan.fyi.length} groups`, "fyi"), tile("bulk", totals.bulk, `bulk from ${plural(plan.bulk.senders.length, "sender")}`, "bulk")));
    panel.append(node("p", missing
        ? `Sorted the newest ${coverage.sorted.toLocaleString()} of ${inboxUnread.toLocaleString()} unread inbox conversations · ${missing.toLocaleString()} more stay unread for your next catch-up.`
        : `All ${plural(gmailUnread, "unread conversation")} in your inbox are sorted above. Catch up only marks mail read — nothing is archived.`, "muted small coverage"));
    const autoIds = plan.autoFile.threadIds.filter(id => !cu.gone.has(id));
    if (autoIds.length) panel.append(el("div", "notice-card", icon("zap"),
        el("div", "grow", node("strong", `${plural(autoIds.length, "conversation")} match your auto-file ${plan.autoFile.rules.length === 1 ? "rule" : "rules"}`),
            node("div", `${verbs().done} in one batch (security alerts and Needs you are never auto-filed). You can undo it.`, "muted small")),
        btn(`Apply to ${autoIds.length}`, { kbd: "a", cls: "primary", onClick: applyAutoFile })));
    for (const suggestion of plan.suggestions) panel.append(el("div", "notice-card gold", icon("sparkle"),
        el("div", "grow", node("strong", `You've cleared ${suggestion.cleared} from ${suggestion.sender}`), node("div", `Auto-file (${verbs().past}) their mail at the start of each catch-up?`, "muted small")),
        btn("Auto-file", { cls: "primary", onClick: () => setRule(suggestion.sender, true) }), btn("Not now", { cls: "ghost", onClick: () => {
            plan.suggestions = plan.suggestions.filter(item => item !== suggestion); drawCatchup(); } })));
    panel.append(el("div", "row", btn(totals.conversations ? "Start catch-up" : "Nothing new — open Needs attention", { kbd: "Enter", cls: "primary", icon: "arrowRight",
        onClick: () => totals.conversations ? nextStep() : setView("attention") }),
        node("span", `Ready in ${(cu.firstScreenMs / 1000).toFixed(1)}s · goal: done in 5 minutes`, "muted small")));
    return panel;
}
async function applyAutoFile() {
    const ids = cu.plan.autoFile.threadIds.filter(id => !cu.gone.has(id));
    if (!ids.length) return;
    if ((await decision(`Auto-file ${plural(ids.length, "conversation")}?`, `These match your auto-file rules. They'll be ${verbs().past} in one batch; you can undo it.`,
        `${verbs().done} ${ids.length}`)).value !== "accept") return;
    await cuApply(ids, "done", "done", result => `Auto-filed ${plural(result.conversations, "conversation")} (${verbs().past}).`);
}
async function setRule(sender, enable) {
    try {
        await api("catchup_rule", { sender, enable });
        if (cu.plan) cu.plan.suggestions = cu.plan.suggestions.filter(item => item.sender !== sender);
        toast(enable ? `${sender} will be auto-filed at the start of each catch-up (after you confirm).` : `Auto-filing stopped for ${sender}.`);
        drawCatchup();
    } catch (error) { explain(error); }
}
/**
 * Catch-up changes apply optimistically: the card or group leaves at once and requests run one at a time in order.
 * If Gmail rejects one, it comes back with an error. (Previously a second click during a slow request was silently dropped.)
 */
function cuApply(threadIds, action, stat, message) {
    threadIds = threadIds.filter(id => !cu.gone.has(id));
    if (!threadIds.length) return Promise.resolve(false);
    const version = cu.version;
    threadIds.forEach(id => cu.gone.add(id));
    cu.stats[stat] += threadIds.length;
    cuPending++;
    drawCatchup(); drawRail();
    const run = cuQueue.then(async () => {
        try {
            const result = await api("catchup_apply", { threadIds, action });
            if (version === cu.version) { lastAction = { kind: "catchup", threadIds, stat }; toast(message(result), { undo: true }); }
            return true;
        } catch (error) {
            if (version === cu.version) {
                threadIds.forEach(id => cu.gone.delete(id));
                cu.stats[stat] = Math.max(0, cu.stats[stat] - threadIds.length);
                if (cu.step === "needs") { const index = needsList().findIndex(item => item.id === threadIds[0]); if (index >= 0) cu.index = index; }
                explain(error);
            }
            return false;
        } finally {
            cuPending--;
            if (version === cu.version) { drawCatchup(); drawRail(); }
            scheduleCounts();
        }
    });
    cuQueue = run;
    return run;
}

function currentCard() {
    const list = needsList();
    cu.index = Math.max(0, Math.min(cu.index, list.length));
    return list[cu.index];
}
function drawNeeds() {
    const list = needsList(), item = currentCard();
    if (!item) {
        return [el("div", "panel", emptyState("check", list.length ? "You've seen every card" : "Nothing needs you right now",
            list.length ? `${plural(list.length, "card")} skipped — they stay in your inbox.` : "Everything that needed a decision is handled.", "ok",
            btn("Continue to FYI", { kbd: "Enter", cls: "primary", icon: "arrowRight", onClick: nextStep }),
            list.length ? btn("Review skipped", { cls: "ghost", onClick: () => { cu.index = 0; drawCatchup(); } }) : null,
            cu.plan.needs.length ? listToggle(needsListOptions(), "All emails") : null)), ...listHere("needs")];
    }
    const reasons = item.reasons.slice(0, 2).map(reason => node("span", reason, `chip ${reason === "Awaiting your reply" ? "reply" : reason === "VIP" ? "vip" : ""}`));
    const chips = el("span", "chips", ...reasons);
    chips.title = `Why it's here: ${item.reasons.join(", ")}`;
    const card = el("article", "panel card",
        el("div", "card-head", avatar(item.name, item.sender, "lg"), el("div", "who", node("strong", item.name), node("span", `${item.sender} · ${ago(item.date)}${item.count > 1 ? ` · ${item.count} new` : ""}`)),
            node("span", `${cu.index + 1} of ${list.length}`, "position")),
        chips, node("h2", item.subject || "(No subject)"), node("p", item.snippet || "No preview available.", "preview"));
    card.setAttribute("aria-label", `${item.name}: ${item.subject}`);
    const summary = cu.summaries.get(item.id);
    if (summary === "loading") card.append(el("div", "summary-box", el("span", "label", icon("sparkle"), node("span", "Summarizing…")), skeleton(1)));
    else if (summary) card.append(el("div", "summary-box", el("span", "label", icon("sparkle"), node("span", "Summary")), node("span", summary.summary),
        summary.ask ? el("span", "", node("strong", "Ask: "), document.createTextNode(summary.ask)) : null,
        summary.deadline ? el("span", "", node("strong", "Deadline: "), document.createTextNode(summary.deadline)) : null,
        node("span", "Generated by this chat's model from this thread only. Not saved by the canvas.", "fine")));
    card.append(el("div", "actions",
        btn("Done", { icon: "check", kbd: "e", cls: "primary", title: `Done: ${verbs().past}${verbs().note} (e)`, onClick: () => cardDone(item) }),
        btn("Reply", { icon: "reply", kbd: "r", disabled: !item.replyTo, title: item.replyTo ? `Reply to ${item.replyTo} (r)` : "No reply address", onClick: () => { cu.composing = true; drawCatchup(); } }),
        btn("Later", { icon: "clock", kbd: "l", title: "Star it and keep it in your inbox (l)", onClick: () => cardLater(item) }),
        btn("Open", { icon: "open", kbd: "o", title: "Open the full thread (o)", onClick: () => openSheet(item.id) }),
        cu.plan.canSummarize ? btn("Summarize", { icon: "sparkle", kbd: "m", disabled: Boolean(summary), title: "One-line summary from this chat's model (m)", onClick: () => summarize(item) }) : null,
        btn("Skip", { icon: "chevron", kbd: "j", cls: "ghost", onClick: () => { cu.index++; cu.composing = false; drawCatchup(); } }),
        listToggle(needsListOptions(), "All emails")));
    if (cu.composing && item.replyTo) card.append(composer({ to: item.replyTo, threadId: item.id, messageId: item.messageId, onSent: () => {
        cu.stats.replied++; cu.gone.add(item.id); cu.composing = false; drawCatchup(); drawRail(); }, onCancel: () => { cu.composing = false; drawCatchup(); } }));
    const dots = el("div", "dots", ...list.slice(0, 20).map((_, i) => Object.assign(node("span"), { title: `Card ${i + 1}` })));
    [...dots.children].forEach((dot, i) => { dot.dataset.state = i === cu.index ? "current" : i < cu.index ? "done" : ""; });
    return [card, ...listHere("needs"), el("div", "next-hint", dots, node("span", "e Done · r Reply · l Later · o Open · j Skip", ""))];
}
/** The shared email list, when it is open for this Catch up section. */
const listHere = id => ml?.host === "catchup" && ml.id === id ? [mailListPanel(ml)] : [];
const needsListOptions = () => {
    const ids = cu.plan.needs.map(item => item.id).slice(0, 500);
    return { id: "needs", scope: { threadIds: ids }, title: "Needs you — every email in these conversations", host: "catchup", planThreads: ids };
};
const groupSendersOf = items => [...new Set(items.map(item => item.sender).filter(Boolean))].slice(0, 100);
const fyiListOptions = group => ({ id: `fyi:${group.type}`, scope: { senders: groupSendersOf(group.items) }, title: `${group.title} — inbox emails from these senders`,
    host: "catchup", planThreads: group.items.map(item => item.id) });
const bulkListOptions = () => {
    const senders = cu.plan.bulk.senders;
    return { id: "bulk", scope: { senders: senders.map(group => group.sender).slice(0, 100) }, title: "Bulk — inbox emails from these senders", host: "catchup",
        planThreads: senders.flatMap(group => group.threadIds) };
};
const cardDone = item => cuApply([item.id], "done", "done", () => `Done — ${verbs().past}.${verbs().note}`);
const cardLater = item => cuApply([item.id], "later", "later", () => "Starred for later. It stays in your inbox.");
async function summarize(item) {
    if (cu.summaries.has(item.id)) return;
    cu.summaries.set(item.id, "loading");
    drawCatchup();
    try { cu.summaries.set(item.id, await api("summarize", { threadId: item.id })); }
    catch (error) { cu.summaries.delete(item.id); explain(error); }
    drawCatchup();
}

const typeIcons = { security: "shield", calendar: "calendar", notifications: "bell", shipping: "truck", receipts: "receipt", forums: "users", people: "person", other: "grid" };
function drawFyi() {
    const groups = cu.plan.fyi;
    const live = groups.filter(group => groupItems(group).length);
    cu.focus = Math.max(0, Math.min(cu.focus, groups.length - 1));
    const header = el("div", "row", el("div", "", node("h2", "FYI"), node("p", `${plural(live.reduce((sum, group) => sum + groupItems(group).length, 0), "conversation")} you probably just need to know about. Clear a whole group at once.`, "muted")));
    const list = el("div", "group-list", ...groups.map((group, index) => {
        const items = groupItems(group);
        const box = el("article", "group");
        box.dataset.focus = String(index === cu.focus && items.length > 0);
        box.dataset.cleared = String(!items.length);
        const expanded = cu.expanded.has(group.type);
        const title = el("div", "group-title", node("strong", group.title),
            node("span", items.length ? group.senders.map(sender => `${sender.name} ${sender.count}`).join(" · ") : "Cleared"));
        const head = el("div", "group-head", el("span", `type-icon ${group.type}`, icon(typeIcons[group.type] ?? "grid")), title,
            node("span", items.length ? String(items.length) : "", "group-count"));
        if (items.length) {
            head.append(group.keep
                ? btn("Mark read", { icon: "mailOpen", kbd: index === cu.focus ? "a" : undefined, title: "Mark read; security alerts stay in your inbox", onClick: () => groupApply(group, "read") })
                : btn(verbs().group, { icon: verbs().icon, kbd: index === cu.focus ? "a" : undefined, cls: index === cu.focus ? "primary" : "", onClick: () => groupApply(group, "done") }),
            btn(expanded ? "Collapse" : "Expand", { icon: expanded ? "down" : "chevron", iconOnly: true, title: expanded ? "Collapse (x)" : "Show each item (x)",
                onClick: () => { expanded ? cu.expanded.delete(group.type) : cu.expanded.add(group.type); cu.focus = index; drawCatchup(); } }));
        } else head.append(node("span", "✓", "chip ok"));
        if (groupSendersOf(group.items).length) head.append(listToggle(fyiListOptions(group)));
        box.append(head);
        if (group.keep && items.length) box.append(node("p", "Security alerts are only ever marked read, never archived or auto-filed. Check anything you don't recognize.", "small muted group-note"));
        if (items.length && !expanded) box.append(el("ul", "recent", ...items.slice(0, 3).map(item => node("li", item.subject || "(No subject)"))));
        if (items.length && expanded) box.append(el("div", "items", ...items.map(item => el("div", "item", avatar(item.name, item.sender, "sm"),
            el("div", "text", node("strong", item.subject || "(No subject)"), node("span", `${item.name} · ${ago(item.date)}`)),
            el("div", "row", btn("Needs you", { icon: "pull", title: "Move into Needs you (p)", onClick: () => pull(item) }),
                btn("Open", { icon: "open", iconOnly: true, onClick: () => openSheet(item.id) }))))));
        box.append(...listHere(`fyi:${group.type}`));
        box.onclick = event => { if (event.target.closest(".sender-mail, button, input")) return; cu.focus = index; drawCatchup(); };
        return box;
    }));
    return [header, list, el("div", "next-hint", node("span", "j/k move · a clear group · x expand · Enter next step"),
        btn("Continue to Bulk", { kbd: "Enter", cls: "primary", icon: "arrowRight", onClick: nextStep }))];
}
function groupApply(group, action) {
    const ids = groupItems(group).map(item => item.id);
    cuApply(ids, action, action === "read" ? "read" : "done",
        result => `${group.title}: ${plural(result.conversations, "conversation")} ${action === "read" ? "marked read" : verbs().past}.`);
    const next = cu.plan.fyi.findIndex(candidate => groupItems(candidate).length);
    if (next >= 0) cu.focus = next;
    drawCatchup();
}
async function pull(item) {
    try {
        await api("catchup_pull", { threadId: item.id });
        cu.pulled.add(item.id);
        cu.plan.needs.push({ ...item, reasons: ["Pulled from FYI"], score: 0 });
        toast(`Moved “${item.subject || "(No subject)"}” into Needs you.`);
        drawCatchup(); drawRail();
    } catch (error) { explain(error); }
}

function drawBulk() {
    const senders = bulkSenders(), ids = bulkLiveIds();
    if (!senders.length) return [el("div", "panel", emptyState("check", "No bulk mail left", "Promotions, newsletters and social mail are cleared.", "ok",
        btn("Finish", { kbd: "Enter", cls: "primary", icon: "arrowRight", onClick: nextStep }),
        cu.plan.bulk.senders.length ? listToggle(bulkListOptions(), "All emails") : null)), ...listHere("bulk")];
    const messages = senders.reduce((sum, group) => sum + group.count, 0);
    const suggest = senders.filter(group => group.suggestUnsubscribe);
    const hero = el("div", "panel bulk-hero", node("p", "BULK", "eyebrow"),
        node("p", `${plural(ids.length, "bulk conversation")} from ${plural(senders.length, "sender")}`, "headline"),
        node("p", cu.plan.catchupAction === "read" ? "Promotions, newsletters and social updates. Marking read keeps them in your inbox — nothing is archived or deleted, and Undo restores unread."
            : "Promotions, newsletters and social updates. This is reversible and nothing is deleted.", "muted"),
        el("div", "actions", btn(`${verbs().all} ${ids.length}`, { icon: verbs().icon, kbd: "a", cls: "primary", onClick: () => bulkDone(ids) }),
            btn("Move all to Trash…", { icon: "trash", kbd: "t", cls: "danger", onClick: () => bulkTrash(ids) }),
            listToggle(bulkListOptions(), "All emails"),
            btn("Finish", { kbd: "Enter", cls: "ghost", icon: "arrowRight", onClick: nextStep })));
    if (suggest.length) hero.append(el("div", "notice-card gold", icon("unsubscribe"),
        el("div", "grow", node("strong", `${plural(suggest.length, "sender")} you haven't opened in 30 days`), node("p", suggest.slice(0, 4).map(group => group.name).join(", ") + (suggest.length > 4 ? "…" : ""), "muted small")),
        node("span", "Unsubscribe below", "small muted")));
    const max = Math.max(...senders.map(group => group.count));
    const table = el("div", "panel sender-table", el("div", "list-head", node("strong", "Senders by volume", "grow"), node("span", `${messages} messages`, "muted small")),
        ...senders.map(group => {
            const vol = el("div", "vol", node("span", `${group.count} · ${ago(group.lastDate)}`), el("div", "bar", Object.assign(node("span"), { style: `width:${100 * group.count / max}%` })));
            const who = el("div", "who", node("strong", group.name), node("span", group.sender));
            if (group.suggestUnsubscribe) who.firstChild.append(document.createTextNode(" "), node("span", "Not opened in 30 days", "chip vip"));
            const method = group.unsubscribe.web ? "web" : group.unsubscribe.mail ? "mail" : null;
            const options = { ...senderList(group), planThreads: group.threadIds };
            const row = el("div", "sender", node("span", ""), avatar(group.name, group.sender, "sm"), who, vol, el("div", "sender-actions",
                listToggle(options),
                method ? btn("Unsubscribe", { icon: "unsubscribe", iconOnly: true, title: "Unsubscribe…", onClick: () => unsubscribe(group, method) }) : null,
                btn("Auto-file", { icon: "zap", iconOnly: true, title: "Auto-file this sender at the start of each catch-up", onClick: () => setRule(group.sender, true) }),
                btn(verbs().done, { icon: verbs().icon, title: `${verbs().done}: ${group.live.length} from ${group.name}`, onClick: () => bulkDone(group.live, group.name) })));
            return ml?.id === options.id ? [row, mailListPanel(ml)] : [row];
        }).flat());
    return [hero, ...listHere("bulk"), table];
}
const bulkDone = (ids, name) => cuApply(ids, "done", "done", result => `${name ? `${name}: ` : ""}${plural(result.conversations, "conversation")} ${verbs().past}.`);
async function bulkTrash(ids) {
    if (busy || !ids.length) return;
    let plan;
    try { plan = await api("cleanup_preview", { kind: "catchup", threadIds: ids }); } catch (error) { explain(error); return; }
    if (!plan.count) { toast("Nothing to trash."); return; }
    const copy = [`Moves ${plural(plan.count, "message")} to Gmail Trash. You can undo or recover them for 30 days.`];
    if (plan.kept) copy.push(`${plan.kept} from VIPs or people you've emailed are kept.`);
    if ((await decision(`Trash ${plural(plan.count, "bulk message")}?`, copy.join(" "), `Move ${plan.count} to Trash`, { danger: true })).value !== "accept") return;
    busy = true;
    try {
        const result = await api("cleanup_trash", { token: plan.token, count: plan.count, confirmed: true });
        ids.forEach(id => cu.gone.add(id));
        cu.stats.trashed += ids.length;
        lastAction = { kind: "catchup", threadIds: ids, stat: "trashed" };
        toast(`${plural(result.changed, "message")} moved to Trash.`, { undo: true });
    } catch (error) { explain(error); }
    finally { busy = false; drawCatchup(); drawRail(); }
}
function drawDone() {
    const s = cu.stats, elapsed = cu.finishedAt - cu.startedAt;
    const handled = s.done + s.later + s.replied + s.read + s.archived + s.trashed;
    const left = needsList().length + cu.plan.fyi.reduce((sum, group) => sum + groupItems(group).length, 0) + bulkLiveIds().length;
    const stat = (value, label) => el("div", "stat", node("strong", String(value)), node("span", label));
    return el("div", "panel done", el("div", "badge-icon", icon("check")),
        node("p", `Inbox caught up in ${duration(elapsed)}`, "headline"),
        node("p", elapsed <= goalMs ? "Under your 5-minute goal." : "A bit over 5 minutes — auto-file rules will speed up the next one.", "muted"),
        el("div", "stats", stat(handled, "handled"), stat(s.done, verbs().past), stat(s.replied, "replied"), stat(s.later, "for later"),
            s.read ? stat(s.read, "alerts read") : null, s.archived ? stat(s.archived, "archived") : null, s.trashed ? stat(s.trashed, "trashed") : null,
            stat(left, "still unread")),
        el("div", "row", btn("Undo last batch", { icon: "undo", kbd: "z", cls: "big-undo", disabled: lastAction?.kind !== "catchup", onClick: undoLast }),
            btn("Needs attention", { icon: "radar", onClick: () => setView("attention") }), btn("New catch-up", { icon: "refresh", kbd: "n", cls: "ghost", onClick: startCatchup })),
        node("p", "Your next catch-up picks up whatever is still unread. Mail you marked read stays in your inbox.", "muted small"));
}

/* ---------- composer and reader ---------- */
function composer({ to, threadId, messageId, onSent, onCancel, autofocus = true }) {
    const form = el("form", "composer");
    const area = node("textarea");
    area.required = true; area.maxLength = 20000; area.placeholder = `Reply to ${to}…`;
    area.setAttribute("aria-label", `Reply to ${to}`);
    const submit = async send => {
        if (busy || !area.value.trim()) { area.focus(); return; }
        if (send && (await decision("Send this reply?", `Gmail will send your reply to ${to}.`, "Send reply")).value !== "accept") return;
        busy = true;
        try {
            await api(send ? "send" : "draft", { threadId, messageId, body: area.value, to, confirmed: send });
            toast(send ? `Reply sent to ${to}.` : "Draft saved in Gmail.");
            lastAction = null;
            area.value = "";
            onSent?.(send);
        } catch (error) { explain(error); }
        finally { busy = false; }
    };
    form.onsubmit = event => { event.preventDefault(); submit(true); };
    area.onkeydown = event => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(true); }
        if (event.key === "Escape" && onCancel) { event.preventDefault(); onCancel(); }
    };
    form.append(node("span", `To ${to}`, "composer-to"),
        el("div", "snippets", ...snippetsText.map(text => btn(text, { onClick: () => { area.value = area.value ? `${area.value}\n${text}` : text; area.focus(); } }))),
        area, el("div", "row", btn("Send", { icon: "send", kbd: "⌘↵", cls: "primary", onClick: () => submit(true) }),
            btn("Save draft", { cls: "ghost", onClick: () => submit(false) }), onCancel ? btn("Cancel", { kbd: "Esc", cls: "ghost", onClick: onCancel }) : null));
    if (autofocus) requestAnimationFrame(() => area.focus());
    return form;
}
function splitQuoted(text) {
    const lines = text.split("\n");
    const at = lines.findIndex((line, i) => /^On .{4,200}wrote:\s*$/.test(line.trim()) || (/^>/.test(line) && lines.slice(i).filter(l => l.trim()).every(l => /^>/.test(l))));
    return at > 0 ? [lines.slice(0, at).join("\n").trimEnd(), lines.slice(at).join("\n")] : [text, ""];
}
function textBody(body) {
    if (body.kind !== "text/html") return body.value;
    const template = node("template");
    template.innerHTML = body.value;
    for (const element of template.content.querySelectorAll("style,script,noscript,head,title,template,svg,math,iframe,object")) element.remove();
    for (const element of template.content.querySelectorAll("br,p,div,li,tr,blockquote,h1,h2,h3")) element.after(document.createTextNode("\n"));
    return template.content.textContent.replace(/\n{3,}/g, "\n\n").trim() || "[No displayable text]";
}
const labelNames = { INBOX: "Inbox", UNREAD: "Unread", STARRED: "Starred", IMPORTANT: "Important", CATEGORY_PERSONAL: "Primary", CATEGORY_UPDATES: "Updates",
    CATEGORY_PROMOTIONS: "Promotions", CATEGORY_SOCIAL: "Social", CATEGORY_FORUMS: "Forums", SPAM: "Spam", TRASH: "Trash" };
function conversationView(data, { sheet = false, onChange } = {}) {
    const participants = [...new Set(data.messages.map(message => parseFrom(message.from).name))];
    const labels = (data.labelIds ?? []).map(id => labelNames[id] ?? userLabels.find(label => label.id === id)?.name).filter(Boolean);
    const toolbar = el("div", "icon-row",
        btn("Done", { icon: "check", iconOnly: true, title: "Done — mark read, keep in inbox (e)", onClick: () => threadChange(data.id, "read", onChange) }),
        btn("Archive", { icon: "archive", iconOnly: true, title: "Archive (removes from inbox; no shortcut)", onClick: () => threadChange(data.id, "archive", onChange) }),
        btn(data.unread ? "Mark read" : "Mark unread", { icon: data.unread ? "mailOpen" : "mail", iconOnly: true, title: `${data.unread ? "Mark read" : "Mark unread"} (u)`,
            onClick: () => threadChange(data.id, data.unread ? "read" : "unread", onChange) }),
        btn(data.starred ? "Unstar" : "Star", { icon: "star", iconOnly: true, pressed: data.starred, title: `${data.starred ? "Unstar" : "Star"} (s)`,
            onClick: () => threadChange(data.id, data.starred ? "unstar" : "star", onChange) }),
        btn("Labels", { icon: "tag", iconOnly: true, title: "Labels", onClick: () => labelPicker([data.id], onChange) }),
        btn("Trash", { icon: "trash", iconOnly: true, cls: "danger", title: "Trash (#)", onClick: () => trashThread(data.id, onChange) }),
        sheet ? btn("Close", { icon: "x", iconOnly: true, title: "Close (Esc)", onClick: () => $("thread-dialog").close() }) : null);
    const head = el("header", "reader-head", node("h2", data.subject || "(No subject)"),
        el("div", "reader-meta", node("span", `${participants.join(", ")} · ${plural(data.messages.length, "message")}`, "participants"), toolbar),
        labels.length ? el("div", "chips", ...labels.map(label => node("span", label, "chip"))) : null);
    const last = data.messages.length - 1;
    const messages = el("div", "messages", ...data.messages.map((message, index) => {
        const from = parseFrom(message.from);
        const [main, quoted] = splitQuoted(textBody(message.body));
        const card = el("article", "message");
        const toggle = node("button", undefined, "message-head");
        toggle.type = "button";
        toggle.append(avatar(from.name, from.email, "sm"), el("span", "who", node("strong", from.name),
            node("span", index === last || card.dataset.collapsed === "false" ? `${from.email}${message.to ? ` → ${message.to}` : ""}` : main.split("\n").find(line => line.trim()) ?? "")),
            node("span", ago(message.date), "thread-time"));
        toggle.title = fullDate(message.date);
        const body = el("div", "message-body", node("div", main));
        if (quoted) body.append(el("details", "", node("summary", "•••"), node("div", quoted, "quoted")));
        if (message.replyTo && index !== last) body.append(el("div", "row", btn(`Reply to ${from.name}`, { icon: "reply", cls: "ghost", onClick: () => replyTarget(message) })));
        const collapsed = index !== last;
        card.dataset.collapsed = String(collapsed);
        body.hidden = collapsed;
        toggle.onclick = () => { body.hidden = !body.hidden; card.dataset.collapsed = String(body.hidden); };
        card.append(toggle, body);
        return card;
    }));
    if (!data.messages.length) messages.append(emptyState("mail", "No readable messages", ""));
    const target = data.messages.findLast(message => message.replyTo);
    const reply = target ? composer({ to: target.replyTo, threadId: data.id, messageId: target.id, autofocus: false, onSent: () => onChange?.() })
        : el("div", "composer", node("span", "This conversation has no reply address you can send to.", "muted small"));
    reply.id = sheet ? "sheet-composer" : "reader-composer";
    return [head, messages, reply];
    function replyTarget(message) {
        const fresh = composer({ to: message.replyTo, threadId: data.id, messageId: message.id, onSent: () => onChange?.() });
        fresh.id = reply.id;
        reply.replaceWith(fresh);
    }
}
async function openSheet(threadId) {
    const sheet = $("thread-sheet");
    sheet.replaceChildren(skeleton(3));
    if (!$("thread-dialog").open) $("thread-dialog").showModal();
    try {
        const data = await api("thread", { threadId });
        sheet.replaceChildren(...conversationView(data, { sheet: true, onChange: () => $("thread-dialog").close() }));
    } catch (error) { sheet.replaceChildren(errorState(error.message, () => openSheet(threadId))); }
}

/* ---------- list views (Needs attention + queues) ---------- */
async function loadList(append = false, refreshReader = false) {
    if (!status?.signedIn || (append && (!nextPage || listLoading))) return;
    const version = ++listVersion;
    listLoading = true;
    listError = undefined;
    if (!threads.length) { $("threads").replaceChildren(skeleton(7)); drawListHead(); }
    try {
        const data = view === "attention" ? await api("attention") : await api("list", { query: queue.query, ...(append ? { pageToken: nextPage } : {}) });
        if (version !== listVersion || !status?.signedIn) return;
        if (view === "attention") { attention = data; drawRail(); }
        threads = append ? [...new Map([...threads, ...data.items].map(item => [item.id, item])).values()] : data.items;
        if (view === "attention") threads = sectionOrder(threads);
        selected = new Set([...selected].filter(id => threads.some(item => item.id === id)));
        nextPage = data.nextPageToken;
        lastRefresh = Date.now();
        setLive(`Live · updated ${new Date(data.refreshedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
        if (refreshReader && activeId) await openThread(activeId, true);
    } catch (error) {
        if (version !== listVersion) return;
        threads = []; nextPage = undefined; listError = error.message;
    } finally {
        if (version === listVersion) { listLoading = false; drawThreads(); }
    }
}
const sectionOf = item => item.awaiting ? "reply" : item.vip ? "vip" : "other";
const sectionOrder = items => ["reply", "vip", "other"].flatMap(section => items.filter(item => sectionOf(item) === section));
function drawListHead() {
    $("list-title").textContent = view === "attention" ? "Needs attention" : queue.name;
    $("search").hidden = view === "attention";
    const summary = $("list-summary");
    summary.hidden = view !== "attention" || !attention;
    if (attention && view === "attention") {
        const c = attention.counts;
        const chip = (id, label, count) => {
            const button = btn(`${label} ${count}`, { cls: `filter ${id}`, pressed: attentionFilter === id, onClick: () => { attentionFilter = id; drawThreads(); } });
            return button;
        };
        summary.replaceChildren(chip("all", "All", c.total), chip("unread", "Unread", c.unread), chip("reply", "Reply needed", c.awaiting), chip("vip", "VIP", c.vip),
            counts ? node("span", `Inbox: ${counts.inbox.threadsUnread.toLocaleString()} unread in Gmail`, "muted small gmail-count") : "");
    }
    const total = view === "queue" ? queueTotal(queue.query) : null;
    $("list-meta").textContent = listLoading ? "Refreshing…" : total !== null && threads.length
        ? `Showing ${threads.length.toLocaleString()} of ${total.toLocaleString()}${total > threads.length ? " · Load more below" : ""}` : "";
    const bar = $("bulk");
    bar.hidden = !selected.size;
    bar.replaceChildren(node("strong", `${selected.size} selected`), node("span", "", "spacer"),
        btn("Archive", { icon: "archive", onClick: () => change([...selected], "archive") }), btn("Mark read", { icon: "mailOpen", onClick: () => change([...selected], "read") }),
        btn("Label", { icon: "tag", onClick: () => labelPicker([...selected]) }), btn("Clear", { icon: "x", iconOnly: true, onClick: () => { selected.clear(); drawThreads(); } }));
}
function drawThreads() {
    drawListHead();
    const list = $("threads");
    if (listError) { list.replaceChildren(errorState(listError, () => loadList())); return; }
    if (listLoading && !threads.length) return;
    const openHere = view === "attention" && ml?.host === "attention" ? [mailListPanel(ml)] : [];
    if (!threads.length) {
        list.replaceChildren(...openHere, view === "attention"
            ? emptyState("check", "You're all caught up", "Nothing in the last 30 days needs your attention.", "ok")
            : emptyState("inbox", "No conversations here", "Try another queue or search."));
        return;
    }
    const sections = { reply: ["Reply needed", "reply"], vip: ["From VIPs", "crown"], other: ["Other important", "flag"] };
    const rows = [];
    let current;
    const shown = view !== "attention" || attentionFilter === "all" ? threads
        : threads.filter(item => attentionFilter === "unread" ? item.unread : attentionFilter === "reply" ? item.awaiting : item.vip);
    if (!shown.length) { list.replaceChildren(...openHere, emptyState("check", "Nothing here", "No conversations match this filter.", "ok")); return; }
    let placed = false;
    const label = (cls, name, title, items) => {
        const options = { id: `attention:${cls}`, scope: { threadIds: items.map(item => item.id).slice(0, 500) }, title: `${title} — every email in these conversations`,
            host: "attention" };
        const open = ml?.host === "attention" && ml.id === options.id;
        if (open) placed = true;
        return [el("div", `section-label ${cls}`, icon(name), node("span", title), el("span", "grow"), listToggle(options)), ...(open ? [mailListPanel(ml)] : [])];
    };
    if (view === "attention" && attentionFilter === "unread") rows.push(...label("unread", "mail", "Unread", shown));
    for (const item of shown) {
        if (view === "attention" && attentionFilter !== "unread" && sectionOf(item) !== current) {
            current = sectionOf(item);
            rows.push(...label(current, sections[current][1], sections[current][0], shown.filter(other => sectionOf(other) === current)));
        }
        rows.push(threadRow(item));
    }
    if (view === "attention" && ml?.host === "attention" && !placed) rows.unshift(mailListPanel(ml));
    if (nextPage) rows.push(el("div", "row", btn("Load more", { cls: "ghost", disabled: listLoading, busy: listLoading ? "Loading…" : undefined, onClick: () => loadList(true) })));
    list.replaceChildren(...rows);
}
function threadRow(item) {
    const from = parseFrom(item.from);
    const row = el("div", "thread");
    row.dataset.active = String(item.id === activeId);
    row.dataset.unread = String(item.unread);
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `${from.name}: ${item.subject || "(No subject)"}`);
    const check = node("input", undefined, "check");
    check.type = "checkbox";
    check.checked = selected.has(item.id);
    check.setAttribute("aria-label", "Select conversation");
    check.onclick = event => event.stopPropagation();
    check.onchange = () => toggleSelect(item.id, check.checked);
    const main = el("div", "thread-main",
        el("div", "thread-top", node("span", `${from.name}${item.count > 1 ? ` (${item.count})` : ""}`, "thread-from"), node("span", ago(item.date), "thread-time")),
        node("span", item.subject || "(No subject)", "thread-subject"), node("span", item.snippet, "thread-snippet"));
    if (item.reasons?.length) {
        const primary = item.reasons.filter(reason => ["Awaiting your reply", "VIP", "Starred", "Important"].includes(reason)).slice(0, 2);
        const chips = el("span", "chips", ...(primary.length ? primary : item.reasons.slice(0, 1)).map(reason =>
            node("span", reason, `chip ${reason === "Awaiting your reply" ? "reply" : reason === "VIP" ? "vip" : ""}`)));
        chips.title = `Why it's here: ${item.reasons.join(", ")}`;
        main.append(chips);
    }
    const actions = el("div", "hover-actions",
        btn("Done", { icon: "check", iconOnly: true, title: "Done — mark read, keep in inbox (e)", onClick: () => change([item.id], "read") }),
        btn(item.unread ? "Mark read" : "Mark unread", { icon: item.unread ? "mailOpen" : "mail", iconOnly: true, title: item.unread ? "Mark read (u)" : "Mark unread (u)",
            onClick: () => change([item.id], item.unread ? "read" : "unread") }),
        btn(item.starred ? "Unstar" : "Star", { icon: "star", iconOnly: true, pressed: item.starred, title: "Star (s)", onClick: () => change([item.id], item.starred ? "unstar" : "star") }));
    row.append(check, avatar(from.name, from.email), main, actions);
    row.onclick = () => openThread(item.id);
    row.onkeydown = event => { if (event.key === "Enter" && event.target === row) openThread(item.id); };
    return row;
}
function toggleSelect(id, on) {
    if (on && selected.size >= 25) { toast("Select up to 25 conversations at a time.", { error: true }); drawThreads(); return; }
    if (on) selected.add(id); else selected.delete(id);
    drawThreads();
}
async function openThread(id, keep = false) {
    if (!status?.signedIn) return;
    const version = ++threadVersion;
    activeId = id;
    if (!keep) { conversation = undefined; $("reader").replaceChildren(skeleton(3)); }
    drawThreads();
    try {
        const data = await api("thread", { threadId: id });
        if (version !== threadVersion) return;
        const draft = $("reader-composer")?.querySelector("textarea")?.value;
        conversation = data;
        drawReader();
        if (keep && draft) $("reader-composer").querySelector("textarea").value = draft;
    } catch (error) {
        if (version !== threadVersion) return;
        conversation = undefined;
        $("reader").replaceChildren(errorState(error.message, () => openThread(id)));
    }
}
function drawReader() {
    if (!conversation) {
        $("reader").replaceChildren(emptyState("mail", "Pick a conversation", "Or press j to start at the top.", ""));
        return;
    }
    $("reader").replaceChildren(...conversationView(conversation, { onChange: () => loadList(false, true) }));
}
async function write(operation, body, success, undoable = true) {
    if (!status?.signedIn || busy) return false;
    busy = true;
    try {
        const result = await api(operation, body);
        lastAction = undoable ? { kind: "other" } : null;
        toast(success(result), { undo: undoable });
        return true;
    } catch (error) { explain(error); return false; }
    finally { busy = false; scheduleCounts(); await sync(); }
}
async function change(ids, operation, labelId, confirmed) {
    const ok = await write("modify", { ids, operation, labelId, confirmed }, result => result.changed ? {
        archive: "Archived.", read: "Marked read.", unread: "Marked unread.", star: "Starred.", unstar: "Star removed.", add_label: "Label applied.",
        remove_label: "Label removed.", trash: "Moved to Trash." }[operation] : "Nothing needed to change.");
    if (ok) {
        selected.clear();
        if (view === "catchup") {
            const known = ids.filter(id => cu.plan && [...cu.plan.needs, ...cu.plan.fyi.flatMap(group => group.items)].some(item => item.id === id) ||
                cu.plan?.bulk.senders.some(group => group.threadIds.includes(id)));
            if (["archive", "trash"].includes(operation) && known.length) {
                known.forEach(id => cu.gone.add(id));
                cu.stats.archived += known.length;
                lastAction = { kind: "catchup", threadIds: known, stat: "archived" };
            }
            drawCatchup(); drawRail();
            return ok;
        }
        if (["archive", "trash"].includes(operation) && ids.includes(activeId)) { activeId = conversation = undefined; drawReader(); }
        await loadList(false, Boolean(activeId));
    }
    return ok;
}
async function threadChange(id, operation, after) {
    const ok = await change([id], operation);
    if (ok && after && ["archive", "trash"].includes(operation)) after();
}
async function trashThread(id, after) {
    if ((await decision("Move this conversation to Trash?", "You can undo this or recover it from Trash for 30 days.", "Move to Trash", { danger: true })).value !== "accept") return;
    const ok = await change([id], "trash", undefined, true);
    if (ok) after?.();
}
async function labelPicker(ids, after) {
    if (busy) return;
    try {
        userLabels = await api("labels");
        if (!userLabels.length) { toast("Create a label in Gmail first."); return; }
        const { value, labelId } = await decision("Label", `Apply or remove a label on ${plural(ids.length, "conversation")}.`, "Apply label", { labels: userLabels });
        if (value !== "cancel") { await change(ids, value === "remove" ? "remove_label" : "add_label", labelId); after?.(); }
    } catch (error) { explain(error); }
}
async function undoLast() {
    await cuQueue;
    if (busy || !status?.signedIn) return;
    busy = true;
    try {
        const result = await api("undo");
        if (lastAction?.kind === "catchup") {
            for (const id of lastAction.threadIds) cu.gone.delete(id);
            cu.stats[lastAction.stat] = Math.max(0, cu.stats[lastAction.stat] - lastAction.threadIds.length);
            if (cu.step === "needs") { const index = needsList().findIndex(item => item.id === lastAction.threadIds[0]); if (index >= 0) cu.index = index; }
        }
        lastAction = null;
        toast(`Undone — ${plural(result.changed, "change")} reversed.`);
    } catch (error) { explain(error); }
    finally {
        busy = false;
        if (view === "catchup") { drawCatchup(); drawRail(); } else refreshView();
        if (ml) { const state = ml; state.picked.clear(); loadMailList().then(() => { if (ml === state && state.host === "catchup" && cu.plan) { syncCatchupFromList(state); drawCatchup(); } }); }
        scheduleCounts();
    }
}

/* ---------- Clean up ---------- */
async function loadCleanup(start = true) {
    if (view !== "cleanup" || cleanupLoading) return;
    const version = ++cleanupVersion;
    cleanupLoading = true;
    cleanupError = undefined;
    cleanupJob = { state: "listing", loaded: 0, total: 0 };
    drawCleanup();
    try {
        let snapshot = await api("cleanup", { start });
        while (snapshot.state === "listing" || snapshot.state === "loading") {
            if (version !== cleanupVersion) return;
            cleanupJob = snapshot;
            drawCleanup();
            await sleep(250);
            if (version !== cleanupVersion || !status?.signedIn) return;
            snapshot = await api("cleanup");
        }
        if (version !== cleanupVersion) return;
        if (snapshot.state === "failed") throw new Error(snapshot.error);
        const data = snapshot.result;
        cleanupData = data;
        senderPick = new Set([...senderPick].filter(sender => data.groups.some(group => group.sender === sender && !group.protected)));
        lastRefresh = Date.now();
        setLive(`Live · updated ${new Date(data.refreshedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`);
    } catch (error) {
        if (version !== cleanupVersion) return;
        cleanupData = undefined; cleanupError = error.message;
    } finally {
        if (version === cleanupVersion) { cleanupLoading = false; cleanupJob = undefined; drawCleanup(); drawRail(); }
    }
}
const tabMetric = group => cleanupTab === "unread" ? group.unread : cleanupTab === "read" ? group.read : group.count;
/** Apply a finished sender action to the scanned numbers so the table updates without a full rescan. */
function adjustSenders(senders, state, changed) {
    if (!cleanupData) return;
    for (const group of cleanupData.groups.filter(candidate => senders.includes(candidate.sender))) {
        if (state === "markread") { group.read += group.unread; group.unread = 0; continue; }
        const removed = state === "unread" ? group.unread : state === "read" ? group.read : group.count;
        group.count -= removed;
        if (state !== "read") group.unread = 0;
        if (state !== "unread") group.read = 0;
    }
    cleanupData.groups = cleanupData.groups.filter(group => group.count > 0);
    if (state !== "read") cleanupData.unread.messages = Math.max(0, cleanupData.unread.messages - changed);
    if (state !== "markread") cleanupData.total.messages = Math.max(0, cleanupData.total.messages - changed);
}
async function cleanupMarkRead(senders) {
    let changed = 0;
    const ok = await write("cleanup_mark_read", { senders }, result => { changed = result.changed; return result.changed
        ? `${plural(result.changed, "message")} marked read. They stay in your inbox.${result.more ? " More remain — run it again." : ""}` : "Nothing unread from them."; });
    if (ok) { senderPick.clear(); adjustSenders(senders, "markread", 0); cleanupData && (cleanupData.unread.messages = Math.max(0, cleanupData.unread.messages - changed)); drawCleanup(); drawRail(); }
}
function drawCleanup() {
    updateWorking();
    if (view !== "cleanup") return;
    const root = $("cleanup");
    if (cleanupError) { root.replaceChildren(el("div", "full panel", errorState(cleanupError, loadCleanup))); return; }
    const data = cleanupData;
    if (!data) {
        const job = cleanupJob ?? { state: "listing", loaded: 0, total: 0 };
        const pct = job.total ? Math.round(100 * job.loaded / job.total) : 4;
        root.replaceChildren(el("div", "full panel brief", node("p", "CLEAN UP", "eyebrow"),
            node("p", job.total ? `Scanning ${plural(job.total, "bulk message")}…` : "Paging through promotions, social, updates and newsletters…", "headline"),
            el("div", "progress-line", el("div", "bar", Object.assign(node("span"), { style: `width:${pct}%` })),
                node("span", job.total ? `${job.loaded} of ${job.total} read from headers — no message bodies.` : "Counting unread and read bulk mail…", "muted small")),
            skeleton(4)));
        return;
    }
    const totalRead = Math.max(0, data.total.messages - data.unread.messages);
    const groupsInTab = data.groups.filter(group => tabMetric(group) > 0).sort((a, b) => tabMetric(b) - tabMetric(a) || (b.lastDate ?? 0) - (a.lastDate ?? 0));
    const pickable = groupsInTab.filter(group => !group.protected);
    const picked = pickable.filter(group => senderPick.has(group.sender));
    const plus = more => more ? "+" : "";
    const tab = (id, label, count) => {
        const button = btn(`${label} ${count.toLocaleString()}`, { cls: "tab", onClick: () => { cleanupTab = id; senderPick.clear(); openMenu = undefined; drawCleanup(); } });
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(cleanupTab === id));
        return button;
    };
    const tabs = el("div", "tabs", tab("unread", "Unread", data.unread.messages), tab("read", "Already read", totalRead), tab("all", "All", data.total.messages));
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Show bulk mail by read state");
    const head = el("div", "full cleanup-head", el("div", "grow", node("h2", "Clean up"),
        node("p", `${data.total.messages.toLocaleString()}${plus(data.total.more)} bulk messages, ${data.unread.messages.toLocaleString()}${plus(data.unread.more)} unread · ` +
            `senders below from the newest ${data.scanned.toLocaleString()} (scanned ${data.scanned.toLocaleString()} of ${data.total.messages.toLocaleString()}${plus(data.total.more)}) · ` +
            `${data.spam.count}${plus(data.spam.more)} in Spam. Mark read keeps mail in your inbox; Trash asks first (30-day undo).`, "muted"),
        cleanupJob ? node("p", `Rescanning… ${cleanupJob.loaded} of ${cleanupJob.total || "?"}`, "small muted") : null), tabs);
    const allBox = node("input");
    allBox.type = "checkbox";
    allBox.checked = picked.length > 0 && picked.length === Math.min(25, pickable.length);
    allBox.indeterminate = picked.length > 0 && !allBox.checked;
    allBox.setAttribute("aria-label", "Select all senders");
    allBox.onchange = () => { senderPick = new Set(allBox.checked ? pickable.slice(0, 25).map(group => group.sender) : []); drawCleanup(); };
    const pickedSenders = picked.map(group => group.sender);
    const what = cleanupTab;
    const listHead = el("div", "list-head", allBox,
        node("strong", picked.length ? `${picked.length} selected` : { unread: "Senders with unread bulk mail", read: "Senders with already-read bulk mail", all: "Senders by volume" }[cleanupTab], "grow"),
        picked.length && cleanupTab !== "read" ? btn(`Mark all read (${plural(picked.length, "sender")})`, { icon: "mailOpen", cls: "primary", onClick: () => cleanupMarkRead(pickedSenders) }) : null,
        picked.length ? btn(`Trash ${what} from ${plural(picked.length, "sender")}…`, { icon: "trash", cls: "danger solid",
            onClick: () => cleanupConfirm({ kind: "senders", senders: pickedSenders, state: cleanupTab }) }) : null);
    const max = Math.max(1, ...groupsInTab.map(tabMetric));
    const rows = groupsInTab.map(group => {
        const box = node("input");
        box.type = "checkbox";
        box.disabled = group.protected;
        box.checked = senderPick.has(group.sender);
        box.setAttribute("aria-label", `Select ${group.name}`);
        box.onchange = () => {
            if (box.checked && senderPick.size >= 25) { toast("Select up to 25 senders at a time.", { error: true }); box.checked = false; return; }
            box.checked ? senderPick.add(group.sender) : senderPick.delete(group.sender); drawCleanup();
        };
        const tags = el("span", "chips");
        if (group.newsletter) tags.append(node("span", "Newsletter", "chip"));
        if (group.protected) tags.append(node("span", group.vip ? "VIP · protected" : "You've emailed · protected", "chip vip"));
        const who = el("div", "who", el("strong", "", document.createTextNode(`${group.name} `), tags), node("span", group.sender));
        const vol = el("div", "vol", el("span", "split", ...(cleanupTab === "read"
            ? [node("strong", `${group.read} read`), document.createTextNode(` · ${group.unread} unread`)]
            : [node("strong", `${group.unread} unread`, group.unread ? "unread" : ""), document.createTextNode(` · ${group.read} read`)])),
            el("div", "bar", Object.assign(node("span"), { style: `width:${100 * tabMetric(group) / max}%` })));
        const expanded = ml?.id === `sender:${group.sender}`;
        const method = group.unsubscribe.web ? "web" : group.unsubscribe.mail ? "mail" : null;
        const menuOpen = openMenu === `menu:${group.sender}`;
        const menu = el("div", "menu", btn("More actions", { icon: "more", iconOnly: true, onClick: () => { openMenu = menuOpen ? undefined : `menu:${group.sender}`; drawCleanup(); } }));
        if (menuOpen) menu.append(el("div", "menu-list",
            group.unread && cleanupTab !== "unread" ? btn(`Mark ${group.unread} read`, { icon: "mailOpen", disabled: group.protected, onClick: () => { openMenu = undefined; cleanupMarkRead([group.sender]); } }) : null,
            group.unread ? btn("Trash unread from sender…", { icon: "trash", disabled: group.protected, onClick: () => { openMenu = undefined; cleanupConfirm({ kind: "senders", senders: [group.sender], state: "unread" }); } }) : null,
            group.read ? btn("Trash read from sender…", { icon: "trash", disabled: group.protected, onClick: () => { openMenu = undefined; cleanupConfirm({ kind: "senders", senders: [group.sender], state: "read" }); } }) : null,
            cleanupTab !== "all" ? btn("Trash all from sender…", { icon: "trash", disabled: group.protected, onClick: () => { openMenu = undefined; cleanupConfirm({ kind: "senders", senders: [group.sender], state: "all" }); } }) : null,
            method ? btn(method === "web" ? "Unsubscribe…" : "Unsubscribe by email…", { icon: "unsubscribe", onClick: () => { openMenu = undefined; unsubscribe(group, method); } }) : null,
            btn("Always clean", { icon: "zap", disabled: group.protected || data.rules.some(rule => rule.query === `from:${group.sender}`),
                onClick: () => { openMenu = undefined; saveRules([...data.rules, { name: group.name.slice(0, 50), query: `from:${group.sender}` }], `Always-clean rule added for ${group.sender}.`); } }),
            null));
        const primary = cleanupTab === "unread"
            ? btn("Mark read", { icon: "mailOpen", disabled: group.protected, title: group.protected ? "Protected sender" : `Mark every unread message from ${group.sender} read (stays in your inbox)`,
                onClick: () => cleanupMarkRead([group.sender]) })
            : btn(cleanupTab === "read" ? "Trash read…" : "Clean up", { icon: "trash", disabled: group.protected, title: group.protected ? "Protected sender" : `Trash ${what} mail from ${group.sender}…`,
                onClick: () => cleanupConfirm({ kind: "senders", senders: [group.sender], state: cleanupTab }) });
        const toggle = btn(expanded ? "Hide emails" : "Emails", { icon: expanded ? "down" : "chevron", pressed: expanded,
            title: expanded ? "Hide this sender's emails" : `Show every email from ${group.sender} and pick some`, onClick: () => openMailList(senderList(group)) });
        const row = el("div", "sender", box, avatar(group.name, group.sender, "sm"), who, vol, el("div", "sender-actions", toggle, primary, menu));
        row.dataset.open = String(expanded);
        row.classList.add("clickable");
        row.onclick = event => { if (!event.target.closest("input, button, a, .menu")) openMailList(senderList(group)); };
        return expanded ? [row, mailListPanel(ml)] : [row];
    }).flat();
    if (ml?.host === "cleanup" && !groupsInTab.some(group => `sender:${group.sender}` === ml.id)) rows.unshift(mailListPanel(ml));
    const senders = el("div", "panel sender-table", listHead, ...(rows.length ? rows : [emptyState("check", cleanupTab === "unread" ? "No unread bulk mail" : "No bulk mail here", "Nice and tidy.", "ok")]));
    const spam = el("div", "panel box", el("div", "box-head", el("div", "row", el("span", "type-icon security", icon("shield")), node("h3", "Spam")),
        node("span", `${data.spam.count}${data.spam.more ? "+" : ""}`, "big-num")));
    if (data.spam.suspects.length) spam.append(node("strong", "Possibly not spam", "small"),
        ...data.spam.suspects.map(item => { const from = parseFrom(item.from); return el("div", "suspect", el("div", "text", node("strong", from.name), node("span", item.subject || "(No subject)")),
            btn("Not spam", { icon: "shieldCheck", title: "Move to your inbox", onClick: () => notSpam([item.id], from.name) })); }),
        node("p", "VIPs and people you've emailed are never deleted from Spam in bulk.", "small muted"));
    if (data.spam.samples.length) spam.append(el("ul", "recent", ...data.spam.samples.map(item => node("li", `${parseFrom(item.from).name} — ${item.subject || "(No subject)"}`))));
    spam.append(el("div", "row", btn("Move to Trash…", { icon: "trash", disabled: !data.spam.count, onClick: () => cleanupConfirm({ kind: "spam" }) }),
        btn("Delete forever…", { icon: "x", cls: "danger", disabled: !data.spam.count || status?.purge?.state === "waiting",
            busy: status?.purge?.state === "waiting" ? "Waiting for Google approval…" : undefined, onClick: confirmPurge })),
        node("p", "Delete forever can't be undone and asks Google for one-time full access.", "small muted"));
    const ruleForm = el("form", "rule-form", Object.assign(node("input"), { name: "name", maxLength: 50, placeholder: "Rule name", required: true }),
        Object.assign(node("input"), { name: "query", maxLength: 500, placeholder: "Gmail search, e.g. from:deals@shop.com", required: true }),
        btn("Add rule", { icon: "plus" }));
    ruleForm.lastChild.type = "submit";
    ruleForm.onsubmit = event => { event.preventDefault(); const rule = Object.fromEntries(new FormData(ruleForm)); saveRules([...data.rules, rule], "Rule added."); };
    const rules = el("div", "panel box", el("div", "box-head", node("h3", "Always-clean rules"), node("span", String(data.rules.length), "count")),
        ...data.rules.map((rule, index) => el("div", "rule", el("div", "grow", node("strong", rule.name), node("code", rule.query)),
            btn("Run", { icon: "trash", title: "Trash matches…", onClick: () => cleanupConfirm({ kind: "rule", index }) }),
            btn("Remove", { icon: "x", iconOnly: true, onClick: () => saveRules(data.rules.filter((_, other) => other !== index), "Rule removed.") }))),
        data.rules.length ? null : node("p", "Saved Gmail searches you can clear in one click.", "small muted"), ruleForm);
    root.replaceChildren(head, senders, el("div", "side", spam, rules));
}
/* ---------- Shared email list: one component for Clean up senders, Catch up steps and groups, and Needs attention ---------- */
/**
 * Opens (or closes, if already open) the shared list. `scope` is sent to the server as-is:
 *   { sender } – every email from one sender; { senders } – inbox emails from a group of senders; { threadIds } – every received email in those conversations.
 * `host` is the view that renders the panel, and `planThreads` are the Catch up conversations it covers.
 */
async function openMailList({ id, scope, title, name, host, planThreads, protectedSender: shielded = false }) {
    if (ml?.id === id) { closeMailList(); return; }
    ml = { id, scope, title, name: name ?? title, host, planThreads, protected: shielded, filter: "all", items: [], picked: new Set(), loading: true };
    drawHost(ml);
    await loadMailList();
}
function closeMailList() { const state = ml; ml = undefined; if (state) drawHost(state); }
function drawHost(state) {
    if (state.host === "cleanup") drawCleanup();
    else if (state.host === "catchup") drawCatchup();
    else if (state.host === "attention") drawThreads();
}
async function loadMailList(more = false) {
    const state = ml;
    if (!state || !status?.signedIn) return;
    state.loading = true; state.error = undefined;
    drawHost(state);
    try {
        const result = await api("mail_list", { scope: state.scope, filter: state.filter,
            offset: more ? state.items.length : 0, limit: more ? 50 : Math.min(200, Math.max(50, state.items.length)) });
        if (ml !== state) return;
        state.items = more ? [...state.items, ...result.items] : result.items;
        state.total = result.total; state.counts = result.counts; state.key = result.key;
        if (state.scope.sender) state.protected = result.protected;
        state.unreadThreads = new Set(result.unreadThreads);
    } catch (error) { if (ml === state) state.error = error.message; }
    finally { if (ml === state) { state.loading = false; drawHost(state); } }
}
async function selectAllList() {
    const state = ml;
    try {
        const result = await api("mail_list", { scope: state.scope, filter: state.filter, offset: 0, limit: 1, refresh: false, withIds: true });
        if (ml !== state) return;
        state.picked = new Set(result.ids);
        if (result.capped) toast(`Selected the newest ${result.ids.length.toLocaleString()}. Actions work on up to 1,000 emails at a time.`);
        drawHost(state);
    } catch (error) { explain(error); }
}
/** After a change, reload the list and bring the hosting view's numbers along. */
async function afterListChange(state) {
    const before = state.counts;
    state.picked.clear(); state.anchor = undefined;
    await loadMailList();
    const after = ml === state ? state.counts : undefined;
    if (state.host === "cleanup") {
        const group = cleanupData?.groups.find(candidate => candidate.sender === state.scope.sender);
        if (before && after && group) {
            const unreadGone = before.unread - after.unread, readGone = before.read - after.read;
            group.unread = Math.max(0, group.unread - unreadGone);
            group.read = Math.max(0, group.read - readGone);
            group.count = group.unread + group.read;
            cleanupData.unread.messages = Math.max(0, cleanupData.unread.messages - unreadGone);
            cleanupData.total.messages = Math.max(0, cleanupData.total.messages - (before.all - after.all));
        }
    }
    if (state.host === "catchup" && after && cu.plan) syncCatchupFromList(state);
    if (state.host === "attention") loadList();
    drawHost(state); drawRail(); scheduleCounts();
}
/** Catch up's cards and groups are unread conversations: one with no unread email left is handled; one made unread again comes back. */
function syncCatchupFromList(state) {
    for (const threadId of state.planThreads ?? []) {
        if (state.unreadThreads.has(threadId)) cu.gone.delete(threadId); else cu.gone.add(threadId);
    }
    const index = needsList().length;
    if (cu.index > index) cu.index = index;
}
async function listApply(operation) {
    const state = ml, ids = [...state.picked];
    if (!ids.length) return;
    const done = { read: "marked read", unread: "marked unread", archive: "archived" }[operation];
    const ok = await write("mail_apply", { key: state.key, ids, operation }, result => result.changed
        ? `${plural(result.changed, "email")} ${done}.${result.changed < result.selected ? ` ${result.selected - result.changed} already were.` : ""}`
        : `Nothing to change: the selected emails are already ${done}.`);
    if (ok) await afterListChange(state);
}
async function listTrash() {
    const state = ml;
    if (!state?.picked.size || busy || !status?.signedIn) return;
    let plan;
    try { plan = await api("cleanup_preview", { kind: "messages", key: state.key, ids: [...state.picked] }); } catch (error) { explain(error); return; }
    const keptWhy = [plan.starred ? `${plural(plan.starred, "starred email")}` : "", plan.kept ? `${plural(plan.kept, "email")} from VIPs or people you've emailed` : ""].filter(Boolean);
    if (!plan.count) { toast(keptWhy.length ? `Nothing to trash: kept ${keptWhy.join(" and ")}.` : "Nothing to trash."); return; }
    const copy = [`Moves exactly ${plural(plan.count, "selected email")}${state.scope.sender ? ` from ${state.name}` : ""} to Gmail Trash.`];
    if (keptWhy.length) copy.push(`Kept: ${keptWhy.join(" and ")}.`);
    copy.push("Undo or recover from Trash for 30 days.");
    if ((await decision(`Trash ${plural(plan.count, "email")}?`, copy.join(" "), `Move ${plan.count} to Trash`, { danger: true })).value !== "accept") return;
    const ok = await write("cleanup_trash", { token: plan.token, count: plan.count, confirmed: true }, result => `${plural(result.changed, "email")} moved to Trash.`);
    if (ok) await afterListChange(state);
}
function openListItem(state, item) {
    if (state.host === "attention") openThread(item.threadId); else openSheet(item.threadId);
}
function mailListPanel(state) {
    const counts = state.counts, redraw = () => drawHost(state);
    const filterName = { all: "All", unread: "Unread", read: "Read" };
    const chips = el("div", "sm-filters", ...Object.keys(filterName).map(filter => btn(filterName[filter], { cls: "chip-btn", pressed: state.filter === filter,
        onClick: () => { if (state.filter === filter) return; state.filter = filter; state.items = []; state.picked.clear(); state.anchor = undefined; loadMailList(); } })));
    const summary = counts ? `${counts.all.toLocaleString()}${counts.more ? "+" : ""} ${counts.all === 1 ? "email" : "emails"} · ${counts.unread.toLocaleString()} unread · ${counts.read.toLocaleString()} read` : "Loading emails…";
    const head = el("div", "sm-head", el("div", "grow", node("strong", state.title), node("span", summary, "muted small sm-counts")),
        chips, btn("Close", { icon: "x", iconOnly: true, title: "Close the email list", onClick: closeMailList }));
    const pageIds = state.items.map(item => item.id);
    const pageAll = pageIds.length > 0 && pageIds.every(id => state.picked.has(id));
    const n = state.picked.size;
    const pageBox = node("input");
    pageBox.type = "checkbox";
    pageBox.checked = pageAll;
    pageBox.indeterminate = n > 0 && !pageAll;
    pageBox.setAttribute("aria-label", "Select all shown emails");
    pageBox.onchange = () => { if (pageBox.checked) pageIds.forEach(id => state.picked.add(id)); else state.picked.clear(); redraw(); };
    const single = n === 1 ? state.items.find(item => state.picked.has(item.id)) : undefined;
    const toolbar = el("div", "sm-toolbar", pageBox,
        node("span", n ? `${n.toLocaleString()} selected` : `${state.items.length.toLocaleString()} of ${(state.total ?? 0).toLocaleString()} shown`, "sm-picked"),
        pageAll && (state.total ?? 0) > n ? btn(`Select all ${state.total.toLocaleString()}`, { cls: "link", onClick: selectAllList }) : null,
        n ? btn("Select none", { cls: "link", onClick: () => { state.picked.clear(); state.anchor = undefined; redraw(); } }) : null,
        el("span", "grow"),
        btn("Mark read", { icon: "mailOpen", disabled: !n, onClick: () => listApply("read") }),
        btn("Mark unread", { icon: "mail", disabled: !n, onClick: () => listApply("unread") }),
        btn("Archive", { icon: "archive", disabled: !n, title: "Archive the selected emails (removes them from the inbox)", onClick: () => listApply("archive") }),
        btn("Trash…", { icon: "trash", cls: "danger", disabled: !n || state.protected,
            title: state.protected ? "VIPs and people you've emailed can't be trashed in bulk" : "Move the selected emails to Trash (asks first; starred and protected senders are kept)", onClick: listTrash }),
        btn("Open", { icon: "open", disabled: !single, title: "Open the selected email in the reader", onClick: () => openListItem(state, single) }));
    const many = !state.scope.sender;
    const rows = state.items.map((item, index) => {
        const box = node("input");
        box.type = "checkbox";
        box.checked = state.picked.has(item.id);
        box.setAttribute("aria-label", `Select “${item.subject || "(No subject)"}”`);
        box.onclick = event => {
            const on = box.checked;
            const [from, to] = event.shiftKey && state.anchor !== undefined ? [Math.min(state.anchor, index), Math.max(state.anchor, index)] : [index, index];
            for (let i = from; i <= to; i++) on ? state.picked.add(state.items[i].id) : state.picked.delete(state.items[i].id);
            state.anchor = index;
            redraw();
        };
        const tags = el("span", "chips");
        if (item.spam) tags.append(node("span", "Spam", "chip danger"));
        else if (!item.inbox) tags.append(node("span", "Archived", "chip"));
        if (item.starred) tags.append(node("span", "Starred", "chip vip"));
        if (many && item.protected) tags.append(node("span", "Protected", "chip vip"));
        const text = el("button", "sm-text", node("strong", item.subject || "(No subject)"),
            node("span", many ? `${item.name} — ${item.snippet}` : item.snippet, "muted small"));
        text.type = "button";
        text.title = "Open in the reader";
        text.onclick = () => openListItem(state, item);
        const dot = node("span", "", "sm-dot");
        dot.title = item.unread ? "Unread" : "Read";
        const row = el("div", "sm-row", box, dot, text, tags, node("span", item.date ? ago(item.date) : "", "small muted sm-date"));
        row.dataset.id = item.id;
        row.dataset.unread = String(item.unread);
        row.dataset.picked = String(state.picked.has(item.id));
        return row;
    });
    const remaining = (state.total ?? 0) - state.items.length;
    const foot = state.loading ? (state.items.length ? el("p", "small muted sm-foot loading-line", node("span", "", "spinner"), node("span", `Loading more… (${state.items.length.toLocaleString()} of ${(state.total ?? 0).toLocaleString()})`)) : skeleton(3))
        : state.error ? el("div", "sm-foot", node("span", state.error, "small error-text"), btn("Retry", { onClick: () => loadMailList() }))
        : remaining > 0 ? el("div", "sm-foot", btn(`Load ${Math.min(50, remaining)} more (${state.items.length.toLocaleString()} of ${state.total.toLocaleString()})`, { icon: "down", onClick: () => loadMailList(true) }))
        : state.items.length ? node("p", `All ${plural(state.items.length, "email")} shown.`, "small muted sm-foot")
        : node("p", { all: "No emails here.", unread: "No unread emails here.", read: "No read emails here." }[state.filter], "small muted sm-foot");
    const panel = el("section", "sender-mail", head, toolbar, el("div", "sm-list", ...rows), foot);
    panel.dataset.list = state.id;
    panel.setAttribute("aria-label", state.title);
    return panel;
}
/** Small "Emails" toggle that opens the shared list for a group in any view. */
function listToggle(options, label = "Emails") {
    const open = ml?.id === options.id;
    return btn(open ? "Hide emails" : label, { icon: open ? "down" : "list", pressed: open, cls: "list-toggle",
        title: open ? "Hide the email list" : "See every email here, read and unread, and act on any of them", onClick: event => { event?.stopPropagation?.(); openMailList(options); } });
}
const senderList = group => ({ id: `sender:${group.sender}`, scope: { sender: group.sender }, title: `All emails from ${group.name}`, name: group.name, host: view, protectedSender: group.protected });
async function cleanupConfirm(body) {
    if (!status?.signedIn || busy) return;
    let plan;
    try { plan = await api("cleanup_preview", body); } catch (error) { explain(error); return; }
    if (!plan.count) { toast(plan.kept ? `Nothing to clean: all ${plan.kept} matches are from VIPs or people you've emailed.` : "Nothing to clean."); return; }
    const copy = [`Moves ${plan.label} to Gmail Trash.`];
    if (plan.kept) copy.push(`${plan.kept} from VIPs or people you've emailed are kept.`);
    if (plan.more) copy.push(`Only the first ${plan.limit} are included; run it again for the rest.`);
    copy.push("Starred mail is kept. Undo or recover from Trash for 30 days.");
    const noun = plan.state && plan.state !== "all" ? `${plan.state} message` : "message";
    const title = body.kind === "senders" ? `Trash ${plural(plan.count, noun)} from ${plural(plan.senders, "sender")}?` : `Move ${plural(plan.count, "message")} to Trash?`;
    if ((await decision(title, copy.join(" "), `Move ${plan.count} to Trash`, { danger: true })).value !== "accept") return;
    let changed = 0;
    const ok = await write("cleanup_trash", { token: plan.token, count: plan.count, confirmed: true }, result => { changed = result.changed; return `${plural(result.changed, "message")} moved to Trash.`; });
    if (!ok) return;
    senderPick.clear();
    if (body.kind === "senders") { adjustSenders(body.senders, plan.state, changed); drawCleanup(); drawRail(); }
    else await loadCleanup();
}
async function notSpam(ids, name) {
    const ok = await write("not_spam", { ids }, result => result.changed ? `Moved ${name}'s message to your inbox.` : "It was already out of Spam.");
    if (ok) await loadCleanup();
}
async function confirmPurge() {
    if (!status?.signedIn || busy) return;
    let plan;
    try { plan = await api("cleanup_preview", { kind: "spam_purge" }); } catch (error) { explain(error); return; }
    if (!plan.count) { toast(plan.kept ? `Nothing to delete: all ${plan.kept} spam messages are from VIPs or people you've emailed.` : "Spam is already empty."); return; }
    const noun = plural(plan.count, "spam message");
    const copy = [`This permanently deletes ${noun}. It can't be undone or recovered.`];
    if (plan.kept) copy.push(`${plan.kept} from VIPs or people you've emailed are kept for you to review.`);
    if (plan.more) copy.push(`Only the first ${plan.limit} are included.`);
    copy.push(`Next, Google asks you to approve one-time full Gmail access for ${status.account}; it's revoked right after and you'll sign in again.`);
    if ((await decision(`Permanently delete ${noun}?`, copy.join(" "), `Delete ${plan.count} forever`, { danger: true })).value !== "accept") return;
    try {
        await api("spam_purge", { token: plan.token, count: plan.count, confirmed: true });
        toast(`Approve full Gmail access in your browser to delete ${noun}. Nothing is deleted until you approve.`);
    } catch (error) { explain(error); }
    await sync();
}
async function unsubscribe(group, method) {
    const target = group.unsubscribe[method];
    let where = target;
    try { where = method === "web" ? new URL(target).host : decodeURIComponent(new URL(target).pathname); } catch {}
    const copy = method === "web" ? `Opens ${where} in your browser to finish unsubscribing. Nothing is sent from Gmail.`
        : `Opens a pre-addressed email to ${where} in your mail app. Review and send it yourself; nothing is sent automatically.`;
    if ((await decision(`Unsubscribe from ${group.name}?`, copy, method === "web" ? "Open unsubscribe page" : "Open email")).value !== "accept") return;
    try { await api("unsubscribe", { sender: group.sender, method, confirmed: true }); toast(`Opened unsubscribe for ${group.name}.`); }
    catch (error) { explain(error); }
}
async function saveRules(rules, message) {
    try {
        const savedRules = await api("save_rules", { rules });
        if (cleanupData) { cleanupData.rules = savedRules; drawCleanup(); }
        toast(message);
    } catch (error) { explain(error); }
}

/* ---------- settings dialogs ---------- */
async function editVips() {
    try { $("vip-editor").value = (await api("vips")).join("\n"); $("vip-dialog").showModal(); } catch (error) { explain(error); }
}
function addQueueRow(item = {}) {
    if ($("queue-editor").children.length >= 30) return;
    const row = el("div", "queue-inputs");
    for (const [label, name, limit] of [["Name", "name", 50], ["Gmail search", "query", 500]]) {
        const field = node("label", label);
        field.append(Object.assign(node("input"), { name, maxLength: limit, value: item[name] ?? "" }));
        row.append(field);
    }
    row.append(btn("Remove", { icon: "x", iconOnly: true, onClick: () => row.remove() }));
    $("queue-editor").append(row);
}
function editQueues() { $("queue-editor").replaceChildren(); saved.forEach(addQueueRow); $("queue-dialog").showModal(); }
async function lockDesk() {
    try { await api("lock"); status = { configured: true, signedIn: false }; showStatus(); } catch (error) { explain(error); }
}

/* ---------- sync loop ---------- */
async function sync() {
    if (polling || retired) return;
    polling = true;
    try {
        const before = status;
        status = await api("status"); updateWorking();
        drawBuild();
        if (!status.signedIn) {
            showStatus();
            if (status.error) toast(status.error, { error: true });
            else if (status.info && status.info !== before?.info) toast(status.info);
            return;
        }
        if (!before?.signedIn) {
            showStatus();
            drawHeader();
            configuring = false;
            view = "catchup";
            setView("catchup");
            saved = (await api("queues").catch(() => [])).map(entry => ({ ...entry, icon: "search" }));
            userLabels = await api("labels").catch(() => []);
            drawRail();
            viewSeq = status.view?.seq;
            refreshCounts();
            return;
        }
        if (Date.now() - countsAt > 60_000 && !document.hidden) refreshCounts();
        if (status.purge && status.purge.seq !== purgeSeen) {
            purgeSeen = status.purge.seq;
            if (status.purge.state === "failed") toast(status.purge.message, { error: true });
            if (view === "cleanup") drawCleanup();
        }
        if (status.view && status.view.seq !== viewSeq) {
            viewSeq = status.view.seq;
            if (status.view.name === "catchup") { setView("catchup"); adoptAgentCatchup(); }
            else setView(status.view.name === "cleanup" ? "cleanup" : "attention");
        } else if (status.revision !== before.revision && status.query !== before.query && status.query && status.query !== queue.query) {
            setView("queue", { name: "Search results", query: status.query, icon: "search" });
        } else if (status.threadId && status.threadId !== before.threadId) {
            openSheet(status.threadId);
        } else if (view !== "catchup" && !ml && !busy && !listLoading && !cleanupLoading && !anyDialogOpen() && Date.now() - lastRefresh >= 60_000) {
            lastRefresh = Date.now();
            refreshView();
        }
    } catch (error) { explain(error); }
    finally { polling = false; }
}
async function adoptAgentCatchup() {
    const version = ++cu.version;
    try {
        const snapshot = await api("catchup");
        if (version !== cu.version || snapshot.state !== "ready") return;
        resetCatchup();
        adoptPlan(snapshot);
        cu.loading = false;
        drawCatchup(); drawRail();
    } catch (error) { explain(error); }
}

/* ---------- keyboard ---------- */
function catchupKey(keyName, event) {
    if (!cu.plan) return false;
    if (keyName === "enter") { if (cu.step === "done") return false; nextStep(); return true; }
    if (cu.step === "brief" && keyName === "a" && cu.plan.autoFile.threadIds.some(id => !cu.gone.has(id))) { applyAutoFile(); return true; }
    if (cu.step === "needs") {
        const item = currentCard();
        if (keyName === "j" || keyName === "arrowright") { cu.index++; cu.composing = false; drawCatchup(); return true; }
        if (keyName === "k" || keyName === "arrowleft") { cu.index = Math.max(0, cu.index - 1); cu.composing = false; drawCatchup(); return true; }
        if (!item || event.repeat) return false;
        if (keyName === "e") { cardDone(item); return true; }
        if (keyName === "l") { cardLater(item); return true; }
        if (keyName === "o") { openSheet(item.id); return true; }
        if (keyName === "m" && cu.plan.canSummarize) { summarize(item); return true; }
        if (keyName === "r" && item.replyTo) { cu.composing = true; drawCatchup(); return true; }
    }
    if (cu.step === "fyi") {
        const groups = cu.plan.fyi;
        if (keyName === "j" || keyName === "k") {
            const live = groups.map((group, index) => groupItems(group).length ? index : -1).filter(index => index >= 0);
            const at = live.indexOf(cu.focus);
            cu.focus = live[Math.max(0, Math.min(live.length - 1, (at < 0 ? 0 : at) + (keyName === "j" ? 1 : -1)))] ?? 0;
            drawCatchup();
            document.querySelector('.group[data-focus="true"]')?.scrollIntoView({ block: "nearest" });
            return true;
        }
        const group = groups[cu.focus];
        if (!group || !groupItems(group).length || event.repeat) return false;
        if (keyName === "a") { groupApply(group, group.keep ? "read" : "done"); return true; }
        if (keyName === "x") { cu.expanded.has(group.type) ? cu.expanded.delete(group.type) : cu.expanded.add(group.type); drawCatchup(); return true; }
        if (keyName === "p" && cu.expanded.has(group.type)) { pull(groupItems(group)[0]); return true; }
    }
    if (cu.step === "bulk" && !event.repeat) {
        if (keyName === "a") { bulkDone(bulkLiveIds()); return true; }
        if (keyName === "t") { bulkTrash(bulkLiveIds()); return true; }
    }
    if (cu.step === "done" && keyName === "n") { startCatchup(); return true; }
    return false;
}
function listKey(keyName, event) {
    if (keyName === "/") { if (view === "attention") setView("queue", builtIn[0]); $("query").focus(); return true; }
    if (keyName === "j" || keyName === "k") {
        const index = threads.findIndex(item => item.id === activeId);
        const item = threads[index < 0 ? (keyName === "j" ? 0 : threads.length - 1) : index + (keyName === "j" ? 1 : -1)];
        if (item) { openThread(item.id); requestAnimationFrame(() => document.querySelector('.thread[data-active="true"]')?.scrollIntoView({ block: "nearest" })); }
        return true;
    }
    if (!conversation || event.repeat) return false;
    if (keyName === "e") { threadChange(conversation.id, "read"); return true; }
    if (keyName === "s") { change([conversation.id], conversation.starred ? "unstar" : "star"); return true; }
    if (keyName === "u") { change([conversation.id], conversation.unread ? "read" : "unread"); return true; }
    if (keyName === "#") { trashThread(conversation.id); return true; }
    if (keyName === "x") { toggleSelect(conversation.id, !selected.has(conversation.id)); return true; }
    if (keyName === "r") { $("reader-composer")?.querySelector("textarea")?.focus(); return true; }
    return false;
}
document.addEventListener("keydown", event => {
    if (!status?.signedIn || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (event.target.closest("input,textarea,select,[contenteditable]") || anyDialogOpen()) return;
    if (event.target.closest("button") && event.key === "Enter") return;
    const keyName = event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase();
    let handled = false;
    if (event.key === "?") { showHelp(); handled = true; }
    else if (keyName === "z" && !event.repeat) { if (lastAction) undoLast(); else toast("Nothing to undo."); handled = true; }
    else if (["1", "2", "3"].includes(keyName)) { setView(["catchup", "attention", "cleanup"][Number(keyName) - 1]); handled = true; }
    else if (keyName === "escape" && openMenu) { openMenu = undefined; drawCleanup(); handled = true; }
    else if (keyName === "escape" && ml) { closeMailList(); handled = true; }
    else if (view === "catchup") handled = catchupKey(keyName, event);
    else if (view !== "cleanup") handled = listKey(keyName, event);
    if (handled) event.preventDefault();
});
document.addEventListener("click", event => {
    if (openMenu?.startsWith("menu:") && !event.target.closest(".menu")) { openMenu = undefined; drawCleanup(); }
});

/* ---------- static wiring ---------- */
$("logo").append(icon("zap"));
$("gate-logo").append(icon("zap"));
$("promises").replaceChildren(...[["lock", "Locked every time you open it — you choose the account."], ["shield", "Access stays in memory; no tokens or mail on disk."],
    ["check", "Nothing is sent, deleted or archived without your click."]].map(([name, text]) => el("li", "", icon(name), node("span", text))));
$("setup").onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    try { await api("setup", Object.fromEntries(new FormData(form))); form.reset(); configuring = false; toast("OAuth client saved on this computer."); await sync(); }
    catch (error) { explain(error); }
};
$("back").onclick = () => { configuring = false; $("setup").reset(); showStatus(); };
$("search").onsubmit = event => { event.preventDefault(); const query = $("query").value.trim(); setView("queue", query ? { name: "Search results", query, icon: "search" } : builtIn[0]); };
$("close-help").onclick = () => $("help-dialog").close();
$("close-vips").onclick = () => $("vip-dialog").close();
$("save-vips").onclick = async () => {
    try {
        await api("save_vips", { vips: $("vip-editor").value.split(/[\n,]+/).map(item => item.trim()).filter(Boolean) });
        $("vip-dialog").close(); toast("VIPs saved."); refreshView();
    } catch (error) { explain(error); }
};
$("add-queue").onclick = () => addQueueRow();
$("close-queues").onclick = () => $("queue-dialog").close();
$("save-queues").onclick = async () => {
    try {
        const queues = [...$("queue-editor").children].map(row => Object.fromEntries([...row.querySelectorAll("input")].map(input => [input.name, input.value])));
        saved = (await api("save_queues", { queues })).map(entry => ({ ...entry, icon: "search" }));
        $("queue-dialog").close(); drawRail(); toast("Saved queues updated.");
    } catch (error) { explain(error); }
};
$("thread-dialog").addEventListener("close", () => $("thread-sheet").replaceChildren());
showStatus();
sync();
setInterval(sync, 1800);
setInterval(tickTimer, 1000);
