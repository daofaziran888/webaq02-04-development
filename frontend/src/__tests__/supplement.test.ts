import { describe, it, expect, beforeEach } from 'vitest'
import { listRows, saveRows, resetRows } from '../data/local-store'
import { resetSupplementState } from '../data/supplement-store'
import {
  syncOrders,
  listBoard,
  acceptOrder,
  claimOrder,
  resumeOrder,
  submitCoordinate,
  verifySubmission,
  recordReading,
  claimAdjustment,
  adoptSubmission,
  startDerivation,
  buildFieldReport,
  loadDuplicateCheckpoint,
  ensureScenarioEntries,
} from '../domain/supplement'
import { guardAction } from '../domain/leveling'
import { inspectLevelingEndpoints } from '../domain/endpoints'
import type { EntryRow } from '../data/types'

/**
 * webaq02 B3-B5 补测工单 / 双组坐标 / 平差唯一领取 关键链路断言。
 * 测试环境为 node：local-store 与 supplement-store 均回退到内存种子。
 */
beforeEach(() => {
  // 重置通用登记存储中本链路涉及的三个模块（种子已含 B3 / LEVE-38-01 / CALC-38-01）
  resetRows('control')
  resetRows('leveling')
  resetRows('calc')
  resetSupplementState()
  ensureScenarioEntries()
})

function leve38(): EntryRow {
  return listRows('leveling').find((r) => String(r['登记编号']) === 'LEVE-38-01')!
}

describe('端点解析与缺失工单派生', () => {
  it('B3 在台账且坐标可用，B5 无记录 → 只列 B5 缺失', () => {
    const report = inspectLevelingEndpoints(leve38())
    expect(report.startPoint).toBe('B3')
    expect(report.endPoint).toBe('B5')
    expect(report.start.usable).toBe(true)
    expect(report.start.x).toBe(500123.456)
    expect(report.start.regNo).toBe('CONT-B3-202609')
    expect(report.end.inLedger).toBe(false)
    expect(report.end.usable).toBe(false)
    expect(report.missing.map((e) => e.point)).toEqual(['B5'])
    expect(report.summary).toContain('B3-B5 控制点缺失')
    expect(report.summary).toContain('B5')
    expect(report.summary).toContain('B3 已在控制点台账')
  })

  it('syncOrders 为 LEVE-38-01 派生 SUP-LEVE-38-01-B5，可领补测项只有 B5', () => {
    const state = syncOrders()
    const order = state.orders.find((o) => o.levelingRegNo === 'LEVE-38-01')!
    expect(order.orderId).toBe('SUP-LEVE-38-01-B5')
    expect(order.missingPoints).toEqual(['B5'])
    expect(order.availablePoints).toEqual(['B3'])
    expect(order.items).toHaveLength(1)
    expect(order.items[0].point).toBe('B5')
    expect(order.status).toBe('待领取')
    // 原记录读数已建档
    expect(state.readings.some((r) => r.orderId === order.orderId && r.kind === '原记录' && r.value === '0.8426')).toBe(true)
  })

  it('重复 sync 不产生重复工单', () => {
    syncOrders()
    const state = syncOrders()
    expect(state.orders.filter((o) => o.levelingRegNo === 'LEVE-38-01')).toHaveLength(1)
  })

  it('guardAction 阻止缺端点记录用「记录观测」直接办成已确认，并生成工单提示', () => {
    const blocked = guardAction(leve38(), '记录观测')
    expect(blocked).toBeTruthy()
    expect(blocked).toContain('B5')
    expect(blocked).toContain('SUP-LEVE-38-01-B5')
    expect(syncOrders().orders.some((o) => o.orderId === 'SUP-LEVE-38-01-B5')).toBe(true)
    // 非该动作不拦截
    expect(guardAction(leve38(), '提交确认')).toBeNull()
  })

  it('两端坐标都可用时 guardAction 放行', () => {
    const controls = listRows('control')
    controls.push({
      id: 99, status: '已确认', pending: false, abnormal: false,
      点号: 'B5', X坐标: '500126.742', Y坐标: '3120458.096',
      登记编号: 'CONT-B5-38-01', 负责人: '陆原', 生效版本: 'x', 附注: 'x',
    })
    saveRows('control', controls)
    expect(guardAction(leve38(), '记录观测')).toBeNull()
  })
})

