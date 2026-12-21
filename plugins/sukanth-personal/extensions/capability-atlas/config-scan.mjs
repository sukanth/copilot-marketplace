// Reads installed Copilot configuration from disk. Used when the hosting runtime
// (for example the app's canvas launcher) has no plugins, skills or MCP servers loaded.
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

export const copilotHome = process.env.COPILOT_HOME || join(homedir(), ".copilot");

async function readJson(path, jsonc = false) {
    try {
        let text = await readFile(path, "utf8");
        if (jsonc) text = text.replace(/^\s*\/\/.*$/gm, "");
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

async function isDir(path) {
    try { return (await stat(path)).isDirectory(); } catch { return false; }
}

async function list(path) {
    try { return await readdir(path, { withFileTypes: true }); } catch { return []; }
}

function frontmatter(text) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    const fields = {};
    if (!match) return fields;
    for (const line of match[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
        if (kv) fields[kv[1]] = kv[2].replace(/^["']|["']$/g, "").trim();
    }
    return fields;
}

async function skillsIn(dir) {
    const found = [];
    for (const entry of await list(dir)) {
        if (!entry.isDirectory()) continue;
        try {
            const meta = frontmatter(await readFile(join(dir, entry.name, "SKILL.md"), "utf8"));
            found.push({ name: meta.name || entry.name, description: meta.description, path: join(dir, entry.name) });
        } catch { /* not a skill folder */ }
    }
    return found;
}

async function agentsIn(dir) {
    const found = [];
    for (const entry of await list(dir)) {
        if (!entry.isFile() || !entry.name.endsWith(".md") || /^readme/i.test(entry.name)) continue;
        try {
            const meta = frontmatter(await readFile(join(dir, entry.name), "utf8"));
            found.push({ name: meta.name || basename(entry.name).replace(/(\.agent)?\.md$/, ""), description: meta.description });
        } catch { /* unreadable */ }
    }
    return found;
}

const asArray = value => (Array.isArray(value) ? value : value ? [value] : []);

async function pluginManifest(root) {
    return (await readJson(join(root, ".claude-plugin", "plugin.json")))
        ?? (await readJson(join(root, "plugin.json")))
        ?? (await readJson(join(root, ".github", "plugin", "plugin.json")))
        ?? {};
}

async function scanPlugin(root) {
    const manifest = await pluginManifest(root);
    const skillDirs = asArray(manifest.skills).filter(s => typeof s === "string");
    const ext = manifest.extensions?.["com.github.awesome-copilot"]?.skills;
    const skillRoots = skillDirs.length ? skillDirs : ext ? [] : ["./skills/"];
    const skills = [];
    for (const dir of skillRoots) skills.push(...await skillsIn(resolve(root, dir)));
    for (const dir of asArray(ext)) {
        const one = resolve(root, dir);
        try {
            const meta = frontmatter(await readFile(join(one, "SKILL.md"), "utf8"));
            skills.push({ name: meta.name || basename(one), description: meta.description });
        } catch { /* missing */ }
    }
    const agentRoots = asArray(manifest.agents).filter(a => typeof a === "string");
    const agents = [];
    for (const dir of agentRoots.length ? agentRoots : ["./agents/"]) agents.push(...await agentsIn(resolve(root, dir)));
    const mcpSpec = manifest.mcpServers;
    const mcp = typeof mcpSpec === "object" && mcpSpec
        ? mcpSpec
        : (await readJson(resolve(root, typeof mcpSpec === "string" ? mcpSpec : ".mcp.json")))?.mcpServers ?? {};
    const extRoot = resolve(root, typeof manifest.extensions === "string" ? manifest.extensions : "extensions");
    const extensions = (await list(extRoot)).filter(e => e.isDirectory()).map(e => e.name);
    return { manifest, skills, agents, mcp: Object.keys(mcp), extensions };
}

async function marketplaceCatalog(sourcePath) {
    for (const rel of [".claude-plugin/marketplace.json", ".github/plugin/marketplace.json", "marketplace.json"]) {
        const catalog = await readJson(join(sourcePath, rel));
        if (catalog?.plugins) return catalog;
    }
    return undefined;
}

function sourceLabel(source) {
    if (!source) return "Not reported";
    if (source.source === "github") return `github:${source.repo}${source.path ? `/${source.path}` : ""}`;
    if (source.source === "directory") return `directory:${source.path}`;
    return source.url || source.path || source.source || "Not reported";
}

export async function scanConfig() {
    const config = (await readJson(join(copilotHome, "config.json"), true)) ?? {};
    const settings = (await readJson(join(copilotHome, "settings.json"), true)) ?? {};
    const enabledPlugins = settings.enabledPlugins ?? {};
    const disabledExtensions = new Set(settings.extensions?.disabledExtensions ?? []);
    const marketplaces = Object.entries(settings.extraKnownMarketplaces ?? {}).map(([name, value]) => ({
        name, source: sourceLabel(value.source), local: value.source?.source === "directory",
        path: value.source?.source === "directory" ? value.source.path : undefined,
    }));
    const installedMarkets = new Set((config.installedPlugins ?? []).map(p => p.marketplace).filter(Boolean));
    for (const name of installedMarkets) {
        if (!marketplaces.some(m => m.name === name)) marketplaces.push({ name, source: "Default marketplace", local: false });
    }

    const plugins = [];
    for (const p of config.installedPlugins ?? []) {
        const key = p.marketplace ? `${p.name}@${p.marketplace}` : p.name;
        const enabled = enabledPlugins[key] ?? p.enabled;
        plugins.push({
            name: p.name, marketplace: p.marketplace || undefined, version: p.version, root: p.cache_path,
            enabled: enabled !== false, installed: true,
            origin: p.marketplace ? (marketplaces.find(m => m.name === p.marketplace)?.local ? "Local" : "Marketplace") : "Direct install",
            source: p.marketplace || sourceLabel(p.source),
        });
    }
    for (const market of marketplaces.filter(m => m.local && m.path)) {
        const catalog = await marketplaceCatalog(market.path);
        for (const entry of catalog?.plugins ?? []) {
            const key = `${entry.name}@${market.name}`;
            if (plugins.some(p => p.name === entry.name && p.marketplace === market.name)) continue;
            const src = typeof entry.source === "string" ? entry.source : entry.source?.path;
            const root = src ? (isAbsolute(src) ? src : resolve(market.path, catalog.metadata?.pluginRoot ?? ".", src)) : undefined;
            const active = enabledPlugins[key] === true;
            plugins.push({
                name: entry.name, marketplace: market.name, version: entry.version, root: active ? root : undefined,
                enabled: active, installed: active, origin: "Local", source: market.name,
            });
        }
    }

    const items = [];
    const add = (kind, id, fields) => items.push({ kind, id, name: id, status: "Available", ...fields });
    for (const market of marketplaces) {
        add("Marketplace", market.name, {
            origin: market.local ? "Local" : "Marketplace", source: market.source, status: "Registered",
        });
    }
    for (const plugin of plugins) {
        add("Plugin", plugin.marketplace ? `${plugin.name}@${plugin.marketplace}` : plugin.name, {
            name: plugin.name, origin: plugin.origin, source: plugin.source,
            status: plugin.installed ? (plugin.enabled ? "Enabled" : "Disabled") : "Not installed",
            detail: [plugin.version && `Version ${plugin.version}`, plugin.root && `Path: ${plugin.root}`].filter(Boolean).join(" · ") || undefined,
        });
        if (!plugin.installed || !plugin.root || !(await isDir(plugin.root))) continue;
        const scanned = await scanPlugin(plugin.root);
        const owner = { origin: plugin.origin, source: plugin.source, provider: plugin.name };
        const status = plugin.enabled ? "Enabled" : "Disabled";
        for (const s of scanned.skills) add("Skill", `${plugin.name}:${s.name}`, { ...owner, name: s.name, description: s.description, status });
        for (const a of scanned.agents) add("Agent", `${plugin.name}:${a.name}`, { ...owner, name: a.name, description: a.description, status });
        for (const m of scanned.mcp) add("MCP server", m, { ...owner, status });
        for (const e of scanned.extensions) {
            const id = `plugin:${plugin.name}:${e}`;
            add("Extension", id, { ...owner, name: e, source: id, status: !plugin.enabled || disabledExtensions.has(id) ? "Disabled" : "Enabled" });
        }
    }
    for (const s of await skillsIn(join(copilotHome, "skills"))) {
        add("Skill", s.name, { origin: "Local", source: "~/.copilot/skills", description: s.description, status: "Enabled", detail: `Path: ${s.path}` });
    }
    for (const a of await agentsIn(join(copilotHome, "agents"))) {
        add("Agent", a.name, { origin: "Local", source: "~/.copilot/agents", description: a.description });
    }
    const mcpConfig = (await readJson(join(copilotHome, "mcp-config.json"))) ?? {};
    for (const [name, server] of Object.entries(mcpConfig.mcpServers ?? {})) {
        add("MCP server", name, {
            origin: "Local", source: "~/.copilot/mcp-config.json",
            status: server?.disabled === true ? "Disabled" : "Enabled",
            detail: server?.url ? `Remote: ${server.url}` : server?.command ? `Command: ${server.command}` : undefined,
        });
    }
    for (const entry of await list(join(copilotHome, "extensions"))) {
        if (!entry.isDirectory()) continue;
        const id = `user:${entry.name}`;
        const manifest = await readJson(join(copilotHome, "extensions", entry.name, "extension.json"));
        add("Extension", id, { name: entry.name, origin: "Local", source: "~/.copilot/extensions", status: disabledExtensions.has(id) ? "Disabled" : "Enabled" });
        for (const canvas of manifest?.canvases ?? []) {
            add("Canvas", `${id}::${canvas.id}`, { name: canvas.displayName, description: canvas.description, origin: "Local", source: id, provider: entry.name });
        }
    }
    return items;
}
