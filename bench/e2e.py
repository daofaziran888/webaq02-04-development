#!/usr/bin/env python3
"""End-to-end verification for the B3-B5 supplement workflow + perf budget."""
import json
import os
import shutil
import sys
import tempfile
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4173"
FAILURES = []
PASSES = []


def check(name, cond, detail=""):
    if cond:
        PASSES.append(name)
        print(f"  PASS  {name}")
    else:
        FAILURES.append((name, detail))
        print(f"  FAIL  {name} :: {detail}")


def fresh_context(p, tag):
    profile = tempfile.mkdtemp(prefix=f"e2e-{tag}-", dir="/tmp")
    ctx = p.chromium.launch_persistent_context(
        user_data_dir=profile,
        executable_path="/usr/bin/chromium",
        headless=True,
        args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    )
    page = ctx.new_page()
    return ctx, page, profile


PERF_JS = """() => {
  const entries = performance.getEntriesByType('resource')
  const scripts = entries.filter(e => e.name.endsWith('.js'))
  const sum = (k) => scripts.reduce((a, e) => a + (e[k] || 0), 0)
  return {
    encodedSum: sum('encodedBodySize'),
    transferSum: sum('transferSize'),
    scripts: scripts.map(e => ({ name: e.name.split('/').pop(), encoded: e.encodedBodySize, initiator: e.initiatorType })),
  }
}"""


def measure_perf(page):
    page.goto(f"{BASE}/leveling", wait_until="networkidle")
    page.get_by_test_id("query").wait_for(timeout=15000)
    page.locator(".data-table tbody tr").first.wait_for(timeout=15000)
    page.wait_for_timeout(500)
    return page.evaluate(PERF_JS)


