import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };

const home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
const dataDirectory = join(home, "extensions", "personal-todo", "artifacts");
const dataFile = join(dataDirectory, "tasks.json");
const listsDirectory = join(dataDirectory, "lists");
const servers = new Map();
let storeQueue = Promise.resolve();

function localDateString(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function readTasks() {
    try {
        const content = await readFile(dataFile, "utf8");
        const tasks = JSON.parse(content);
        if (!Array.isArray(tasks)) {
            throw new Error("The to-do data file must contain a JSON array.");
        }
        return tasks;
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
}

async function writeDataFile(file, content) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporaryFile = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporaryFile, content, { mode: 0o600 });
    await rename(temporaryFile, file);
}

async function readListNames() {
    let files;
    try {
        files = await readdir(listsDirectory);
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
    return Promise.all(files.filter((file) => file.endsWith(".txt")).map((file) =>
        readFile(join(listsDirectory, file), "utf8")));
}

function inStore(operation, save = false) {
    const result = storeQueue.then(async () => {
        const tasks = await readTasks();
        const value = await operation(tasks);
        if (save) await writeDataFile(dataFile, `${JSON.stringify(tasks, null, 2)}\n`);
        return value;
    });
    storeQueue = result.catch(() => {});
    return result;
}

function normalizeTaskFields(input, existing = {}) {
    const fields = { ...existing };
    if (Object.hasOwn(input, "title")) {
        if (typeof input.title !== "string" || !input.title.trim()) {
            throw new Error("Task title cannot be empty.");
        }
        fields.title = input.title.trim();
    }
    if (Object.hasOwn(input, "list")) {
        fields.list = typeof input.list === "string" && input.list.trim() ? input.list.trim() : "Inbox";
    }
    if (Object.hasOwn(input, "priority")) {
        if (!["low", "medium", "high"].includes(input.priority)) {
            throw new Error("Priority must be low, medium, or high.");
        }
        fields.priority = input.priority;
    }
    if (Object.hasOwn(input, "dueDate")) {
        const dueDate = input.dueDate;
        const parsedDate = typeof dueDate === "string" ? new Date(`${dueDate}T00:00:00.000Z`) : null;
        if (dueDate !== null && dueDate !== "" &&
            (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
                !parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== dueDate)) {
            throw new Error("Due date must use YYYY-MM-DD.");
        }
        fields.dueDate = input.dueDate || null;
    }
    if (Object.hasOwn(input, "notes")) {
        if (typeof input.notes !== "string") throw new Error("Notes must be text.");
        fields.notes = input.notes.trim();
    }
    if (Object.hasOwn(input, "important")) {
        if (typeof input.important !== "boolean") throw new Error("Important must be true or false.");
        fields.important = input.important;
    }
    if (Object.hasOwn(input, "myDay")) {
        if (typeof input.myDay !== "boolean") throw new Error("My Day must be true or false.");
        fields.myDayDate = input.myDay ? localDateString() : null;
    }
    return fields;
}

async function createTask(input) {
    const fields = normalizeTaskFields(input);
    if (!fields.title) throw new Error("Task title is required.");
    return inStore((tasks) => {
        const task = {
            id: randomUUID(),
            title: fields.title,
            list: fields.list || "Inbox",
            priority: fields.priority || "medium",
            dueDate: fields.dueDate || null,
            notes: fields.notes || "",
            important: fields.important || false,
            myDayDate: fields.myDayDate || null,
            completed: false,
            createdAt: new Date().toISOString(),
            completedAt: null,
        };
        tasks.unshift(task);
        return task;
    }, true);
}

async function listTasks(filters = {}) {
    return inStore((tasks) => {
        const query = typeof filters.query === "string" ? filters.query.trim().toLowerCase() : "";
        const list = typeof filters.list === "string" ? filters.list : "";
        const status = filters.status || "all";
        const view = filters.view || "all";
        const today = localDateString();
        return tasks.filter((task) =>
            (!query || `${task.title} ${task.notes} ${task.list}`.toLowerCase().includes(query)) &&
            (!list || task.list === list) &&
            (view === "all" || view === "tasks" ||
                (view === "myDay" && task.myDayDate === today) ||
                (view === "important" && task.important) ||
                (view === "planned" && task.dueDate)) &&
            (status === "all" || (status === "completed" ? task.completed : !task.completed))
        );
    });
}

async function updateTask(input) {
    return inStore((tasks) => {
        const task = tasks.find((item) => item.id === input.id);
        if (!task) throw new Error(`No task found with id ${input.id}.`);
        Object.assign(task, normalizeTaskFields(input, task));
        if (Object.hasOwn(input, "completed")) {
            if (typeof input.completed !== "boolean") throw new Error("Completed must be true or false.");
            task.completed = input.completed;
            task.completedAt = input.completed ? new Date().toISOString() : null;
        }
        return task;
    }, true);
}

async function deleteTask(input) {
    return inStore((tasks) => {
        const index = tasks.findIndex((task) => task.id === input.id);
        if (index < 0) throw new Error(`No task found with id ${input.id}.`);
        return tasks.splice(index, 1)[0];
    }, true);
}

function jsonResponse(response, status, data) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(data));
}

