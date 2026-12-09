import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'leveling'
export const ENTITY = '水准观测'
export const NAME = '水准观测'
export const OPERATION_TERM = "记录观测"
export const FIELDS = ["起点号", "终点号", "高差值", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["起点号", "终点号", "高差值"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"记录观测": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

import { planarDistance } from './control'
import { inspectLevelingEndpoints } from './endpoints'
import { orderIdFor, syncOrders } from './supplement'

/** 计算单一水准段的高差闭合 */
export function singleClosureError(levelingId: number): number | null {
  const lev = listRows('leveling').find(r => Number(r.id) === levelingId)
  if (!lev) return null
  const h = parseFloat(String(lev['高差值']))
  if (isNaN(h)) return null
  const dist = planarDistance(String(lev['起点号']), String(lev['终点号']))
  if (dist === null) return null
  // 容许误差 = sqrt(距离km) * 40mm → 转为米
  const allowable = Math.sqrt(dist / 1000) * 0.04
  return Math.abs(h - allowable)
}

/** 批量计算水准观测累计高差 */
export function cumulativeHeightDiff(): { totalH: number; count: number; maxH: number; minH: number } {
  const rows = listRows('leveling')
  let totalH = 0
  let count = 0
  let maxH = -Infinity
  let minH = Infinity
  for (const r of rows) {
    const h = parseFloat(String(r['高差值']))
    if (!isNaN(h)) {
      totalH += h
      count++
      if (h > maxH) maxH = h
      if (h < minH) minH = h
    }
  }
  return { totalH, count, maxH: count > 0 ? maxH : 0, minH: count > 0 ? minH : 0 }
}

/** 判断水准线路是否闭环 */
export function isClosedLoop(levelingIds: number[]): boolean {
  if (levelingIds.length < 2) return false
  const rows = listRows('leveling').filter(r => levelingIds.includes(Number(r.id)))
  if (rows.length < 2) return false
  const startPts = new Set(rows.map(r => String(r['起点号'])))
  const endPts = new Set(rows.map(r => String(r['终点号'])))
  return [...startPts].some(pt => endPts.has(pt))
}

/** 控制点有效的水准观测 */
export function validControlLeveling(): EntryRow[] {
  const controls = listRows('control')
  const controlPts = new Set(controls.map(c => String(c['点号'])))
  return listRows('leveling').filter(r =>
    controlPts.has(String(r['起点号'])) && controlPts.has(String(r['终点号']))
  )
}

/**
 * 动作守卫：「记录观测」会把记录直接办成「已确认」。
 * 当任一水准端点没有可用坐标（如 B3 在台账、B5 缺失）时，禁止 shortcut 确认，
 * 并同步生成按缺失端点的补测工单，引导到补测工单视图办理。
 * 返回非空字符串表示拒绝原因；返回 null 表示放行。
 */
export function guardAction(row: EntryRow, action: string): string | null {
  if (action !== OPERATION_TERM) return null
  // 延迟引入，避免首屏/领域桶把补测状态机带进不需要的图。
  const report = inspectLevelingEndpoints(row)
  if (report.missing.length === 0) return null
  const missingNames = report.missing.map(ep => ep.point || '（空点号）').join('、')
  const orderIds = report.missing.map(ep => orderIdFor(row, ep.point))
  try {
    syncOrders()
  } catch {
    // 存储不可用时仍给出拦截提示
  }
  return [
    `水准观测 ${report.startPoint}-${report.endPoint} 的端点 ${missingNames} 没有可用坐标，不能直接办成「已确认」。`,
    `已按缺失端点生成待领补测工单 ${orderIds.join('、')}（已可用端点 ${report.available.map(ep => ep.point).join('、') || '无'} 不再派工），`,
    '请在「水准观测 → 补测工单」视图领取工单、补入控制点并经平差领取后再确认。',
  ].join('')
}