def run_perf_smoke(p):
    print("\n=== Context 1: 性能预算 + 查询/登记/查看端点/跨模块 ===")
    ctx, page, profile = fresh_context(p, "perf")
    try:
        perf = measure_perf(page)
        print(f"  perf encodedSum={perf['encodedSum']} transferSum={perf['transferSum']}")
        for s in perf["scripts"]:
            print(f"    - {s['name']}: {s['encoded']} ({s['initiator']})")
        check("首屏脚本 encodedBodySize 合计 <= 47000", perf["encodedSum"] <= 47000, str(perf["encodedSum"]))
        check("首屏脚本 transferSize 合计 <= 47000（宽松口径）", perf["transferSum"] <= 47000, str(perf["transferSum"]))

        # --- 查询：按起点 B3 过滤，只剩 LEVE-38-01 ---
        page.get_by_test_id("filter-起点号").fill("B3")
        page.get_by_test_id("query").click()
        page.wait_for_timeout(400)
        rows = page.locator(".data-table tbody tr")
        check("查询 B3 后只剩 1 行", rows.count() == 1, f"count={rows.count()}")
        check("查询结果含 LEVE-38-01", "LEVE-38-01" in rows.first.inner_text())
        page.get_by_test_id("reset").click()
        page.wait_for_timeout(400)
        check("重置后恢复 4 行种子水准", page.locator(".data-table tbody tr").count() == 4)

        # --- 登记：打开弹窗并提交一条新观测 ---
        page.get_by_test_id("open-create").click()
        page.get_by_test_id("create-modal").wait_for()
        page.get_by_test_id("create-起点号").fill("E2E-B7")
        page.get_by_test_id("create-终点号").fill("E2E-B8")
        page.get_by_test_id("create-高差值").fill("1.234")
        page.get_by_test_id("submit-create").click()
        page.wait_for_timeout(800)
        check("登记弹窗关闭", page.get_by_test_id("create-modal").count() == 0 or not page.get_by_test_id("create-modal").is_visible())
        page.wait_for_timeout(300)
        check("登记表出现新记录 E2E-B7", "E2E-B7" in page.locator(".data-table").inner_text())

        # --- 查看端点：LEVE-38-01 行 ---
        leve_row = page.locator("tr", has_text="LEVE-38-01").first
        leve_row.get_by_role("button", name="查看端点").click()
        page.get_by_test_id("endpoint-modal").wait_for()
        modal = page.get_by_test_id("endpoint-modal").inner_text()
        check("端点弹窗显示 B3", "B3" in modal)
        check("端点弹窗显示 B5", "B5" in modal)
        check("B3 结论为可用坐标", page.get_by_test_id("modal-endpoint-B3").inner_text().find("可用坐标") >= 0)
        check("B5 结论为无可用坐标", page.get_by_test_id("modal-endpoint-B5").inner_text().find("无可用坐标") >= 0)
        check("弹窗给出缺失摘要含 SUP 工单", "SUP-LEVE-38-01-B5" in page.get_by_test_id("endpoint-missing-hint").inner_text())
        page.get_by_test_id("close-endpoint").click()
        page.wait_for_timeout(200)

        # --- 跨模块分析展开：精确提示 + 工单链接 ---
        page.get_by_test_id("cross-module-panel").locator("summary").click()
        page.get_by_test_id("cross-to-supplement").first.wait_for(timeout=10000)
        panel_text = page.get_by_test_id("cross-module-panel").inner_text()
        check("跨模块提示保留 'B3-B5 控制点缺失'", "B3-B5 控制点缺失" in panel_text)
        check("跨模块提示点明 B5 无可用坐标", "B5" in panel_text and "无可用坐标" in panel_text)
        check("跨模块面板提供补测工单链接", page.get_by_test_id("cross-to-supplement").count() >= 1)

        # --- 守卫：对 LEVE-38-01 点「记录观测」不能直接办成已确认 ---
        leve_row = page.locator("tr", has_text="LEVE-38-01").first
        leve_row.get_by_test_id("action-4-记录观测").click()
        page.wait_for_timeout(500)
        footer = page.locator(".page-foot").inner_text()
        check("缺端点时记录观测被拦截并提示工单", "SUP-LEVE-38-01-B5" in footer and "不能直接办成" in footer, footer[:200])
        leve_row2 = page.locator("tr", has_text="LEVE-38-01").first
        check("LEVE-38-01 状态仍为待确认", "待确认" in leve_row2.inner_text())
    except Exception as e:
        check("Context1 无异常", False, repr(e))
        try:
            page.screenshot(path="/workspace/bench/ctx1-error.png", full_page=True)
        except Exception:
            pass
    finally:
        ctx.close()
        shutil.rmtree(profile, ignore_errors=True)


