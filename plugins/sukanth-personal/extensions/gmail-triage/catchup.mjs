import { header, labelsOf, replyRecipient } from "./google.mjs";
import { addresses, isVip, senderOf, unsubscribeTargets } from "./triage.mjs";

export const fyiTypes = {
    security: { title: "Security & account alerts", keep: true },
    calendar: { title: "Calendar" },
    notifications: { title: "Notifications" },
    shipping: { title: "Shipping & delivery" },
    receipts: { title: "Receipts & orders" },
    forums: { title: "Forums & mailing lists" },
    people: { title: "Other people" },
    other: { title: "Everything else" },
};

const notifierDomains = /(^|\.)(github\.com|gitlab\.com|slack\.com|linkedin\.com|atlassian\.net|atlassian\.com|figma\.com|notion\.so|dropbox\.com|zoom\.us|asana\.com|trello\.com|teams\.microsoft\.com|discord\.com|google\.com|azure\.com|vercel\.com|sentry\.io|pagerduty\.com)$/;
const robot = /(^|[._+-])(no-?reply|do-?not-?reply|notifications?|notify|alerts?|mailer-daemon|updates?|news|digest|bounce)([._+-]|@)/;
const securitySubject = /\b(security alert|sign[- ]?in|new (device|login|sign-in)|password|verification code|2-step|two-factor|2fa|suspicious|unusual activity|account (access|recovery)|login attempt|one-time (code|passcode))\b/i;
const calendarSubject = /^(invitation|updated invitation|invitation from|accepted|declined|tentatively accepted|canceled event|cancelled event|event (updated|canceled|cancelled))\b/i;
const shippingSubject = /\b(shipped|has shipped|shipping (update|confirmation)|out for delivery|delivered|delivery (update|scheduled)|tracking|shipment|your package)\b/i;
const receiptSubject = /\b(receipt|your order|order (confirmation|#|number|received)|invoice|payment (received|confirmation)|purchase|billing statement|subscription (renewal|renewed))\b/i;

const displayName = from => from.replace(/<[^<>]*>\s*$/, "").replace(/^"|"$/g, "").trim();
const reasonOrder = ["Awaiting your reply", "VIP", "Starred", "Important", "Known contact", "Sent to you"];

/** Classify one conversation from its newest new message's metadata, labels, and sender history. No body content is used. */
export function classify(meta, { me, known, vips, participated, rules }) {
    const labels = new Set(labelsOf(meta));
    const sender = senderOf(meta);
    const subject = header(meta, "subject").trim();
    const from = header(meta, "from");
    const domain = sender.split("@")[1] ?? "";
    const mine = labels.has("SENT") || sender === me;
    const vip = isVip(sender, vips);
    const isKnown = known.has(sender);
    const starred = labels.has("STARRED");
    const important = labels.has("IMPORTANT");
    const direct = addresses(header(meta, "to")).includes(me);
    const listMail = Boolean(header(meta, "list-unsubscribe") || header(meta, "list-id"));
    const category = ["PROMOTIONS", "SOCIAL", "UPDATES", "FORUMS"].find(name => labels.has(`CATEGORY_${name}`));
    const awaiting = !mine && participated.has(meta.threadId);
    const person = !listMail && !category && !robot.test(sender);
    const base = { sender, name: displayName(from) || sender, subject, snippet: meta.snippet ?? "", date: Number(meta.internalDate) || null,
        ruled: rules.has(sender), unread: labels.has("UNREAD"), messageId: meta.id, replyTo: mine ? null : replyRecipient(meta), summary: null };
    if (!mine && (vip || awaiting || starred || (person && direct && (isKnown || important)))) {
        const reasons = [];
        for (const [present, reason] of [[awaiting, "Awaiting your reply"], [vip, "VIP"], [starred, "Starred"], [important, "Important"],
            [isKnown, "Known contact"], [direct, "Sent to you"]]) if (present) reasons.push(reason);
        reasons.sort((a, b) => reasonOrder.indexOf(a) - reasonOrder.indexOf(b));
        const score = (awaiting ? 8 : 0) + (vip ? 6 : 0) + (starred ? 4 : 0) + (important ? 3 : 0) + (isKnown ? 2 : 0) + (direct ? 1 : 0);
        return { ...base, step: "needs", reasons, score, vip, awaiting };
    }
    const fyi = type => ({ ...base, step: "fyi", type });
    if (securitySubject.test(subject) && category !== "PROMOTIONS" && category !== "SOCIAL") return fyi("security");
    if (sender === "calendar-notification@google.com" || calendarSubject.test(subject) || header(meta, "content-type").includes("text/calendar")) return fyi("calendar");
    if (notifierDomains.test(domain)) return fyi("notifications");
    if (category === "PROMOTIONS" || category === "SOCIAL") return { ...base, step: "bulk", unsubscribe: unsubscribeTargets(header(meta, "list-unsubscribe")) };
    if (shippingSubject.test(subject)) return fyi("shipping");
    if (receiptSubject.test(subject)) return fyi("receipts");
    if (category === "UPDATES" || (robot.test(sender) && !header(meta, "list-unsubscribe"))) return fyi("notifications");
    if (category === "FORUMS" || (header(meta, "list-id") && !header(meta, "list-unsubscribe"))) return fyi("forums");
    if (header(meta, "list-unsubscribe")) return { ...base, step: "bulk", unsubscribe: unsubscribeTargets(header(meta, "list-unsubscribe")) };
    return fyi(person ? "people" : "other");
}

/** Build the catch-up plan: one ordered Needs-you list, FYI groups by type, and bulk mail grouped by sender. */
export function buildPlan(entries, context) {
    const needs = [], groups = new Map(), bulk = new Map();
    let messages = 0;
    for (const { meta, ids } of entries) {
        messages += ids.length;
        const item = { id: meta.threadId, count: ids.length, ...classify(meta, context) };
        if (item.step === "needs") needs.push(item);
        else if (item.step === "fyi") {
            if (!groups.has(item.type)) groups.set(item.type, { type: item.type, ...fyiTypes[item.type], items: [] });
            groups.get(item.type).items.push(item);
        } else {
            let group = bulk.get(item.sender);
            if (!group) bulk.set(item.sender, group = { sender: item.sender, name: item.name, count: 0, threadIds: [], subjects: [], unsubscribe: {}, lastDate: item.date });
            group.count += item.count;
            group.threadIds.push(item.id);
            if (item.subject && group.subjects.length < 3 && !group.subjects.includes(item.subject)) group.subjects.push(item.subject);
            if (!group.unsubscribe.web && !group.unsubscribe.mail) group.unsubscribe = item.unsubscribe;
            group.lastDate = Math.max(group.lastDate ?? 0, item.date ?? 0) || null;
        }
    }
    needs.sort((a, b) => b.score - a.score || (b.date ?? 0) - (a.date ?? 0));
    const order = Object.keys(fyiTypes);
    const fyi = [...groups.values()].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)).map(group => {
        group.items.sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
        const senders = new Map();
        for (const item of group.items) senders.set(item.name, (senders.get(item.name) ?? 0) + 1);
        return { ...group, count: group.items.length, messages: group.items.reduce((sum, item) => sum + item.count, 0),
            senders: [...senders].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count })),
            recent: group.items.slice(0, 3).map(item => item.subject || "(No subject)") };
    });
    const bulkSenders = [...bulk.values()].sort((a, b) => b.count - a.count || (b.lastDate ?? 0) - (a.lastDate ?? 0));
    return {
        needs, fyi,
        bulk: { senders: bulkSenders, conversations: bulkSenders.reduce((sum, group) => sum + group.threadIds.length, 0),
            messages: bulkSenders.reduce((sum, group) => sum + group.count, 0) },
        totals: { messages, conversations: entries.length, needs: needs.length,
            fyi: fyi.reduce((sum, group) => sum + group.count, 0), bulk: bulkSenders.reduce((sum, group) => sum + group.threadIds.length, 0) },
    };
}

