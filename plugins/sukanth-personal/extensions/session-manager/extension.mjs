// session-manager canvas extension
// Agent-seeded session dashboard. The agent fetches session/chat data via host
// tools and seeds it through ctx.input; this local web page renders a read-only
// dashboard. Management actions (navigate / message / create / delete) are
// requested by the agent from chat — the served page has no host-tool access.

import { createServer } from "node:http";
import { joinSession, createCanvas } from "@github/copilot-sdk/extension";

// Per-instance loopback HTTP servers, keyed by instanceId.
const servers = new Map();
// Per-instance seed datasets (the validated ctx.input), keyed by instanceId.
const datasets = new Map();

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderHtml(instanceId, data) {
  const payload = JSON.stringify(data ?? {}).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Session Manager</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #0d1117; --panel: #161b22; --panel2: #1c2230; --border: #30363d;
    --text: #e6edf3; --muted: #8b949e; --accent: #2f81f7; --accent2: #3fb950;
    --chip: #21262d; --highlight: #1f6feb33; --highlight-border: #2f81f7;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg: #ffffff; --panel: #f6f8fa; --panel2: #eef1f4; --border: #d0d7de;
      --text: #1f2328; --muted: #636c76; --accent: #0969da; --accent2: #1a7f37;
      --chip: #eaeef2; --highlight: #ddf4ff; --highlight-border: #0969da;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    background: var(--bg); color: var(--text);
  }
  header {
    position: sticky; top: 0; z-index: 5; padding: 14px 18px 12px;
    background: var(--bg); border-bottom: 1px solid var(--border);
  }
  h1 { margin: 0 0 2px; font-size: 17px; }
  .sub { color: var(--muted); font-size: 12px; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; align-items: center; }
  input[type="search"], select {
    background: var(--panel); color: var(--text); border: 1px solid var(--border);
    border-radius: 6px; padding: 6px 9px; font-size: 13px; outline: none;
  }
  input[type="search"] { flex: 1 1 220px; min-width: 160px; }
  input[type="search"]:focus, select:focus { border-color: var(--accent); }
  .count { color: var(--muted); font-size: 12px; margin-left: auto; }
  main { padding: 14px 18px 40px; }
  .legend {
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
    padding: 10px 12px; margin-bottom: 16px; font-size: 12px; color: var(--muted);
  }
  .legend b { color: var(--text); }
  .legend code {
    background: var(--chip); padding: 1px 5px; border-radius: 4px; color: var(--text);
  }
  .group-title {
    margin: 18px 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em;
    color: var(--muted); display: flex; align-items: center; gap: 8px;
  }
  .group-title .n { background: var(--chip); border-radius: 10px; padding: 0 8px; font-size: 11px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 8px;
    padding: 11px 12px; display: flex; flex-direction: column; gap: 7px;
  }
  .card.current { background: var(--highlight); border-color: var(--highlight-border); }
  .card .top { display: flex; align-items: flex-start; gap: 8px; }
  .card .name { font-weight: 600; font-size: 14px; flex: 1; word-break: break-word; }
  .badge {
    font-size: 10px; text-transform: uppercase; letter-spacing: .04em; padding: 2px 7px;
    border-radius: 10px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap;
  }
  .badge.session { color: var(--accent); border-color: var(--accent); }
  .badge.chat { color: var(--accent2); border-color: var(--accent2); }
  .badge.cur { color: #fff; background: var(--highlight-border); border-color: var(--highlight-border); }
  .meta { font-size: 12px; color: var(--muted); display: flex; flex-direction: column; gap: 3px; }
  .meta .row { display: flex; gap: 6px; }
  .meta .k { min-width: 58px; color: var(--muted); }
  .meta .v { color: var(--text); word-break: break-all; }
  .idline { display: flex; align-items: center; gap: 6px; }
  .idline code { font-size: 11px; background: var(--chip); padding: 1px 5px; border-radius: 4px; }
  button.copy {
    background: var(--panel2); color: var(--text); border: 1px solid var(--border);
    border-radius: 5px; padding: 1px 7px; font-size: 11px; cursor: pointer;
  }
  button.copy:hover { border-color: var(--accent); }
  button.copy.ok { color: var(--accent2); border-color: var(--accent2); }
  .empty { color: var(--muted); padding: 30px; text-align: center; }
  footer { color: var(--muted); font-size: 11px; padding: 0 18px 24px; }
</style>
</head>
<body>
<header>
  <h1>Session Manager</h1>
  <div class="sub" id="subtitle">Loading…</div>
  <div class="controls">
    <input id="q" type="search" placeholder="Search name, project, id, path…" autocomplete="off" />
    <select id="type"><option value="">All types</option><option value="session">Sessions</option><option value="chat">Chats</option></select>
    <select id="project"><option value="">All projects</option></select>
    <select id="sort">
      <option value="updated">Sort: recent</option>
      <option value="name">Sort: name</option>
      <option value="project">Sort: project</option>
    </select>
    <select id="layout">
      <option value="project">Group: project</option>
      <option value="none">Group: none</option>
    </select>
    <span class="count" id="count"></span>
  </div>
</header>
<main>
  <div class="legend">
    <b>Read-only dashboard.</b> This panel visualizes every session &amp; chat. To act on one, ask in chat —
    e.g. <code>open the "PR review run" session</code>, <code>message session &lt;id&gt;</code>,
    <code>create a session in TSGQualityPlatform</code>, or <code>delete session &lt;id&gt;</code>.
    Use the <b>copy</b> buttons to grab an ID. Re-opening this canvas refreshes the data.
  </div>
  <div id="list"></div>
</main>
<footer id="footer"></footer>

<script id="seed" type="application/json">${payload}</script>
<script>
(function () {
  var data = {};
  try { data = JSON.parse(document.getElementById("seed").textContent || "{}"); } catch (e) {}
  var items = Array.isArray(data.items) ? data.items : [];
  var current = data.currentSessionId || "";

  function isChat(it) { return (it.type || "").toLowerCase() === "chat" || (!it.name && !!it.title); }
  function nameOf(it) { return it.name || it.title || "(untitled)"; }
  function projectOf(it) { return it.project_name || it.project || (isChat(it) ? "(chats)" : "(no project)"); }
  function tsOf(it) { return it.updated_at || it.created_at || ""; }
  function fmt(ts) {
    if (!ts) return "—";
    var d = new Date(ts);
    if (isNaN(d.getTime())) return ts;
    return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  var elList = document.getElementById("list");
  var elQ = document.getElementById("q");
  var elType = document.getElementById("type");
  var elProject = document.getElementById("project");
  var elSort = document.getElementById("sort");
  var elLayout = document.getElementById("layout");
  var elCount = document.getElementById("count");
  var elSub = document.getElementById("subtitle");
  var elFooter = document.getElementById("footer");

  var projects = {};
  items.forEach(function (it) { var p = projectOf(it); projects[p] = (projects[p] || 0) + 1; });
  Object.keys(projects).sort().forEach(function (p) {
    var o = document.createElement("option"); o.value = p; o.textContent = p + " (" + projects[p] + ")";
    elProject.appendChild(o);
  });

  var nSession = items.filter(function (i) { return !isChat(i); }).length;
  var nChat = items.length - nSession;
  elSub.textContent = items.length + " item" + (items.length === 1 ? "" : "s") +
    " · " + nSession + " session" + (nSession === 1 ? "" : "s") +
    " · " + nChat + " chat" + (nChat === 1 ? "" : "s") +
    (data.generatedAt ? " · as of " + fmt(data.generatedAt) : "");
  elFooter.textContent = "Instance ${escapeHtml(instanceId)} · data seeded by the agent. Ask in chat to refresh or act on any item.";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function card(it) {
    var chat = isChat(it);
    var cur = it.id && it.id === current;
    var div = document.createElement("div");
    div.className = "card" + (cur ? " current" : "");
    var badge = cur ? '<span class="badge cur">current</span>'
      : '<span class="badge ' + (chat ? "chat" : "session") + '">' + (chat ? "chat" : "session") + "</span>";
    var rows = "";
    rows += '<div class="row"><span class="k">Project</span><span class="v">' + esc(projectOf(it)) + "</span></div>";
    if (it.path) rows += '<div class="row"><span class="k">Path</span><span class="v">' + esc(it.path) + "</span></div>";
    if (it.branch) rows += '<div class="row"><span class="k">Branch</span><span class="v">' + esc(it.branch) + "</span></div>";
    if (it.pr_number) rows += '<div class="row"><span class="k">PR</span><span class="v">#' + esc(it.pr_number) + "</span></div>";
    if (it.issue_number) rows += '<div class="row"><span class="k">Issue</span><span class="v">#' + esc(it.issue_number) + "</span></div>";
    rows += '<div class="row"><span class="k">Updated</span><span class="v">' + esc(fmt(tsOf(it))) + "</span></div>";

    div.innerHTML =
      '<div class="top"><div class="name">' + esc(nameOf(it)) + "</div>" + badge + "</div>" +
      '<div class="meta">' + rows +
        '<div class="row idline"><span class="k">ID</span>' +
          '<code>' + esc(it.id || "—") + "</code>" +
          (it.id ? '<button class="copy" data-copy="' + esc(it.id) + '">copy</button>' : "") +
        "</div>" +
      "</div>";
    return div;
  }

  function render() {
    var q = (elQ.value || "").toLowerCase().trim();
    var ft = elType.value, fp = elProject.value, sort = elSort.value, layout = elLayout.value;

    var rows = items.filter(function (it) {
      if (ft) { var t = isChat(it) ? "chat" : "session"; if (t !== ft) return false; }
      if (fp && projectOf(it) !== fp) return false;
      if (q) {
        var hay = [nameOf(it), projectOf(it), it.id, it.path, it.branch].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    rows.sort(function (a, b) {
      if (sort === "name") return nameOf(a).localeCompare(nameOf(b));
      if (sort === "project") return projectOf(a).localeCompare(projectOf(b)) || nameOf(a).localeCompare(nameOf(b));
      return String(tsOf(b)).localeCompare(String(tsOf(a)));
    });

    elCount.textContent = rows.length + " shown";
    elList.innerHTML = "";
    if (!rows.length) { elList.innerHTML = '<div class="empty">No matching sessions.</div>'; return; }

    if (layout === "none") {
      var grid = document.createElement("div"); grid.className = "grid";
      rows.forEach(function (it) { grid.appendChild(card(it)); });
      elList.appendChild(grid);
    } else {
      var groups = {};
      rows.forEach(function (it) { var p = projectOf(it); (groups[p] = groups[p] || []).push(it); });
      Object.keys(groups).sort().forEach(function (p) {
        var title = document.createElement("div"); title.className = "group-title";
        title.innerHTML = esc(p) + '<span class="n">' + groups[p].length + "</span>";
        elList.appendChild(title);
        var grid = document.createElement("div"); grid.className = "grid";
        groups[p].forEach(function (it) { grid.appendChild(card(it)); });
        elList.appendChild(grid);
      });
    }
  }

  elList.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("button.copy");
    if (!btn) return;
    var val = btn.getAttribute("data-copy");
    navigator.clipboard && navigator.clipboard.writeText(val).then(function () {
      var old = btn.textContent; btn.textContent = "copied"; btn.classList.add("ok");
      setTimeout(function () { btn.textContent = old; btn.classList.remove("ok"); }, 1200);
    });
  });

  [elQ, elType, elProject, elSort, elLayout].forEach(function (el) {
    el.addEventListener("input", render); el.addEventListener("change", render);
  });
  render();
})();
</script>
</body>
</html>`;
}

function startServer(instanceId) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const data = datasets.get(instanceId) ?? {};
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(renderHtml(instanceId, data));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

const session = await joinSession({
  canvases: [
    createCanvas({
      id: "session-manager",
      displayName: "Session Manager",
      description: "Dashboard of all Copilot sessions and chats, seeded by the agent.",
      inputSchema: {
        type: "object",
        properties: {
          items: {
            type: "array",
            description: "Sessions and chats to display.",
            items: { type: "object" },
          },
          projects: { type: "array", items: { type: "object" } },
          currentSessionId: { type: "string" },
          generatedAt: { type: "string" },
        },
      },
      actions: [
        {
          name: "session-manager-set-data",
          description: "Replace the dashboard dataset and refresh the view.",
          inputSchema: {
            type: "object",
            properties: {
              items: { type: "array", items: { type: "object" } },
              projects: { type: "array", items: { type: "object" } },
              currentSessionId: { type: "string" },
              generatedAt: { type: "string" },
            },
          },
          async handler(ctx) {
            datasets.set(ctx.instanceId, ctx.input ?? {});
            session.log?.(`session-manager: dataset updated for ${ctx.instanceId}`);
            return { status: "ok" };
          },
        },
      ],
      async open(ctx) {
        datasets.set(ctx.instanceId, ctx.input ?? {});
        let entry = servers.get(ctx.instanceId);
        if (!entry) {
          entry = await startServer(ctx.instanceId);
          servers.set(ctx.instanceId, entry);
          session.log?.(`session-manager: server for ${ctx.instanceId} at ${entry.url}`);
        }
        return { url: entry.url, title: "Session Manager" };
      },
      async onClose(ctx) {
        const entry = servers.get(ctx.instanceId);
        if (entry) {
          entry.server.close();
          servers.delete(ctx.instanceId);
        }
        datasets.delete(ctx.instanceId);
        session.log?.(`session-manager: closed ${ctx.instanceId}`);
      },
    }),
  ],
});