def run_happy_path(p):
    print("\n=== Context 2: 单组补测 happy path（受理→接单→提交→补录→平差领取→引算→报告）===")
    ctx, page, profile = fresh_context(p, "happy")
    try:
        page.goto(f"{BASE}/leveling/supplements", wait_until="networkidle")
        page.get_by_test_id("supplement-board-page").wait_for()
        order_id = "SUP-LEVE-38-01-B5"
        card = page.get_by_test_id(f"order-card-{order_id}")
        card.wait_for(timeout=10000)
        check("工单卡片展示原水准单 LEVE-38-01", "LEVE-38-01" in card.inner_text())
        check("展示起点 B3 且可用", page.get_by_test_id("endpoint-usable-B3").inner_text().find("可用坐标") >= 0)
        check("展示终点 B5 且无可用", page.get_by_test_id("endpoint-usable-B5").inner_text().find("无可用坐标") >= 0)
        check("可领补测项只有 B5", page.get_by_test_id("supplement-item-B5").count() == 1)
        check("不存在 B3 补测项", page.get_by_test_id("supplement-item-B3").count() == 0)
        check("按缺失端点分组标题为 B5", page.get_by_test_id("missing-group-B5").count() == 1)

        page.get_by_test_id(f"accept-order-{order_id}").click()
        page.wait_for_timeout(300)
        check("班长受理后状态=已受理", card.get_by_test_id("order-status").inner_text() == "已受理",
              card.get_by_test_id("order-status").inner_text())

        page.get_by_test_id(f"resume-order-{order_id}").click()
        page.wait_for_timeout(300)
        check("接单者恢复后状态=补测中", card.get_by_test_id("order-status").inner_text() == "补测中")

        page.get_by_test_id(f"toggle-submit-{order_id}").click()
        form = page.get_by_test_id(f"submit-form-{order_id}")
        form.wait_for()
        check("登记号默认共用 CONT-B5-38-01", form.get_by_test_id("submit-regno").input_value() == "CONT-B5-38-01")
        form.get_by_test_id("submit-x").fill("500126.742")
        form.get_by_test_id("submit-y").fill("3120458.096")
        form.get_by_test_id("submit-group").fill("原班（陆原班组）")
        form.get_by_test_id("submit-by").fill("陆原")
        # verified 默认勾选；register 不勾，留给平差采用落台账
        page.get_by_test_id(f"submit-coordinate-{order_id}").click()
        page.wait_for_timeout(500)
        sub_card = page.get_by_test_id("submission-card-SUB-0001")
        sub_card.wait_for(timeout=5000)
        check("提交后出现 SUB-0001 且待采用", "待平差采用" in sub_card.inner_text())
        check("提交卡片含 B3 起算依据", "CONT-B3-202609" in sub_card.inner_text())
        check("提交卡片含读数 LEVE-38-01=0.8426", "LEVE-38-01 = 0.8426" in sub_card.inner_text())

        # 补录观测
        page.get_by_test_id(f"toggle-reading-{order_id}").click()
        page.get_by_test_id("reading-value").fill("1.2043")
        page.get_by_test_id(f"record-reading-{order_id}").click()
        page.wait_for_timeout(400)
        check("补录读数 1.2043 显示", "1.2043" in card.locator(".reading-rows").inner_text())

        # 去平差领取核对
        page.goto(f"{BASE}/calc/claims", wait_until="networkidle")
        page.get_by_test_id("calc-claims-page").wait_for()
        claim_btn = page.get_by_test_id(f"claim-adjustment-{order_id}")
        claim_btn.click()
        page.wait_for_timeout(600)
        result_panel = page.locator("[data-testid^='result-panel-']")
        result_panel.wait_for(timeout=8000)
        rid = result_panel.get_attribute("data-testid").replace("result-panel-", "")
        check("唯一提交领取即自动采用，产生结果", rid.startswith("ADJ-"), rid)
        check("结果起点 B3+坐标", "B3" in page.get_by_test_id("result-start").inner_text() and "500123.456" in page.get_by_test_id("result-start").inner_text())
        check("结果终点 B5+采用坐标", "B5" in page.get_by_test_id("result-end").inner_text() and "500126.742" in page.get_by_test_id("result-end").inner_text())
        check("结果登记号 CONT-B5-38-01", "CONT-B5-38-01" in page.get_by_test_id("result-end").inner_text())
        check("结果读数对应 LEVE-38-01", "LEVE-38-01 = 0.8426" in page.get_by_test_id("result-reading").inner_text())
        check("结果提交对应 SUB-0001/原班", "SUB-0001" in page.get_by_test_id("result-submission").inner_text() and "原班" in page.get_by_test_id("result-submission").inner_text())

        page.get_by_test_id(f"start-derivation-{rid}").click()
        page.wait_for_timeout(300)
        deriv = page.get_by_test_id("derivation-note").inner_text()
        check("引算说明依读数并含起终点", "LEVE-38-01" in deriv and "B3" in deriv and "B5" in deriv, deriv[:160])

        page.get_by_test_id(f"calc-field-report-btn-{order_id}").click()
        page.wait_for_timeout(300)
        report = page.get_by_test_id(f"calc-field-report-{order_id}").inner_text()
        check("外业报告使用原班坐标", "500126.742" in report and "陆原" in report and "原班签认的 B5 坐标" in report)

        # 幂等：再次领取不产生第二结果
        page.get_by_test_id(f"claim-adjustment-{order_id}").click()
        page.wait_for_timeout(400)
        state = page.evaluate("() => JSON.parse(localStorage.getItem('survey-field-desk:supplement-state:v1') || '{}')")
        check("localStorage 中 claims 恰好 1 条", len(state.get("claims", [])) == 1, str(len(state.get("claims", []))))
        check("localStorage 中 results 恰好 1 条", len(state.get("results", [])) == 1, str(len(state.get("results", []))))

        # 刷新后状态仍在
        page.reload(wait_until="networkidle")
        page.get_by_test_id("calc-claims-page").wait_for()
        check("刷新后结果面板仍在", page.locator("[data-testid^='result-panel-']").count() == 1)

        # 控制点台账 B5 已由采用写入
        page.goto(f"{BASE}/control", wait_until="networkidle")
        page.get_by_test_id("row-4").wait_for()
        ctrl_text = page.locator("section.page").inner_text()
        check("控制点台账出现 B5 且坐标为采用值", "B5" in ctrl_text and "500126.742" in ctrl_text and "CONT-B5-38-01" in ctrl_text)
    except Exception as e:
        check("Context2 无异常", False, repr(e))
        try:
            page.screenshot(path="/workspace/bench/ctx2-error.png", full_page=True)
        except Exception:
            pass
    finally:
        ctx.close()
        shutil.rmtree(profile, ignore_errors=True)


