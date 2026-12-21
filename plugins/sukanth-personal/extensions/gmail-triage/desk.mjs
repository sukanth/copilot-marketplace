import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { constants } from "node:fs";
import { mkdir, open, rename, unlink, writeFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { authorization, clientConfig, createGmail, DeskError, exchange, fullScope, header, nonce, openBrowser, revoke, validId } from "./google.mjs";
import { contactsFrom, groupSenders, isVip, rankAttention, senderOf, validSender, vipValues } from "./triage.mjs";
import { buildPlan, catchupAction, catchupChanges, ruleSuggestions, statValues } from "./catchup.mjs";

const assets = await Promise.all(["index.html", "desk.css", "renderer.js"].map(file => readFile(new URL(file, import.meta.url), "utf8")));
// A canvas opened in another chat keeps running the build it started with until that chat reloads extensions.
// The build ID lets the page show which build it runs and warn when the files on disk are newer.
const sourceFiles = ["desk.mjs", "google.mjs", "triage.mjs", "catchup.mjs", "extension.mjs", "index.html", "desk.css", "renderer.js"];
const hashSources = async () => {
    const hash = createHash("sha256");
    for (const file of sourceFiles) hash.update(await readFile(new URL(file, import.meta.url)).catch(() => ""));
    return hash.digest("hex").slice(0, 8);
};
export const buildId = await hashSources();
const buildTime = new Date().toISOString();
let diskBuild = { id: buildId, at: Date.now() };
const latestBuild = async () => {
    if (Date.now() - diskBuild.at > 10_000) diskBuild = { id: await hashSources().catch(() => diskBuild.id), at: Date.now() };
    return diskBuild.id;
};
const store = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "extensions", "gmail-triage", "artifacts");
const inbox = "in:inbox";
const configFile = ".google-client.json";
const queuesFile = ".queues.json";
const vipsFile = ".vips.json";
const rulesFile = ".clean-rules.json";
const catchupFile = ".catchup.json";
const statsFile = ".sender-stats.json";
const autoFileFile = ".autofile-rules.json";
const prefsFile = ".prefs.json";
const countModes = ["inbox", "primary"];
const bulkQuery = "(category:promotions OR category:social OR category:updates OR unsubscribe) -is:starred -is:important -in:spam -in:trash -in:sent";
const countLabels = ["INBOX", "CATEGORY_PERSONAL", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS", "SPAM"];
// Gmail's sidebar Inbox number with tabs enabled = unread conversations in the Primary tab.
const primaryUnreadQuery = "in:inbox category:primary is:unread";
const catchupMessageLimit = 5000, catchupThreadLimit = 1500, cleanupListLimit = 5000, cleanupScanLimit = 400;

async function readJson(path, missingAllowed = false) {
    let file;
    try {
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const info = await file.stat();
        if (!info.isFile() || info.size > 64 * 1024) throw new Error("Invalid file");
        return JSON.parse(await file.readFile("utf8"));
    } catch (error) {
        if (missingAllowed && error.code === "ENOENT") return null;
        throw new DeskError("settings_error", "Could not read the OAuth or queue settings. Check the local file and its format.");
    } finally { await file?.close(); }
}

async function save(store, name, value) {
    const temporary = join(store, `.tmp-${nonce()}`);
    try {
        await mkdir(store, { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
        await rename(temporary, join(store, name));
    } catch {
        await unlink(temporary).catch(error => {
            if (error.code !== "ENOENT") throw new DeskError("settings_error", "Could not remove a private temporary settings file.");
        });
        throw new DeskError("settings_error", "Could not save settings to the local extension directory.");
    }
}

function queryValue(query) {
    if (typeof query !== "string" || !query.trim() || query.length > 500)
        throw new DeskError("invalid_input", "Enter a Gmail search query of 1–500 characters.");
    return query.trim();
}

function queueValues(queues) {
    if (!Array.isArray(queues) || queues.length > 30)
        throw new DeskError("invalid_input", "Save up to 30 custom queues.");
    return queues.map(item => {
        const { name, query } = item ?? {};
        if (typeof name !== "string" || !name.trim() || name.length > 50)
            throw new DeskError("invalid_input", "Give each queue a name of 1–50 characters.");
        return { name: name.trim(), query: queryValue(query) };
    });
}

function checkedIds(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 25 || !ids.every(validId))
        throw new DeskError("invalid_input", "Select between 1 and 25 valid threads.");
    return [...new Set(ids)];
}

async function readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 128 * 1024) throw new DeskError("invalid_input", "This request is too large.");
        chunks.push(chunk);
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { throw new DeskError("invalid_input", "Expected a JSON request."); }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new DeskError("invalid_input", "Expected a JSON object.");
    return data;
}

function respond(res, status, content, type = "application/json") {
    res.writeHead(status, { "Content-Type": `${type}; charset=utf-8` });
    res.end(type === "application/json" ? JSON.stringify(content) : content);
}