/**
 * What Catch up's Done, "Mark group read", "Mark all read" and auto-file do. The user asked that Catch up never archive,
 * so this is "read". Change it to "archive" or "unread" to switch every Catch up action (labels in the UI follow it).
 */
export const catchupAction = "read";
export const catchupChanges = {
    read: { remove: ["UNREAD"] },
    archive: { remove: ["INBOX", "UNREAD"] },
    unread: { add: ["UNREAD"] },
};

const decisions = ["done", "archive", "later", "reply", "read", "needs"];
export function statValues(value) {
    const result = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return result;
    for (const [sender, counts] of Object.entries(value).slice(0, 5000)) {
        if (!/^[^\s@]{1,64}@[^\s@]{1,253}$/.test(sender) || !counts || typeof counts !== "object") continue;
        result[sender] = Object.fromEntries(decisions.map(name => [name, Number.isSafeInteger(counts[name]) && counts[name] > 0 ? counts[name] : 0]));
    }
    return result;
}

/** Suggest an auto-file rule once a sender's mail has been cleared (Done) repeatedly and never kept, replied to, or pulled forward. */
export function ruleSuggestions(stats, rules, isProtected, threshold = 5) {
    const cleared = counts => counts.done + counts.archive;
    return Object.entries(stats)
        .filter(([sender, counts]) => cleared(counts) >= threshold && !counts.later && !counts.reply && !counts.needs && !rules.has(sender) && !isProtected(sender))
        .sort((a, b) => cleared(b[1]) - cleared(a[1])).slice(0, 3).map(([sender, counts]) => ({ sender, cleared: cleared(counts) }));
}
