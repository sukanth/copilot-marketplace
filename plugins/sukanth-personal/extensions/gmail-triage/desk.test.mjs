import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startDesk } from "./desk.mjs";

test("OAuth unlock, live Gmail operations, protected writes, and fresh canvas reopen", async t => {
    const fetchHttp = globalThis.fetch;
    const settingsDir = await mkdtemp(join(tmpdir(), "gmail-desk-test-"));
    let authorization, tokenRequests = 0, lists = 0, savedReply, sentReply;
    let gmailLabels = ["INBOX", "UNREAD"];
    const desk = await startDesk({ settingsDir, launchBrowser: async url => { authorization = new URL(url); } });
    t.after(async () => { desk.close(); await rm(settingsDir, { recursive: true }); });
    const thread = () => ({
        id: "thread1", messages: [{
            id: "message1", labelIds: gmailLabels, snippet: "Synthetic body", internalDate: "1766000000000",
            payload: { mimeType: "text/html", body: { data: Buffer.from("<b>Synthetic body</b>").toString("base64url") },
                headers: Object.entries({
                    From: "Test Sender <sender@example.test>", Subject: "Example", "Message-ID": "<parent@example.test>",
                    References: "<earlier@example.test>",
                }).map(([name, value]) => ({ name, value })) },
        }],
    });
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.origin === new URL(desk.url).origin) return fetchHttp(input, options);
        if (url.origin === "https://oauth2.googleapis.com") {
            tokenRequests++;
            assert.equal(options.body.get("redirect_uri"), authorization.searchParams.get("redirect_uri"));
            const challenge = createHash("sha256").update(options.body.get("code_verifier")).digest("base64url");
            assert.equal(challenge, authorization.searchParams.get("code_challenge"));
            return Response.json({ access_token: "mock-memory-only-token", expires_in: 3600 });
        }
        assert.equal(url.origin, "https://gmail.googleapis.com");
        assert.equal(options.headers.Authorization, "Bearer mock-memory-only-token");
        const path = url.pathname.replace("/gmail/v1/users/me/", "");
        if (path === "profile") return Response.json({ emailAddress: "user@example.test" });
        if (path === "threads/thread1") return Response.json(thread());
        if (path === "threads") { lists++; assert.ok(url.searchParams.get("q")); return Response.json({ threads: [{ id: "thread1" }] }); }
        if (path === "messages/message1/modify") {
            const { addLabelIds = [], removeLabelIds = [] } = JSON.parse(options.body);
            gmailLabels = [...new Set([...gmailLabels, ...addLabelIds])].filter(label => !removeLabelIds.includes(label));
            return Response.json({});
        }
        if (path === "drafts") { savedReply = JSON.parse(options.body).message; return Response.json({}); }
        if (path === "messages/send") { sentReply = JSON.parse(options.body); return Response.json({}); }
        assert.fail(`Unexpected operation: ${path}`);
    });
    const pageKey = async () => (await (await fetch(desk.url)).text()).match(/name="desk-key" content="([^"]+)"/)[1];
    let key = await pageKey();
    const call = (operation, data = {}, headers = {}) => fetch(`${desk.url}api/${operation}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Key": key, ...headers }, body: JSON.stringify(data),
    });
    const json = async (operation, data) => {
        const response = await call(operation, data);
        assert.equal(response.status, 200);
        return response.json();
    };
    assert.equal((await json("status")).configured, false);
    await assert.rejects(desk.action("list_threads", {}), { code: "not_signed_in" });
    assert.equal((await call("status", {}, { "X-Desk-Key": "wrong" })).status, 403);
    assert.equal((await call("status", {}, { Origin: "https://unrelated.example" })).status, 403);
    assert.equal((await call("signin")).status, 400);
    await json("setup", { clientId: "mock.apps.googleusercontent.com", clientSecret: "mock-client-secret" });
    assert.equal((await stat(join(settingsDir, ".google-client.json"))).mode & 0o777, 0o600);
    assert.equal((await json("status")).signedIn, false);
    await json("signin");
    const params = authorization.searchParams;
    assert.equal(authorization.origin, "https://accounts.google.com");
    assert.equal(params.get("prompt"), "select_account");
    assert.equal(params.get("access_type"), "online");
    assert.equal(params.get("code_challenge_method"), "S256");
    assert.match(params.get("scope"), /gmail\.modify/);
    assert.equal(params.get("redirect_uri"), `${desk.url}oauth/callback`);
    const callback = `${params.get("redirect_uri")}?code=mock-code&state=`;
    assert.equal((await fetch(`${callback}wrong`)).status, 400);
    assert.equal(tokenRequests, 0);
    assert.equal((await fetch(`${callback}${params.get("state")}`)).status, 200);
    assert.equal((await fetch(`${callback}${params.get("state")}`)).status, 400);
    assert.equal(tokenRequests, 1);
    assert.equal((await json("status")).account, "user@example.test");
    assert.equal((await desk.action("search", { query: "is:unread" })).visibleCount, 1);
    assert.equal((await json("list", { query: "is:unread" })).items[0].unread, true);
    assert.equal(lists, 2);
    assert.equal((await json("thread", { threadId: "thread1" })).messages[0].body.kind, "text/html");
    assert.equal((await desk.action("archive", { ids: ["thread1"] })).changed, 1);
    assert.deepEqual(gmailLabels, ["UNREAD"]);
    assert.equal((await json("undo")).changed, 1);
    assert.deepEqual(new Set(gmailLabels), new Set(["INBOX", "UNREAD"]));
    const reply = { threadId: "thread1", messageId: "message1", body: "Synthetic reply", to: "sender@example.test" };
    assert.equal((await call("send", reply)).status, 400);
    assert.equal((await call("send", { ...reply, confirmed: true, to: "wrong@example.test" })).status, 400);
    assert.equal(sentReply, undefined);
    assert.deepEqual(await desk.action("draft_reply", reply), { drafted: true });
    assert.equal(savedReply.threadId, "thread1");
    assert.match(Buffer.from(savedReply.raw, "base64url").toString(), /In-Reply-To: <parent@example\.test>\r\nReferences: <earlier@example\.test>\r\n <parent@example\.test>/);
    assert.deepEqual(await json("send", { ...reply, confirmed: true }), { sent: true });
    assert.equal(sentReply.raw, savedReply.raw);
    assert.deepEqual(await readdir(settingsDir), [".google-client.json"]);
    assert.doesNotMatch(await readFile(join(settingsDir, ".google-client.json"), "utf8"), /mock-memory-only-token|Synthetic|sender@example/);
    const oldKey = key;
    key = await pageKey();
    assert.notEqual(key, oldKey);
    assert.equal((await call("list", { query: "in:inbox" }, { "X-Desk-Key": oldKey })).status, 403);
    assert.equal((await json("status")).signedIn, false);
    await assert.rejects(desk.action("get_thread", { threadId: "thread1" }), { code: "not_signed_in" });
});

test("Needs attention ranking and confirmed, protected Clean up", async t => {
    const { createMockGmail } = await import("./mock-gmail.mjs");
    const fetchHttp = globalThis.fetch;
    const settingsDir = await mkdtemp(join(tmpdir(), "gmail-desk-test-"));
    const gmail = createMockGmail();
    const opened = [], revoked = [];
    let authorization;
    const desk = await startDesk({ settingsDir, launchBrowser: async url => { if (!authorization) authorization = new URL(url); else opened.push(url); } });
    t.after(async () => { desk.close(); await rm(settingsDir, { recursive: true }); });
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.origin === new URL(desk.url).origin) return fetchHttp(input, options);
        if (url.origin === "https://oauth2.googleapis.com") {
            if (url.pathname === "/revoke") { revoked.push(options.body.get("token")); return new Response(""); }
            const grants = {
                full: { access_token: "full-token", scope: "openid email https://mail.google.com/" },
                other: { access_token: "other-token", scope: "openid email https://mail.google.com/" },
                narrow: { access_token: "narrow-token", scope: "openid email https://www.googleapis.com/auth/gmail.modify" },
            };
            return Response.json({ access_token: "mock-token", ...grants[options.body.get("code")], expires_in: 3600 });
        }
        assert.equal(url.origin, "https://gmail.googleapis.com");
        if (options?.headers?.Authorization === "Bearer other-token") return Response.json({ emailAddress: "someone-else@example.test" });
        return gmail.handle(url, options);
    });
    const key = (await (await fetch(desk.url)).text()).match(/name="desk-key" content="([^"]+)"/)[1];
    const call = (operation, data = {}) => fetch(`${desk.url}api/${operation}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Key": key }, body: JSON.stringify(data) });
    const json = async (operation, data) => {
        const response = await call(operation, data);
        assert.equal(response.status, 200, `${operation}: ${await response.clone().text()}`);
        return response.json();
    };
    await assert.rejects(desk.action("show_attention", {}), { code: "not_signed_in" });
    await json("setup", { clientId: "mock.apps.googleusercontent.com", clientSecret: "mock-client-secret" });
    await json("signin");
    assert.equal((await fetch(`${authorization.searchParams.get("redirect_uri")}?code=c&state=${authorization.searchParams.get("state")}`)).status, 200);
    await json("save_vips", { vips: ["CEO@corp.test", "@board.test"] });
    assert.equal((await call("save_vips", { vips: ["not an address"] })).status, 400);

    const attention = await json("attention");
    const ids = attention.items.map(item => item.id);
    assert.deepEqual(new Set(ids), new Set(["t-ceo", "t-alice", "t-bob2", "t-star"]));
    assert.deepEqual(ids.slice(0, 2), ["t-alice", "t-ceo"]);
    assert.deepEqual(attention.items.find(item => item.id === "t-alice").reasons,
        ["Awaiting your reply", "Important", "Known contact", "Sent to you", "Unread", "Primary"]);
    assert.deepEqual(attention.counts, { total: 4, awaiting: 1, vip: 1, unread: 3, important: 2 });
    assert.deepEqual(await desk.action("show_attention", {}), attention.counts);
    assert.equal((await json("status")).view.name, "attention");

    let scan = await json("cleanup", { start: true });
    for (let i = 0; scan.state !== "ready" && i < 200; i++) { assert.notEqual(scan.state, "failed", scan.error); await new Promise(r => setTimeout(r, 10)); scan = await json("cleanup"); }
    const cleanup = scan.result;
    assert.deepEqual(cleanup.groups.map(group => [group.sender, group.count]).slice(0, 3),
        [["deals@shopmart.test", 6], ["news@techdigest.test", 5], ["notify@social.test", 3]]);
    const shop = cleanup.groups[0];
    assert.deepEqual([shop.unread, shop.read], [3, 3], "per-sender unread/read split");
    assert.deepEqual([cleanup.scanned, cleanup.total.messages, cleanup.total.more], [cleanup.total.messages, cleanup.total.messages, false]);
    assert.equal(cleanup.unread.messages, cleanup.groups.reduce((sum, group) => sum + group.unread, 0));
    const unreadOnly = await json("cleanup_preview", { kind: "senders", senders: ["deals@shopmart.test"], state: "unread" });
    const readOnly = await json("cleanup_preview", { kind: "senders", senders: ["deals@shopmart.test"], state: "read" });
    assert.deepEqual([unreadOnly.count, readOnly.count, unreadOnly.label], [3, 3, "unread mail from 1 sender"]);
    assert.equal((await call("cleanup_mark_read", { senders: ["bob@team.test"] })).status, 400, "protected senders are refused");
    const shopUnread = () => [...gmail.messages.values()].filter(message => message.threadId.startsWith("t-shop") && message.labelIds.includes("UNREAD")).length;
    assert.deepEqual(await json("cleanup_mark_read", { senders: ["deals@shopmart.test"] }), { changed: 3, more: false });
    assert.equal(shopUnread(), 0);
    assert.ok([...gmail.messages.values()].filter(message => message.threadId.startsWith("t-shop")).every(message => message.labelIds.includes("INBOX")), "mark read never archives");
    await json("undo");
    assert.equal(shopUnread(), 3);
    const digest = cleanup.groups.find(group => group.sender === "news@techdigest.test");
    assert.equal(digest.newsletter, true);
    assert.equal(digest.unsubscribe.web, "https://techdigest.test/unsubscribe?u=1");
    assert.equal(cleanup.groups.find(group => group.sender === "bob@team.test").protected, true);
    assert.equal(cleanup.spam.count, 3);

    assert.equal((await call("cleanup_preview", { kind: "sender", sender: "bob@team.test" })).status, 400);
    const plan = await json("cleanup_preview", { kind: "sender", sender: "deals@shopmart.test" });
    assert.equal(plan.count, 6);
    assert.equal((await call("cleanup_trash", { token: plan.token, count: 6 })).status, 409);
    assert.equal((await call("cleanup_trash", { token: plan.token, count: 5, confirmed: true })).status, 409);
    const stale = await json("cleanup_preview", { kind: "sender", sender: "deals@shopmart.test" });
    assert.equal((await call("cleanup_trash", { token: plan.token, count: 6, confirmed: true })).status, 409);
    assert.ok([...gmail.messages.values()].every(message => !message.labelIds.includes("TRASH")));
    assert.deepEqual(await json("cleanup_trash", { token: stale.token, count: 6, confirmed: true }), { changed: 6 });
    assert.equal((await call("cleanup_trash", { token: stale.token, count: 6, confirmed: true })).status, 409);
    const trashed = () => [...gmail.messages.values()].filter(message => message.labelIds.includes("TRASH")).length;
    assert.equal(trashed(), 6);
    assert.deepEqual(await json("undo"), { changed: 6 });
    assert.equal(trashed(), 0);

    const spam = await json("cleanup_preview", { kind: "spam" });
    assert.deepEqual([spam.count, spam.kept], [2, 1]);
    await json("cleanup_trash", { token: spam.token, count: 2, confirmed: true });
    assert.ok(![...gmail.messages.values()].find(message => message.threadId === "t-spam3").labelIds.includes("TRASH"));

    await json("save_rules", { rules: [{ name: "Social", query: "from:notify@social.test" }, { name: "Bob", query: "from:bob@team.test" }] });
    const rule = await json("cleanup_preview", { kind: "rule", index: 1 });
    assert.deepEqual([rule.count, rule.kept], [0, 2]);
    assert.equal((await json("cleanup_preview", { kind: "rule", index: 0 })).count, 3);

    assert.equal((await call("unsubscribe", { sender: "news@techdigest.test", method: "web" })).status, 400);
    assert.deepEqual(opened, []);
    await json("unsubscribe", { sender: "news@techdigest.test", method: "mail", confirmed: true });
    assert.deepEqual(opened, ["mailto:leave@techdigest.test?subject=unsubscribe"]);
    assert.equal((await call("unsubscribe", { sender: "notify@social.test", method: "web", confirmed: true })).status, 400);

    const summary = await desk.action("show_cleanup", {});
    assert.equal(summary.rules, 2);
    assert.equal(typeof summary.spam, "number");
    assert.equal(JSON.stringify(summary).includes("@"), false);
    assert.deepEqual((await readdir(settingsDir)).sort(), [".clean-rules.json", ".google-client.json", ".vips.json"]);
    for (const file of await readdir(settingsDir)) assert.doesNotMatch(await readFile(join(settingsDir, file), "utf8"), /mock-token|flash sale|Contract/);

    // Delete spam forever: explicit count confirmation, then a separate one-time full-access Google approval.
    for (const message of gmail.messages.values()) if (message.labelIds.includes("SPAM")) message.labelIds = message.labelIds.filter(label => label !== "TRASH");
    const spamIds = () => [...gmail.messages.values()].filter(message => message.labelIds.includes("SPAM")).map(message => message.threadId).sort();
    assert.deepEqual(spamIds(), ["t-spam1", "t-spam2", "t-spam3"]);
    const purge = await json("cleanup_preview", { kind: "spam_purge" });
    assert.deepEqual([purge.count, purge.kept], [2, 1]);
    assert.equal((await call("cleanup_trash", { token: purge.token, count: 2, confirmed: true })).status, 409);
    assert.equal((await call("spam_purge", { token: purge.token, count: 2 })).status, 409);
    assert.equal((await call("spam_purge", { token: purge.token, count: 3, confirmed: true })).status, 409);
    const approve = async code => {
        const before = opened.length;
        await json("spam_purge", { token: (await json("cleanup_preview", { kind: "spam_purge" })).token, count: 2, confirmed: true });
        assert.equal(opened.length, before + 1);
        const consent = new URL(opened.at(-1));
        assert.equal(consent.origin + consent.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
        assert.deepEqual(consent.searchParams.get("scope").split(" "), ["openid", "email", "https://mail.google.com/"]);
        assert.equal(consent.searchParams.get("prompt"), "consent");
        assert.equal(consent.searchParams.get("login_hint"), gmail.me);
        assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
        const waiting = await json("status");
        assert.deepEqual([waiting.purge.state, waiting.purge.count, waiting.pending, waiting.signedIn], ["waiting", 2, false, true]);
        assert.equal((await call("spam_purge", { token: "x", count: 2, confirmed: true })).status, 409);
        return fetch(`${consent.searchParams.get("redirect_uri")}?code=${code}&state=${consent.searchParams.get("state")}`);
    };
    assert.equal((await approve("narrow")).status, 400);
    let after = await json("status");
    assert.deepEqual([after.signedIn, after.purge.state], [true, "failed"]);
    assert.match(after.purge.message, /did not grant full Gmail access/);
    assert.equal((await approve("other")).status, 400);
    after = await json("status");
    assert.deepEqual([after.signedIn, after.purge.state], [true, "failed"]);
    assert.match(after.purge.message, /Approve with me@example\.test/);
    assert.deepEqual(revoked, ["other-token"]);
    assert.deepEqual(spamIds(), ["t-spam1", "t-spam2", "t-spam3"]);
    assert.equal((await approve("full")).status, 200);
    assert.deepEqual(spamIds(), ["t-spam3"]);
    assert.deepEqual(revoked, ["other-token", "full-token"]);
    after = await json("status");
    assert.deepEqual([after.signedIn, after.purge, after.error], [false, undefined, undefined]);
    assert.match(after.info, /Permanently deleted 2 spam messages/);
    assert.equal((await call("attention")).status, 401);
    for (const file of await readdir(settingsDir)) assert.doesNotMatch(await readFile(join(settingsDir, file), "utf8"), /full-token/);
});

