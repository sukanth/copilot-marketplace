// Synthetic Gmail API used by tests and screenshot runs. Contains no real mailbox data.
const me = "me@example.test";
const day = 86_400_000;

export function createMockGmail(now = Date.now(), { volume = false, latency = 0 } = {}) {
    const messages = new Map();
    let seq = 0;
    const add = (threadId, { from, to = me, subject, labels = [], ago = 1, headers = {}, snippet }) => {
        const id = `m${++seq}`;
        messages.set(id, { id, threadId, labelIds: labels, internalDate: String(now - ago * day - seq * 60_000), snippet: snippet ?? subject,
            headers: { From: from, To: to, Subject: subject, "Message-ID": `<${id}@example.test>`, ...headers } });
    };
    const unsubscribe = (host, mail) => ({ "List-Unsubscribe": `<https://${host}/unsubscribe?u=1>${mail ? `, <mailto:${mail}?subject=unsubscribe>` : ""}`, "List-Id": `<list.${host}>` });
    add("t-alice", { from: `You <${me}>`, to: "Alice Chen <alice@partner.test>", subject: "Contract redline", labels: ["SENT"], ago: 3 });
    add("t-alice", { from: "Alice Chen <alice@partner.test>", subject: "Re: Contract redline — need your sign-off by Friday",
        labels: ["INBOX", "UNREAD", "IMPORTANT", "CATEGORY_PERSONAL"], ago: 0.2, snippet: "Legal approved sections 2–4. Can you sign off on the indemnity change?" });
    add("t-ceo", { from: "Dana Ortiz <ceo@corp.test>", subject: "Q1 planning offsite — agenda draft", labels: ["INBOX", "UNREAD", "IMPORTANT", "CATEGORY_PERSONAL"], ago: 0.5,
        snippet: "Sharing the agenda draft. I'd like your section on reliability goals by Monday." });
    add("t-bob", { from: `You <${me}>`, to: "Bob Lee <bob@team.test>", subject: "Design review", labels: ["SENT"], ago: 20 });
    add("t-bob2", { from: "Bob Lee <bob@team.test>", subject: "Lunch Thursday?", labels: ["INBOX", "UNREAD", "CATEGORY_PERSONAL"], ago: 1, snippet: "Free for lunch Thursday at noon?" });
    add("t-star", { from: "Carol Vendor <billing@vendor.test>", subject: "Invoice #4417 due Dec 30", labels: ["INBOX", "STARRED", "CATEGORY_UPDATES"], ago: 4,
        snippet: "Invoice attached. Payment due December 30." });
    add("t-news", { from: "Tech Digest <news@techdigest.test>", subject: "This week in AI", labels: ["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"], ago: 0.3,
        headers: unsubscribe("techdigest.test", "leave@techdigest.test") });
    add("t-mine", { from: "Erin <erin@team.test>", subject: "Notes", labels: ["INBOX"], ago: 5 });
    add("t-mine", { from: `You <${me}>`, to: "erin@team.test", subject: "Re: Notes", labels: ["SENT"], ago: 4 });
    add("t-random", { from: "Someone <hello@unknown.test>", subject: "Quick hello", labels: ["INBOX", "CATEGORY_PERSONAL"], ago: 6 });
    for (let i = 0; i < 6; i++) add(`t-shop${i}`, { from: "ShopMart Deals <deals@shopmart.test>", subject: ["48-hour flash sale", "Your cart misses you", "Holiday picks under $25", "Members save 30%", "Last call: free shipping", "New arrivals"][i],
        labels: ["INBOX", "CATEGORY_PROMOTIONS", ...(i < 3 ? ["UNREAD"] : [])], ago: i * 2 + 0.1, headers: unsubscribe("shopmart.test") });
    for (let i = 0; i < 4; i++) add(`t-dig${i}`, { from: "Tech Digest <news@techdigest.test>", subject: `Issue #${212 - i}`, labels: ["CATEGORY_PROMOTIONS"], ago: 7 * (i + 1),
        headers: unsubscribe("techdigest.test", "leave@techdigest.test") });
    for (let i = 0; i < 3; i++) add(`t-soc${i}`, { from: "Social Net <notify@social.test>", subject: ["5 people viewed your profile", "You have new connections", "Trending in your network"][i],
        labels: ["INBOX", "CATEGORY_SOCIAL"], ago: i + 1 });
    add("t-bobupd", { from: "Bob Lee <bob@team.test>", subject: "Shared doc updated", labels: ["CATEGORY_UPDATES"], ago: 2 });
    add("t-bank", { from: "Bank Alerts <alerts@bank.test>", subject: "Statement ready", labels: ["CATEGORY_UPDATES"], ago: 9 });
    add("t-spam1", { from: "Prize Desk <win@lottery.test>", subject: "You won $1,000,000", labels: ["SPAM"], ago: 1 });
    add("t-spam2", { from: "Crypto Pro <x@coins.test>", subject: "Double your coins", labels: ["SPAM"], ago: 2 });
    add("t-spam3", { from: "Alice Chen <alice@partner.test>", subject: "Updated contract (spam-filtered)", labels: ["SPAM"], ago: 2 });

    if (volume) addVolume(add, unsubscribe);
    let requests = 0;

    const has = (message, label) => message.labelIds.includes(label);
    const header = (message, name) => message.headers[Object.keys(message.headers).find(key => key.toLowerCase() === name)] ?? "";
    const fromAddress = message => (header(message, "from").match(/<([^>]+)>/)?.[1] ?? header(message, "from")).toLowerCase();
    const live = message => !has(message, "TRASH") && !has(message, "SPAM");
    const categories = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];
    function term(message, token) {
        const [key, value] = token.split(":");
        if (key === "in") return { inbox: has(message, "INBOX"), spam: has(message, "SPAM"), trash: has(message, "TRASH"), sent: has(message, "SENT") }[value] ?? true;
        if (key === "is") return { unread: has(message, "UNREAD"), read: !has(message, "UNREAD"), starred: has(message, "STARRED"), important: has(message, "IMPORTANT") }[value] ?? true;
        if (key === "category") return value === "primary" ? !categories.some(label => has(message, label)) : has(message, `CATEGORY_${value.toUpperCase()}`);
        if (key === "from") return fromAddress(message) === value;
        if (key === "after") return Number(message.internalDate) > Number(value) * 1000;
        return true;
    }
    // Small subset of Gmail search: space-separated (optionally negated) terms plus the bulk OR-group used by Clean up.
    function matches(message, q) {
        let rest = q;
        if (q.startsWith("(category:promotions")) {
            if (!(["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"].some(label => has(message, label)) || header(message, "list-unsubscribe"))) return false;
            rest = q.slice(q.indexOf(")") + 1);
        }
        const any = rest.match(/\{([^}]*)\}/);
        if (any) {
            if (!any[1].split(/\s+/).filter(Boolean).some(token => term(message, token))) return false;
            rest = rest.replace(any[0], " ");
        }
        const tokens = rest.replace(/[()]/g, " ").split(/\s+/).filter(Boolean);
        if (!tokens.some(token => ["in:spam", "in:trash", "in:anywhere"].includes(token)) && !live(message)) return false;
        return tokens.every(token => token.startsWith("-") ? !term(message, token.slice(1)) : term(message, token));
    }
    function labelCount(id) {
        const list = [...messages.values()].filter(message => has(message, id) && (id === "SPAM" || id === "TRASH" || live(message)));
        const unread = list.filter(message => has(message, "UNREAD"));
        return { id, name: id, type: "system", messagesTotal: list.length, messagesUnread: unread.length,
            threadsTotal: new Set(list.map(message => message.threadId)).size, threadsUnread: new Set(unread.map(message => message.threadId)).size };
    }
    const shape = message => ({ id: message.id, threadId: message.threadId, labelIds: [...message.labelIds], internalDate: message.internalDate, snippet: message.snippet,
        payload: { mimeType: "text/plain", body: { data: Buffer.from(message.snippet).toString("base64url") },
            headers: Object.entries(message.headers).map(([name, value]) => ({ name, value })) } });
    const threadOf = id => [...messages.values()].filter(message => message.threadId === id);
    const newest = list => [...list].sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
    const json = value => Response.json(value);

    async function handle(url, options = {}) {
        requests++;
        if (latency) await new Promise(resolve => setTimeout(resolve, latency));
        return route(url, options);
    }
    function route(url, options = {}) {
        const path = url.pathname.replace("/gmail/v1/users/me/", "");
        const q = url.searchParams.get("q") ?? "";
        if (path === "profile") return json({ emailAddress: me });
        if (path === "labels") return json({ labels: [{ id: "Label_1", name: "Follow up", type: "user" }] });
        if (path === "messages") {
            const all = newest([...messages.values()].filter(message => matches(message, q))).map(({ id, threadId }) => ({ id, threadId }));
            const start = Number(url.searchParams.get("pageToken") ?? 0), size = Number(url.searchParams.get("maxResults")) || 100;
            return json({ messages: all.slice(start, start + size), ...(start + size < all.length ? { nextPageToken: String(start + size) } : {}) });
        }
        if (path === "messages/batchModify") {
            const { ids, addLabelIds = [], removeLabelIds = [] } = JSON.parse(options.body);
            for (const id of ids) {
                const message = messages.get(id);
                if (message) message.labelIds = [...new Set([...message.labelIds, ...addLabelIds])].filter(label => !removeLabelIds.includes(label));
            }
            return new Response(null, { status: 204 });
        }
        if (path === "threads") {
            const ids = [...new Set(newest([...messages.values()].filter(message => matches(message, q))).map(message => message.threadId))];
            const start = Number(url.searchParams.get("pageToken") ?? 0), size = Number(url.searchParams.get("maxResults")) || 100;
            return json({ threads: ids.slice(start, start + size).map(id => ({ id })), ...(start + size < ids.length ? { nextPageToken: String(start + size) } : {}) });
        }
        const label = path.match(/^labels\/([A-Z_]+)$/);
        if (label) return label[1] === "CATEGORY_FORUMS" || [...messages.values()].some(message => has(message, label[1])) ? json(labelCount(label[1])) : new Response("{}", { status: 404 });
        if (path === "messages/batchDelete") {
            // Like Gmail, permanent deletion requires the full https://mail.google.com/ scope.
            if (options.headers?.Authorization !== "Bearer full-token") return Response.json({ error: "insufficientPermissions" }, { status: 403 });
            for (const id of JSON.parse(options.body).ids) messages.delete(id);
            return new Response(null, { status: 204 });
        }
        let match = path.match(/^threads\/([\w-]+)$/);
        if (match) return threadOf(match[1]).length ? json({ id: match[1], messages: threadOf(match[1]).map(shape) }) : new Response("{}", { status: 404 });
        match = path.match(/^messages\/([\w-]+)(?:\/(trash|untrash|modify))?$/);
        if (match && messages.has(match[1])) {
            const message = messages.get(match[1]);
            if (match[2] === "trash") message.labelIds = [...new Set([...message.labelIds, "TRASH"])];
            if (match[2] === "untrash") message.labelIds = message.labelIds.filter(label => label !== "TRASH");
            if (match[2] === "modify") {
                const { addLabelIds = [], removeLabelIds = [] } = JSON.parse(options.body);
                message.labelIds = [...new Set([...message.labelIds, ...addLabelIds])].filter(label => !removeLabelIds.includes(label));
            }
            return json(shape(message));
        }
        match = path.match(/^threads\/([\w-]+)\/(trash|untrash)$/);
        if (match) {
            for (const message of threadOf(match[1])) message.labelIds = match[2] === "trash"
                ? [...new Set([...message.labelIds, "TRASH"])] : message.labelIds.filter(label => label !== "TRASH");
            return json({});
        }
        return new Response("{}", { status: 404 });
    }
    return { me, messages, handle, get requests() { return requests; } };
}

