import shutil, tempfile
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    prof = tempfile.mkdtemp(prefix="dev-", dir="/tmp")
    ctx = p.chromium.launch_persistent_context(user_data_dir=prof, executable_path="/usr/bin/chromium",
        headless=True, args=["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"])
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto("http://127.0.0.1:5173/leveling/supplements", wait_until="networkidle")
    pg.get_by_test_id("supplement-board-page").wait_for(timeout=20000)
    pg.get_by_test_id(f"order-card-SUP-LEVE-38-01-B5").wait_for(timeout=20000)
    pg.get_by_test_id("load-duplicate-scenario").click()
    pg.wait_for_timeout(800)
    pg.goto("http://127.0.0.1:5173/calc/claims", wait_until="networkidle")
    pg.get_by_test_id("calc-claims-page").wait_for(timeout=20000)
    pg.get_by_test_id("claim-adjustment-SUP-LEVE-38-01-B5").click()
    pg.wait_for_timeout(800)
    pg.get_by_test_id("adopt-SUB-0002").click()
    pg.wait_for_timeout(800)
    ok = "500126.742" in pg.get_by_test_id("result-end").inner_text()
    print("dev duplicate branch-B adopt ok:", ok)
    print("pageerrors:", errors[:3])
    ctx.close(); shutil.rmtree(prof, ignore_errors=True)
    raise SystemExit(0 if ok and not errors else 1)
