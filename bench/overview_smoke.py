import shutil, tempfile
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    prof = tempfile.mkdtemp(prefix="ov-", dir="/tmp")
    ctx = p.chromium.launch_persistent_context(
        user_data_dir=prof, executable_path="/usr/bin/chromium", headless=True,
        args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"])
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto("http://127.0.0.1:4173/", wait_until="networkidle")
    pg.wait_for_selector("table.data-table tbody tr", timeout=15000)
    text = pg.locator("section.page").inner_text()
    ok = "运营概览" in pg.title() or "业务模块" in text
    rows = pg.locator("table.data-table tbody tr").count()
    print("overview rows:", rows, "has 水准观测:", "水准观测" in text, "errors:", errors[:2])
    # click 运营概览 nav link is current; click 控制点记 nav then back home
    pg.get_by_role("link", name="控制点记", exact=True).click()
    pg.wait_for_timeout(700)
    print("nav to /control url:", pg.url)
    print("control table has B3:", "B3" in pg.locator("section.page").inner_text())
    ctx.close()
    shutil.rmtree(prof, ignore_errors=True)
    raise SystemExit(0 if rows >= 18 and not errors else 1)