test("Catch up: fast plan, one-key decisions with exact undo, learning, and on-demand summaries", async t => {
    const { createMockGmail } = await import("./mock-gmail.mjs");
    const fetchHttp = globalThis.fetch;
    const settingsDir = await mkdtemp(join(tmpdir(), "gmail-desk-test-"));
    const gmail = createMockGmail(Date.now(), { volume: true });
    const summarized = [];
    let authorization;
    const desk = await startDesk({ settingsDir, launchBrowser: async url => { authorization = new URL(url); },
        summarize: async text => { summarized.push(text); return { summary: "  Needs   sign-off ", ask: "Sign off", deadline: "" }; } });
    t.after(async () => { desk.close(); await rm(settingsDir, { recursive: true }); });
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.origin === new URL(desk.url).origin) return fetchHttp(input, options);
        if (url.origin === "https://oauth2.googleapis.com") return Response.json({ access_token: "mock-token", expires_in: 3600 });
        return gmail.handle(url, options);
    });
    const key = (await (await fetch(desk.url)).text()).match(/name="desk-key" content="([^"]+)"/)[1];
    const call = (operation, data = {}) => fetch(`${desk.url}api/${operation}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Key": key }, body: JSON.stringify(data) });
    const json = async (operation, data) => {
        const response = await call(operation, data);
        assert.equal(response.status, 200, `${operation}: ${await response.clone().text()}`);
        return response.json();
    };
    await assert.rejects(desk.action("show_catch_up", {}), { code: "not_signed_in" });
    await json("setup", { clientId: "mock.apps.googleusercontent.com", clientSecret: "mock-client-secret" });
    await json("signin");
    await fetch(`${authorization.searchParams.get("redirect_uri")}?code=c&state=${authorization.searchParams.get("state")}`);
    await json("save_vips", { vips: ["ceo@corp.test"] });
    assert.equal((await call("catchup_apply", { action: "done", threadIds: ["x"] })).status, 409);

    let snapshot = await json("catchup", { start: true });
    for (let i = 0; snapshot.state !== "ready" && i < 200; i++) {
        assert.notEqual(snapshot.state, "failed", snapshot.error);
        await new Promise(resolve => setTimeout(resolve, 10));
        snapshot = await json("catchup");
    }
    const plan = snapshot.result;
    assert.ok(plan.totals.messages >= 250, "volume mailbox is loaded");
    assert.ok(plan.needs.length > 0 && plan.needs.length <= 10, `needs you stays small: ${plan.needs.length}`);
    assert.ok(plan.bulk.messages > plan.totals.messages / 2, "bulk mail is collapsed");
    assert.ok(plan.needs[0].reasons.includes("Awaiting your reply"), "awaiting replies rank first");
    assert.ok(plan.needs.some(item => item.sender === "ceo@corp.test"), "VIPs need you");
    const security = plan.fyi.find(group => group.type === "security");
    assert.ok(security?.keep && security.items.length, "security alerts are their own kept group");
    assert.ok(!plan.bulk.senders.some(group => group.sender === "ceo@corp.test"));
    const status = (await (await call("status")).json());
    assert.equal(status.canSummarize, true);

    const labels = id => [...gmail.messages.values()].filter(message => message.threadId === id).map(message => [...message.labelIds].sort());
    const card = plan.needs[0].id, before = JSON.stringify(labels(card));
    const unreadThreads = () => new Set([...gmail.messages.values()].filter(message => message.labelIds.includes("INBOX") && message.labelIds.includes("UNREAD") &&
        !message.labelIds.includes("TRASH") && !message.labelIds.includes("SPAM")).map(message => message.threadId)).size;
    const primaryUnread = () => new Set([...gmail.messages.values()].filter(message => message.labelIds.includes("INBOX") && message.labelIds.includes("UNREAD") &&
        !["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"].some(label => message.labelIds.includes(label))).map(message => message.threadId)).size;
    let counts = await json("counts");
    assert.equal(counts.inbox.threadsUnread, unreadThreads(), "header count is Gmail's INBOX threadsUnread");
    assert.deepEqual(counts.primary, { threadsUnread: primaryUnread(), more: false });
    assert.equal(plan.coverage.gmailUnread, counts.inbox.threadsUnread);
    assert.equal(plan.coverage.listed, counts.inbox.threadsUnread, "catch-up covers every unread inbox conversation");
    assert.equal(plan.totals.conversations, plan.coverage.listed);
    assert.equal(plan.catchupAction, "read");

    await json("catchup_apply", { action: "done", threadIds: [card] });
    assert.ok(labels(card).every(list => !list.includes("UNREAD")), "Done marks read");
    assert.ok(labels(card).some(list => list.includes("INBOX")), "Done never archives");
    counts = await json("counts");
    assert.equal(counts.inbox.threadsUnread, unreadThreads(), "counts refresh after an action");
    assert.equal(counts.inbox.threadsUnread, plan.coverage.gmailUnread - 1);
    assert.equal((await call("catchup_apply", { action: "archive", threadIds: [card] })).status, 400, "Catch up has no archive action");
    await json("undo");
    assert.equal(JSON.stringify(labels(card)), before, "undo restores Done exactly");
    await json("catchup_apply", { action: "later", threadIds: [plan.needs[1].id] });
    assert.ok(labels(plan.needs[1].id).filter(list => !list.includes("SENT")).every(list => list.includes("INBOX") && list.includes("STARRED") && !list.includes("UNREAD")));

    await json("catchup_apply", { action: "read", threadIds: security.items.map(item => item.id) });
    assert.ok(security.items.every(item => labels(item.id).every(list => list.includes("INBOX") && !list.includes("UNREAD"))), "security alerts stay in the inbox");

    const bulkIds = plan.bulk.senders.flatMap(group => group.threadIds);
    const result = await json("catchup_apply", { action: "done", threadIds: bulkIds });
    assert.equal(result.conversations, bulkIds.length);
    assert.ok(bulkIds.every(id => labels(id).every(list => list.includes("INBOX") && !list.includes("UNREAD"))), "Mark all read keeps bulk in the inbox");
    await json("undo");
    assert.ok(bulkIds.every(id => labels(id).some(list => list.includes("INBOX") && list.includes("UNREAD"))), "undo restores the whole batch");
    await json("catchup_apply", { action: "done", threadIds: bulkIds });

    const trash = await json("cleanup_preview", { kind: "catchup", threadIds: [plan.needs.find(item => item.sender === "ceo@corp.test").id, bulkIds[0]] });
    assert.ok(trash.kept > 0 && trash.count > 0, "protected senders are kept out of catch-up trash");

    const fyiItem = plan.fyi.find(group => !group.keep).items[0];
    assert.equal((await call("summarize", { threadId: fyiItem.id })).status, 400, "no summaries outside Needs you");
    await json("catchup_pull", { threadId: fyiItem.id });
    const summary = await json("summarize", { threadId: card });
    assert.deepEqual(summary, { summary: "Needs sign-off", ask: "Sign off", deadline: null });
    assert.equal(summarized.length, 1);
    assert.ok(summarized[0].length > 0 && summarized[0].length <= 4000);

    await json("catchup_finish");
    const saved = JSON.parse(await readFile(join(settingsDir, ".catchup.json"), "utf8"));
    assert.equal(saved.last, snapshot.startedAt);
    for (const file of [".catchup.json", ".sender-stats.json"]) {
        assert.equal((await stat(join(settingsDir, file))).mode & 0o777, 0o600);
        const text = await readFile(join(settingsDir, file), "utf8");
        assert.ok(!text.includes("mock-token") && !plan.needs.some(item => item.subject && text.includes(item.subject)), `${file} holds no content or tokens`);
    }
    const stats = JSON.parse(await readFile(join(settingsDir, ".sender-stats.json"), "utf8"));
    assert.ok(Object.values(stats).every(entry => Object.values(entry).every(Number.isInteger)));

    const agentCounts = await desk.action("counts", {});
    const gmailInbox = [...gmail.messages.values()].filter(message => message.labelIds.includes("INBOX") && message.labelIds.includes("UNREAD"));
    assert.equal(agentCounts.inboxUnreadConversations, new Set(gmailInbox.map(message => message.threadId)).size);
    assert.equal(agentCounts.inboxUnreadMessages, gmailInbox.length);
    assert.equal(agentCounts.headline, agentCounts.inboxUnreadConversations);
    assert.ok(!JSON.stringify(agentCounts).includes("@"), "counts action returns numbers only");
    const primary = await json("save_prefs", { countLike: "primary" });
    assert.equal(primary.headline, primary.primary.threadsUnread);
    assert.equal((await call("save_prefs", { countLike: "all mail" })).status, 400);
    assert.equal((await json("save_prefs", { countLike: "inbox" })).headline, agentCounts.inboxUnreadConversations);
    const { build, stale } = await desk.action("status", {});
    assert.match(build, /^[0-9a-f]{8}$/);
    assert.equal(stale, false);
    const again = await desk.action("show_catch_up", {});
    assert.ok(again && typeof again === "object");
    snapshot = await json("catchup");
    assert.ok(snapshot.result.suggestions.length > 0, "repeated archives suggest auto-file rules");
    const suggestion = snapshot.result.suggestions[0];
    await json("catchup_rule", { sender: suggestion.sender, enable: true });
    assert.equal((await call("catchup_rule", { sender: "ceo@corp.test", enable: true })).status, 400);
    const rules = JSON.parse(await readFile(join(settingsDir, ".autofile-rules.json"), "utf8"));
    assert.deepEqual(rules, [suggestion.sender]);
});

test("Clean up sender drill-down: every email regardless of tab, exact subset actions, protected senders", async t => {
    const { createMockGmail } = await import("./mock-gmail.mjs");
    const fetchHttp = globalThis.fetch;
    const settingsDir = await mkdtemp(join(tmpdir(), "gmail-desk-test-"));
    const gmail = createMockGmail();
    let authorization;
    const desk = await startDesk({ settingsDir, launchBrowser: async url => { authorization ??= new URL(url); } });
    t.after(async () => { desk.close(); await rm(settingsDir, { recursive: true }); });
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.origin === new URL(desk.url).origin) return fetchHttp(input, options);
        if (url.origin === "https://oauth2.googleapis.com") return Response.json({ access_token: "mock-token", expires_in: 3600 });
        return gmail.handle(url, options);
    });
    const key = (await (await fetch(desk.url)).text()).match(/name="desk-key" content="([^"]+)"/)[1];
    const call = (operation, data = {}) => fetch(`${desk.url}api/${operation}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Key": key }, body: JSON.stringify(data) });
    const json = async (operation, data) => {
        const response = await call(operation, data);
        assert.equal(response.status, 200, `${operation}: ${await response.clone().text()}`);
        return response.json();
    };
    assert.equal((await call("sender_mail", { sender: "deals@shopmart.test" })).status, 401);
    await json("setup", { clientId: "mock.apps.googleusercontent.com", clientSecret: "mock-client-secret" });
    await json("signin");
    await fetch(`${authorization.searchParams.get("redirect_uri")}?code=c&state=${authorization.searchParams.get("state")}`);
    const sender = "deals@shopmart.test";
    const labels = id => gmail.messages.get(id).labelIds;

    // The panel's chips narrow the list: Unread → only unread, Read → only read, All (default) → both.
    const fromUnreadTab = await json("sender_mail", { sender, filter: "unread" });
    assert.equal(fromUnreadTab.filter, "unread");
    assert.equal(fromUnreadTab.total, 3);
    assert.ok(fromUnreadTab.items.length === 3 && fromUnreadTab.items.every(item => item.unread), "Unread chip lists only unread emails");
    const fromReadTab = await json("sender_mail", { sender, filter: "read", refresh: false });
    assert.ok(fromReadTab.items.length === 3 && fromReadTab.items.every(item => !item.unread), "Read chip lists only read emails");
    const unreadIds = await json("sender_mail", { sender, filter: "unread", offset: 0, limit: 1, refresh: false, withIds: true });
    assert.deepEqual(new Set(unreadIds.ids), new Set(fromUnreadTab.items.map(item => item.id)), "select all N covers the current chip filter");
    // Default (no filter, as opened from any Clean up tab) lists read AND unread mail.
    const opened = await json("sender_mail", { sender });
    assert.equal(opened.filter, "all");
    assert.deepEqual(opened.counts, { all: 6, unread: 3, read: 3, more: false });
    assert.equal(opened.items.length, 6);
    assert.ok(opened.items.some(item => !item.unread) && opened.items.some(item => item.unread), "read and unread emails are both listed");
    assert.ok(opened.items.every((item, index, list) => index === 0 || list[index - 1].date >= item.date), "newest first");
    const page = await json("sender_mail", { sender, offset: 2, limit: 2, refresh: false });
    assert.deepEqual(page.items.map(item => item.id), opened.items.slice(2, 4).map(item => item.id), "pages agree with the full list");
    const all = await json("sender_mail", { sender, offset: 0, limit: 1, refresh: false, withIds: true });
    assert.equal(all.ids.length, 6, "select all N returns every id, not just the page");
    assert.ok((await json("sender_mail", { sender: "alice@partner.test" })).items.some(item => item.spam), "Spam is included");
    await json("sender_mail", { sender });

    // Mark read touches only the chosen unread subset, and Undo restores exactly those.
    const unread = opened.items.filter(item => item.unread), read = opened.items.filter(item => !item.unread);
    const picked = [unread[0].id, read[0].id];
    const marked = await json("sender_apply", { sender, ids: picked, operation: "read" });
    assert.deepEqual({ changed: marked.changed, selected: marked.selected }, { changed: 1, selected: 2 });
    assert.ok(!labels(unread[0].id).includes("UNREAD") && labels(unread[1].id).includes("UNREAD") && labels(unread[2].id).includes("UNREAD"));
    await json("undo");
    assert.ok(labels(unread[0].id).includes("UNREAD") && !labels(read[0].id).includes("UNREAD"), "undo is exact");
    await json("sender_mail", { sender });
    await json("sender_apply", { sender, ids: [read[1].id], operation: "unread" });
    assert.ok(labels(read[1].id).includes("UNREAD"));
    await json("sender_apply", { sender, ids: [read[2].id], operation: "archive" });
    assert.ok(!labels(read[2].id).includes("INBOX") && labels(read[0].id).includes("INBOX"));
    assert.equal((await call("sender_apply", { sender, ids: ["m1"], operation: "read" })).status, 400, "ids outside this sender are refused");
    assert.equal((await call("sender_apply", { sender: "news@techdigest.test", ids: picked, operation: "read" })).status, 409);

    // Trash exactly the selected subset after a confirmed preview; the rest of the sender's mail stays.
    const plan = await json("cleanup_preview", { kind: "messages", sender, ids: [unread[1].id, unread[2].id] });
    assert.equal(plan.count, 2);
    assert.equal((await call("cleanup_trash", { token: plan.token, count: 1, confirmed: true })).status, 409, "count must match");
    const again = await json("cleanup_preview", { kind: "messages", sender, ids: [unread[1].id, unread[2].id] });
    assert.deepEqual(await json("cleanup_trash", { token: again.token, count: 2, confirmed: true }), { changed: 2 });
    assert.ok(labels(unread[1].id).includes("TRASH") && labels(unread[2].id).includes("TRASH") && !labels(unread[0].id).includes("TRASH"));
    assert.equal((await json("sender_mail", { sender })).counts.all, 4, "trashed mail leaves the list");
    await json("undo");
    assert.ok(!labels(unread[1].id).includes("TRASH"));

    const alice = await json("sender_mail", { sender: "alice@partner.test" });
    assert.equal(alice.protected, true);
    assert.equal((await call("cleanup_preview", { kind: "messages", sender: "alice@partner.test", ids: [alice.items[0].id] })).status, 400, "protected senders can't be trashed");
});

