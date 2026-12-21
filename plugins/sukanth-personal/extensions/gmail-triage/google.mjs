import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const launch = promisify(execFile);
export const scope = "https://www.googleapis.com/auth/gmail.modify";
// Permanent deletion (messages.batchDelete) is only allowed with full mailbox access, so it is requested per purge.
export const fullScope = "https://mail.google.com/";
export const nonce = () => randomBytes(32).toString("base64url");
export const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export class DeskError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

export function clientConfig(input) {
    const clientId = typeof input?.clientId === "string" ? input.clientId.trim() : "";
    const clientSecret = typeof input?.clientSecret === "string" ? input.clientSecret.trim() : "";
    if (!/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(clientId ?? "") ||
        !/^[\w-]{1,200}$/.test(clientSecret ?? ""))
        throw new DeskError("invalid_config", "Enter a Google Desktop OAuth client ID and client secret.");
    return { clientId, clientSecret };
}

export function authorization(clientId, origin, { scopes = `openid email ${scope}`, prompt = "select_account", loginHint } = {}) {
    const state = nonce();
    const verifier = nonce();
    const redirect = `${origin}/oauth/callback`;
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect, response_type: "code",
        scope: scopes, access_type: "online", prompt, state, ...(loginHint ? { login_hint: loginHint } : {}),
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    return { state, verifier, redirect, url: url.href };
}

export async function openBrowser(url) {
    try {
        if (process.platform === "darwin") await launch("/usr/bin/open", [url], { timeout: 5000 });
        else if (process.platform === "linux") await launch("xdg-open", [url], { timeout: 5000 });
        else throw new Error("Unsupported platform");
    } catch {
        throw new DeskError("browser_failed", "Could not open the system browser. Run this canvas on a local Mac or Linux desktop.");
    }
}

async function request(url, options, signal, service) {
    try {
        return await fetch(url, { ...options, redirect: "error", cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
    } catch {
        throw new DeskError("network_error", `Could not reach ${service}. For an interrupted write, check Gmail before retrying.`, 502);
    }
}

export async function exchange(config, pending, code, signal, required = scope) {
    const response = await request("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({
            client_id: config.clientId, client_secret: config.clientSecret, grant_type: "authorization_code",
            code, code_verifier: pending.verifier, redirect_uri: pending.redirect,
        }),
    }, signal, "Google");
    if (!response.ok) throw new DeskError("oauth_failed", `Google rejected sign-in (HTTP ${response.status}). Verify your Desktop client and test-user settings.`);
    const data = await response.json();
    const granted = typeof data.scope === "string" ? data.scope.split(/\s+/) : null;
    if (!data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
        (granted ? !granted.includes(required) : required !== scope))
        throw new DeskError("oauth_failed", required === fullScope
            ? "Google did not grant full Gmail access, so nothing was permanently deleted."
            : "Google did not grant Gmail access. Select the Gmail permission and sign in again.");
    return { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
}

export async function revoke(token) {
    try {
        await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }),
            redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000) });
    } catch {}
}

export const header = (message, name) => message.payload?.headers?.find(item => item.name.toLowerCase() === name)?.value ?? "";
const route = (type, id) => {
    if (!validId(id)) throw new DeskError("invalid_input", "Select a valid Gmail item.");
    return `${type}/${id}`;
};
export const labelsOf = message => message.labelIds ?? [];
export const newestFirst = (a, b) => Number(b.internalDate) - Number(a.internalDate);
export const eligible = messages => messages.filter(message => !labelsOf(message).includes("DRAFT"));

export function brief(thread) {
    const messages = eligible(thread.messages ?? []).sort(newestFirst);
    const latest = messages[0] ?? thread.messages?.[0] ?? {};
    return {
        id: thread.id, from: header(latest, "from"), subject: header(latest, "subject"),
        snippet: latest.snippet ?? thread.snippet ?? "", date: Number(latest.internalDate) || null,
        unread: messages.some(message => labelsOf(message).includes("UNREAD")),
        starred: messages.some(message => labelsOf(message).includes("STARRED")),
        count: thread.messages?.length ?? 0,
    };
}

