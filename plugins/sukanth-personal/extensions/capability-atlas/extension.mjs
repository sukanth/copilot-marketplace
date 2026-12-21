import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { joinSession, createCanvas } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { inventory, kinds, toggle } from "./inventory.mjs";

const servers = new Map();
const html = await readFile(new URL("./atlas.html", import.meta.url), "utf8");
const [declaration] = manifest.canvases;

async function jsonBody(req) {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return null;
    }
    try { return JSON.parse(body); } catch { return null; }
}

async function startServer({ session }) {
    const base = `/${randomUUID()}/`;
    const { rpc } = session;
    let authority;
    const server = createServer(async (req, res) => {
        const send = (status, data, type = "application/json; charset=utf-8") => {
            res.writeHead(status, {
                "Content-Type": type, "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
            });
            res.end(type.startsWith("text/html") ? data : JSON.stringify(data));
        };
        if (req.headers.host !== authority) return send(404, { error: "Not found." });
        const path = req.url.split("?")[0];
        if (req.method === "GET" && path === base) return send(200, html, "text/html; charset=utf-8");
        if (req.headers["x-capability-atlas"] !== "1") return send(404, { error: "Not found." });
        try {
            if (req.method === "GET" && path === `${base}inventory`) return send(200, await inventory(rpc));
            if (req.method === "POST" && path === `${base}toggle`) {
                const body = await jsonBody(req);
                if (!body || typeof body.id !== "string" || !(await toggle(rpc, body))) {
                    return send(400, { error: "This item cannot be changed here. Refresh the inventory and try again." });
                }
                return send(200, await inventory(rpc));
            }
            if (req.method === "POST" && path === `${base}settings`) {
                const body = await jsonBody(req);
                const tabs = ["catalog", "plugins", "mcp", "agents", "skills", "canvases"];
                if (!tabs.includes(body?.tab)) return send(400, { error: "Unknown settings tab." });
                const { canvases } = await rpc.canvas.list();
                if (!canvases.some(c => c.canvasId === "agency-session-settings"
                    && c.extensionId === "plugin:agency-gh-app-extensions:agency-session-settings")) {
                    return send(404, { error: "Agency Session Settings is not available here. Use Copilot’s Customize settings." });
                }
                await rpc.canvas.open({
                    canvasId: "agency-session-settings",
                    extensionId: "plugin:agency-gh-app-extensions:agency-session-settings",
                    instanceId: `atlas-settings-${body.tab}`, input: { tab: body.tab },
                });
                return send(200, { opened: true });
            }
            return send(404, { error: "Not found." });
        } catch {
            return send(502, { error: "Copilot could not complete this request. Refresh to check the current state before retrying." });
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    authority = `127.0.0.1:${server.address().port}`;
    return { server, url: `http://${authority}${base}` };
}

await joinSession({
    canvases: { definitions: [
        createCanvas({
            ...declaration,
            actions: [{
                ...declaration.actions[0],
                handler: async ({ session }) => {
                    const { items, unavailable, updatedAt } = await inventory(session.rpc);
                    return {
                        total: items.length, updatedAt, unavailable,
                        kinds: Object.fromEntries(kinds.map(kind => [kind, items.filter(i => i.kind === kind).length])),
                        origins: Object.fromEntries(Object.entries(Object.groupBy(items, i => i.origin))
                            .map(([source, rows]) => [source, rows.length])),
                    };
                },
            }],
            open: async (ctx) => {
                if (!servers.has(ctx.instanceId)) {
                    servers.set(ctx.instanceId, startServer(ctx).catch(error => {
                        servers.delete(ctx.instanceId);
                        throw error;
                    }));
                }
                const entry = await servers.get(ctx.instanceId);
                return {
                    title: declaration.displayName,
                    url: `${entry.url}?kind=${encodeURIComponent(ctx.input?.kind ?? "All")}`,
                };
            },
            onClose: async (ctx) => {
                const pending = servers.get(ctx.instanceId);
                if (pending) {
                    servers.delete(ctx.instanceId);
                    const entry = await pending;
                    await new Promise((resolve) => entry.server.close(() => resolve()));
                }
            },
        }),
    ] },
});