test("Shared email list scopes: group senders and conversations, read and unread, exact subset actions, protected and starred kept", async t => {
    const { createMockGmail } = await import("./mock-gmail.mjs");
    const fetchHttp = globalThis.fetch;
    const settingsDir = await mkdtemp(join(tmpdir(), "gmail-desk-test-"));
    const gmail = createMockGmail();
    let authorization;
    const desk = await startDesk({ settingsDir, launchBrowser: async url => { authorization ??= new URL(url); } });
    t.after(async () => { desk.close(); await rm(settingsDir, { recursive: true }); });
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input);
        if (url.origin === new URL(desk.url).origin) return fetchHttp(input, options);
        if (url.origin === "https://oauth2.googleapis.com") return Response.json({ access_token: "mock-token", expires_in: 3600 });
        return gmail.handle(url, options);
    });
    const key = (await (await fetch(desk.url)).text()).match(/name="desk-key" content="([^"]+)"/)[1];
    const call = (operation, data = {}) => fetch(`${desk.url}api/${operation}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Desk-Key": key }, body: JSON.stringify(data) });
    const json = async (operation, data) => {
        const response = await call(operation, data);
        assert.equal(response.status, 200, `${operation}: ${await response.clone().text()}`);
        return response.json();
    };
    assert.equal((await call("mail_list", { scope: { threadIds: ["t-ceo"] } })).status, 401);
    await json("setup", { clientId: "mock.apps.googleusercontent.com", clientSecret: "mock-client-secret" });
    await json("signin");
    await fetch(`${authorization.searchParams.get("redirect_uri")}?code=c&state=${authorization.searchParams.get("state")}`);
    const labels = id => gmail.messages.get(id).labelIds;

    // A group of senders (FYI group / Bulk): inbox mail only, read and unread; Tech Digest's archived issues aren't in it.
    const group = await json("mail_list", { scope: { senders: ["deals@shopmart.test", "news@techdigest.test"] } });
    assert.deepEqual(group.counts, { all: 7, unread: 4, read: 3, more: false });
    assert.ok(group.items.every(item => item.inbox) && group.items.some(item => !item.unread), "read inbox emails are listed too");
    assert.ok(group.items.every((item, index, list) => index === 0 || list[index - 1].date >= item.date), "newest first");
    assert.deepEqual(new Set(group.unreadThreads), new Set(["t-shop0", "t-shop1", "t-shop2", "t-news"]));
    const readOnly = await json("mail_list", { scope: { senders: ["news@techdigest.test", "deals@shopmart.test"] }, filter: "read", refresh: false });
    assert.equal(readOnly.key, group.key, "sender order doesn't change the list");
    assert.ok(readOnly.items.length === 3 && readOnly.items.every(item => !item.unread));
    const picked = group.items.filter(item => item.unread).slice(0, 2).map(item => item.id);
    const marked = await json("mail_apply", { key: group.key, ids: picked, operation: "read" });
    assert.equal(marked.changed, 2);
    assert.equal(marked.unreadThreads.length, 2, "Catch up learns which conversations are now handled");
    assert.ok(picked.every(id => !labels(id).includes("UNREAD") && labels(id).includes("INBOX")), "mark read keeps mail in the inbox");
    await json("undo");
    assert.ok(picked.every(id => labels(id).includes("UNREAD")), "undo restores unread");
    assert.equal((await call("mail_apply", { key: group.key, ids: ["m1"], operation: "read" })).status, 400, "ids outside the list are refused");

    // Conversations (Needs you / Needs attention sections): every received email in them; your own sent replies are left out.
    const convo = await json("mail_list", { scope: { threadIds: ["t-alice", "t-star", "t-ceo", "t-mine"] } });
    assert.equal(convo.counts.all, 4);
    assert.ok(convo.items.every(item => item.sender !== "me@example.test" && !/^You/.test(item.from)), "sent mail excluded");
    assert.ok(convo.items.some(item => !item.unread) && convo.items.some(item => item.unread));
    assert.equal((await call("mail_apply", { key: group.key, ids: [convo.items[0].id], operation: "read" })).status, 409, "a different open list is stale");
    // Trash: starred and protected (people you've emailed / VIPs) are kept, the rest goes after an exact-count confirmation.
    const plan = await json("cleanup_preview", { kind: "messages", key: convo.key, ids: convo.items.map(item => item.id) });
    assert.equal(plan.starred, 1);
    assert.ok(plan.kept >= 2, "Alice (emailed) and Erin (emailed) are protected");
    const trashable = convo.items.filter(item => !item.starred && !item.protected);
    assert.equal(plan.count, trashable.length);
    assert.deepEqual(await json("cleanup_trash", { token: plan.token, count: plan.count, confirmed: true }), { changed: plan.count });
    assert.ok(trashable.every(item => labels(item.id).includes("TRASH")));
    assert.ok(convo.items.filter(item => item.starred || item.protected).every(item => !labels(item.id).includes("TRASH")));
    await json("undo");
    assert.ok(trashable.every(item => !labels(item.id).includes("TRASH")));
});