// ~290 additional new, unread inbox messages across every catch-up type.
function addVolume(add, unsubscribe) {
    const hour = 1 / 24;
    let n = 0;
    const fresh = () => (n++ % 20) * hour * 0.9 + 0.01;
    const inbox = (labels = []) => ["INBOX", "UNREAD", ...labels];
    for (const [name, address, subject] of [["Priya Raman", "priya@team.test", "Incident review notes"], ["Marco Silva", "marco@partner.test", "Pricing proposal v3"]]) {
        add(`t-v-${address.split("@")[0]}`, { from: `You <${me}>`, to: `${name} <${address}>`, subject, labels: ["SENT"], ago: 2 });
        add(`t-v-${address.split("@")[0]}`, { from: `${name} <${address}>`, subject: `Re: ${subject}`, labels: inbox(["CATEGORY_PERSONAL"]), ago: fresh(),
            snippet: `Following up on ${subject.toLowerCase()} — can you confirm by Wednesday?` });
    }
    add("t-v-board", { from: "Jordan Park <jordan@board.test>", subject: "Board deck — final numbers", labels: inbox(["IMPORTANT", "CATEGORY_PERSONAL"]), ago: fresh(),
        snippet: "Please review slide 7 before tomorrow's call." });
    add("t-v-sent-sam", { from: `You <${me}>`, to: "Sam Wu <sam@team.test>", subject: "Hiring loop", labels: ["SENT"], ago: 40 });
    add("t-v-sam", { from: "Sam Wu <sam@team.test>", subject: "Offsite dietary form", labels: inbox(["IMPORTANT", "CATEGORY_PERSONAL"]), ago: fresh(),
        snippet: "Fill in the dietary form for the offsite when you get a sec." });
    for (const subject of ["Security alert: new sign-in on Mac", "Your verification code", "New sign-in to your account"])
        add(`t-v-sec${n}`, { from: "Google <no-reply@accounts.google.test>", subject, labels: inbox(["CATEGORY_UPDATES"]), ago: fresh() });
    for (let i = 0; i < 6; i++) add(`t-v-cal${i}`, { from: "Google Calendar <calendar-notification@google.com>",
        subject: `${["Invitation", "Updated invitation", "Accepted", "Invitation", "Declined", "Invitation"][i]}: ${["Design sync", "1:1 with Bob", "Roadmap review", "Team lunch", "Vendor call", "Sprint planning"][i]} @ Thu`, labels: inbox(["CATEGORY_UPDATES"]), ago: fresh() });
    for (let i = 0; i < 18; i++) add(`t-v-gh${i}`, { from: "GitHub <notifications@github.com>", subject: `[acme/api] ${["PR", "Issue"][i % 2]} #${400 + i}: ${["Fix retry jitter", "Flaky login test", "Bump deps", "Add rate limits", "Docs typo", "Cache headers"][i % 6]}`,
        labels: inbox(["CATEGORY_UPDATES"]), ago: fresh(), headers: { "List-Id": "<api.acme.github.com>", "List-Unsubscribe": "<https://github.com/notifications/unsubscribe/x>" } });
    // Notifications the user already read; the FYI group's email list shows them next to the unread ones.
    for (let i = 0; i < 3; i++) add(`t-v-ghold${i}`, { from: "GitHub <notifications@github.com>", subject: `[acme/api] PR #${380 + i}: Merged`,
        labels: ["INBOX", "CATEGORY_UPDATES"], ago: 2 + i, headers: { "List-Id": "<api.acme.github.com>", "List-Unsubscribe": "<https://github.com/notifications/unsubscribe/x>" } });
    for (let i = 0; i < 6; i++) add(`t-v-slack${i}`, { from: "Slack <notification@slack.com>", subject: `New messages in #${["eng", "design", "random", "oncall", "eng", "launch"][i]}`, labels: inbox(["CATEGORY_UPDATES"]), ago: fresh() });
    for (let i = 0; i < 5; i++) add(`t-v-ship${i}`, { from: "Parcel Co <track@parcel.test>", subject: ["Your package has shipped", "Out for delivery today", "Delivered: order 8812", "Shipping update", "Your package has shipped"][i], labels: inbox(["CATEGORY_UPDATES"]), ago: fresh() });
    for (let i = 0; i < 6; i++) add(`t-v-rcpt${i}`, { from: ["Cloud Billing <billing@cloud.test>", "Rides <receipts@rides.test>", "Store <orders@store.test>"][i % 3], subject: ["Your receipt from Cloud", "Your Tuesday ride receipt", "Order confirmation #5521", "Invoice INV-2219", "Receipt for your ride", "Your order has been received"][i], labels: inbox(["CATEGORY_UPDATES"]), ago: fresh() });
    for (let i = 0; i < 4; i++) add(`t-v-forum${i}`, { from: "Rust Users <users@forum.test>", subject: `[rust-users] ${["Async traits stable?", "Borrowck puzzle", "Best HTTP client", "Weekly digest"][i]}`, labels: inbox(["CATEGORY_FORUMS"]), ago: fresh(), headers: { "List-Id": "<users.forum.test>" } });
    for (let i = 0; i < 3; i++) add(`t-v-ppl${i}`, { from: `${["Lee Recruiter", "Conference Team", "Neighbor Kim"][i]} <${["lee@talent.test", "cfp@conf.test", "kim@home.test"][i]}>`, to: `team@corp.test`, subject: ["Quick question about your background", "CFP closes Friday", "Package at my door"][i], labels: inbox(["CATEGORY_PERSONAL"]), ago: fresh() });
    const brands = ["ShopMart", "MegaDeals", "FlyCheap", "FashionHub", "GadgetZone", "FoodBox", "TravelPro", "BookWorld", "HomeGoods", "PetPal", "FitLife", "StreamPlus", "GameStop", "BeautyBar", "AutoParts", "KidsCorner", "WineClub", "OutdoorGear", "OfficeMax", "MusicNow", "Learnly", "NewsDaily", "TechWeekly", "DesignDigest", "Startup Notes", "MarketWatchers", "Cooking Today", "Photo Pros", "Garden Life", "Crypto Brief", "Social Net", "Friendsy", "PhotoShare", "VideoTube", "Jobsly", "EventsNear", "LocalDeals"];
    brands.forEach((brand, b) => {
        const host = `${brand.toLowerCase().replace(/\s+/g, "")}.test`;
        const social = b >= 30;
        for (let i = 0; i < Math.max(2, 11 - Math.floor(b / 3)); i++)
            add(`t-v-b${b}-${i}`, { from: `${brand} <${social ? "notify" : "hello"}@${host}>`, subject: `${brand}: ${["Weekend sale", "New arrivals", "This week's picks", "You're missing out", "Members-only offer", "Top stories", "Price drop alert"][i % 7]}`,
                labels: inbox([social ? "CATEGORY_SOCIAL" : "CATEGORY_PROMOTIONS"]), ago: fresh(), headers: unsubscribe(host) });
        // Older mail the user already read, so a sender's full list mixes read and unread.
        if (b < 3) for (let i = 0; i < 4; i++)
            add(`t-v-b${b}-old${i}`, { from: `${brand} <hello@${host}>`, subject: `${brand}: Archive pick #${i + 1}`,
                labels: ["INBOX", "CATEGORY_PROMOTIONS"], ago: 3 + i, headers: unsubscribe(host) });
    });
}