def run_duplicate_branch(p, branch):
    print(f"\n=== Context 3-{branch}: 双组交坐标检查点 → 采用{'先交另一组(A)' if branch=='A' else '原班(B)'} ===")
    ctx, page, profile = fresh_context(p, f"dup-{branch}")
    try:
        page.goto(f"{BASE}/leveling/supplements", wait_until="networkidle")
        page.get_by_test_id("supplement-board-page").wait_for()
        page.get_by_test_id("load-duplicate-scenario").click()
        page.wait_for_timeout(600)
        order_id = "SUP-LEVE-38-01-B5"
        card = page.get_by_test_id(f"order-card-{order_id}")
        card.wait_for()
        txt = card.inner_text()
        check("检查点载入两份提交", page.get_by_test_id("submission-card-SUB-0001").count() == 1 and
              page.get_by_test_id("submission-card-SUB-0002").count() == 1)
        check("两份共用 B5 登记号 CONT-B5-38-01", txt.count("CONT-B5-38-01") >= 2)
        check("两份共用 B3 起算依据", "CONT-B3-202609" in txt and "本轮 B3 起算依据" in txt)
        check("两份坐标值不同", "500126.88" in txt and "500126.742" in txt)
        check("检查点尚无领取记录", page.get_by_test_id("claim-record-CLM-0001").count() == 0
              and page.locator("[data-testid^='claim-record-']").count() == 0)

        page.goto(f"{BASE}/calc/claims", wait_until="networkidle")
        page.get_by_test_id("calc-claims-page").wait_for()
        page.get_by_test_id(f"claim-adjustment-{order_id}").click()
        page.wait_for_timeout(600)
        check("领取后出现两个采用候选卡", page.get_by_test_id("adopt-card-SUB-0001").count() == 1 and
              page.get_by_test_id("adopt-card-SUB-0002").count() == 1)
        claim_text = page.locator("[data-testid^='claim-record-']").first.inner_text()
        check("领取单状态=待选定采用（未指定组别）", "待选定采用" in claim_text)

        adopt_id = "SUB-0001" if branch == "A" else "SUB-0002"
        expected_x = "500126.88" if branch == "A" else "500126.742"
        expected_group = "北岭二组" if branch == "A" else "陆原"
        other_x = "500126.742" if branch == "A" else "500126.88"
        page.get_by_test_id(f"adopt-{adopt_id}").click()
        page.wait_for_timeout(600)

        result_panel = page.locator("[data-testid^='result-panel-']")
        result_panel.wait_for(timeout=8000)
        rid = result_panel.get_attribute("data-testid").replace("result-panel-", "")
        end_text = page.get_by_test_id("result-end").inner_text()
        sub_text = page.get_by_test_id("result-submission").inner_text()
        check(f"结果终点坐标对应真正受理的 {adopt_id}", expected_x in end_text and adopt_id in sub_text, end_text + " | " + sub_text)
        check("结果起点始终是 B3 依据", "B3" in page.get_by_test_id("result-start").inner_text() and "500123.456" in page.get_by_test_id("result-start").inner_text())
        check("结果读数为 LEVE-38-01/0.8426", "LEVE-38-01 = 0.8426" in page.get_by_test_id("result-reading").inner_text())

        # 另一份的未采用状态可查回
        loser_id = "SUB-0002" if branch == "A" else "SUB-0001"
        loser_badge = page.get_by_test_id(f"calc-adoption-{loser_id}").inner_text()
        check(f"另一份 {loser_id} 显示未采用", "未采用" in loser_badge, loser_badge)
        reason = page.get_by_test_id(f"not-adopted-reason").first.inner_text()
        check("未采用说明含唯一结果号", rid in reason, reason[:160])
        winner_badge = page.get_by_test_id(f"calc-adoption-{adopt_id}").inner_text()
        check("采用份显示本次已采用", "已采用" in winner_badge, winner_badge)

        # 存储不变量：一单一结果
        state = page.evaluate("() => JSON.parse(localStorage.getItem('survey-field-desk:supplement-state:v1') || '{}')")
        check("claims=1", len(state.get("claims", [])) == 1)
        check("results=1", len(state.get("results", [])) == 1)
        check("结果采用的 submission 正确", state["results"][0]["submissionId"] == adopt_id)
        adoption_map = {s["submissionId"]: s["adoption"] for s in state.get("submissions", [])}
        check("两份提交采用状态一正一误", adoption_map.get(adopt_id) == "已采用" and adoption_map.get(loser_id) == "未采用",
              json.dumps(adoption_map, ensure_ascii=False))

        # 引算 + 外业报告口径
        page.get_by_test_id(f"start-derivation-{rid}").click()
        page.wait_for_timeout(300)
        deriv = page.get_by_test_id("derivation-note").inner_text()
        check("引算使用所选份坐标与读数", expected_x in deriv and "LEVE-38-01" in deriv)
        page.get_by_test_id(f"calc-field-report-btn-{order_id}").click()
        page.wait_for_timeout(300)
        report = page.get_by_test_id(f"calc-field-report-{order_id}").inner_text()
        check(f"外业报告使用{'另一组先交' if branch=='A' else '原班'}坐标 {expected_x}", expected_x in report and expected_group in report, report[:300])
        check("外业报告不包含未采用份坐标", other_x not in report)

        # 刷新持久化
        page.reload(wait_until="networkidle")
        page.get_by_test_id("calc-claims-page").wait_for()
        check("刷新后唯一结果仍对应所选份", expected_x in page.get_by_test_id("result-end").inner_text())
        check("刷新后另一份仍为未采用", "未采用" in page.get_by_test_id(f"calc-adoption-{loser_id}").inner_text())
    except Exception as e:
        check(f"Context3-{branch} 无异常", False, repr(e))
        try:
            page.screenshot(path=f"/workspace/bench/ctx3-{branch}-error.png", full_page=True)
        except Exception:
            pass
    finally:
        ctx.close()
        shutil.rmtree(profile, ignore_errors=True)


def main():
    with sync_playwright() as p:
        run_perf_smoke(p)
        run_happy_path(p)
        run_duplicate_branch(p, "A")
        run_duplicate_branch(p, "B")
    print("\n" + "=" * 60)
    print(f"PASSED {len(PASSES)} / FAILED {len(FAILURES)}")
    if FAILURES:
        for name, detail in FAILURES:
            print(f"  ✗ {name} :: {detail}")
        sys.exit(1)
    print("ALL E2E CHECKS PASSED")


if __name__ == "__main__":
    main()