function messageBody(payload) {
    if (payload?.filename || !payload) return null;
    const { mimeType, body, parts = [] } = payload;
    if (["text/plain", "text/html"].includes(mimeType) && typeof body?.data === "string")
        return { kind: mimeType, value: Buffer.from(body.data, "base64url").toString("utf8") };
    const alternatives = parts.map(messageBody).filter(Boolean);
    return alternatives.find(part => part.kind === "text/plain" && part.value.trim()) ?? alternatives[0] ?? null;
}

const mailbox = value => {
    if (/[\x00-\x1f\x7f]/.test(value)) return null;
    const address = value.match(/<([^<>]+)>\s*$/)?.[1] ?? value.trim();
    return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/.test(address) ? address : null;
};
const messageIds = value => value.match(/<[^<>\s]+@[^<>\s]+>/g) ?? [];
export function replyRecipient(message) {
    if (labelsOf(message).some(label => label === "SENT" || label === "DRAFT")) return null;
    const value = header(message, "reply-to") || header(message, "from");
    // Refuse ambiguous address lists rather than sending to a guessed recipient.
    if (/>,|,\s*[^<>\s]+@/u.test(value) || messageIds(value).length > 1) return null;
    return mailbox(value);
}

function encodeSubject(subject) {
    const chunks = [];
    for (const char of subject) {
        if (!chunks.length || Buffer.byteLength(chunks.at(-1) + char) > 42) chunks.push("");
        chunks[chunks.length - 1] += char;
    }
    return chunks.map(chunk => `=?UTF-8?B?${Buffer.from(chunk).toString("base64")}?=`).join("\r\n ");
}

