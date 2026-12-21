import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { copilotHome, scanConfig } from "./config-scan.mjs";

const snapshotPath = join(copilotHome, "extensions", "capability-atlas", "artifacts", "snapshot.json");

async function userMcpNames() {
    try {
        const config = JSON.parse(await readFile(join(copilotHome, "mcp-config.json"), "utf8"));
        return new Set(Object.keys(config?.mcpServers ?? {}));
    } catch {
        return new Set();
    }
}

export const kinds = ["Skill", "MCP server", "Plugin", "Tool", "Agent", "Canvas", "Extension", "Marketplace"];

function origin(source) {
    if (["user", "workspace", "project", "inherited", "local", "session"].includes(source)
        || source?.startsWith("personal-")) return "Local";
    return ({
        builtin: "Built-in", managed: "Managed", remote: "Provider", custom: "Custom",
        mcp: "Provider", plugin: "Plugin", explicit: "Explicit",
    })[source] ?? "Unknown";
}

function item(kind, id, fields) {
    return { kind, id, name: id, origin: "Unknown", source: "Not reported", status: "Available", ...fields };
}

function enabled(value) {
    return value === true ? "Enabled" : value === false ? "Disabled" : "Not reported";
}

const localMarket = source => /^(directory|local)(:|\b)/i.test(source);

function pluginOrigin(plugin, marketplaces) {
    if (plugin.managed) return "Managed";
    if (plugin.source === "builtin") return "Built-in";
    if (plugin.installedFrom || plugin.source === "local") return "Local";
    if (plugin.verifiedSource) return "Direct install";
    const marketplace = marketplaces.find(market => market.name === plugin.marketplace);
    if (marketplace) return localMarket(marketplace.source) ? "Local" : "Marketplace";
    if (plugin.directSourceId) return "Direct install";
    if (plugin.marketplace) return "Marketplace";
    return "Unknown";
}

export async function inventory(rpc) {
    const live = await liveInventory(rpc);
    const has = kind => live.items.some(i => i.kind === kind);
    // A bare runtime (e.g. the app's canvas launcher) has no plugins, skills or MCP servers loaded.
    if (has("Skill") || has("Plugin") || has("MCP server")) {
        const keep = live.items.filter(i => i.kind === "Tool" || i.kind === "Canvas");
        mkdir(join(snapshotPath, ".."), { recursive: true })
            .then(() => writeFile(snapshotPath, JSON.stringify({ savedAt: live.updatedAt, items: keep })))
            .catch(() => {});
        return { ...live, mode: "live" };
    }
    const disk = await scanConfig();
    let snapshot;
    try { snapshot = JSON.parse(await readFile(snapshotPath, "utf8")); } catch { snapshot = undefined; }
    const seen = new Set(disk.map(i => `${i.kind}|${i.id}`));
    const merged = [...disk];
    for (const row of [...live.items, ...(snapshot?.items ?? [])]) {
        const key = `${row.kind}|${row.id}`;
        if (seen.has(key) || (row.kind !== "Agent" && row.kind !== "Tool" && row.kind !== "Canvas")) continue;
        seen.add(key);
        merged.push(row);
    }
    const unavailable = snapshot ? [] : ["Tool"];
    return { updatedAt: live.updatedAt, mode: "config", snapshotAt: snapshot?.savedAt, unavailable, items: merged };
}