describe('补测工单办理与落点约束', () => {
  it('班长受理后状态流转，且不能重复受理', () => {
    syncOrders()
    const id = 'SUP-LEVE-38-01-B5'
    const r1 = acceptOrder(id, '赵班长')
    expect(r1.ok).toBe(true)
    expect(r1.data?.status).toBe('已受理')
    expect(r1.data?.acceptedBy).toBe('赵班长')
    const r2 = acceptOrder(id)
    expect(r2.ok).toBe(false)
  })

  it('补测坐标只能落到 B5：对已可用的 B3 提交被拒绝', () => {
    syncOrders()
    acceptOrder('SUP-LEVE-38-01-B5')
    const bad = submitCoordinate('SUP-LEVE-38-01-B5', {
      point: 'B3', regNo: 'CONT-B3-202609', x: 1, y: 2,
      group: '某组', submittedBy: 'x', verified: true,
    })
    expect(bad.ok).toBe(false)
    expect(bad.message).toContain('不能把已有的 B3 再派一次')
  })

  it('接单者恢复办理后可补录欠缺观测，读数进入工单台账', () => {
    syncOrders()
    acceptOrder('SUP-LEVE-38-01-B5', '赵班长')
    const resume = resumeOrder('SUP-LEVE-38-01-B5', '林接')
    expect(resume.ok).toBe(true)
    expect(resume.data?.status).toBe('补测中')
    const rd = recordReading('SUP-LEVE-38-01-B5', { value: '1.2043', observer: '林接', note: '补测后视读数' })
    expect(rd.ok).toBe(true)
    const board = listBoard()
    const readings = board.readingsByOrder['SUP-LEVE-38-01-B5']
    expect(readings.some((r) => r.kind === '补录' && r.value === '1.2043')).toBe(true)
  })
})

