// Starts a desk against the synthetic mailbox (no network, no real Gmail) for UI regression and screenshot runs.
// Prints the canvas URL; prints Gmail-side stats JSON for each "stats" line on stdin. LATENCY=ms per Gmail call.
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDesk } from "./desk.mjs";
import { createMockGmail } from "./mock-gmail.mjs";

const dir = await mkdtemp(join(tmpdir(), "gmail-ui-"));
await writeFile(join(dir, ".google-client.json"), JSON.stringify({ clientId: "mock.apps.googleusercontent.com", clientSecret: "mock" }), { mode: 0o600 });
await writeFile(join(dir, ".vips.json"), JSON.stringify(["ceo@corp.test"]), { mode: 0o600 });
const gmail = createMockGmail(Date.now(), { volume: true, latency: Number(process.env.LATENCY ?? 25) });
const real = globalThis.fetch;
globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return real(input, options);
    if (url.origin === "https://oauth2.googleapis.com") return url.pathname === "/revoke" ? new Response("") : Response.json({ access_token: "mock-token", expires_in: 3600 });
    return gmail.handle(url, options);
};
const desk = await startDesk({ settingsDir: dir,
    summarize: async () => ({ summary: "Alice needs your sign-off on the indemnity change.", ask: "Sign off", deadline: "Friday" }),
    launchBrowser: async target => { const url = new URL(target); setTimeout(() => real(`${url.searchParams.get("redirect_uri")}?code=c&state=${url.searchParams.get("state")}`), Number(process.env.SIGNIN_DELAY ?? 100)); } });
process.stdout.write(`${desk.url}\n`);
process.stdin.on("data", data => {
    const ids = String(data).trim().match(/^msgs (\S+)$/)?.[1];
    if (ids) {
        process.stdout.write(`${JSON.stringify(Object.fromEntries(ids.split(",").map(id => [id, gmail.messages.get(id)?.labelIds ?? null])))}\n`);
        return;
    }
    const sender = String(data).trim().match(/^sender (\S+)$/)?.[1];
    if (sender) {
        const mine = [...gmail.messages.values()].filter(message => (message.headers.From ?? "").toLowerCase().includes(`<${sender}>`));
        const live = mine.filter(message => !message.labelIds.includes("TRASH"));
        process.stdout.write(`${JSON.stringify({ total: live.length, unread: live.filter(message => message.labelIds.includes("UNREAD")).length,
            trash: mine.length - live.length, inbox: live.filter(message => message.labelIds.includes("INBOX")).length })}\n`);
        return;
    }
    if (String(data).trim() !== "stats") return;
    const list = [...gmail.messages.values()].filter(message => !message.labelIds.includes("TRASH") && !message.labelIds.includes("SPAM"));
    const inbox = list.filter(message => message.labelIds.includes("INBOX"));
    const unreadThreads = new Set(inbox.filter(message => message.labelIds.includes("UNREAD")).map(message => message.threadId));
    const categories = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];
    const unreadMessages = inbox.filter(message => message.labelIds.includes("UNREAD"));
    const primaryUnreadThreads = new Set(unreadMessages.filter(message => !categories.some(label => message.labelIds.includes(label))).map(message => message.threadId)).size;
    process.stdout.write(`${JSON.stringify({ inbox: inbox.length, inboxUnreadThreads: unreadThreads.size, inboxUnreadMessages: unreadMessages.length, primaryUnreadThreads, requests: gmail.requests,
        applies: gmail.applies ?? null })}\n`);
});
