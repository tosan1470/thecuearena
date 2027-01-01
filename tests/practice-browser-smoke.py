from playwright.sync_api import sync_playwright, expect
import os, re
from pathlib import Path
# Start Vite separately. Chromium uses synthetic devices; no real camera is opened.
base = os.environ.get("CUE_PRACTICE_URL", "http://127.0.0.1:5173/game?online=1")
screenshot_dir = os.environ.get("CUE_SCREENSHOT_DIR")
if screenshot_dir:
    Path(screenshot_dir).mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CUE_BROWSER_EXECUTABLE') or None,headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-proxy-server','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])
    contexts=[browser.new_context(viewport={'width':1280,'height':900},permissions=['camera']) for _ in range(3)]
    pages=[c.new_page() for c in contexts]
    errors=[]
    for page in pages:
        page.on("pageerror", lambda e: errors.append(str(e)))
    one,two,watch=pages
    one.goto(base,wait_until="domcontentloaded")
    one.get_by_role("button",name="Create practice room").click(timeout=30000)
    expect(one.get_by_text("You are Player 1",exact=True)).to_be_visible(timeout=20000)
    expect(one.get_by_text("Connected",exact=True)).to_be_visible(timeout=20000)
    code=re.search("room=([A-F0-9]{6})",one.url).group(1)
    print("Created room, connected player 1:",code,flush=True)
    two.goto(base+"&room="+code,wait_until="domcontentloaded")
    two.get_by_role("button",name="Join room",exact=True).click()
    expect(two.get_by_text("You are Player 2",exact=True)).to_be_visible(timeout=15000)
    expect(two.get_by_text("Connected",exact=True)).to_be_visible(timeout=15000)
    watch.goto(base+"&room="+code+"&watch=1",wait_until="domcontentloaded")
    watch.get_by_role("button",name="Watch live",exact=True).click()
    expect(watch.get_by_text("Spectator · View only",exact=True)).to_be_visible(timeout=15000)
    expect(watch.get_by_text("Connected",exact=True)).to_be_visible(timeout=15000)
    for pg in pages:
        expect(pg.get_by_text("1 watching",exact=True)).to_be_visible(timeout=15000)
        expect(pg.locator("canvas").first).to_be_visible(timeout=15000)
    assert watch.get_by_role("button",name="Share camera",exact=True).count()==0
    assert watch.get_by_role("textbox",name="Chat message").count()==0
    print("All three boards connected and rendered; spectators read-only",flush=True)
    power = one.get_by_role("slider")
    expect(power).to_have_attribute("aria-disabled", "false")
    expect(watch.get_by_role("slider")).to_have_attribute("aria-disabled", "true")
    power.press("End")
    expect(watch.get_by_role("slider")).to_have_attribute("aria-valuenow", "100", timeout=10000)
    expect(two.get_by_role("slider")).to_have_attribute("aria-valuenow", "100", timeout=10000)
    power.press("Enter")
    expect(watch.get_by_text("In motion…", exact=True)).to_be_visible(timeout=10000)
    expect(watch.get_by_text("In motion…", exact=True)).to_have_count(0, timeout=20000)
    print("Actual browser power control, shot and spectator motion synchronized",flush=True)
    one.get_by_role("textbox",name="Chat message").fill("Good luck!")
    one.get_by_role("button",name="Send",exact=True).click()
    expect(two.get_by_text("Good luck!",exact=True)).to_be_visible(timeout=10000)
    expect(watch.get_by_text("Good luck!",exact=True)).to_be_visible(timeout=10000)
    print("Chat reached both opponent and viewer",flush=True)
    # No camera opens until each player explicitly opts in.
    expect(watch.get_by_text("Camera off",exact=True)).to_have_count(2)
    one.get_by_role("button",name="Share camera",exact=True).click()
    expect(one.get_by_role("button",name="Stop camera",exact=True)).to_be_visible(timeout=10000)
    expect(watch.get_by_alt_text("Player 1 live camera")).to_be_visible(timeout=15000)
    two.get_by_role("button",name="Share camera",exact=True).click()
    expect(watch.get_by_alt_text("Player 2 live camera")).to_be_visible(timeout=15000)
    expect(one.get_by_alt_text("Player 2 live camera")).to_be_visible(timeout=15000)
    expect(two.get_by_alt_text("Player 1 live camera")).to_be_visible(timeout=15000)
    print("Synthetic camera streams delivered to opponent and spectator",flush=True)
    if screenshot_dir: watch.screenshot(path=str(Path(screenshot_dir) / "cue-spectator-desktop.png"),full_page=True)
    one.get_by_role("button",name="Stop camera",exact=True).click()
    expect(watch.get_by_alt_text("Player 1 live camera")).to_have_count(0,timeout=10000)
    # Refresh must preserve player 2's reserved seat and stop its camera.
    two.reload(wait_until="domcontentloaded")
    expect(two.get_by_text("You are Player 2",exact=True)).to_be_visible(timeout=15000)
    expect(two.get_by_text("Connected",exact=True)).to_be_visible(timeout=15000)
    expect(watch.get_by_alt_text("Player 2 live camera")).to_have_count(0,timeout=10000)
    two.get_by_role("button",name="Leave room",exact=True).click()
    expect(two.get_by_role("button",name="Join room",exact=True)).to_be_visible(timeout=10000)
    two.get_by_role("textbox",name="Room code").fill(code)
    two.get_by_role("button",name="Join room",exact=True).click()
    expect(two.get_by_text("You are Player 2",exact=True)).to_be_visible(timeout=15000)
    expect(two.get_by_text("Connected",exact=True)).to_be_visible(timeout=15000)
    print("Player 2 refreshed, left and reclaimed original seat",flush=True)
    contexts[1].set_offline(True)
    expect(two.get_by_text("Reconnecting…", exact=True)).to_be_visible(timeout=12000)
    contexts[1].set_offline(False)
    expect(two.get_by_text("Connected", exact=True)).to_be_visible(timeout=15000)
    expect(two.get_by_text("You are Player 2",exact=True)).to_be_visible()
    print("Network loss and automatic reconnect preserved player seat",flush=True)
    watch.set_viewport_size({'width':390,'height':844})
    watch.wait_for_timeout(500)
    board=watch.locator("canvas").first.bounding_box()
    meter=watch.get_by_role("slider").bounding_box()
    assert board and meter and board["y"] < meter["y"], "Mobile table must be above compact power control"
    assert board["width"] > 300, "Mobile table should retain usable width"
    assert watch.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "No horizontal overflow"
    if screenshot_dir: watch.screenshot(path=str(Path(screenshot_dir) / "cue-spectator-mobile.png"),full_page=True)
    watch.get_by_role("button",name="Stop watching",exact=True).click()
    expect(one.get_by_text("0 watching",exact=True)).to_be_visible(timeout=10000)
    print("Viewer departure updated count",flush=True)
    print("Page errors:",errors,flush=True)
    assert not errors, errors
    browser.close()
