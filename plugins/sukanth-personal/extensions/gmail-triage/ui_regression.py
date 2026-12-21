"""UI regression for Catch up's Done button and Gmail-matching counts, against the synthetic mailbox.

Run: python3 -m venv /tmp/pwvenv && /tmp/pwvenv/bin/pip install playwright
     /tmp/pwvenv/bin/python ui_regression.py   (uses system Chrome; set CHROME to override)
"""
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
OUT = os.environ.get("SHOTS", "")
failures = []
def check(ok, label):
    print(("PASS " if ok else "FAIL ") + label)
    if not ok: failures.append(label)

# Realistic Gmail latency: the original bug only shows when a Done request takes ~1 s.
server = subprocess.Popen(["node", os.path.join(HERE, "ui-harness.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, "LATENCY": "350"})
url = server.stdout.readline().strip()
def stats():
    server.stdin.write("stats\n"); server.stdin.flush(); return json.loads(server.stdout.readline())
def msgs(ids):
    server.stdin.write("msgs " + ",".join(ids) + "\n"); server.stdin.flush(); return json.loads(server.stdout.readline())
def sender_stats(address):
    server.stdin.write(f"sender {address}\n"); server.stdin.flush(); return json.loads(server.stdout.readline())
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 860})
        errors, applies = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: "/api/catchup_apply" in r.url and applies.append(r.post_data))
        page.goto(url); page.click(".google")
        page.wait_for_selector(".brief .tiles", timeout=90000)
        before = stats()
        headline = page.inner_text(".brief .headline")
        check(headline.startswith(f"{before['inboxUnreadThreads']} unread"), f"brief states Gmail's inbox unread count ({headline!r})")
        page.wait_for_selector(".count-pill", timeout=30000)
        check(page.inner_text(".count-pill").startswith(f"Inbox {before['inboxUnreadThreads']} unread"), "header pill matches Gmail INBOX threadsUnread")

        page.click("text=Start catch-up"); page.wait_for_selector(".card")
        first = page.inner_text(".card h2")
        box = page.locator(".card .actions button:has-text('Done')").bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        # Two human-speed mouse clicks (110 ms press) 400 ms apart, while the first request is still in flight.
        page.mouse.move(x, y); page.mouse.down(); page.wait_for_timeout(110); page.mouse.up()
        page.wait_for_timeout(60)
        second = page.inner_text(".card h2")
        check(second != first, "Done click advances the card immediately")
        page.wait_for_timeout(330)
        page.mouse.down(); page.wait_for_timeout(110); page.mouse.up()
        page.wait_for_timeout(60)
        third = page.inner_text(".card h2")
        check(third not in (first, second), "a second Done click during a slow request is not dropped")
        page.wait_for_function("() => !document.querySelector('.saving')?.textContent", timeout=15000)
        check(len(applies) == 2, f"both clicks reached the server ({len(applies)} catchup_apply)")
        after = stats()
        check(after["inbox"] == before["inbox"], "Done never archives (inbox size unchanged)")
        check(after["inboxUnreadThreads"] == before["inboxUnreadThreads"] - 2, "Done marks both conversations read")
        page.wait_for_timeout(1200)
        check(page.inner_text(".count-pill").startswith(f"Inbox {after['inboxUnreadThreads']} unread"), "header count refreshes after actions")
        page.keyboard.press("z"); page.wait_for_timeout(1500)
        check(stats()["inboxUnreadThreads"] == before["inboxUnreadThreads"] - 1, "z undoes the last Done (unread restored)")
        # Build stamp: the page shows which build it runs and that it's current.
        stamp = page.inner_text("#build-stamp")
        check(stamp.startswith("Build ") and "newer version" not in stamp, f"build stamp shown and current ({stamp!r})")

        # Counts vs Gmail: the pill opens the breakdown; Primary only switches the headline to Gmail's Primary count.
        page.click(".count-pill"); page.wait_for_selector("#counts-dialog[open] .counts-table")
        rows = page.inner_text("#counts-dialog .counts-table")
        s2 = stats()
        check(f"{s2['inboxUnreadThreads']:,}" in rows and f"{s2['inboxUnreadMessages']:,}" in rows, "breakdown shows Inbox unread conversations and messages")
        if OUT: page.screenshot(path=os.path.join(OUT, "counts-vs-gmail.png"))
        page.check("#counts-dialog input[value=primary]"); page.wait_for_timeout(800)
        check(page.inner_text(".count-pill").startswith(f"Primary {s2['primaryUnreadThreads']:,} unread"), "Primary only: pill uses Gmail's Primary unread count")
        page.check("#counts-dialog input[value=inbox]"); page.wait_for_timeout(800)
        page.keyboard.press("Escape"); page.wait_for_timeout(200)

        # Needs attention: e and the hover Done mark read and never archive.
        page.keyboard.press("2"); page.wait_for_selector(".thread", timeout=20000); page.wait_for_timeout(500)
        before_e = stats()
        page.click(".thread"); page.wait_for_selector(".reader-head"); page.wait_for_timeout(400)
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("e"); page.wait_for_timeout(1500)
        after_e = stats()
        check(after_e["inbox"] == before_e["inbox"], "e in Needs attention keeps the conversation in the inbox")
        row = page.locator(".thread").first; row.hover(); page.wait_for_timeout(200)
        check(page.locator(".thread .hover-actions button[title^='Done']").count() > 0 and
              page.locator(".thread .hover-actions button[title*='Archive']").count() == 0, "hover actions offer Done, not Archive")
        page.locator(".thread").first.locator(".hover-actions button[title^='Done']").click(); page.wait_for_timeout(1500)
        check(stats()["inbox"] == before_e["inbox"], "hover Done keeps the conversation in the inbox")
        # Clean up: clicking a sender lists ALL their emails (read too) even from the Unread tab; chips narrow it; act on a subset only.
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("3"); page.wait_for_selector(".sender-table .sender", timeout=30000)
        check(page.locator(".cleanup-head .tab[aria-selected=true]").inner_text().startswith("Unread"), "Clean up opens on the Unread tab")
        tab = lambda name: page.locator(".cleanup-head .tab").filter(has_text=re.compile("^" + name))
        chip = lambda name: page.locator(".sm-filters button", has_text=re.compile("^" + name + "$"))
        rows = lambda extra="": page.locator(".sender-mail .sm-row" + extra)
        shop = "hello@shopmart.test"
        g0 = sender_stats(shop)
        page.locator(".sender", has_text=shop).locator(".who").click()
        page.wait_for_selector(".sender-mail .sm-row", timeout=20000)
        head = page.inner_text(".sender-mail .sm-counts")
        check(head == f"{g0['total']} emails · {g0['unread']} unread · {g0['total'] - g0['unread']} read", f"panel header counts match Gmail ({head!r})")
        check(page.locator(".sm-filters button[aria-pressed=true]").inner_text() == "All", "in-panel filter defaults to All")
        check(rows().count() == g0["total"], "every email from the sender is listed")
        check(rows("[data-unread=false]").count() == g0["total"] - g0["unread"] > 0, "opened from the Unread tab lists read emails by default")
        if OUT: page.screenshot(path=os.path.join(OUT, "sender-emails.png"))
        boxes = page.locator(".sender-mail .sm-row input[type=checkbox]")
        boxes.nth(0).click(); boxes.nth(2).click(modifiers=["Shift"]); page.wait_for_timeout(150)
        check(page.inner_text(".sm-picked") == "3 selected", "shift-click selects a range")
        picked_unread = rows("[data-picked=true][data-unread=true]").count()
        if OUT: page.screenshot(path=os.path.join(OUT, "sender-emails-selected.png"))
        page.locator(".sm-toolbar button:has-text('Mark read')").click(); page.wait_for_timeout(1500)
        g1 = sender_stats(shop)
        check(g1["unread"] == g0["unread"] - picked_unread and g1["total"] == g0["total"], f"Mark read changed only the {picked_unread} selected unread emails")
        check(page.inner_text(".sm-picked").endswith("shown"), "selection clears after the action")
        check(page.inner_text(".sender-mail .sm-counts").endswith(f"{g1['unread']} unread · {g1['total'] - g1['unread']} read"), "panel counts refresh after Mark read")
        tab("Already read").click(); page.wait_for_timeout(1200)
        check(page.locator(".sm-filters button[aria-pressed=true]").inner_text() == "All" and rows().count() == g1["total"], "switching the Clean up tab doesn't change the panel")
        chip("Unread").click(); page.wait_for_timeout(1500)
        check(rows().count() == g1["unread"] and rows("[data-unread=false]").count() == 0, "Unread chip lists only unread emails")
        page.locator(".sm-toolbar input[type=checkbox]").click(); page.wait_for_timeout(150)
        if page.locator(".sm-toolbar button", has_text="Select all").count(): page.locator(".sm-toolbar button", has_text="Select all").click(); page.wait_for_timeout(800)
        check(page.inner_text(".sm-picked") == f"{g1['unread']} selected", "select all covers the Unread chip filter only")
        page.locator(".sm-toolbar button", has_text="Select none").click(); page.wait_for_timeout(150)
        chip("Read").click(); page.wait_for_timeout(1500)
        check(rows().count() == g1["total"] - g1["unread"] and rows("[data-unread=true]").count() == 0, "Read chip lists only read emails")
        if OUT: page.screenshot(path=os.path.join(OUT, "sender-emails-read-chip.png"))
        chip("All").click(); page.wait_for_timeout(1500)
        boxes = page.locator(".sender-mail .sm-row input[type=checkbox]")
        boxes.nth(3).click(); boxes.nth(4).click(modifiers=["Shift"]); page.wait_for_timeout(150)
        page.locator(".sm-toolbar button:has-text('Trash')").click(); page.wait_for_selector("#decision[open]")
        title = page.inner_text("#decision-title")
        check(title == "Trash 2 emails?", f"trash confirm shows the exact count ({title!r})")
        if OUT: page.screenshot(path=os.path.join(OUT, "sender-emails-trash-confirm.png"))
        page.locator("#decision button:has-text('Move 2 to Trash')").click(); page.wait_for_timeout(1800)
        g2 = sender_stats(shop)
        check(g2["trash"] == g1["trash"] + 2 and g2["total"] == g1["total"] - 2, "Trash moved only the 2 selected emails")
        check(rows().count() == g2["total"], "trashed emails leave the list")
        page.keyboard.press("z"); page.wait_for_timeout(2000)
        check(sender_stats(shop)["trash"] == g1["trash"], "z restores the trashed emails")

        # Shared email list everywhere: Catch up's Needs you, FYI groups and Bulk, and Needs attention sections open the same list.
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("1"); page.wait_for_selector(".stepper", timeout=30000)
        page.locator(".stepper button", has_text="FYI").click(); page.wait_for_selector(".group-list .group")
        fyi = page.locator(".group").filter(has_text="GitHub").filter(has=page.locator(".list-toggle")).first
        fyi_title = fyi.locator(".group-title strong").inner_text()
        fyi.locator(".list-toggle").click()
        page.wait_for_selector(".group .sender-mail:visible .sm-row", timeout=20000); page.wait_for_timeout(300)
        lrows = lambda extra="": page.locator(".sender-mail:visible .sm-row" + extra)
        check(lrows("[data-unread=true]").count() > 0 and lrows("[data-unread=false]").count() > 0, f"FYI group '{fyi_title}' lists read and unread emails")
        check(page.locator(".sender-mail:visible .sm-filters button[aria-pressed=true]").inner_text() == "All", "group list chips default to All")
        check(page.locator(".sender-mail:visible .sm-toolbar input[type=checkbox]").count() == 1, "group list has a page checkbox")
        if OUT: page.screenshot(path=os.path.join(OUT, "catchup-fyi-list.png"))
        unread_ids = [lrows("[data-unread=true]").nth(i).get_attribute("data-id") for i in range(min(2, lrows("[data-unread=true]").count()))]
        other_unread = [lrows("[data-unread=true]").nth(i).get_attribute("data-id") for i in range(len(unread_ids), lrows("[data-unread=true]").count())]
        for mid in unread_ids: page.locator(f".sm-row[data-id='{mid}'] input[type=checkbox]").click()
        page.wait_for_timeout(150)
        check(page.inner_text(".sender-mail:visible .sm-toolbar .sm-picked") == f"{len(unread_ids)} selected", "N selected shown")
        before_inbox = stats()["inbox"]
        page.locator(".sender-mail:visible .sm-toolbar button[data-label='Mark read']").click(); page.wait_for_timeout(1800)
        labels = msgs(unread_ids + other_unread)
        check(all("UNREAD" not in labels[m] and "INBOX" in labels[m] for m in unread_ids), "Mark read in a group list marks only the selected emails read, kept in inbox")
        check(all("UNREAD" in labels[m] for m in other_unread), "unselected emails in the group stay unread")
        check(stats()["inbox"] == before_inbox, "nothing archived by Mark read")
        page.keyboard.press("z"); page.wait_for_timeout(1800)
        check(all("UNREAD" in v for v in msgs(unread_ids).values()), "z restores unread for the group list")
        first_row = lrows().first
        first_row.locator(".sm-text").click(); page.wait_for_selector("#sheet[open], dialog[open]", timeout=10000); page.wait_for_timeout(300)
        check(page.locator("dialog[open]").count() > 0, "clicking a row opens the email in the reader")
        page.keyboard.press("Escape"); page.wait_for_timeout(300)

        # Bulk: "All emails" lists inbox bulk mail; trash a subset with an exact-count confirmation.
        page.locator(".stepper button", has_text="Bulk").click(); page.wait_for_selector(".bulk-hero, .panel", timeout=10000)
        page.locator(".bulk-hero .list-toggle").click(); page.wait_for_selector(".sender-mail:visible .sm-row", timeout=20000); page.wait_for_timeout(300)
        bulk_counts = page.inner_text(".sender-mail:visible .sm-counts")
        read_n = int(re.search(r"([\d,]+) read$", bulk_counts).group(1).replace(",", ""))
        check(read_n > 0, f"Bulk list counts include read emails ({bulk_counts!r})")
        if OUT: page.screenshot(path=os.path.join(OUT, "catchup-bulk-list.png"))
        pick = [lrows().nth(i).get_attribute("data-id") for i in range(3)]
        lrows().nth(0).locator("input[type=checkbox]").click(); lrows().nth(2).locator("input[type=checkbox]").click(modifiers=["Shift"]); page.wait_for_timeout(150)
        check(page.inner_text(".sender-mail:visible .sm-toolbar .sm-picked") == "3 selected", "shift-click selects a range in the Bulk list")
        page.locator(".sender-mail:visible .sm-toolbar button:has-text('Trash')").click(); page.wait_for_selector("#decision[open]")
        title = page.inner_text("#decision-title")
        check(title == "Trash 3 emails?", f"Bulk list trash confirm shows the exact count ({title!r})")
        if OUT: page.screenshot(path=os.path.join(OUT, "catchup-bulk-trash-confirm.png"))
        page.locator("#decision button:has-text('Move 3 to Trash')").click(); page.wait_for_timeout(2000)
        check(all("TRASH" in v for v in msgs(pick).values()), "only the 3 selected bulk emails went to Trash")
        page.keyboard.press("z"); page.wait_for_timeout(2000)
        check(all("TRASH" not in v for v in msgs(pick).values()), "z restores them")

        # Needs you: All emails lists every received email in those conversations.
        page.locator(".stepper button", has_text="Needs you").click(); page.wait_for_timeout(400)
        page.locator(".list-toggle", has_text="All emails").first.click(); page.wait_for_selector(".sender-mail:visible .sm-row", timeout=20000); page.wait_for_timeout(300)
        check(lrows().count() > 0 and page.locator(".sender-mail:visible .sm-counts").inner_text().count("·") == 2, "Needs you opens the shared list with counts")
        if OUT: page.screenshot(path=os.path.join(OUT, "catchup-needs-list.png"))
        page.keyboard.press("Escape"); page.wait_for_timeout(200)
        check(page.locator(".sender-mail:visible").count() == 0, "Escape closes the list")

        # Needs attention: each section opens the list; a row opens the reader pane.
        page.keyboard.press("2"); page.wait_for_selector(".section-label .list-toggle", timeout=20000)
        page.locator(".section-label .list-toggle").first.click(); page.wait_for_selector("#threads .sender-mail:visible .sm-row", timeout=20000); page.wait_for_timeout(300)
        check(lrows("[data-unread=false]").count() + lrows("[data-unread=true]").count() == lrows().count() > 0, "attention section lists its emails")
        if OUT: page.screenshot(path=os.path.join(OUT, "attention-list.png"))
        lrows().first.locator(".sm-text").click(); page.wait_for_selector(".reader-head", timeout=10000)
        check(page.locator(".reader-head").count() > 0, "attention list row opens the reader pane")
        check(not errors, f"no page errors {errors}")
        browser.close()
finally:
    server.kill()
sys.exit(1 if failures else 0)
