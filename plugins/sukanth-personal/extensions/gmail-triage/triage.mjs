import { brief, eligible, header, labelsOf, newestFirst } from "./google.mjs";

const addressPattern = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
export const addresses = value => (value.match(addressPattern) ?? []).map(item => item.toLowerCase());
export const senderOf = message => addresses(header(message, "from"))[0] ?? "";
export const validSender = value => typeof value === "string" && value.length <= 254 && addresses(value)[0] === value.toLowerCase() && value === value.trim();

export function vipValues(list) {
    if (!Array.isArray(list) || list.length > 200) throw new TypeError("Save up to 200 VIP entries.");
    return [...new Set(list.map(item => {
        const value = typeof item === "string" ? item.trim().toLowerCase() : "";
        if (!(validSender(value) || /^@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(value))) throw new TypeError("Use an email address or @domain for each VIP.");
        return value;
    }))];
}

export const isVip = (sender, vips) => Boolean(sender) && vips.some(entry => entry.startsWith("@") ? sender.endsWith(entry) : sender === entry);

export function contactsFrom(sentMetas) {
    const known = new Set();
    for (const message of sentMetas)
        for (const name of ["to", "cc"]) for (const address of addresses(header(message, name))) known.add(address);
    return known;
}

const bulkHeaders = message => Boolean(header(message, "list-unsubscribe") || header(message, "list-id"));

export function attentionItem(thread, { me, known, vips }) {
    const messages = eligible(thread.messages ?? []).sort(newestFirst);
    const latest = messages[0];
    if (!latest) return null;
    const labels = new Set(messages.flatMap(labelsOf));
    if (labels.has("TRASH") || labels.has("SPAM")) return null;
    const mine = message => labelsOf(message).includes("SENT") || senderOf(message) === me;
    const sender = senderOf(latest);
    const vip = isVip(sender, vips);
    const bulk = bulkHeaders(latest) || labelsOf(latest).some(label => label === "CATEGORY_PROMOTIONS" || label === "CATEGORY_SOCIAL");
    if (bulk && !vip) return null;
    const starred = labels.has("STARRED");
    if (mine(latest) && !starred) return null;
    const awaiting = !mine(latest) && messages.some(mine);
    const unread = messages.some(message => labelsOf(message).includes("UNREAD"));
    const important = labels.has("IMPORTANT");
    const primary = labelsOf(latest).includes("CATEGORY_PERSONAL");
    const direct = addresses(header(latest, "to")).includes(me);
    const isKnown = known.has(sender);
    const reasons = [];
    let score = 0;
    for (const [present, reason, weight] of [
        [vip, "VIP", 5], [awaiting, "Awaiting your reply", 4], [starred, "Starred", 3], [important, "Important", 3],
        [isKnown, "Known contact", 3], [direct, "Sent to you", 2], [unread, "Unread", 2], [primary, "Primary", 1],
    ]) if (present) { reasons.push(reason); score += weight; }
    const include = vip || awaiting || starred || (important && (unread || direct || isKnown)) ||
        (isKnown && (unread || direct)) || (direct && primary && unread);
    return include ? { ...brief(thread), sender, reasons, score, vip, awaiting, important } : null;
}

export function rankAttention(threads, context) {
    const items = [...new Map(threads.map(thread => [thread.id, thread])).values()]
        .map(thread => attentionItem(thread, context)).filter(Boolean)
        .sort((a, b) => b.score - a.score || (b.date ?? 0) - (a.date ?? 0));
    return {
        items,
        counts: {
            total: items.length, awaiting: items.filter(item => item.awaiting).length, vip: items.filter(item => item.vip).length,
            unread: items.filter(item => item.unread).length, important: items.filter(item => item.important).length,
        },
    };
}

export function unsubscribeTargets(value) {
    const targets = {};
    for (const [, raw] of value.matchAll(/<([^<>\s]+)>/g)) {
        let url;
        try { url = new URL(raw); } catch { continue; }
        if (url.protocol === "https:" && !targets.web && !url.username && !url.password) targets.web = url.href;
        if (url.protocol === "mailto:" && !targets.mail && validSender(decodeURIComponent(url.pathname))) targets.mail = url.href;
    }
    return targets;
}

const displayName = message => header(message, "from").replace(/<[^<>]*>\s*$/, "").replace(/^"|"$/g, "").trim();

export function groupSenders(metas, { me, known, vips }) {
    const groups = new Map();
    for (const message of [...metas].sort(newestFirst)) {
        const sender = senderOf(message);
        if (!sender || sender === me) continue;
        let group = groups.get(sender);
        if (!group) {
            const vip = isVip(sender, vips);
            group = { sender, name: displayName(message) || sender, count: 0, lastDate: Number(message.internalDate) || null,
                subjects: [], newsletter: false, unsubscribe: {}, protected: vip || known.has(sender), vip, unread: 0, read: 0 };
            groups.set(sender, group);
        }
        group.count++;
        if ((message.labelIds ?? []).includes("UNREAD")) group.unread++; else group.read++;
        const subject = header(message, "subject").trim();
        if (subject && group.subjects.length < 3 && !group.subjects.includes(subject)) group.subjects.push(subject);
        if (bulkHeaders(message)) group.newsletter = true;
        if (!group.unsubscribe.web && !group.unsubscribe.mail) group.unsubscribe = unsubscribeTargets(header(message, "list-unsubscribe"));
    }
    return [...groups.values()].sort((a, b) => b.count - a.count || (b.lastDate ?? 0) - (a.lastDate ?? 0));
}
