#!/usr/bin/env python3
"""Verify custom router links, embedded /calc claim panel, and that the embedded
panel chunk is NOT loaded on the initial /leveling paint."""
import shutil
import tempfile
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4173"
fails = []


def check(name, cond, detail=""):
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f" :: {detail}"))
    if not cond:
        fails.append(name)


with sync_playwright() as p:
    profile = tempfile.mkdtemp(prefix="e2e-embed-", dir="/tmp")
    ctx = p.chromium.launch_persistent_context(
        user_data_dir=profile, executable_path="/usr/bin/chromium", headless=True,
        args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    )
    page = ctx.new_page()
    try:
        # 1) checkpoint on board
        page.goto(f"{BASE}/leveling/supplements", wait_until="networkidle")
        page.get_by_test_id("supplement-board-page").wait_for()
        page.get_by_test_id("load-duplicate-scenario").click()
        page.wait_for_timeout(500)

        # 2) sidebar RouterLink -> /calc (custom history router, no full reload)
        page.get_by_role("link", name="平差计算", exact=True).click()
        page.wait_for_timeout(800)
        check("侧边栏「平差计算」路由到 /calc", page.url.rstrip("/").endswith("/calc"), page.url)
        page.get_by_test_id("calc-embedded-panel").wait_for(timeout=10000)
        check("/calc 内嵌领取面板已挂载", page.get_by_test_id("calc-claim-panel").count() == 1)
        order_id = "SUP-LEVE-38-01-B5"
        page.get_by_test_id(f"claim-adjustment-{order_id}").click()
        page.wait_for_timeout(600)
        check("内嵌面板出现两个采用候选", page.get_by_test_id("adopt-card-SUB-0001").count() == 1
              and page.get_by_test_id("adopt-card-SUB-0002").count() == 1)
        page.get_by_test_id("adopt-SUB-0001").click()
        page.wait_for_timeout(600)
        check("内嵌面板采用后结果坐标=另一组 500126.88",
              "500126.88" in page.get_by_test_id("result-end").inner_text())
        check("内嵌面板另一份 SUB-0002 未采用",
              "未采用" in page.get_by_test_id("calc-adoption-SUB-0002").inner_text())

        # 3) sidebar -> 水准观测, then header RouterLink -> board
        page.get_by_role("link", name="水准观测", exact=True).click()
        page.wait_for_timeout(600)
        check("侧边栏「水准观测」路由到 /leveling", page.url.rstrip("/").endswith("/leveling"), page.url)
        page.get_by_test_id("query").wait_for()
        page.get_by_test_id("open-supplement-board").click()
        page.wait_for_timeout(800)
        check("页头「补测工单视图」链接进入工单视图",
              page.url.rstrip("/").endswith("/leveling/supplements")
              and page.get_by_test_id("supplement-board-page").count() == 1, page.url)

        # 4) fresh profile perf: lazy panel/supplement chunks must not be fetched
        ctx.close()
        shutil.rmtree(profile, ignore_errors=True)
        profile2 = tempfile.mkdtemp(prefix="e2e-perf2-", dir="/tmp")
        ctx2 = p.chromium.launch_persistent_context(
            user_data_dir=profile2, executable_path="/usr/bin/chromium", headless=True,
            args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
        )
        page2 = ctx2.new_page()
        page2.goto(f"{BASE}/leveling", wait_until="networkidle")
        page2.get_by_test_id("query").wait_for(timeout=15000)
        page2.locator(".data-table tbody tr").first.wait_for()
        page2.wait_for_timeout(500)
        info = page2.evaluate("""() => {
          const js = performance.getEntriesByType('resource').filter(e => e.name.endsWith('.js'))
          const sum = js.reduce((a,e)=>a+(e.encodedBodySize||0),0)
          return { sum, names: js.map(e=>e.name.split('/').pop()) }
        }""")
        print("  initial JS chunks:", info["names"])
        print("  encodedSum =", info["sum"])
        check("首屏 encodedSum <= 47000（最终构建）", info["sum"] <= 47000, str(info["sum"]))
        joined = " ".join(info["names"])
        check("首屏未加载 CalcClaimPanel chunk", "CalcClaimPanel" not in joined)
        check("首屏未加载 SupplementBoard chunk", "SupplementBoard" not in joined)
        check("首屏未加载 supplement 状态机 chunk", "supplement-" not in joined)
        check("首屏未加载 domain 桶 chunk", not any(n.startswith("domain-") for n in info["names"]))
        ctx2.close()
        shutil.rmtree(profile2, ignore_errors=True)
    except Exception as e:
        check("脚本无异常", False, repr(e))
        try:
            page.screenshot(path="/workspace/bench/embed-error.png", full_page=True)
        except Exception:
            pass
    finally:
        try:
            ctx.close()
        except Exception:
            pass

print("\nRESULT:", "ALL PASS" if not fails else f"FAILURES={fails}")
raise SystemExit(1 if fails else 0)