describe('双组交坐标与平差唯一领取', () => {
  it('检查点：两份 B5 共用登记号与 B3 依据、数值不同、均已核对，且尚无采用结果', () => {
    const state = loadDuplicateCheckpoint()
    expect(state.claims).toHaveLength(0)
    expect(state.results).toHaveLength(0)
    expect(state.submissions).toHaveLength(2)
    const [a, b] = [...state.submissions].sort((x, y) => x.seq - y.seq)
    expect(a.groupKind).toBe('并行补测组')
    expect(a.group).toContain('另一组')
    expect(b.groupKind).toBe('原班派工')
    expect(b.group).toContain('陆原')
    expect(a.regNo).toBe(b.regNo)
    expect(a.basisPoint).toBe('B3')
    expect(b.basisPoint).toBe('B3')
    expect(a.basisRegNo).toBe(b.basisRegNo)
    expect(a.basisX).toBe(500123.456)
    expect(a.readingRef).toBe('LEVE-38-01')
    expect(a.readingValue).toBe('0.8426')
    expect(a.x).not.toBe(b.x)
    expect(a.y).not.toBe(b.y)
    expect(a.verified && b.verified).toBe(true)
    expect(a.adoption).toBe('待采用')
    expect(b.adoption).toBe('待采用')
    const order = state.orders.find((o) => o.orderId === 'SUP-LEVE-38-01-B5')!
    expect(order.status).toBe('待平差领取')
  })

  it('分支一：领取后采用先交的另一组坐标 → 唯一结果对应该份读数，另一份未采用可查回', () => {
    loadDuplicateCheckpoint()
    const orderId = 'SUP-LEVE-38-01-B5'
    const claim = claimAdjustment(orderId, '沈算')
    expect(claim.ok).toBe(true)
    // 两份候选 → 领取单停在待选定采用
    expect(claim.data?.status).toBe('待选定采用')
    const board0 = listBoard()
    const [first, second] = [...board0.submissionsByOrder[orderId]].sort((a, b) => a.seq - b.seq)

    const adopt = adoptSubmission(claim.data!.claimId, first.submissionId, '沈算')
    expect(adopt.ok).toBe(true)
    const result = adopt.data!
    expect(result.resultId).toMatch(/^ADJ-/)
    expect(result.startPoint).toBe('B3')
    expect(result.startX).toBe(500123.456)
    expect(result.startRegNo).toBe('CONT-B3-202609')
    expect(result.endPoint).toBe('B5')
    expect(result.endX).toBe(first.x)
    expect(result.endY).toBe(first.y)
    expect(result.endRegNo).toBe(first.regNo)
    expect(result.readingRef).toBe('LEVE-38-01')
    expect(result.readingValue).toBe('0.8426')
    expect(result.submissionId).toBe(first.submissionId)

    const board = listBoard()
    expect(board.resultsByOrder[orderId].resultId).toBe(result.resultId)
    const chosen = board.submissionsByOrder[orderId].find((s) => s.submissionId === first.submissionId)!
    const loser = board.submissionsByOrder[orderId].find((s) => s.submissionId === second.submissionId)!
    expect(chosen.adoption).toBe('已采用')
    expect(loser.adoption).toBe('未采用')
    expect(loser.notAdoptedReason).toContain(result.resultId)
    expect(board.stats.adopted).toBe(1)
    expect(board.stats.notAdopted).toBe(1)
    const leveOrder = board.state.orders.find((o) => o.orderId === orderId)!
    expect(leveOrder.status).toBe('已办结')

    // 控制点台账 B5 已写成采用份坐标
    const b5 = listRows('control').find((r) => String(r['点号']) === 'B5')!
    expect(Number(b5['X坐标'])).toBe(first.x)
    expect(Number(b5['Y坐标'])).toBe(first.y)
    expect(String(b5['登记编号'])).toBe(first.regNo)
    expect(b5.status).toBe('已确认')

    // 重复采用另一份被拒绝：一次领取不得发两次有效结果
    const secondAdopt = adoptSubmission(claim.data!.claimId, second.submissionId)
    expect(secondAdopt.ok).toBe(false)
    expect(listBoard().state.results).toHaveLength(1)

    // 重复领取幂等：返回原领取单，不新增 claim/result
    const again = claimAdjustment(orderId, '沈算')
    expect(again.ok).toBe(true)
    expect(again.data?.claimId).toBe(claim.data!.claimId)
    expect(listBoard().state.claims).toHaveLength(1)
    expect(listBoard().state.results).toHaveLength(1)

    // 依这份读数开始本轮引算
    const deriv = startDerivation(result.resultId)
    expect(deriv.ok).toBe(true)
    expect(deriv.data?.derivationNote).toContain('LEVE-38-01')
    expect(deriv.data?.derivationNote).toContain('北岭二组')

    // 外业报告使用先交另一组坐标
    const report = buildFieldReport(orderId)
    expect(report.text).toContain(String(first.x))
    expect(report.text).toContain('北岭二组')
  })

  it('分支二：保留原班派工接续 → 采用原班签认坐标，外业报告使用原班另一份坐标', () => {
    loadDuplicateCheckpoint()
    const orderId = 'SUP-LEVE-38-01-B5'
    const claim = claimAdjustment(orderId)
    const board0 = listBoard()
    const [first, second] = [...board0.submissionsByOrder[orderId]].sort((a, b) => a.seq - b.seq)
    const adopt = adoptSubmission(claim.data!.claimId, second.submissionId, '沈算')
    expect(adopt.ok).toBe(true)
    expect(adopt.data?.endX).toBe(second.x)
    expect(adopt.data?.endY).toBe(second.y)
    expect(adopt.data?.groupKind).toBe('原班派工')

    const board = listBoard()
    const loser = board.submissionsByOrder[orderId].find((s) => s.submissionId === first.submissionId)!
    expect(loser.adoption).toBe('未采用')

    const report = buildFieldReport(orderId)
    expect(report.text).toContain(String(second.x))
    expect(report.text).toContain('陆原')
    expect(report.text).toContain('原班签认的 B5 坐标')
    // 报告不得使用另一组坐标值
    expect(report.text).not.toContain(String(first.x))
  })

  it('唯一已核对提交时，领取即自动采用并发放结果', () => {
    syncOrders()
    const orderId = 'SUP-LEVE-38-01-B5'
    acceptOrder(orderId)
    const sub = submitCoordinate(orderId, {
      point: 'B5', regNo: 'CONT-B5-38-01', x: 500126.9, y: 3120458.3,
      group: '原班（陆原班组）', groupKind: '原班派工', submittedBy: '陆原',
      verified: true, registerControl: true,
    })
    expect(sub.ok).toBe(true)
    const claim = claimAdjustment(orderId)
    expect(claim.ok).toBe(true)
    expect(claim.data?.status).toBe('已采用结果')
    const board = listBoard()
    expect(board.state.results).toHaveLength(1)
    expect(board.resultsByOrder[orderId].endX).toBe(500126.9)
  })

  it('未独立核对的提交不能被采用，核对通过后即可采用', () => {
    syncOrders()
    const orderId = 'SUP-LEVE-38-01-B5'
    acceptOrder(orderId)
    const sub = submitCoordinate(orderId, {
      point: 'B5', regNo: 'CONT-B5-38-01', x: 1, y: 2,
      group: 'g', submittedBy: 'p', verified: false,
    })
    expect(sub.ok).toBe(true)
    const claim = claimAdjustment(orderId)
    expect(claim.data?.status).toBe('待选定采用')
    const board = listBoard()
    const subId = board.submissionsByOrder[orderId][0].submissionId
    expect(adoptSubmission(claim.data!.claimId, subId).ok).toBe(false)
    expect(verifySubmission(subId).ok).toBe(true)
    expect(adoptSubmission(claim.data!.claimId, subId).ok).toBe(true)
  })
})