export function buildReply(thread, messageId, body, expectedTo) {
    const message = thread.messages?.find(item => item.id === messageId);
    const to = message && replyRecipient(message);
    const parent = message && messageIds(header(message, "message-id"))[0];
    if (!to || !parent || (expectedTo !== undefined && expectedTo !== to))
        throw new DeskError("invalid_reply", "This message has no supported reply address or its recipient changed. Reopen the thread before replying.");
    if (typeof body !== "string" || !body.trim() || body.length > 20000)
        throw new DeskError("invalid_reply", "Enter a reply of 1–20,000 characters.");
    const original = header(message, "subject").replace(/[\x00-\x1f\x7f]/g, " ").trim();
    const subject = /^re:/i.test(original) ? original : `Re: ${original}`;
    const references = [...new Set([...messageIds(header(message, "references")), parent])].slice(-20);
    const encodedBody = Buffer.from(body.replace(/\r\n|\r|\n/g, "\r\n")).toString("base64").match(/.{1,76}/g).join("\r\n");
    const raw = [
        `To: ${to}`, `Subject: ${encodeSubject(subject)}`, `In-Reply-To: ${parent}`,
        `References: ${references.join("\r\n ")}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64", "", encodedBody,
    ].join("\r\n");
    return { raw: Buffer.from(raw).toString("base64url"), threadId: thread.id };
}

export function createGmail(auth, signal, onUnauthorized) {
    async function api(path, body) {
        const response = await request(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
            headers: { Authorization: `Bearer ${auth.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
            ...(body !== undefined ? { method: "POST", body: JSON.stringify(body) } : {}),
        }, signal, "Gmail");
        if (response.status === 401) {
            onUnauthorized();
            throw new DeskError("not_signed_in", "Your Gmail session ended. Continue with Google again.", 401);
        }
        if (!response.ok) throw new DeskError("gmail_error", `Gmail rejected the request (HTTP ${response.status}).`, response.status === 404 ? 404 : 502);
        const text = await response.text();
        return text ? JSON.parse(text) : {};
    }
    const rawThread = (id, format = "metadata") => api(`${route("threads", id)}?${new URLSearchParams({
        format, ...(format === "metadata" ? { fields: "id,snippet,messages(id,labelIds,snippet,internalDate,payload/headers)" } : {}),
    })}`);
    const metaHeaders = ["From", "To", "Subject", "List-Unsubscribe", "List-Id"].map(name => `metadataHeaders=${name}`).join("&");
    const messageMeta = id => api(`${route("messages", id)}?format=metadata&${metaHeaders}&fields=id,labelIds,internalDate,payload/headers`);
    const messageRow = id => api(`${route("messages", id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&fields=id,threadId,labelIds,snippet,internalDate,payload/headers`);
    const messageLabels = async id => (await api(`${route("messages", id)}?format=minimal&fields=id,labelIds`)).labelIds ?? [];
    async function each(items, size, apply) {
        const results = [];
        for (let i = 0; i < items.length; i += size) results.push(...await Promise.all(items.slice(i, i + size).map(async item => {
            try { return await apply(item); }
            catch (error) { if (error.status !== 404) throw error; return null; }
        })));
        return results.filter(Boolean);
    }
    async function messageIds(query, limit) {
        const ids = [];
        let pageToken;
        do {
            const params = new URLSearchParams({ q: query, maxResults: String(Math.min(500, limit - ids.length)) });
            if (pageToken) params.set("pageToken", pageToken);
            const result = await api(`messages?${params}`);
            ids.push(...(result.messages ?? []).map(item => item.id).filter(validId));
            pageToken = result.nextPageToken;
        } while (pageToken && ids.length < limit);
        return { ids, more: Boolean(pageToken) };
    }
    async function listMessages(query, limit) {
        const items = [];
        let pageToken;
        do {
            const params = new URLSearchParams({ q: query, maxResults: String(Math.min(500, limit - items.length)) });
            if (pageToken) params.set("pageToken", pageToken);
            const result = await api(`messages?${params}`);
            for (const item of result.messages ?? []) if (validId(item.id) && validId(item.threadId)) items.push({ id: item.id, threadId: item.threadId });
            pageToken = result.nextPageToken;
        } while (pageToken && items.length < limit);
        return { items, more: Boolean(pageToken) };
    }
    const catchupHeaders = ["From", "To", "Cc", "Subject", "Reply-To", "Message-ID", "List-Unsubscribe", "List-Id", "Content-Type"]
        .map(name => `metadataHeaders=${name}`).join("&");
    /** Gmail's own counters (users.labels.get). Missing system labels, e.g. category tabs that are turned off, are skipped. */
    async function labelCounts(ids) {
        const entries = await Promise.all(ids.map(async id => {
            try {
                const label = await api(`${route("labels", id)}`);
                const value = name => Number.isSafeInteger(label[name]) ? label[name] : 0;
                return [id, { threadsUnread: value("threadsUnread"), messagesUnread: value("messagesUnread"),
                    threadsTotal: value("threadsTotal"), messagesTotal: value("messagesTotal") }];
            } catch (error) { if (error.status === 404) return null; throw error; }
        }));
        return Object.fromEntries(entries.filter(Boolean));
    }
    /** Exact number of conversations matching a search, by paging thread IDs (never resultSizeEstimate). */
    async function countThreads(query, limit) {
        let count = 0, pageToken;
        do {
            const params = new URLSearchParams({ q: query, maxResults: "500", fields: "threads(id),nextPageToken" });
            if (pageToken) params.set("pageToken", pageToken);
            const result = await api(`threads?${params}`);
            count += (result.threads ?? []).length;
            pageToken = result.nextPageToken;
        } while (pageToken && count < limit);
        return { count, more: Boolean(pageToken) };
    }
    return {
        profile: () => api("profile"),
        labelCounts,
        countThreads,
        messageIds,
        messageRow,
        messageLabels,
        listMessages,
        catchupMeta: id => api(`${route("messages", id)}?format=metadata&${catchupHeaders}&fields=id,threadId,labelIds,snippet,internalDate,payload/headers`),
        /** Runs `apply` over items with bounded concurrency, skipping items Gmail no longer has. */
        async pool(items, limit, apply, progress) {
            const results = new Array(items.length);
            let next = 0, done = 0;
            await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
                while (next < items.length) {
                    const index = next++;
                    try { results[index] = await apply(items[index]); }
                    catch (error) { if (error.status !== 404) throw error; }
                    progress?.(++done);
                }
            }));
            return results.filter(Boolean);
        },
        /** Large batches go in chunks of `chunk` (max 1000) so `progress(n)` can report how many messages are done. */
        async batchModify(ids, add = [], remove = [], { chunk = 1000, progress } = {}) {
            const size = Math.max(1, Math.min(1000, chunk));
            for (let i = 0; i < ids.length; i += size) {
                const batch = ids.slice(i, i + size);
                if (!batch.every(validId)) throw new DeskError("invalid_input", "Select valid Gmail messages.");
                await api("messages/batchModify", { ids: batch, ...(add.length ? { addLabelIds: add } : {}), ...(remove.length ? { removeLabelIds: remove } : {}) });
                progress?.(batch.length);
            }
        },
        threadLabels: async id => ((await api(`${route("threads", id)}?format=minimal&fields=messages(id,labelIds)`)).messages ?? [])
            .map(message => ({ id: message.id, labelIds: labelsOf(message) })),
        async plainText(id, limit = 4000) {
            const thread = await rawThread(id, "full");
            const parts = eligible(thread.messages ?? []).sort((a, b) => Number(a.internalDate) - Number(b.internalDate)).map(message => {
                const body = messageBody(message.payload);
                const text = body?.kind === "text/html" ? body.value.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, "\n")
                    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : body?.value ?? message.snippet ?? "";
                const clean = text.split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join("\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
                return `From: ${header(message, "from")}\nSubject: ${header(message, "subject")}\n${clean}`;
            });
            let text = parts.join("\n\n---\n\n");
            if (text.length > limit) text = `…${text.slice(-limit)}`;
            return text;
        },
        messageMeta,
        metas: ids => each(ids, 10, messageMeta),
        async rawThreads(query, limit) {
            const { threads = [] } = await api(`threads?${new URLSearchParams({ q: query, maxResults: String(limit) })}`);
            return each(threads.map(item => item.id), 10, id => rawThread(id));
        },
        batchDelete(ids) {
            if (!ids.length || ids.length > 1000 || !ids.every(validId)) throw new DeskError("invalid_input", "Select up to 1,000 valid messages.");
            return api("messages/batchDelete", { ids });
        },
        trashMessage: (id, restore = false) => api(`${route("messages", id)}/${restore ? "untrash" : "trash"}`, {}),
        labels: async () => (await api("labels")).labels?.filter(label => label.type === "user").map(({ id, name }) => ({ id, name })) ?? [],
        rawThread,
        async threads(query, pageToken) {
            const params = new URLSearchParams({ q: query, maxResults: "20" });
            if (pageToken) params.set("pageToken", pageToken);
            const { threads = [], nextPageToken } = await api(`threads?${params}`);
            const items = [];
            for (let i = 0; i < threads.length; i += 5) {
                const batch = await Promise.all(threads.slice(i, i + 5).map(async ({ id }) => {
                    try { return brief(await rawThread(id)); }
                    catch (error) { if (error.status !== 404) throw error; return null; }
                }));
                items.push(...batch.filter(Boolean));
            }
            return { items, nextPageToken, refreshedAt: new Date().toISOString() };
        },
        async thread(id) {
            const thread = await rawThread(id, "full");
            return {
                ...brief(thread),
                labelIds: [...new Set((thread.messages ?? []).flatMap(labelsOf))],
                messages: eligible(thread.messages ?? []).map(message => ({
                    id: message.id, from: header(message, "from"), to: header(message, "to"),
                    date: Number(message.internalDate) || null, replyTo: replyRecipient(message),
                    body: messageBody(message.payload) ?? { kind: "text/plain", value: message.snippet || "[No displayable body]" },
                })),
            };
        },
        async reply(id, messageId, body, send, expectedTo) {
            const message = buildReply(await rawThread(id), messageId, body, expectedTo);
            if (send) await api("messages/send", message);
            else await api("drafts", { message });
        },
        async plan(ids, operation, labelId) {
            if (["add_label", "remove_label"].includes(operation) && !(await this.labels()).some(item => item.id === labelId))
                throw new DeskError("invalid_input", "Choose an existing custom Gmail label.");
            const changes = [];
            for (const id of ids) {
                const messages = eligible((await rawThread(id)).messages ?? []);
                const label = { archive: "INBOX", read: "UNREAD", unread: "UNREAD", star: "STARRED", unstar: "STARRED" }[operation] ?? labelId;
                const add = ["unread", "star", "add_label"].includes(operation);
                for (const message of messages)
                    if (labelsOf(message).includes(label) !== add) changes.push({ id: message.id, label, add });
            }
            return changes;
        },
        modify: ({ id, label, add }) => api(`${route("messages", id)}/modify`, add ? { addLabelIds: [label] } : { removeLabelIds: [label] }),
        trash: (id, restore = false) => api(`${route("threads", id)}/${restore ? "untrash" : "trash"}`, {}),
    };
}