async function readRequestBody(request) {
    let body = "";
    for await (const chunk of request) {
        body += chunk;
        if (body.length > 64 * 1024) throw new Error("Request body is too large.");
    }
    return body ? JSON.parse(body) : {};
}

async function handleRequest(request, response) {
    const url = new URL(request.url, "http://127.0.0.1");
    try {
        if (request.method === "GET" && url.pathname === "/") {
            response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            response.end(renderHtml());
            return;
        }
        if (url.pathname === "/api/lists" && request.method === "GET") {
            jsonResponse(response, 200, await readListNames());
            return;
        }
        if (url.pathname === "/api/lists" && request.method === "POST") {
            if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
                jsonResponse(response, 415, { error: "List creation requires JSON." });
                return;
            }
            const input = await readRequestBody(request);
            const name = typeof input?.name === "string" ? input.name.trim() : "";
            if (!name || name.length > 60) {
                jsonResponse(response, 400, { error: "Enter a list name between 1 and 60 characters." });
                return;
            }
            // Separate records keep concurrent creations in different sessions from overwriting one another.
            const key = createHash("sha256").update(name).digest("hex");
            await writeDataFile(join(listsDirectory, `${key}.txt`), name);
            jsonResponse(response, 200, { name });
            return;
        }
        if (request.method === "GET" && url.pathname === "/api/tasks") {
            jsonResponse(response, 200, await listTasks({
                query: url.searchParams.get("q") || "",
                list: url.searchParams.get("list") || "",
                status: url.searchParams.get("status") || "all",
                view: url.searchParams.get("view") || "all",
            }));
            return;
        }
        if (request.method === "POST" && url.pathname === "/api/tasks") {
            jsonResponse(response, 201, await createTask(await readRequestBody(request)));
            return;
        }
        const match = url.pathname.match(/^\/api\/tasks\/([0-9a-f-]+)$/i);
        if (match && request.method === "PATCH") {
            jsonResponse(response, 200, await updateTask({ ...await readRequestBody(request), id: match[1] }));
            return;
        }
        if (match && request.method === "DELETE") {
            jsonResponse(response, 200, await deleteTask({ id: match[1] }));
            return;
        }
        jsonResponse(response, 404, { error: "Not found." });
    } catch (error) {
        const status = error instanceof SyntaxError || /required|cannot|must|too large/i.test(error.message) ? 400 : 500;
        jsonResponse(response, status, { error: error.message });
    }
}