export async function startDesk({ settingsDir = store, launchBrowser = openBrowser, summarize } = {}) {
    let page, origin;
    const reset = () => {
        if (page) lock(page);
        page = { key: nonce(), controller: new AbortController(), query: inbox, revision: 0 };
    };
    function lock(active, error, info) {
        active.controller.abort();
        clearTimeout(active.expiry);
        clearTimeout(active.pending?.timer);
        delete active.pending;
        delete active.auth;
        delete active.account;
        delete active.undo;
        delete active.threadId;
        delete active.known;
        delete active.preview;
        delete active.groups;
        delete active.view;
        delete active.purge;
        delete active.catchup;
        delete active.summarizing;
        active.query = inbox;
        active.controller = new AbortController();
        active.error = error;
        active.info = info;
    }
    reset();
    const config = async () => {
        const value = await readJson(join(settingsDir, configFile), true);
        return value ? clientConfig(value) : null;
    };
    function session(active) {
        if (page !== active || !active.auth || active.auth.expiresAt <= Date.now()) {
            if (page === active && active.auth) lock(active);
            throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
        }
        const auth = active.auth;
        return createGmail(auth, active.controller.signal, () => {
            if (auth === active.auth) lock(active, "Your sign-in expired. Continue with Google again.");
        });
    }
    async function signIn(active) {
        const credentials = await config();
        if (!credentials) throw new DeskError("setup_required", "Set up your Desktop OAuth client first.");
        if (page !== active || active.pending || active.auth)
            throw new DeskError("signin_in_progress", "Sign-in is already in progress or this canvas is no longer active.");
        const pending = { ...authorization(credentials.clientId, origin), config: credentials };
        active.pending = pending;
        delete active.error;
        delete active.info;
        pending.timer = setTimeout(() => {
            if (active.pending === pending) lock(active, "Google sign-in timed out. Please try again.");
        }, 5 * 60_000);
        try { await launchBrowser(pending.url); }
        catch (error) {
            if (active.pending === pending) lock(active, error.message);
            throw error;
        }
        return { waiting: true };
    }
    async function callback(url, res) {
        const active = page;
        const pending = active?.pending;
        const reply = (status, text) => respond(res, status, text, "text/plain");
        if (!pending || pending.used || url.searchParams.get("state") !== pending.state)
            return reply(400, "Invalid or expired request. Return to Gmail Triage Desk to sign in.");
        pending.used = true;
        if (pending.purpose === "purge") return purgeCallback(active, pending, url, reply);
        try {
            const code = url.searchParams.get("code");
            if (!code || url.searchParams.has("error")) throw new DeskError("oauth_denied", "Google sign-in was not completed.");
            const signal = active.controller.signal;
            const auth = await exchange(pending.config, pending, code, signal);
            const profile = await createGmail(auth, signal, () => {}).profile();
            if (!profile.emailAddress) throw new DeskError("oauth_failed", "Gmail did not return an account.");
            if (page !== active || signal.aborted || active.pending !== pending)
                return reply(409, "This canvas was closed or reopened. Start sign-in again.");
            clearTimeout(pending.timer);
            delete active.pending;
            active.account = profile.emailAddress;
            active.auth = auth;
            active.expiry = setTimeout(() => lock(active, "Your sign-in expired. Continue with Google again."),
                Math.max(0, auth.expiresAt - Date.now()));
            return reply(200, "Gmail connected. You can close this tab and return to Gmail Triage Desk.");
        } catch (error) {
            if (active.pending === pending) lock(active, error instanceof DeskError ? error.message : "Google sign-in failed. Try again.");
            return reply(400, "Sign-in failed. Return to Gmail Triage Desk for details.");
        }
    }
    const vipList = async () => vipValues(await readJson(join(settingsDir, vipsFile), true) ?? []);
    async function context(active, gmail) {
        if (!active.known || active.known.at < Date.now() - 30 * 60_000) {
            const sent = await gmail.messageIds("in:sent newer_than:365d", 150);
            const known = contactsFrom(await gmail.metas(sent.ids));
            if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
            active.known = { at: Date.now(), set: known };
        }
        return { me: active.account.toLowerCase(), known: active.known.set, vips: await vipList() };
    }
    async function attention(active) {
        const gmail = session(active);
        const ctx = await context(active, gmail);
        const threads = [...await gmail.rawThreads("in:inbox newer_than:30d", 60), ...await gmail.rawThreads("is:starred -in:trash -in:spam", 20)];
        return { ...rankAttention(threads, ctx), refreshedAt: new Date().toISOString() };
    }
    const protectedSender = (ctx, sender) => isVip(sender, ctx.vips) || ctx.known.has(sender);
    /** Gmail's own unread counters, plus an exact Primary-tab conversation count, for the header, rail and reconciliation. */
    async function counts(active) {
        const gmail = session(active);
        if (active.counts && active.counts.revision === active.revision && active.counts.at > Date.now() - 3000) return active.counts.value;
        const [labels, primary] = await Promise.all([gmail.labelCounts(countLabels), gmail.countThreads(primaryUnreadQuery, 5000)]);
        if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
        const unread = id => labels[id] ? labels[id].threadsUnread : null;
        const value = {
            inbox: labels.INBOX ?? { threadsUnread: 0, messagesUnread: 0, threadsTotal: 0, messagesTotal: 0 },
            primary: { threadsUnread: primary.count, more: primary.more },
            categories: { personal: unread("CATEGORY_PERSONAL"), promotions: unread("CATEGORY_PROMOTIONS"), social: unread("CATEGORY_SOCIAL"),
                updates: unread("CATEGORY_UPDATES"), forums: unread("CATEGORY_FORUMS") },
            spam: labels.SPAM?.messagesTotal ?? 0, at: new Date().toISOString(),
        };
        const prefs = await readJson(join(settingsDir, prefsFile), true);
        value.countLike = countModes.includes(prefs?.countLike) ? prefs.countLike : "inbox";
        // Inbox tabs are on when Gmail has a Primary category with mail in it.
        value.tabsDetected = Boolean(labels.CATEGORY_PERSONAL?.threadsTotal);
        value.headline = value.countLike === "primary" ? value.primary.threadsUnread : value.inbox.threadsUnread;
        const coverage = active.catchup?.result?.coverage;
        value.catchup = coverage ? { listedConversations: coverage.listed, sortedConversations: coverage.sorted, more: coverage.more,
            limitConversations: catchupThreadLimit, limitMessages: catchupMessageLimit } : null;
        active.counts = { at: Date.now(), revision: active.revision, value };
        return value;
    }
    function jobSnapshot(job) {
        return { state: job.state, loaded: job.loaded, total: job.total, error: job.error, result: job.state === "ready" ? job.result : undefined };
    }
    async function runCleanup(active, job) {
        try {
            const gmail = session(active);
            const ctx = await context(active, gmail);
            const [bulk, unread, spam] = await Promise.all([gmail.messageIds(bulkQuery, cleanupListLimit),
                gmail.messageIds(`${bulkQuery} is:unread`, cleanupListLimit), gmail.messageIds("in:spam", 500)]);
            const scan = bulk.ids.slice(0, cleanupScanLimit);
            job.total = scan.length;
            job.state = "loading";
            const metas = await gmail.pool(scan, 20, id => gmail.messageMeta(id), done => { job.loaded = done; });
            const spamMetas = (await gmail.metas(spam.ids.slice(0, 50))).map(message => ({
                id: message.id, from: header(message, "from"), subject: header(message, "subject"), date: Number(message.internalDate) || null,
                protected: protectedSender(ctx, senderOf(message)) }));
            if (job !== active.cleanup || page !== active || !active.auth) return;
            const groups = groupSenders(metas, ctx);
            active.groups = new Map([...(active.groups ?? []), ...groups.map(group => [group.sender, group])]);
            job.result = {
                groups, scanned: metas.length,
                total: { messages: bulk.ids.length, more: bulk.more }, unread: { messages: unread.ids.length, more: unread.more },
                spam: { count: spam.ids.length, more: spam.more, samples: spamMetas.filter(item => !item.protected).slice(0, 5),
                    suspects: spamMetas.filter(item => item.protected).slice(0, 10) },
                rules: await ruleList(), refreshedAt: new Date().toISOString(),
            };
            job.state = "ready";
        } catch (error) {
            if (job !== active.cleanup) return;
            job.state = "failed";
            job.error = error instanceof DeskError ? error.message : "Clean up could not scan your mail.";
        }
    }
    function cleanup(active, data = {}) {
        session(active);
        if (data.start === true || !active.cleanup || active.cleanup.state === "failed") {
            const job = { state: "listing", loaded: 0, total: 0 };
            active.cleanup = job;
            runCleanup(active, job);
        }
        return jobSnapshot(active.cleanup);
    }
    function pickSenders(ctx, value) {
        const senders = Array.isArray(value) ? [...new Set(value.map(item => typeof item === "string" ? item.toLowerCase() : ""))] : [];
        if (!senders.length || senders.length > 25 || !senders.every(validSender))
            throw new DeskError("invalid_input", "Select between 1 and 25 senders.");
        const blocked = senders.find(sender => protectedSender(ctx, sender));
        if (blocked) throw new DeskError("protected_sender", `${blocked} is a VIP or someone you have emailed, so bulk cleanup is blocked.`);
        return senders;
    }
    const mailStates = { unread: " is:unread", read: " is:read", all: "" };
    /** Mark every unread message from the chosen senders read (never archives). Reversible with Undo. */
    async function cleanupMarkRead(active, data) {
        const gmail = session(active);
        const senders = pickSenders(await context(active, gmail), data.senders);
        const ids = [];
        let more = false;
        for (const sender of senders) {
            if (ids.length >= 1000) { more = true; break; }
            const found = await gmail.messageIds(`from:${sender} is:unread -in:spam -in:trash`, 1000 - ids.length);
            ids.push(...found.ids);
            more ||= found.more;
        }
        const unique = [...new Set(ids)];
        return withWrite(active, async writer => {
            if (!unique.length) return { changed: 0, more };
            const meter = track(active, unique.length);
            await writer.batchModify(unique, [], ["UNREAD"], { chunk: meter.chunk, progress: meter.step });
            active.undo = [{ batch: true, ids: unique, add: [], remove: ["UNREAD"] }];
            return { changed: unique.length, more };
        });
    }
    const senderMailLimit = 5000, senderApplyLimit = 1000, scopeSenderLimit = 100, scopeThreadLimit = 500;
    const senderFilters = ["all", "unread", "read"];
    const staleSender = () => new DeskError("stale_list", "This list changed. Reopen it and try again.", 409);
    /**
     * One email list shared by every view. A scope picks which emails belong:
     *   sender   – every email from one sender, read and unread, in any folder except Trash (Clean up, Bulk senders);
     *   senders  – inbox emails from a set of senders, read and unread (Catch up FYI groups and Bulk);
     *   threads  – every received email in a set of conversations, read and unread (Needs you, Needs attention sections).
     */
    function listScope(data) {
        const raw = data.scope && typeof data.scope === "object" ? data.scope : data.sender !== undefined ? { sender: data.sender } : {};
        if (raw.sender !== undefined) {
            if (!validSender(raw.sender)) throw new DeskError("invalid_input", "Select a valid sender.");
            const sender = raw.sender.toLowerCase();
            return { kind: "sender", sender, key: `sender:${sender}` };
        }
        if (Array.isArray(raw.senders)) {
            const senders = [...new Set(raw.senders.filter(value => typeof value === "string").map(value => value.toLowerCase()))].sort();
            if (!senders.length || senders.length > scopeSenderLimit || !senders.every(validSender))
                throw new DeskError("invalid_input", `Select between 1 and ${scopeSenderLimit} valid senders.`);
            return { kind: "senders", senders, key: `senders:${senders.join(",")}` };
        }
        if (Array.isArray(raw.threadIds)) {
            const threadIds = [...new Set(raw.threadIds)];
            if (!threadIds.length || threadIds.length > scopeThreadLimit || !threadIds.every(validId))
                throw new DeskError("invalid_input", `Select between 1 and ${scopeThreadLimit} conversations.`);
            return { kind: "threads", threadIds, key: `threads:${[...threadIds].sort().join(",")}` };
        }
        throw new DeskError("invalid_input", "Choose a sender, a group of senders or a set of conversations.");
    }
    const hexOrder = (a, b) => /^[0-9a-f]+$/i.test(a.id) && /^[0-9a-f]+$/i.test(b.id) ? (BigInt(`0x${b.id}`) > BigInt(`0x${a.id}`) ? 1 : -1) : 0;
    async function buildList(gmail, scope) {
        const cache = { key: scope.key, kind: scope.kind, all: [], unread: new Set(), more: false, labels: new Map(), thread: new Map(), from: new Map(), rows: new Map() };
        const take = (found, unread) => {
            for (const item of found.items) if (!cache.thread.has(item.id)) { cache.thread.set(item.id, item.threadId); cache.all.push(item.id); }
            for (const item of unread.items) if (cache.thread.has(item.id)) cache.unread.add(item.id);
            cache.more ||= found.more;
        };
        if (scope.kind === "sender") {
            const base = `from:${scope.sender} in:anywhere -in:trash`;
            const [found, unread] = await Promise.all([gmail.listMessages(base, senderMailLimit), gmail.listMessages(`${base} is:unread`, senderMailLimit)]);
            take(found, unread);
            for (const id of cache.all) cache.from.set(id, scope.sender);
        } else if (scope.kind === "senders") {
            const chunks = [];
            for (let i = 0; i < scope.senders.length; i += 20) chunks.push(scope.senders.slice(i, i + 20));
            for (const chunk of chunks) {
                const base = `in:inbox {${chunk.map(sender => `from:${sender}`).join(" ")}}`;
                const [found, unread] = await Promise.all([gmail.listMessages(base, senderMailLimit), gmail.listMessages(`${base} is:unread`, senderMailLimit)]);
                take(found, unread);
                if (cache.all.length >= senderMailLimit) { cache.more = true; break; }
            }
            if (chunks.length > 1) cache.all = cache.all.map(id => ({ id })).sort(hexOrder).map(item => item.id);
        } else {
            const threads = await gmail.pool(scope.threadIds, 10, async id => {
                try { return { id, thread: await gmail.rawThread(id) }; } catch (error) { if (error.status === 404) return null; throw error; }
            });
            const messages = threads.filter(Boolean).flatMap(({ id, thread }) => (thread.messages ?? []).map(message => ({ ...message, threadId: id })))
                .filter(message => !["SENT", "DRAFT", "TRASH"].some(label => (message.labelIds ?? []).includes(label)))
                .sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
            for (const message of messages) {
                cache.all.push(message.id);
                cache.thread.set(message.id, message.threadId);
                cache.labels.set(message.id, message.labelIds ?? []);
                cache.from.set(message.id, senderOf(message));
                cache.rows.set(message.id, message);
                if ((message.labelIds ?? []).includes("UNREAD")) cache.unread.add(message.id);
            }
        }
        return cache;
    }
    /** Threads in the list that still have an unread email, so Catch up can tell which of its cards are handled. */
    const unreadThreads = cache => [...new Set([...cache.unread].map(id => cache.thread.get(id)).filter(Boolean))].slice(0, 2000);
    async function mailList(active, data) {
        const gmail = session(active);
        const scope = listScope(data);
        const filter = senderFilters.includes(data.filter) ? data.filter : "all";
        const offset = Number.isInteger(data.offset) && data.offset >= 0 ? data.offset : 0;
        const limit = Number.isInteger(data.limit) && data.limit > 0 ? Math.min(data.limit, 200) : 50;
        let cache = active.mailList;
        if (!cache || cache.key !== scope.key || (offset === 0 && data.refresh !== false)) {
            const built = await buildList(gmail, scope);
            if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
            cache = active.mailList = built;
        }
        const ids = cache.all.filter(id => filter === "all" || (filter === "unread") === cache.unread.has(id));
        const rows = await gmail.pool(ids.slice(offset, offset + limit), 20, id => cache.rows.get(id) ?? gmail.messageRow(id).then(row => ({ ...row, threadId: row.threadId ?? cache.thread.get(id) })));
        if (page !== active || !active.auth || active.mailList !== cache) throw staleSender();
        const ctx = await context(active, gmail);
        const items = rows.map(message => {
            const labels = message.labelIds ?? [];
            const from = header(message, "from"), sender = senderOf(message);
            cache.labels.set(message.id, labels);
            cache.from.set(message.id, sender);
            return { id: message.id, threadId: message.threadId, subject: header(message, "subject"), snippet: message.snippet ?? "",
                from, sender, name: from.replace(/\s*<[^>]*>\s*$/, "").replace(/^"|"$/g, "") || sender, protected: protectedSender(ctx, sender),
                date: Number(message.internalDate) || null, unread: labels.includes("UNREAD"), starred: labels.includes("STARRED"),
                inbox: labels.includes("INBOX"), spam: labels.includes("SPAM") };
        });
        const unread = cache.unread.size;
        return { key: cache.key, kind: cache.kind, ...(scope.kind === "sender" ? { sender: scope.sender, protected: protectedSender(ctx, scope.sender) } : { protected: false }),
            filter, offset, items, total: ids.length, unreadThreads: unreadThreads(cache),
            counts: { all: cache.all.length, unread, read: cache.all.length - unread, more: cache.more },
            ...(data.withIds === true ? { ids: ids.slice(0, senderApplyLimit), capped: ids.length > senderApplyLimit } : {}) };
    }
    /** Current labels (and senders) for chosen messages of the open list; only IDs that the list returned are accepted. */
    async function listMessagesFor(active, gmail, data) {
        const cache = active.mailList;
        const key = typeof data.key === "string" ? data.key : listScope(data).key;
        if (!cache || cache.key !== key) throw staleSender();
        const unique = Array.isArray(data.ids) ? [...new Set(data.ids)] : [];
        const known = new Set(cache.all);
        if (!unique.length || unique.length > senderApplyLimit || !unique.every(id => validId(id) && known.has(id)))
            throw new DeskError("invalid_input", "Select between 1 and 1,000 emails from this list.");
        const missing = unique.filter(id => !cache.labels.has(id) || !cache.from.has(id));
        const fetched = await gmail.pool(missing, 20, id => gmail.messageRow(id));
        for (const message of fetched) { cache.labels.set(message.id, message.labelIds ?? []); cache.from.set(message.id, senderOf(message)); }
        return { cache, messages: unique.filter(id => cache.labels.has(id)).map(id => ({ id, labelIds: cache.labels.get(id), sender: cache.from.get(id) ?? "" })) };
    }
    /** Mark read, mark unread or archive only the chosen emails. Only messages that actually change are recorded, so Undo is exact. */
    async function mailApply(active, data) {
        const change = { read: { remove: "UNREAD", when: true }, unread: { add: "UNREAD", when: false }, archive: { remove: "INBOX", when: true } }[data.operation];
        if (!change) throw new DeskError("invalid_input", "Choose Mark read, Mark unread or Archive.");
        const gmail = session(active);
        const { cache, messages } = await listMessagesFor(active, gmail, data);
        const label = change.add ?? change.remove;
        const ids = messages.filter(message => message.labelIds.includes(label) === change.when && !message.labelIds.includes("TRASH")).map(message => message.id);
        return withWrite(active, async writer => {
            if (!ids.length) return { changed: 0, selected: messages.length, unreadThreads: unreadThreads(cache) };
            const meter = track(active, ids.length);
            await writer.batchModify(ids, change.add ? [label] : [], change.remove ? [label] : [], { chunk: meter.chunk, progress: meter.step });
            active.undo = [{ batch: true, ids, add: change.add ? [label] : [], remove: change.remove ? [label] : [] }];
            for (const id of ids) {
                const labels = cache.labels.get(id) ?? [];
                cache.labels.set(id, change.add ? [...labels, label] : labels.filter(item => item !== label));
                if (label === "UNREAD") change.add ? cache.unread.add(id) : cache.unread.delete(id);
            }
            return { changed: ids.length, selected: messages.length, unreadThreads: unreadThreads(cache) };
        });
    }
    const ruleList = async () => queueValues(await readJson(join(settingsDir, rulesFile), true) ?? []);
    async function preview(active, data) {
        const gmail = session(active);
        const ctx = await context(active, gmail);
        let query, label, screen = true;
        if (data.kind === "sender") {
            if (!validSender(data.sender)) throw new DeskError("invalid_input", "Select a valid sender.");
            const sender = data.sender.toLowerCase();
            if (protectedSender(ctx, sender))
                throw new DeskError("protected_sender", "This sender is a VIP or someone you have emailed, so bulk cleanup is blocked.");
            query = `from:${sender} -is:starred -in:spam -in:trash`;
            label = `all mail from ${sender}`;
            screen = false;
        } else if (data.kind === "senders") {
            const senders = pickSenders(ctx, data.senders);
            const state = Object.hasOwn(mailStates, data.state) ? data.state : "all";
            const ids = [];
            let more = false;
            for (const sender of senders) {
                if (ids.length >= 500) { more = true; break; }
                const found = await gmail.messageIds(`from:${sender}${mailStates[state]} -is:starred -in:spam -in:trash`, 500 - ids.length);
                ids.push(...found.ids);
                more ||= found.more;
            }
            if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
            const unique = [...new Set(ids)];
            const label = `${state === "all" ? "" : `${state} `}mail from ${senders.length} sender${senders.length === 1 ? "" : "s"}`;
            active.preview = { token: nonce(), ids: unique, label, purge: false, expires: Date.now() + 2 * 60_000 };
            return { token: active.preview.token, count: unique.length, kept: 0, more, label, state, senders: senders.length, limit: 500 };
        } else if (data.kind === "messages") {
            const { cache, messages } = await listMessagesFor(active, gmail, data);
            if (cache.kind === "sender" && protectedSender(ctx, cache.key.slice(7)))
                throw new DeskError("protected_sender", "This sender is a VIP or someone you have emailed, so bulk cleanup is blocked.");
            const live = messages.filter(message => !message.labelIds.includes("TRASH"));
            const starred = live.filter(message => message.labelIds.includes("STARRED")).length;
            const shielded = live.filter(message => !message.labelIds.includes("STARRED") && protectedSender(ctx, message.sender)).length;
            const ids = live.filter(message => !message.labelIds.includes("STARRED") && !protectedSender(ctx, message.sender)).map(message => message.id);
            if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
            const label = `${ids.length} selected email${ids.length === 1 ? "" : "s"}`;
            active.preview = { token: nonce(), ids, label, purge: false, expires: Date.now() + 2 * 60_000 };
            return { token: active.preview.token, count: ids.length, kept: shielded, starred, more: false, label, limit: senderApplyLimit };
        } else if (data.kind === "catchup") {
            const threadIds = catchupThreads(active, data.threadIds);
            const threads = threadIds.map(id => active.catchup.threads.get(id));
            const ids = [...new Set(threads.filter(thread => !protectedSender(ctx, thread.sender)).flatMap(thread => thread.ids))];
            const kept = threads.filter(thread => protectedSender(ctx, thread.sender)).reduce((sum, thread) => sum + thread.ids.length, 0);
            const label = `${ids.length} bulk message${ids.length === 1 ? "" : "s"}`;
            active.preview = { token: nonce(), ids: ids.slice(0, 1000), label, purge: false, expires: Date.now() + 2 * 60_000 };
            return { token: active.preview.token, count: active.preview.ids.length, kept, more: ids.length > 1000, label, limit: 1000 };
        } else if (data.kind === "rule") {
            const rule = (await ruleList())[data.index];
            if (!Number.isInteger(data.index) || !rule) throw new DeskError("invalid_input", "Select a saved cleanup rule.");
            query = `(${rule.query}) -is:starred -in:spam -in:trash`;
            label = `messages matching “${rule.name}”`;
        } else if (data.kind === "spam" || data.kind === "spam_purge") {
            query = "in:spam";
            label = "all messages in Spam";
        } else throw new DeskError("invalid_input", "Select what to clean up.");
        const purge = data.kind === "spam_purge";
        const found = await gmail.messageIds(query, purge ? 1000 : 500);
        let ids = found.ids, kept = 0;
        if (screen) {
            ids = (await gmail.metas(ids)).filter(message => !protectedSender(ctx, senderOf(message))).map(message => message.id);
            kept = found.ids.length - ids.length;
        }
        if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
        active.preview = { token: nonce(), ids, label, purge, expires: Date.now() + (purge ? 5 : 2) * 60_000 };
        return { token: active.preview.token, count: ids.length, kept, more: found.more, label, limit: purge ? 1000 : 500 };
    }
    async function cleanupTrash(active, data) {
        const planned = active.preview;
        if (!planned || planned.purge || data.token !== planned.token || planned.expires < Date.now() || data.confirmed !== true || data.count !== planned.ids.length)
            throw new DeskError("confirmation_required", "Preview this cleanup again and confirm the message count.", 409);
        delete active.preview;
        if (!planned.ids.length) return { changed: 0 };
        return withWrite(active, async gmail => {
            const applied = [], meter = track(active, planned.ids.length);
            try {
                for (let i = 0; i < planned.ids.length; i += 10) {
                    const batch = planned.ids.slice(i, i + 10);
                    const results = await Promise.allSettled(batch.map(id => gmail.trashMessage(id)));
                    meter.step(batch.length);
                    batch.forEach((id, index) => { if (results[index].status === "fulfilled") applied.push({ id, message: true, trashed: true }); });
                    const failed = results.find(result => result.status === "rejected");
                    if (failed) throw failed.reason;
                }
            } catch (error) {
                if (!applied.length) throw error;
                throw new DeskError(error.code ?? "gmail_error", `${applied.length} of ${planned.ids.length} messages moved to Trash. ${error.message}`, error.status);
            } finally {
                if (active.auth && applied.length) active.undo = applied;
            }
            return { changed: applied.length };
        });
    }
    async function notSpam(active, data) {
        const ids = Array.isArray(data.ids) && data.ids.length && data.ids.length <= 25 && data.ids.every(validId) ? [...new Set(data.ids)] : null;
        if (!ids) throw new DeskError("invalid_input", "Select between 1 and 25 spam messages.");
        return withWrite(active, async gmail => {
            const applied = [];
            try {
                for (const id of ids) {
                    const message = await gmail.messageMeta(id);
                    if (!(message.labelIds ?? []).includes("SPAM")) continue;
                    await gmail.modify({ id, label: "SPAM", add: false });
                    applied.push({ id, label: "SPAM", add: false });
                    await gmail.modify({ id, label: "INBOX", add: true });
                    applied.push({ id, label: "INBOX", add: true });
                }
            } catch (error) {
                if (!applied.length) throw error;
                throw new DeskError(error.code ?? "gmail_error", `Some messages were moved to the inbox before an error. ${error.message}`, error.status);
            } finally {
                if (active.auth && applied.length) active.undo = applied;
            }
            return { changed: applied.filter(change => change.label === "SPAM").length };
        });
    }
    async function unsubscribe(active, data) {
        session(active);
        const target = active.groups?.get(typeof data.sender === "string" ? data.sender.toLowerCase() : "")?.unsubscribe?.[data.method];
        if (!target || data.confirmed !== true) throw new DeskError("invalid_input", "Refresh Clean up and confirm the unsubscribe link.");
        await launchBrowser(target);
        return { opened: data.method };
    }
    function purgeState(active, state, details = {}) {
        active.purge = { seq: (active.purge?.seq ?? 0) + 1, state, ...details };
        active.revision++;
    }
    async function spamPurge(active, data) {
        session(active);
        const planned = active.preview;
        if (!planned?.purge || data.token !== planned.token || planned.expires < Date.now() || data.confirmed !== true || data.count !== planned.ids.length)
            throw new DeskError("confirmation_required", "Preview the Spam deletion again and confirm the message count.", 409);
        if (active.pending || active.writing) throw new DeskError("write_pending", "Finish the current Google approval or Gmail change first.", 409);
        delete active.preview;
        if (!planned.ids.length) return { deleted: 0 };
        const credentials = await config();
        if (!credentials) throw new DeskError("setup_required", "Set up your Desktop OAuth client first.");
        const pending = {
            ...authorization(credentials.clientId, origin, { scopes: `openid email ${fullScope}`, prompt: "consent", loginHint: active.account }),
            config: credentials, purpose: "purge", ids: planned.ids,
        };
        active.pending = pending;
        pending.timer = setTimeout(() => {
            if (active.pending !== pending) return;
            delete active.pending;
            purgeState(active, "failed", { message: "Google approval timed out. Nothing was permanently deleted." });
        }, 5 * 60_000);
        purgeState(active, "waiting", { count: planned.ids.length });
        try { await launchBrowser(pending.url); }
        catch (error) {
            if (active.pending === pending) {
                clearTimeout(pending.timer);
                delete active.pending;
                purgeState(active, "failed", { message: error.message });
            }
            throw error;
        }
        return { waiting: true, count: planned.ids.length };
    }
    async function purgeCallback(active, pending, url, reply) {
        const signal = active.controller.signal;
        let auth, sameAccount = false, deleted = 0, claimed = false;
        try {
            if (active.writing) throw new DeskError("write_pending", "Another Gmail change was running. Nothing was permanently deleted; try again.");
            active.writing = claimed = true;
            const code = url.searchParams.get("code");
            if (!code || url.searchParams.has("error")) throw new DeskError("oauth_denied", "Google approval was not completed. Nothing was permanently deleted.");
            auth = await exchange(pending.config, pending, code, signal, fullScope);
            const gmail = createGmail(auth, signal, () => {});
            const profile = await gmail.profile();
            sameAccount = typeof profile.emailAddress === "string" && profile.emailAddress.toLowerCase() === active.account?.toLowerCase();
            if (!sameAccount)
                throw new DeskError("wrong_account", `Approve with ${active.account}, the account this desk is signed in to. Nothing was permanently deleted.`);
            if (page !== active || signal.aborted || active.pending !== pending)
                throw new DeskError("canvas_closed", "This canvas was locked or reopened. Nothing was permanently deleted.");
            // Delete only messages that were previewed and are still in Spam now.
            const still = new Set((await gmail.messageIds("in:spam", 5000)).ids);
            const ids = pending.ids.filter(id => still.has(id));
            const meter = track(active, ids.length);
            for (let i = 0; i < ids.length; i += meter.chunk) {
                const batch = ids.slice(i, i + meter.chunk);
                await gmail.batchDelete(batch);
                deleted += batch.length;
                meter.step(batch.length);
            }
            const skipped = pending.ids.length - ids.length;
            reply(200, `Permanently deleted ${deleted} spam message${deleted === 1 ? "" : "s"}. Full Gmail access was revoked. You can close this tab.`);
            return finish(`Permanently deleted ${deleted} spam message${deleted === 1 ? "" : "s"}${skipped ? ` (${skipped} had already left Spam and were kept)` : ""}. ` +
                "The one-time full Gmail access was revoked, so continue with Google to keep triaging.");
        } catch (error) {
            const message = error instanceof DeskError ? error.message : "Permanent deletion failed. Nothing more was deleted.";
            reply(400, "Spam was not fully deleted. Return to Gmail Triage Desk for details.");
            return finish(deleted ? `${deleted} of ${pending.ids.length} spam messages were permanently deleted before an error. ${message}` : message, true);
        } finally {
            if (claimed) { active.writing = false; active.progress = undefined; }
            if (auth) await revoke(auth.token);
        }
        function finish(message, failed = false) {
            if (active.pending !== pending) return;
            clearTimeout(pending.timer);
            delete active.pending;
            // Revoking the full-access token can end the whole Google grant, so relock instead of reusing the narrower session.
            if (auth && sameAccount) lock(active, failed ? message : undefined, failed ? undefined : message);
            else purgeState(active, "failed", { message });
        }
    }
    const autoFileRules = async () => {
        const value = await readJson(join(settingsDir, autoFileFile), true);
        return new Set(Array.isArray(value) ? value.filter(validSender).slice(0, 500) : []);
    };
    async function recordDecisions(senders, decision) {
        if (!senders.length) return;
        const stats = statValues(await readJson(join(settingsDir, statsFile), true));
        for (const sender of senders) {
            stats[sender] ??= { archive: 0, later: 0, reply: 0, read: 0, needs: 0 };
            stats[sender][decision]++;
        }
        await save(settingsDir, statsFile, stats);
    }
    function catchupSnapshot(job) {
        return { state: job.state, loaded: job.loaded, total: job.total, startedAt: job.startedAt, readyAt: job.readyAt,
            error: job.error, result: job.state === "ready" ? job.result : undefined };
    }
    async function runCatchup(active, job) {
        try {
            const gmail = session(active);
            const ctx = await context(active, gmail);
            const since = Number((await readJson(join(settingsDir, catchupFile), true))?.last) || Date.now() - 24 * 3600_000;
            job.since = since;
            // Catch up covers unread inbox mail only, so anything already read (here or in Gmail) never resurfaces.
            const [unread, sent, labels] = await Promise.all([
                gmail.listMessages("in:inbox is:unread", catchupMessageLimit),
                gmail.listMessages("in:sent newer_than:90d", 1000),
                gmail.labelCounts(["INBOX"]),
            ]);
            const unreadIds = new Set(unread.items.map(item => item.id));
            const all = new Map();
            for (const item of unread.items) {
                let entry = all.get(item.threadId);
                if (!entry) all.set(item.threadId, entry = { latest: item.id, ids: [] });
                if (!entry.ids.includes(item.id)) entry.ids.push(item.id);
            }
            // Gmail lists newest first, so the cap keeps the newest conversations.
            const window = new Map([...all].slice(0, catchupThreadLimit));
            job.total = window.size;
            job.state = "loading";
            const metas = await gmail.pool([...window.values()], 20, entry => gmail.catchupMeta(entry.latest), done => { job.loaded = done; });
            if (job !== active.catchup) return;
            const rules = await autoFileRules();
            const entries = metas.filter(meta => window.has(meta.threadId)).map(meta => ({ meta, ids: window.get(meta.threadId).ids }));
            const plan = buildPlan(entries, { ...ctx, participated: new Set(sent.items.map(item => item.threadId)), rules });
            const isProtected = sender => protectedSender(ctx, sender);
            const candidates = plan.bulk.senders.filter(group => group.unsubscribe.web || group.unsubscribe.mail).slice(0, 15);
            await gmail.pool(candidates, 8, async group => {
                group.suggestUnsubscribe = !(await gmail.listMessages(`from:${group.sender} is:read newer_than:30d`, 1)).items.length;
                return true;
            });
            // Auto-file never touches security alerts or anything that needs the user.
            const exempt = new Set([...plan.needs, ...plan.fyi.filter(group => group.keep).flatMap(group => group.items)].map(item => item.id));
            const matched = entries.filter(entry => rules.has(senderOf(entry.meta)) && !isProtected(senderOf(entry.meta)) && !exempt.has(entry.meta.threadId));
            const stats = statValues(await readJson(join(settingsDir, statsFile), true));
            if (job !== active.catchup || page !== active || !active.auth) return;
            job.threads = new Map(entries.map(({ meta, ids }) => [meta.threadId, {
                sender: senderOf(meta), ids, unread: ids.filter(id => unreadIds.has(id)) }]));
            job.needs = new Set(plan.needs.map(item => item.id));
            job.protected = isProtected;
            active.groups = new Map([...(active.groups ?? []), ...plan.bulk.senders.map(group => [group.sender, group])]);
            job.result = {
                ...plan, since, startedAt: job.startedAt, canSummarize: Boolean(summarize), catchupAction,
                coverage: { gmailUnread: labels.INBOX?.threadsUnread ?? null, gmailUnreadMessages: labels.INBOX?.messagesUnread ?? null,
                    listed: all.size, sorted: entries.length, more: unread.more || all.size > window.size },
                newSince: entries.filter(entry => Number(entry.meta.internalDate) > since).length,
                autoFile: { rules: [...rules], threadIds: matched.map(entry => entry.meta.threadId),
                    messages: matched.reduce((sum, entry) => sum + entry.ids.length, 0) },
                suggestions: ruleSuggestions(stats, rules, isProtected),
            };
            job.readyAt = Date.now();
            job.state = "ready";
        } catch (error) {
            if (job !== active.catchup) return;
            job.state = "failed";
            job.error = error instanceof DeskError ? error.message : "Catch up could not load your inbox.";
        }
    }
    function catchup(active, data) {
        session(active);
        if (data.start === true || !active.catchup || active.catchup.state === "failed") {
            const job = { state: "listing", loaded: 0, total: 0, startedAt: Date.now() };
            active.catchup = job;
            runCatchup(active, job);
        }
        return catchupSnapshot(active.catchup);
    }
    function catchupThreads(active, threadIds, max = 2000) {
        const job = active.catchup;
        if (job?.state !== "ready") throw new DeskError("catchup_required", "Start a new catch-up first.", 409);
        if (!Array.isArray(threadIds) || !threadIds.length || threadIds.length > max || !threadIds.every(id => job.threads.has(id)))
            throw new DeskError("invalid_input", "Those conversations aren't part of this catch-up. Start a new catch-up.");
        return [...new Set(threadIds)];
    }
    async function catchupApply(active, data) {
        const changes = { done: { ...catchupChanges[catchupAction], decision: "done" }, read: { remove: ["UNREAD"], decision: "read" },
            later: { add: ["STARRED"], remove: ["UNREAD"], decision: "later" } }[data.action];
        if (!changes) throw new DeskError("invalid_input", "Choose Done, Later, or Mark read.");
        const threadIds = catchupThreads(active, data.threadIds);
        const job = active.catchup;
        return withWrite(active, async gmail => {
            // Small batches use each conversation's current labels; large batches use this catch-up's message list.
            const messages = threadIds.length <= 25
                ? (await gmail.pool(threadIds, 10, id => gmail.threadLabels(id))).flat()
                : threadIds.flatMap(id => { const thread = job.threads.get(id); return thread.ids.map(messageId =>
                    ({ id: messageId, labelIds: ["INBOX", ...(thread.unread.includes(messageId) ? ["UNREAD"] : [])] })); });
            const planned = [];
            for (const label of changes.remove ?? []) {
                const ids = messages.filter(message => message.labelIds.includes(label)).map(message => message.id);
                if (ids.length) planned.push({ batch: true, ids, add: [], remove: [label] });
            }
            for (const label of changes.add ?? []) {
                const ids = messages.filter(message => !message.labelIds.includes(label) && !message.labelIds.includes("DRAFT")).map(message => message.id);
                if (ids.length) planned.push({ batch: true, ids, add: [label], remove: [] });
            }
            const applied = [], meter = track(active, planned.reduce((sum, change) => sum + change.ids.length, 0));
            try {
                for (const change of planned) {
                    await gmail.batchModify(change.ids, change.add, change.remove, { chunk: meter.chunk, progress: meter.step });
                    applied.push(change);
                }
            } catch (error) {
                if (!applied.length) throw error;
                throw new DeskError(error.code ?? "gmail_error", `Part of this batch was applied. Use Undo to reverse it. ${error.message}`, error.status);
            } finally {
                if (active.auth && applied.length) active.undo = applied;
            }
            await recordDecisions(threadIds.map(id => job.threads.get(id).sender).filter(Boolean), changes.decision).catch(() => {});
            return { conversations: threadIds.length, messages: new Set(applied.flatMap(change => change.ids)).size };
        });
    }
    async function catchupPull(active, data) {
        const [id] = catchupThreads(active, [data.threadId], 1);
        active.catchup.needs.add(id);
        await recordDecisions([active.catchup.threads.get(id).sender], "needs").catch(() => {});
        return { pulled: true };
    }
    async function catchupFinish(active) {
        const job = active.catchup;
        if (job?.state !== "ready") throw new DeskError("catchup_required", "Start a new catch-up first.", 409);
        await save(settingsDir, catchupFile, { last: job.startedAt });
        return { since: job.startedAt };
    }
    async function catchupRule(active, data) {
        session(active);
        if (!validSender(data.sender)) throw new DeskError("invalid_input", "Select a valid sender.");
        const sender = data.sender.toLowerCase();
        const ctx = await context(active, session(active));
        if (data.enable === true && protectedSender(ctx, sender))
            throw new DeskError("protected_sender", "VIPs and people you've emailed can't be auto-filed.");
        const rules = await autoFileRules();
        if (data.enable === true) rules.add(sender); else rules.delete(sender);
        await save(settingsDir, autoFileFile, [...rules]);
        if (active.catchup?.result) {
            active.catchup.result.autoFile.rules = [...rules];
            active.catchup.result.suggestions = active.catchup.result.suggestions.filter(item => item.sender !== sender);
        }
        return { rules: [...rules] };
    }
    async function summarizeThread(active, data) {
        const gmail = session(active);
        if (!summarize) throw new DeskError("summaries_unavailable", "Summaries aren't available in this session.", 404);
        const [id] = catchupThreads(active, [data.threadId], 1);
        if (!active.catchup.needs.has(id)) throw new DeskError("invalid_input", "Summaries are only available for Needs you cards.");
        if (active.summarizing) throw new DeskError("summary_pending", "Wait for the current summary to finish.", 409);
        active.summarizing = true;
        try {
            const text = await gmail.plainText(id, 4000);
            if (page !== active || !active.auth) throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
            const result = await summarize(text);
            const clip = value => typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").slice(0, 300) : null;
            if (!clip(result?.summary)) throw new Error("empty");
            return { summary: clip(result.summary), ask: clip(result.ask), deadline: clip(result.deadline) };
        } catch (error) {
            if (error instanceof DeskError) throw error;
            throw new DeskError("summary_failed", "The model couldn't summarize this thread. Try again or open the thread.", 502);
        } finally { active.summarizing = false; }
    }
    // Determinate progress for batches over 25 messages, read by the page through the quiet "progress" op.
    const progressChunk = 100;
    function track(active, total) {
        if (total <= 25) return { chunk: 1000, step: () => {} };
        const state = active.progress = { done: 0, total, startedAt: Date.now() };
        return { chunk: progressChunk, step: n => { state.done = Math.min(state.total, state.done + n); } };
    }
    async function withWrite(active, apply) {
        const gmail = session(active);
        if (active.writing) throw new DeskError("write_pending", "Wait for the current Gmail change to finish.", 409);
        active.writing = true;
        try { return await apply(gmail); }
        finally {
            active.progress = undefined;
            active.writing = false;
            active.revision++;
        }
    }
    async function modify(active, { ids, operation, labelId, confirmed }) {
        ids = checkedIds(ids);
        if (!["archive", "read", "unread", "star", "unstar", "add_label", "remove_label", "trash"].includes(operation) ||
            (operation === "trash" && confirmed !== true))
            throw new DeskError("invalid_input", "Select a supported action and confirm any move to Trash.");
        return withWrite(active, async gmail => {
            const changes = operation === "trash" ? ids.map(id => ({ id, trashed: true })) : await gmail.plan(ids, operation, labelId);
            const applied = [];
            try {
                for (const change of changes) {
                    if (change.trashed) await gmail.trash(change.id);
                    else await gmail.modify(change);
                    applied.push(change);
                }
            } catch (error) {
                if (!applied.length) throw error;
                throw new DeskError(error.code, `${applied.length} of ${changes.length} changes confirmed. ${error.message}`, error.status);
            } finally {
                if (active.auth && applied.length) active.undo = applied;
            }
            return { changed: applied.length };
        });
    }
    async function undo(active) {
        return withWrite(active, async gmail => {
            if (!active.undo?.length) throw new DeskError("no_undo", "There is no Gmail action to undo.");
            const changes = active.undo;
            const meter = track(active, changes.reduce((sum, change) => sum + (change.batch ? change.ids.length : 1), 0));
            let count = 0;
            while (changes.length) {
                const batch = changes.at(-1).message ? changes.slice(-10) : changes.slice(-1);
                try {
                    await Promise.all(batch.map(change => change.batch ? gmail.batchModify(change.ids, change.remove, change.add, { chunk: meter.chunk, progress: meter.step })
                        : change.message ? gmail.trashMessage(change.id, true)
                        : change.trashed ? gmail.trash(change.id, true) : gmail.modify({ ...change, add: !change.add })));
                } catch (error) {
                    if (!count) throw error;
                    throw new DeskError(error.code, `${count} changes undone; ${changes.length} remain. ${error.message}`, error.status);
                }
                changes.splice(-batch.length);
                count += batch.length;
                meter.step(batch.filter(change => !change.batch).length);
            }
            return { changed: count };
        });
    }
    function reply(active, data, send) {
        if (send && (data.confirmed !== true || typeof data.to !== "string"))
            throw new DeskError("invalid_reply", "Confirm the recipient before sending.");
        return withWrite(active, async gmail => {
            await gmail.reply(data.threadId, data.messageId, data.body, send, send ? data.to : undefined);
            const thread = active.catchup?.threads?.get(data.threadId);
            if (send && thread?.sender) await recordDecisions([thread.sender], "reply").catch(() => {});
            return { [send ? "sent" : "drafted"]: true };
        });
    }
    async function browser(active, operation, data) {
        if (operation === "status") {
            const configured = Boolean(await config());
            return { configured, pending: Boolean(active.pending && !active.pending.purpose), signedIn: Boolean(active.auth), account: active.account,
                error: active.error, info: active.info, purge: active.purge, revision: active.revision, query: active.query, threadId: active.threadId, canUndo: Boolean(active.undo?.length),
                view: active.view, canSummarize: Boolean(summarize), progress: active.progress, build: buildId, builtAt: buildTime, stale: (await latestBuild()) !== buildId };
        }
        if (operation === "setup") {
            const credentials = clientConfig(data);
            lock(active);
            await save(settingsDir, configFile, credentials);
            return { configured: true };
        }
        if (operation === "signin") return signIn(active);
        if (operation === "lock") { lock(active); return { signedIn: false }; }
        const gmail = session(active);
        switch (operation) {
            case "queues": return queueValues(await readJson(join(settingsDir, queuesFile), true) ?? []);
            case "save_queues": {
                const queues = queueValues(data.queues);
                await save(settingsDir, queuesFile, queues);
                return queues;
            }
            case "labels": return gmail.labels();
            case "attention": return attention(active);
            case "cleanup": return cleanup(active, data);
            case "cleanup_mark_read": return cleanupMarkRead(active, data);
            case "sender_mail": case "mail_list": return mailList(active, data);
            case "sender_apply": case "mail_apply": return mailApply(active, data);
            case "counts": return counts(active);
            case "progress": return { progress: active.progress ?? null };
            case "save_prefs": {
                if (!countModes.includes(data.countLike)) throw new DeskError("invalid_input", "Choose Inbox (all) or Primary only.");
                await save(settingsDir, prefsFile, { countLike: data.countLike });
                active.counts = undefined;
                return counts(active);
            }
            case "cleanup_preview": return preview(active, data);
            case "cleanup_trash": return cleanupTrash(active, data);
            case "spam_purge": return spamPurge(active, data);
            case "not_spam": return notSpam(active, data);
            case "catchup": return catchup(active, data);
            case "catchup_apply": return catchupApply(active, data);
            case "catchup_pull": return catchupPull(active, data);
            case "catchup_finish": return catchupFinish(active);
            case "catchup_rule": return catchupRule(active, data);
            case "summarize": return summarizeThread(active, data);
            case "unsubscribe": return unsubscribe(active, data);
            case "vips": return vipList();
            case "save_vips": {
                let vips;
                try { vips = vipValues(data.vips); } catch (error) { throw new DeskError("invalid_input", error.message); }
                await save(settingsDir, vipsFile, vips);
                delete active.known;
                return vips;
            }
            case "rules": return ruleList();
            case "save_rules": {
                const rules = queueValues(data.rules);
                await save(settingsDir, rulesFile, rules);
                return rules;
            }
            case "list": {
                const query = queryValue(data.query);
                if (data.pageToken !== undefined && (typeof data.pageToken !== "string" || data.pageToken.length > 4096))
                    throw new DeskError("invalid_input", "Invalid next page. Refresh this queue.");
                if (!data.pageToken) active.query = query;
                return gmail.threads(query, data.pageToken);
            }
            case "thread": return gmail.thread(data.threadId);
            case "modify": return modify(active, data);
            case "undo": return undo(active);
            case "send": return reply(active, data, true);
            case "draft": return reply(active, data, false);
            default: throw new DeskError("not_found", "Unknown canvas operation.", 404);
        }
    }
    async function handle(req, res) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'");
        if (req.headers.host !== new URL(origin).host) throw new DeskError("forbidden", "Invalid loopback host.", 403);
        const url = new URL(req.url, origin);
        if (req.method === "GET") {
            if (url.pathname === "/") {
                reset();
                return respond(res, 200, assets[0].replace("__PAGE_KEY__", page.key), "text/html");
            }
            if (url.pathname === "/desk.css") return respond(res, 200, assets[1], "text/css");
            if (url.pathname === "/renderer.js") return respond(res, 200, assets[2], "application/javascript");
            if (url.pathname === "/oauth/callback") return callback(url, res);
        }
        if (req.method !== "POST" || !/^\/api\/[a-z_]+$/.test(url.pathname))
            throw new DeskError("not_found", "Not found.", 404);
        const active = page;
        if (req.headers["x-desk-key"] !== active?.key ||
            (req.headers.origin && req.headers.origin !== origin && req.headers.origin !== "null") ||
            req.headers["content-type"] !== "application/json")
            throw new DeskError("forbidden", "This canvas page is no longer active. Reopen it to continue.", 403);
        const data = await readBody(req);
        if (active !== page) throw new DeskError("forbidden", "Reopen the canvas to continue.", 403);
        const operation = url.pathname.slice(5);
        const signal = active.controller.signal;
        const result = await browser(active, operation, data);
        if (active !== page) throw new DeskError("forbidden", "Reopen the canvas to continue.", 403);
        if (signal.aborted && !["status", "setup", "lock"].includes(operation))
            throw new DeskError("not_signed_in", "Continue with Google before accessing Gmail.", 401);
        respond(res, 200, result);
    }
    const server = createServer((req, res) => {
        handle(req, res).catch(error => {
            const known = error instanceof DeskError;
            if (!res.headersSent && !res.destroyed) respond(res, known ? error.status : 500,
                { code: known ? error.code : "desk_error", error: known ? error.message : "The canvas could not complete this operation." });
        });
    });
    server.requestTimeout = 30_000;
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    return {
        url: `${origin}/`,
        close() { reset(); page = null; server.close(); server.closeAllConnections(); },
        async action(name, input) {
            const active = page;
            if (name === "status") {
                const { configured, signedIn, pending, build, stale } = await browser(active, "status", {});
                return { configured, signedIn, pending, build, stale };
            }
            if (name === "set_client_config") {
                if (!isAbsolute(input.path)) throw new DeskError("invalid_input", "Use an absolute path to the downloaded Desktop OAuth JSON.");
                const installed = (await readJson(input.path))?.installed;
                if (!installed) throw new DeskError("invalid_input", "Select a Google OAuth JSON file for a Desktop app.");
                return browser(active, "setup", { clientId: installed.client_id, clientSecret: installed.client_secret });
            }
            const gmail = session(active);
            switch (name) {
                case "search":
                case "list_threads":
                case "refresh": {
                    const query = name === "search" ? queryValue(input.query) : active.query;
                    const result = await gmail.threads(query);
                    if (name === "search") { active.query = query; delete active.threadId; }
                    active.revision++;
                    return { visibleCount: result.items.length, refreshedAt: result.refreshedAt, more: Boolean(result.nextPageToken) };
                }
                case "get_thread": {
                    await gmail.rawThread(input.threadId);
                    active.threadId = input.threadId;
                    active.revision++;
                    return { opened: true };
                }
                case "archive": return modify(active, { ids: input.ids, operation: "archive" });
                case "mark_read": return modify(active, { ids: input.ids, operation: input.read ? "read" : "unread" });
                case "label": return modify(active, { ...input, operation: input.apply ? "add_label" : "remove_label" });
                case "draft_reply": return reply(active, input, false);
                case "show_attention": {
                    const { counts } = await attention(active);
                    active.view = { name: "attention", seq: (active.view?.seq ?? 0) + 1 };
                    active.revision++;
                    return counts;
                }
                case "counts": {
                    const value = await counts(active);
                    return { inboxUnreadConversations: value.inbox.threadsUnread, inboxUnreadMessages: value.inbox.messagesUnread,
                        primaryUnreadConversations: value.primary.threadsUnread, primaryMore: value.primary.more, categoriesUnreadConversations: value.categories,
                        countLike: value.countLike, headline: value.headline, tabsDetected: value.tabsDetected, catchup: value.catchup, build: buildId };
                }
                case "show_catch_up": {
                    catchup(active, { start: true });
                    const job = active.catchup;
                    for (let waited = 0; job.state !== "ready" && job.state !== "failed" && waited < 60_000; waited += 250)
                        await new Promise(resolve => setTimeout(resolve, 250));
                    if (job.state === "failed") throw new DeskError("catchup_failed", job.error);
                    if (job.state !== "ready") throw new DeskError("catchup_timeout", "Catch up is still loading in the canvas.", 504);
                    active.view = { name: "catchup", seq: (active.view?.seq ?? 0) + 1 };
                    active.revision++;
                    return { ...job.result.totals, inboxUnreadInGmail: job.result.coverage.gmailUnread };
                }
                case "show_cleanup": {
                    cleanup(active, { start: true });
                    const job = active.cleanup;
                    for (let waited = 0; job.state !== "ready" && job.state !== "failed" && waited < 60_000; waited += 250)
                        await new Promise(resolve => setTimeout(resolve, 250));
                    if (job.state === "failed") throw new DeskError("cleanup_failed", job.error);
                    if (job.state !== "ready") throw new DeskError("cleanup_timeout", "Clean up is still scanning in the canvas.", 504);
                    const result = job.result;
                    active.view = { name: "cleanup", seq: (active.view?.seq ?? 0) + 1 };
                    active.revision++;
                    return { senders: result.groups.length, protectedSenders: result.groups.filter(group => group.protected).length,
                        bulkMessages: result.total.messages, bulkUnread: result.unread.messages, bulkMessagesScanned: result.scanned,
                        spam: result.spam.count, rules: result.rules.length };
                }
                default: throw new DeskError("not_found", "Unknown canvas action.", 404);
            }
        },
    };
}