async function liveInventory(rpc) {
    const calls = [
        ["Skill", () => rpc.skills.list(), "skills"],
        ["MCP server", () => rpc.mcp.listConfigured(), "servers"],
        ["Plugin", () => rpc.plugins.list(), "plugins"],
        ["Tool", () => rpc.tools.getCurrentMetadata(), "tools"],
        ["Agent", () => rpc.agent.list({ includeBuiltInAgents: true }), "agents"],
        ["Canvas", () => rpc.canvas.list(), "canvases"],
        ["Marketplace", () => rpc.plugins.marketplaces.list(), "marketplaces"],
        ["Built-in tool attribution", () => rpc.tools.getBuiltinDescriptors({}), "tools"],
        ["Extension", () => rpc.extensions.list(), "extensions"],
    ];
    const results = await Promise.allSettled(calls.map(async ([, read, key]) => {
        const values = (await read())[key];
        if (!Array.isArray(values)) throw new Error("Inventory not initialized");
        return values;
    }));
    const unavailable = [];
    const [skills, servers, plugins, tools, agents, canvases, marketplaces, builtins, extensions] = results.map((result, index) => {
        if (result.status === "fulfilled") return result.value;
        const kind = calls[index][0];
        unavailable.push(kind);
        return [];
    });
    const userMcp = await userMcpNames();
    const builtinNames = new Set(builtins.map(tool => tool.name));
    const pluginIds = new Map(plugins.filter(p => p.id).map(p => [p.id, p]));
    const serverIds = new Map();
    const owned = (source, provider, plugin) => ({
        origin: plugin ? pluginOrigin(plugin, marketplaces) : origin(source),
        source: plugin?.marketplace || source || "Not reported",
        provider: provider || plugin?.name,
    });
    const mcpItems = servers.map(server => {
        const matches = plugins.filter(p => p.name === server.sourcePlugin);
        let provenance = owned(server.source, server.sourcePlugin, matches.length === 1 ? matches[0] : undefined);
        if (!server.source && !server.sourcePlugin) {
            provenance = userMcp.has(server.name)
                ? { origin: "Local", source: "~/.copilot/mcp-config.json" }
                : { origin: "Host app", source: "Session configuration from the Copilot app" };
        }
        serverIds.set(server.name, provenance);
        return item("MCP server", server.name, {
            ...provenance, name: server.displayName || server.name, status: enabled(server.enabled),
            detail: server.live?.status ? `Connection: ${server.live.status}` : "No connection state observed",
            toggle: typeof server.enabled === "boolean" && server.source !== "managed" && provenance.origin !== "Managed",
        });
    });
    return {
        updatedAt: new Date().toISOString(),
        unavailable,
        items: [
            ...mcpItems,
            ...skills.map(s => item("Skill", s.name, {
                ...owned(s.source, s.pluginName || s.mcpOrigin?.serverName,
                    pluginIds.get(s.pluginId) ?? (s.pluginName ? plugins.find(p => p.name === s.pluginName) : undefined)),
                name: s.commandName ? `/${s.commandName}` : s.declaredName || s.name, description: s.description,
                status: enabled(s.enabled), toggle: typeof s.enabled === "boolean" && s.source !== "mcp",
            })),
            ...plugins.map(p => item("Plugin", p.id || (p.marketplace ? `${p.name}@${p.marketplace}` : p.name), {
                name: p.name, origin: pluginOrigin(p, marketplaces),
                source: p.marketplace || p.source || "Not reported",
                status: p.installed === false ? "Not installed" : enabled(p.enabled),
                detail: [p.version && `Version ${p.version}`, p.team && "Team assignment",
                    p.installedFrom && "Loaded from a local marketplace directory"].filter(Boolean).join(" · "),
            })),
            ...tools.map(t => item("Tool", t.namespacedName || t.name, {
                ...serverIds.get(t.mcpServerName), name: t.name, description: t.description,
                ...(t.mcpServerName ? { provider: t.mcpServerName } :
                    builtinNames.has(t.name) && !t.namespacedName ? { origin: "Built-in", source: "Copilot runtime" }
                    : { origin: "Host app", source: "Copilot app or extension tool" }),
                status: t.deferLoading ? "On demand" : "Offered",
            })),
            ...agents.map(a => item("Agent", a.id, {
                ...owned(a.source, undefined, pluginIds.get(a.pluginId)), name: a.displayName || a.name,
                description: a.description, detail: a.userInvocable === false ? "Subagent only" : undefined,
            })),
            ...canvases.map(c => item("Canvas", `${c.extensionId}::${c.canvasId}`, {
                name: c.displayName, description: c.description, provider: c.extensionName,
                origin: c.extensionId.startsWith("connection:") ? "Host app" : origin(c.extensionId.split(":")[0]),
                source: c.extensionId.startsWith("connection:") ? "Built into the Copilot app" : c.extensionId,
            })),
            ...extensions.map(e => item("Extension", e.id, {
                ...(e.source === "plugin" ? owned("plugin", e.id.split(":")[1], plugins.find(p => p.name === e.id.split(":")[1])) : {}),
                name: e.name, source: e.id,
                ...(e.source === "plugin" ? {} : { origin: origin(String(e.source)) }),
                status: e.status === "running" ? "Running" : e.status === "disabled" ? "Disabled"
                    : e.status === "failed" ? "Failed" : e.status ? e.status[0].toUpperCase() + e.status.slice(1) : "Not reported",
                provider: e.id.startsWith("plugin:") ? e.id.split(":")[1] : undefined,
                detail: e.logPath ? `Log: ${e.logPath}` : undefined,
            })),
            ...marketplaces.map(m => item("Marketplace", m.name, {
                source: m.source, origin: m.managed ? "Managed" : localMarket(m.source)
                    ? "Local" : "Marketplace",
                status: m.available === false ? "Unavailable" : "Registered",
                detail: m.team ? "Team-provided source" : m.isDefault ? "Default marketplace" : undefined,
            })),
        ],
    };
}

export async function toggle(rpc, { kind, id, enable }) {
    const rows = kind === "Skill" ? (await rpc.skills.list()).skills
        : kind === "MCP server" ? (await rpc.mcp.listConfigured()).servers : [];
    const row = rows.find(row => row.name === id);
    if (!row || typeof row.enabled !== "boolean" || typeof enable !== "boolean"
        || row.source === "mcp" || row.source === "managed") return false;
    if (kind === "MCP server" && row.sourcePlugin) {
        const { plugins } = await rpc.plugins.list();
        if (plugins.some(p => p.name === row.sourcePlugin && p.managed)) return false;
    }
    if (row.enabled !== enable) {
        const method = enable ? "enable" : "disable";
        if (kind === "Skill") await rpc.skills[method]({ name: id });
        else await rpc.mcp[method]({ serverName: id });
    }
    return true;
}
