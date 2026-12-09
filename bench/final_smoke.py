import shutil, tempfile
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    prof = tempfile.mkdtemp(prefix="final-", dir="/tmp")
    ctx = p.chromium.launch_persistent_context(
        user_data_dir=prof, executable_path="/usr/bin/chromium", headless=True,
        args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"])
    pg = ctx.new_page()
    pg.goto("http://127.0.0.1:4173/leveling", wait_until="networkidle")
    pg.get_by_test_id("query").wait_for(timeout=15000)
    pg.locator(".data-table tbody tr").first.wait_for()
    pg.wait_for_timeout(400)
    perf = pg.evaluate("""() => {
      const js = performance.getEntriesByType('resource').filter(e => e.name.endsWith('.js'));
      return js.reduce((a,e)=>a+(e.encodedBodySize||0),0);
    }""")
    print("encodedSum =", perf, "->", "OK" if perf <= 47000 else "OVER")
    stable = pg.get_by_test_id("view-endpoints")
    print("stable view-endpoints matches:", stable.count())
    stable.click()
    pg.get_by_test_id("endpoint-modal").wait_for()
    hint = pg.get_by_test_id("endpoint-missing-hint").inner_text()
    print("modal hint has SUP id:", "SUP-LEVE-38-01-B5" in hint)
    print("modal B3 usable:", "可用坐标" in pg.get_by_test_id("modal-endpoint-B3").inner_text())
    print("modal B5 missing:", "无可用坐标" in pg.get_by_test_id("modal-endpoint-B5").inner_text())
    ctx.close()
    shutil.rmtree(prof, ignore_errors=True)
    raise SystemExit(0 if perf <= 47000 and stable.count() == 1 else 1)