function renderHtml() {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My to-dos</title>
  <style>
    :root {
      --status-bar-color: var(--background-color-default, #ffffff);
      --todo-surface: var(--background-color-default, #ffffff);
      --todo-subtle: color-mix(in srgb, var(--background-color-default, #ffffff), var(--text-color-default, #1f2328) 5%);
      --todo-accent: var(--true-color-blue, #0969da);
      --todo-accent-muted: var(--true-color-blue-muted, #ddf4ff);
      --todo-danger: var(--true-color-red, #d1242f);
      --todo-danger-muted: var(--true-color-red-muted, #ffebe9);
    }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: var(--todo-surface); color: var(--text-color-default, #1f2328); font: var(--text-body-medium, 14px)/1.5 var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); }
    button, input, select, textarea { font: inherit; }
    .app { max-width: 1160px; margin: 0 auto; padding: 30px 28px 56px; }
    header { display: flex; justify-content: space-between; align-items: center; gap: 20px; margin-bottom: 24px; }
    .eyebrow { color: var(--todo-accent); font-size: 11px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
    h1 { margin: 4px 0 0; font: var(--text-title-large, 26px)/1.25 var(--font-sans-display, var(--font-sans, sans-serif)); font-weight: 650; letter-spacing: -.035em; }
    .subtitle { margin: 6px 0 0; color: var(--text-color-muted, #9da2ae); }
    .summary { min-width: 112px; padding: 11px 15px; border: 1px solid var(--border-color-default, #d1d9e0); border-radius: 12px; background: var(--todo-subtle); text-align: right; }
    .summary strong { display: block; font-size: 22px; line-height: 1.15; } .summary span { color: var(--text-color-muted, #656d76); font-size: 11px; }
    .layout { display: grid; grid-template-columns: 238px minmax(0, 1fr); gap: 20px; align-items: start; }
    .sidebar, .panel { border: 1px solid var(--border-color-default, #d1d9e0); border-radius: 16px; background: var(--todo-surface); }
    .sidebar { padding: 10px; }
    .side-label { margin: 10px 10px 7px; color: var(--text-color-muted, #656d76); font-size: 10px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
    .nav { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 9px 10px; color: var(--text-color-muted, #656d76); background: transparent; border: 0; border-radius: 9px; text-align: left; cursor: pointer; }
    .nav:hover, .nav.active { background: var(--todo-subtle); color: var(--text-color-default, #1f2328); } .count { color: var(--text-color-muted, #656d76); font-size: 12px; }
    .nav-label { display: flex; align-items: center; gap: 11px; min-width: 0; }
    .nav-icon { display: inline-flex; width: 19px; justify-content: center; color: var(--todo-accent); font-size: 15px; }
    .list-heading { display: flex; justify-content: space-between; align-items: center; }
    .add-list { margin: 3px 8px; padding: 4px 7px; border: 0; border-radius: 6px; color: var(--text-color-muted, #656d76); background: transparent; cursor: pointer; }
    .add-list:hover { background: var(--todo-subtle); color: var(--text-color-default, #1f2328); }
    #list-editor { padding: 4px 8px 10px; }
    #list-editor input { margin-bottom: 6px; }
    .panel { padding: 20px; }
    .toolbar { display: flex; justify-content: space-between; gap: 12px; align-items: flex-end; margin-bottom: 18px; }
    .toolbar h2 { margin: 0; font: var(--text-title-large, 24px)/1.25 var(--font-sans-display, var(--font-sans, sans-serif)); font-weight: 650; letter-spacing: -.025em; }
    .view-date { margin: 2px 0 0; color: var(--text-color-muted, #656d76); font-size: 12px; }
    .filters { display: flex; gap: 8px; }
    input, select, textarea { width: 100%; border: 1px solid var(--border-color-default, #d1d9e0); border-radius: 9px; padding: 9px 11px; background: var(--todo-surface); color: var(--text-color-default, #1f2328); outline: none; }
    input:focus, select:focus, textarea:focus { border-color: var(--todo-accent); box-shadow: 0 0 0 2px var(--todo-accent-muted); }
    .search { max-width: 210px; padding: 8px 11px; } .status-filter { width: 128px; padding: 8px 10px; }
    .add-form { display: grid; grid-template-columns: minmax(140px, 1fr) 145px 120px 145px auto; gap: 8px; padding: 10px; margin-bottom: 16px; border-radius: 12px; background: var(--todo-subtle); border: 1px solid var(--border-color-default, #d1d9e0); }
    .primary { border: 0; border-radius: 9px; padding: 9px 14px; background: var(--todo-accent); color: var(--color-white, #ffffff); font-weight: 650; cursor: pointer; white-space: nowrap; }
    .primary:hover { filter: brightness(1.08); } .primary:disabled { opacity: .6; cursor: wait; }
    .tasks { display: grid; gap: 8px; }
    .task { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: start; gap: 11px; padding: 12px 11px; border: 1px solid var(--border-color-default, #d1d9e0); border-radius: 11px; background: var(--todo-surface); }
    .check { appearance: none; margin: 2px 0 0; width: 18px; height: 18px; border: 1px solid var(--border-color-default, #d1d9e0); border-radius: 6px; cursor: pointer; background: var(--todo-surface); }
    .check:checked { border-color: var(--todo-accent); background: var(--todo-accent); }
    .check:checked::after { content: "✓"; display: block; color: var(--color-white, #ffffff); font-size: 13px; text-align: center; line-height: 16px; }
    .task-title { font-weight: 600; overflow-wrap: anywhere; } .task.completed .task-title { color: var(--text-color-muted, #656d76); text-decoration: line-through; }
    .notes { margin-top: 3px; color: var(--text-color-muted, #656d76); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
    .meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
    .badge { padding: 2px 7px; border-radius: 999px; background: var(--todo-subtle); color: var(--text-color-muted, #656d76); font-size: 10px; }
    .badge.high, .badge.overdue { background: var(--todo-danger-muted); color: var(--todo-danger); }
    .badge.medium { background: var(--todo-subtle); color: var(--text-color-default, #1f2328); }
    .badge.low { background: var(--todo-accent-muted); color: var(--todo-accent); }
    .task-actions { display: flex; gap: 4px; }
    .icon-button { padding: 5px 7px; border: 0; border-radius: 7px; background: transparent; color: var(--text-color-muted, #656d76); cursor: pointer; }
    .icon-button:hover { background: var(--todo-subtle); color: var(--text-color-default, #1f2328); }
    .icon-button.important { color: var(--todo-accent); }
    .task { border-radius: 7px; }
    .empty { padding: 40px 18px; border: 1px dashed var(--border-color-default, #d1d9e0); border-radius: 12px; color: var(--text-color-muted, #656d76); text-align: center; }
    .empty strong { display: block; margin-bottom: 3px; color: var(--text-color-default, #1f2328); font-size: 14px; }
    .error { margin: 0 0 12px; color: var(--todo-danger); font-size: 12px; } .hidden { display: none; }
    @media (max-width: 760px) { .app { padding: 22px 14px; } .layout { grid-template-columns: 1fr; } .sidebar { display: flex; flex-direction: column; } .smart-nav { display: flex; gap: 4px; overflow-x: auto; } .smart-nav .nav { width: auto; min-width: max-content; } .sidebar > .side-label { display: none; } .add-form { grid-template-columns: 1fr 1fr; } .add-form input:first-child { grid-column: 1 / -1; } .add-form .primary { grid-column: 1 / -1; } }
    @media (max-width: 480px) { header { align-items: center; } .toolbar { align-items: flex-start; flex-direction: column; } .filters { width: 100%; } .search { max-width: none; flex: 1; } .task { grid-template-columns: 22px minmax(0, 1fr); } .task-actions { grid-column: 2; justify-content: flex-end; } }
  </style>
</head>
<body>
  <main class="app">
    <header>
      <div><div class="eyebrow">PERSONAL TASK DESK</div><h1>Make room for what matters</h1><p class="subtitle">Your day, your priorities, all in one place.</p></div>
      <div class="summary"><strong id="remaining">0</strong><span>left to do</span></div>
    </header>
    <div class="layout">
      <aside class="sidebar">
        <div class="side-label">Smart views</div>
        <nav class="smart-nav">
          <button class="nav" data-view="myDay"><span class="nav-label"><span class="nav-icon">☀</span>My Day</span><span class="count" id="my-day-count">0</span></button>
          <button class="nav" data-view="important"><span class="nav-label"><span class="nav-icon">★</span>Important</span><span class="count" id="important-count">0</span></button>
          <button class="nav" data-view="planned"><span class="nav-label"><span class="nav-icon">▦</span>Planned</span><span class="count" id="planned-count">0</span></button>
          <button class="nav active" data-view="tasks"><span class="nav-label"><span class="nav-icon">☷</span>Tasks</span><span class="count" id="all-count">0</span></button>
        </nav>
        <div class="list-heading"><div class="side-label">My lists</div><button class="add-list" id="add-list" type="button" aria-label="Add list" title="Add list" aria-controls="list-editor" aria-expanded="false">＋</button></div>
        <div id="list-editor" role="group" aria-label="New list" hidden>
          <label for="list-name">List name</label>
          <input id="list-name" maxlength="60" autocomplete="off" aria-describedby="list-error">
          <p class="error" id="list-error" role="alert" hidden></p>
          <button type="button" class="primary" id="create-list">Create list</button>
          <button type="button" class="icon-button" id="cancel-list">Cancel</button>
        </div>
        <div id="list-nav"></div>
      </aside>
      <section class="panel">
        <div class="toolbar"><div><h2 id="view-title">Tasks</h2><p class="view-date" id="view-date"></p></div><div class="filters"><input class="search" id="search" type="search" placeholder="Search tasks"><select class="status-filter" id="status"><option value="open">To do</option><option value="all">Everything</option><option value="completed">Completed</option></select></div></div>
        <p class="error hidden" id="error" role="alert"></p>
        <form class="add-form" id="add-form">
          <input name="title" placeholder="What needs doing?" maxlength="240" required aria-label="Task title">
          <input name="list" placeholder="Add to list" value="Inbox" maxlength="60" aria-label="List">
          <select name="priority" aria-label="Priority"><option value="medium">Medium</option><option value="high">High</option><option value="low">Low</option></select>
          <input name="dueDate" type="date" aria-label="Due date">
          <button class="primary" type="submit">Add task</button>
        </form>
        <div class="tasks" id="tasks"></div>
      </section>
    </div>
  </main>
  <script>
    const tasksElement = document.getElementById("tasks");
    const listNav = document.getElementById("list-nav");
    const errorElement = document.getElementById("error");
    const addList = document.getElementById("add-list");
    const listEditor = document.getElementById("list-editor");
    const listName = document.getElementById("list-name");
    const listError = document.getElementById("list-error");
    const createList = document.getElementById("create-list");
    const cancelList = document.getElementById("cancel-list");
    const savedLists = new Set();
    let activeView = "tasks";
    let activeList = "";
    let allTasks = [];
    let refreshTimer;
    const escapeText = (value) => String(value == null ? "" : value);
    async function request(url, options) {
      const response = await fetch(url, options);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Something went wrong.");
      return result;
    }
    function showError(error) {
      errorElement.textContent = error.message;
      errorElement.classList.remove("hidden");
    }
    function clearError() { errorElement.textContent = ""; errorElement.classList.add("hidden"); }
    function formatDate(value) {
      return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value + "T00:00:00"));
    }
    function localDateString(date) {
      const current = date || new Date();
      return current.getFullYear() + "-" + String(current.getMonth() + 1).padStart(2, "0") + "-" + String(current.getDate()).padStart(2, "0");
    }
    function isOverdue(task) {
      const today = new Date();
      const localToday = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
      return !task.completed && task.dueDate && task.dueDate < localToday;
    }
    function button(label, className, title) {
      const element = document.createElement("button");
      element.type = "button";
      element.className = className;
      element.textContent = label;
      element.title = title;
      element.setAttribute("aria-label", title);
      return element;
    }
    function selectList(name) {
      activeView = "list";
      activeList = name;
      document.querySelector('#add-form [name="list"]').value = name;
      render();
    }
    function render() {
      const counts = new Map(Array.from(savedLists, name => [name, 0]));
      allTasks.forEach((task) => counts.set(task.list || "Inbox", (counts.get(task.list || "Inbox") || 0) + (task.completed ? 0 : 1)));
      const openTasks = allTasks.filter((task) => !task.completed);
      const today = localDateString();
      document.getElementById("remaining").textContent = String(openTasks.length);
      document.getElementById("all-count").textContent = String(openTasks.length);
      document.getElementById("my-day-count").textContent = String(openTasks.filter((task) => task.myDayDate === today).length);
      document.getElementById("important-count").textContent = String(openTasks.filter((task) => task.important).length);
      document.getElementById("planned-count").textContent = String(openTasks.filter((task) => task.dueDate).length);
      listNav.replaceChildren();
      Array.from(counts.keys()).sort((a, b) => a.localeCompare(b)).forEach((list) => {
        const nav = document.createElement("button");
        nav.type = "button";
        nav.className = "nav" + (activeView === "list" && activeList === list ? " active" : "");
        const name = document.createElement("span");
        name.className = "nav-label";
        const icon = document.createElement("span");
        icon.className = "nav-icon";
        icon.textContent = "☷";
        name.textContent = list;
        const count = document.createElement("span");
        count.className = "count";
        count.textContent = String(counts.get(list));
        name.prepend(icon);
        nav.append(name, count);
        nav.addEventListener("click", () => selectList(list));
        listNav.append(nav);
      });
      document.querySelectorAll("[data-view]").forEach((nav) => nav.classList.toggle("active", nav.dataset.view === activeView));
      const viewTitles = { myDay: "My Day", important: "Important", planned: "Planned", tasks: "Tasks", list: activeList };
      document.getElementById("view-title").textContent = viewTitles[activeView] || "Tasks";
      document.getElementById("view-date").textContent = activeView === "myDay"
        ? new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(new Date())
        : "";
      const query = document.getElementById("search").value.trim().toLowerCase();
      const status = document.getElementById("status").value;
      const visible = allTasks.filter((task) =>
        (activeView !== "list" || (task.list || "Inbox") === activeList) &&
        (activeView !== "myDay" || task.myDayDate === today) &&
        (activeView !== "important" || task.important) &&
        (activeView !== "planned" || task.dueDate) &&
        (!query || (task.title + " " + task.notes + " " + task.list).toLowerCase().includes(query)) &&
        (status === "all" || (status === "completed" ? task.completed : !task.completed))
      );
      tasksElement.replaceChildren();
      if (!visible.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        const title = document.createElement("strong");
        const emptyList = activeView === "list" && !allTasks.some(task => (task.list || "Inbox") === activeList);
        title.textContent = emptyList ? "This list is empty" : allTasks.length ? "Nothing matches this view" : "A clear head starts here";
        const copy = document.createElement("span");
        copy.textContent = emptyList ? "Add your first task above." : allTasks.length ? "Try another search or filter." : "Add a task above whenever you’re ready.";
        empty.append(title, copy);
        tasksElement.append(empty);
        return;
      }
      visible.forEach((task) => {
        const row = document.createElement("article");
        row.className = "task" + (task.completed ? " completed" : "");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "check";
        checkbox.checked = Boolean(task.completed);
        checkbox.setAttribute("aria-label", task.completed ? "Mark task incomplete" : "Complete task");
        checkbox.addEventListener("change", async () => {
          try { await request("/api/tasks/" + encodeURIComponent(task.id), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ completed: checkbox.checked }) }); await refresh(); }
          catch (error) { showError(error); }
        });
        const content = document.createElement("div");
        const title = document.createElement("div");
        title.className = "task-title";
        title.textContent = escapeText(task.title);
        content.append(title);
        if (task.notes) {
          const notes = document.createElement("div");
          notes.className = "notes";
          notes.textContent = escapeText(task.notes);
          content.append(notes);
        }
        const meta = document.createElement("div");
        meta.className = "meta";
        const priority = document.createElement("span");
        priority.className = "badge " + task.priority;
        priority.textContent = (task.priority || "medium") + " priority";
        meta.append(priority);
        if (task.important) {
          const important = document.createElement("span");
          important.className = "badge low";
          important.textContent = "Important";
          meta.append(important);
        }
        if (task.dueDate) {
          const due = document.createElement("span");
          due.className = "badge" + (isOverdue(task) ? " overdue" : "");
          due.textContent = (isOverdue(task) ? "Overdue · " : "Due · ") + formatDate(task.dueDate);
          meta.append(due);
        }
        if (activeView !== "list" || task.list !== activeList) {
          const list = document.createElement("span");
          list.className = "badge";
          list.textContent = escapeText(task.list || "Inbox");
          meta.append(list);
        }
        content.append(meta);
        const actions = document.createElement("div");
        actions.className = "task-actions";
        const important = button(task.important ? "★" : "☆", "icon-button" + (task.important ? " important" : ""), task.important ? "Remove from Important" : "Mark as Important");
        important.addEventListener("click", async () => {
          try {
            await request("/api/tasks/" + encodeURIComponent(task.id), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ important: !task.important }) });
            await refresh();
          } catch (error) { showError(error); }
        });
        const myDay = button(task.myDayDate === today ? "☀" : "＋", "icon-button", task.myDayDate === today ? "Remove from My Day" : "Add to My Day");
        myDay.addEventListener("click", async () => {
          try {
            await request("/api/tasks/" + encodeURIComponent(task.id), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ myDay: task.myDayDate !== today }) });
            await refresh();
          } catch (error) { showError(error); }
        });
        const edit = button("Edit", "icon-button", "Edit task");
        edit.addEventListener("click", async () => {
          const titleValue = window.prompt("Task title", task.title);
          if (titleValue === null) return;
          if (!titleValue.trim()) { showError(new Error("Task title cannot be empty.")); return; }
          const listValue = window.prompt("List", task.list || "Inbox");
          if (listValue === null) return;
          const notesValue = window.prompt("Notes", task.notes || "");
          if (notesValue === null) return;
          try {
            await request("/api/tasks/" + encodeURIComponent(task.id), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: titleValue, list: listValue, notes: notesValue }) });
            await refresh();
          } catch (error) { showError(error); }
        });
        const remove = button("Delete", "icon-button", "Delete task");
        remove.addEventListener("click", async () => {
          if (!window.confirm("Delete “" + task.title + "”?")) return;
          try { await request("/api/tasks/" + encodeURIComponent(task.id), { method: "DELETE" }); await refresh(); }
          catch (error) { showError(error); }
        });
        actions.append(important, myDay, edit, remove);
        row.append(checkbox, content, actions);
        tasksElement.append(row);
      });
    }
    async function refresh() {
      clearError();
      try {
        const [tasks, names] = await Promise.all([request("/api/tasks"), request("/api/lists")]);
        allTasks = tasks;
        names.forEach(name => savedLists.add(name));
        render();
      } catch (error) { showError(error); }
    }
    document.querySelectorAll("[data-view]").forEach((nav) => nav.addEventListener("click", () => {
      activeView = nav.dataset.view;
      activeList = "";
      if (activeView !== "list") document.querySelector('#add-form [name="list"]').value = "Inbox";
      render();
    }));
    function showListEditor(open) {
      listEditor.hidden = !open;
      addList.setAttribute("aria-expanded", String(open));
      listError.hidden = true;
      listName.value = "";
      (open ? listName : addList).focus();
    }
    addList.addEventListener("click", () => showListEditor(listEditor.hidden));
    cancelList.addEventListener("click", () => showListEditor(false));
    listEditor.addEventListener("keydown", event => {
      if (event.isComposing || createList.disabled) return;
      if (event.key === "Escape") showListEditor(false);
      if (event.target === listName && event.key === "Enter") {
        event.preventDefault();
        createList.click();
      }
    });
    createList.addEventListener("click", async () => {
      const name = listName.value.trim();
      listError.hidden = true;
      if (!name) {
        listError.textContent = "Enter a list name.";
        listError.hidden = false;
        listName.focus();
        return;
      }
      createList.disabled = cancelList.disabled = addList.disabled = true;
      listName.readOnly = true;
      try {
        const result = await request("/api/lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        savedLists.add(result.name);
        showListEditor(false);
        selectList(result.name);
        document.querySelector('#add-form [name="title"]').focus();
      } catch (error) {
        listError.textContent = error.message;
        listError.hidden = false;
        listName.focus();
      } finally {
        createList.disabled = cancelList.disabled = addList.disabled = false;
        listName.readOnly = false;
      }
    });
    document.getElementById("search").addEventListener("input", () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(render, 100);
    });
    document.getElementById("status").addEventListener("change", render);
    document.getElementById("add-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = new FormData(form);
      const submit = form.querySelector("button[type=submit]");
      submit.disabled = true;
      try {
        await request("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: values.get("title"), list: values.get("list"), priority: values.get("priority"), dueDate: values.get("dueDate"), myDay: activeView === "myDay" }) });
        form.elements.title.value = "";
        form.elements.dueDate.value = "";
        await refresh();
      } catch (error) { showError(error); }
      finally { submit.disabled = false; form.elements.title.focus(); }
    });
    refresh();
  </script>
</body>
</html>`;
}

async function startServer() {
    const server = createServer((request, response) => void handleRequest(request, response));
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Could not determine the to-do canvas server address.");
    return { server, url: `http://127.0.0.1:${address.port}/` };
}

const actionHandlers = {
    create_task: async ({ input }) => createTask(input),
    list_tasks: async ({ input }) => listTasks(input),
    update_task: async ({ input }) => updateTask(input),
    delete_task: async ({ input }) => deleteTask(input),
};

const [declaration] = manifest.canvases;
await joinSession({
    canvases: {
        definitions: [
            createCanvas({
                ...declaration,
                actions: declaration.actions.map((action) => ({ ...action, handler: actionHandlers[action.name] })),
                open: async ({ instanceId }) => {
                    let entry = servers.get(instanceId);
                    if (!entry) {
                        entry = await startServer();
                        servers.set(instanceId, entry);
                    }
                    return { title: "My to-dos", url: entry.url };
                },
                onClose: async ({ instanceId }) => {
                    const entry = servers.get(instanceId);
                    if (!entry) return;
                    servers.delete(instanceId);
                    await new Promise((resolve, reject) => entry.server.close((error) => error ? reject(error) : resolve()));
                },
            }),
        ],
    },
});
