"""UI regression for busy feedback (spinners, top progress bar, working chip) at realistic Gmail latency.

Run: /tmp/pwvenv/bin/python ui_busy.py   (SHOTS=<dir> saves screenshots; CHROME overrides the browser path)
"""
import json, os, re, subprocess, sys
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
OUT = os.environ.get("SHOTS", "")
failures = []
def check(ok, label):
    print(("PASS " if ok else "FAIL ") + label)
    if not ok: failures.append(label)

server = subprocess.Popen(["node", os.path.join(HERE, "ui-harness.mjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          env={**os.environ, "LATENCY": "400", "SIGNIN_DELAY": "1500"})
url = server.stdout.readline().strip()
def sender_stats(address):
    server.stdin.write(f"sender {address}\n"); server.stdin.flush(); return json.loads(server.stdout.readline())
def shot(page, name):
    if OUT: page.screenshot(path=os.path.join(OUT, name))
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 860})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        topbar = lambda: page.locator("#topbar").is_visible()
        chip = lambda: page.inner_text("#working-text") if page.locator("#working").is_visible() else ""
        settled = "() => document.getElementById('topbar').hidden && ![...document.querySelectorAll('button[aria-busy=true]')].some(b => b.offsetParent)"

        # Sign-in waits for the browser callback with a spinner.
        page.goto(url); page.click(".google"); page.wait_for_timeout(400)
        google = page.locator(".google")
        check(google.get_attribute("aria-busy") == "true" and google.is_disabled() and google.locator(".spinner").count() == 1,
              "sign-in button shows a spinner and is disabled")
        check("Waiting for Google sign-in" in google.inner_text(), f"sign-in says it's waiting ({google.inner_text()!r})")
        check(topbar(), "top progress bar runs while waiting for Google")
        shot(page, "busy-signin.png")

        # Catch-up load: determinate "X of N" plus the top bar, then everything clears.
        page.wait_for_selector(".brief .progress-line, .brief .tiles", timeout=30000)
        if page.locator(".brief .progress-line").count():
            check(topbar(), "top bar runs while the catch-up loads")
            shot(page, "busy-catchup-loading.png")
        page.wait_for_selector(".brief .tiles", timeout=90000)
        page.wait_for_function(settled, timeout=20000)
        check(not topbar(), "top bar clears when the brief is ready")

        # Needs you Done: the card advances immediately and "Saving to Gmail…" shows until saved.
        page.click("text=Start catch-up"); page.wait_for_selector(".card")
        first = page.inner_text(".card h2")
        page.locator(".card .actions button:has-text('Done')").click(); page.wait_for_timeout(80)
        check(page.inner_text(".card h2") != first, "Done still advances the card immediately")
        check(topbar() and chip() == "Saving to Gmail…", f"Saving to Gmail… shows while Done saves ({chip()!r})")
        check(page.locator(".card .actions button[aria-busy=true]").count() == 0, "the next card's buttons are not stuck busy")
        shot(page, "busy-catchup-done.png")
        page.wait_for_function(settled, timeout=15000)
        check(not topbar(), "indicator clears after Done is saved")

        # Keyboard action in Needs attention: e marks read with the top bar and a verb in the chip.
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("2"); page.wait_for_selector(".thread", timeout=30000)
        page.wait_for_function(settled, timeout=20000)
        page.locator(".thread").first.click(); page.wait_for_selector(".reader-head", timeout=20000)
        page.wait_for_function(settled, timeout=20000)
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("e"); page.wait_for_timeout(120)
        check(topbar() and chip().startswith("Marking"), f"keyboard e shows progress ({chip()!r})")
        page.wait_for_function(settled, timeout=15000)
        check(not topbar(), "keyboard action indicator clears")

        # Clean up sender panel: Mark read and Trash show spinners with in-progress verbs and exact counts.
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("3"); page.wait_for_selector(".sender-table .sender", timeout=60000)
        page.wait_for_function(settled, timeout=30000)
        shop = "hello@shopmart.test"
        page.locator(".sender", has_text=shop).locator(".who").click()
        page.wait_for_selector(".sender-mail .sm-row", timeout=20000)
        page.wait_for_function(settled, timeout=20000)
        boxes = page.locator(".sender-mail .sm-row input[type=checkbox]")
        boxes.nth(0).click(); boxes.nth(1).click(modifiers=["Shift"]); page.wait_for_timeout(150)
        mark = page.locator(".sm-toolbar button[data-label='Mark read']")
        mark.click(); page.wait_for_timeout(150)
        check(mark.get_attribute("aria-busy") == "true" and mark.is_disabled() and mark.locator(".spinner").count() == 1, "Mark read shows a spinner and is disabled")
        check(mark.inner_text().strip() == "Marking 2 read…", f"Mark read label switches to the verb in progress ({mark.inner_text()!r})")
        check(topbar(), "top bar runs during Mark read")
        shot(page, "busy-mark-read.png")
        page.wait_for_function(settled, timeout=15000)
        check(mark.get_attribute("aria-busy") is None and mark.inner_text().strip() == "Mark read", "Mark read spinner clears and the label returns")

        boxes = page.locator(".sender-mail .sm-row input[type=checkbox]")
        boxes.nth(0).click(); boxes.nth(2).click(modifiers=["Shift"]); page.wait_for_timeout(150)
        trash = page.locator(".sm-toolbar button[data-label='Trash…']")
        trash.click(); page.wait_for_selector("#decision[open]", timeout=15000)
        page.locator("#decision button:has-text('Move 3 to Trash')").click(); page.wait_for_timeout(150)
        check(trash.get_attribute("aria-busy") == "true" and trash.inner_text().strip() == "Trashing 3…", f"Trash shows 'Trashing 3…' with a spinner ({trash.inner_text()!r})")
        shot(page, "busy-trashing.png")
        page.wait_for_function(settled, timeout=15000)
        check(trash.get_attribute("aria-busy") is None, "Trash spinner clears")

        # A failing request never leaves a spinner stuck: it clears and shows an error toast.
        page.route("**/api/mail_apply", lambda route: route.fulfill(status=502, content_type="application/json", body='{"error":"Gmail is unavailable right now."}'))
        boxes = page.locator(".sender-mail .sm-row input[type=checkbox]")
        boxes.nth(0).click(); page.wait_for_timeout(150)
        unread = page.locator(".sm-toolbar button[data-label='Mark unread']")
        page.evaluate("""() => { window.__sawBusy = false; const b = document.querySelector(".sm-toolbar button[data-label='Mark unread']");
            new MutationObserver(() => { if (b.getAttribute('aria-busy') === 'true') window.__sawBusy = true; }).observe(b, { attributes: true }); }""")
        unread.click(); page.wait_for_timeout(300)
        check(page.evaluate("window.__sawBusy"), "Mark unread went busy while the failing request ran")
        page.wait_for_function(settled, timeout=15000)
        check(unread.get_attribute("aria-busy") is None and not unread.is_disabled(), "spinner clears after an error and the button works again")
        check(page.locator(".toast[data-error=true]", has_text="Gmail is unavailable").count() == 1, "an error toast explains the failure")
        shot(page, "busy-error-cleared.png")
        page.unroute("**/api/mail_apply")
        # A batch over 25 messages shows a determinate bar and "X of N" while it runs, then clears.
        page.locator(".sender-mail .sm-head button[data-label='Close']").click(); page.wait_for_timeout(200)
        page.locator(".sender-table .list-head input[type=checkbox]").click(); page.wait_for_timeout(200)
        page.evaluate("""() => { window.__progress = []; const record = () => { const bar = document.getElementById('topbar');
            const button = document.querySelector(".sender-table .list-head button[aria-busy=true]");
            window.__progress.push({ determinate: bar.classList.contains('determinate') && !bar.hidden, pct: bar.style.getPropertyValue('--pct'),
                chip: document.getElementById('working-text').textContent, button: button ? button.textContent.trim() : '' }); };
            new MutationObserver(record).observe(document.body, { attributes: true, childList: true, subtree: true, characterData: true }); }""")
        bulk = page.locator(".sender-table .list-head button", has_text="Mark all read")
        total = int(re.search(r"\d+", page.inner_text(".cleanup-head .tab[aria-selected=true]").replace(",", "")).group())
        bulk.click()
        page.wait_for_function("() => window.__progress.some(p => p.determinate && /[1-9][\\d,]* of \\d+/.test(p.chip))", timeout=60000)
        page.wait_for_timeout(100)
        shot(page, "busy-batch-progress.png")
        page.wait_for_function(settled, timeout=60000)
        seen = page.evaluate("window.__progress")
        mid = [p for p in seen if p["determinate"] and (m := re.search(r"(\d[\d,]*) of (\d[\d,]*)…$", p["chip"])) and 0 < int(m.group(1).replace(",", "")) < int(m.group(2).replace(",", ""))]
        check(bool(mid), f"batch shows a partly filled bar with X of N mid-run ({mid[0]['chip'] if mid else seen[-3:]!r})")
        check(any(re.search(r"\d+ of \d+", p["button"]) for p in seen), f"the clicked button shows X of N ({next((p['button'] for p in seen if ' of ' in p['button']), '')!r})")
        check(all(p["chip"].count(" of ") <= 1 for p in seen), "the count isn't repeated in the status text")
        check(any(p["pct"] not in ("", "0%", "100%") for p in seen if p["determinate"]), "the top bar fills part-way, not just indeterminate")
        check(not page.evaluate("document.getElementById('topbar').classList.contains('determinate') && !document.getElementById('topbar').hidden"), "the determinate bar clears when the batch is done")
        check(page.locator(".cleanup-head .tab[aria-selected=true]").inner_text().strip().startswith("Unread") and total > 25, f"batch covered more than 25 messages ({total})")
        check(page.evaluate("[...document.querySelectorAll('button[aria-busy=true]')].length") == 0, "no spinner is left anywhere")
        # Shared email list in Catch up (FYI group): Mark unread and Trash show the same spinners, and the list load shows progress.
        page.evaluate("document.activeElement.blur()")
        page.keyboard.press("1"); page.wait_for_selector(".stepper", timeout=30000)
        page.locator(".stepper button", has_text="FYI").click(); page.wait_for_selector(".group-list .group")
        page.wait_for_function(settled, timeout=20000)
        toggle = page.locator(".group").filter(has_text="GitHub").locator(".list-toggle").first
        toggle.click(); page.wait_for_timeout(120)
        check(topbar() and chip().startswith("Loading emails"), f"opening a group list shows progress ({chip()!r})")
        page.wait_for_selector(".sender-mail:visible .sm-row", timeout=20000)
        page.wait_for_function(settled, timeout=20000)
        boxes = page.locator(".sender-mail:visible .sm-row input[type=checkbox]")
        boxes.nth(0).click(); boxes.nth(1).click(); page.wait_for_timeout(150)
        mark = page.locator(".sender-mail:visible .sm-toolbar button[data-label='Mark unread']")
        mark.click(); page.wait_for_timeout(150)
        check(mark.get_attribute("aria-busy") == "true" and mark.is_disabled() and mark.locator(".spinner").count() == 1, "group list Mark unread shows a spinner and is disabled")
        check(mark.inner_text().strip() == "Marking 2 unread…", f"group list Mark unread label shows the verb ({mark.inner_text()!r})")
        shot(page, "busy-group-list.png")
        page.wait_for_function(settled, timeout=15000)
        check(mark.get_attribute("aria-busy") is None and mark.inner_text().strip() == "Mark unread", "group list spinner clears")
        page.locator(".sender-mail:visible .sm-row input[type=checkbox]").nth(0).click(); page.wait_for_timeout(150)
        trash = page.locator(".sender-mail:visible .sm-toolbar button[data-label='Trash…']")
        page.evaluate("""() => { window.__labels = []; const b = document.querySelector(".sender-mail .sm-toolbar button[data-label='Trash…']");
            new MutationObserver(() => window.__labels.push(b.textContent.trim())).observe(b, { attributes: true, childList: true, subtree: true, characterData: true }); }""")
        trash.click()
        page.wait_for_selector("#decision[open]", timeout=15000)
        check("Counting…" in page.evaluate("window.__labels"), f"Trash… shows 'Counting…' while it previews ({page.evaluate('window.__labels')[:4]!r})")
        page.wait_for_selector("#decision[open]", timeout=15000)
        page.locator("#decision button:has-text('Move 1 to Trash')").click(); page.wait_for_timeout(150)
        check(trash.get_attribute("aria-busy") == "true" and trash.inner_text().strip().startswith("Trashing"), f"group list Trash shows 'Trashing…' ({trash.inner_text()!r})")
        page.wait_for_function(settled, timeout=15000)
        check(trash.get_attribute("aria-busy") is None and not topbar(), "group list Trash spinner and top bar clear")
        page.keyboard.press("z"); page.wait_for_function(settled, timeout=15000)

        check(not errors, f"no page errors {errors}")
        browser.close()
finally:
    server.kill()
sys.exit(1 if failures else 0)
