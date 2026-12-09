import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

/**
 * 水准观测端点可用性解析（轻量、同步、首屏可用）。
 *
 * 「可用坐标」要求控制点台账中存在同点号记录、X/Y 均为有效数字且已签认（已确认）。
 * B3 在台账且坐标有效 → 可用；B5 无记录或坐标不可用 → 缺失/不可用，
 * 跨模块分析、查看端点弹窗与补测工单都以这里的结论为准。
 */
export interface EndpointStatus {
  /** 点号（已 trim） */
  point: string
  /** 台账中是否存在该点 */
  inLedger: boolean
  /** 台账原始记录 */
  row?: EntryRow
  /** 台账状态 */
  status: string
  /** 解析出的 X（无效为 null） */
  x: number | null
  /** 解析出的 Y（无效为 null） */
  y: number | null
  /** 坐标值本身是否为有效数字 */
  coordsNumeric: boolean
  /** 是否具备可用于本轮引算的可用坐标（数字 + 已确认） */
  usable: boolean
  /** 控制点登记编号 */
  regNo: string
  /** 不可用原因（可用时为空串） */
  reason: string
}

export function resolveEndpoint(pointNo: unknown): EndpointStatus {
  const point = String(pointNo ?? '').trim()
  const row = listRows('control').find((c) => String(c['点号'] ?? '').trim() === point)
  if (!row) {
    return {
      point,
      inLedger: false,
      status: '',
      x: null,
      y: null,
      coordsNumeric: false,
      usable: false,
      regNo: '',
      reason: '控制点台账中没有该点',
    }
  }
  const x = parseFloat(String(row['X坐标']))
  const y = parseFloat(String(row['Y坐标']))
  const coordsNumeric = Number.isFinite(x) && Number.isFinite(y)
  const status = String(row.status ?? '')
  const regNo = String(row['登记编号'] ?? '')
  let reason = ''
  if (!coordsNumeric) {
    reason = 'X/Y 坐标不是有效数字，没有可用坐标'
  } else if (status !== '已确认') {
    reason = `坐标状态为「${status || '未知'}」，尚未签认`
  }
  return {
    point,
    inLedger: true,
    row,
    status,
    x: coordsNumeric ? x : null,
    y: coordsNumeric ? y : null,
    coordsNumeric,
    usable: coordsNumeric && status === '已确认',
    regNo,
    reason: reason || '坐标已签认，可用于本轮引算',
  }
}

/** 由水准记录登记号 + 缺失端点派生稳定的补测工单 ID（轻量、首屏可用）。 */
export function supplementOrderId(regNo: unknown, levelingId: number, missingPoint: string): string {
  const key = String(regNo ?? '').trim() || `L${Number(levelingId)}`
  return `SUP-${key}-${String(missingPoint ?? '').trim()}`
}

export interface LevelingEndpointReport {
  levelingId: number
  levelingRegNo: string
  startPoint: string
  endPoint: string
  start: EndpointStatus
  end: EndpointStatus
  /** 不可用端点（按起点、终点顺序去重） */
  missing: EndpointStatus[]
  /** 可用端点 */
  available: EndpointStatus[]
  /** 人类可读的缺失说明，例如：水准观测 B3-B5 控制点缺失：B5 无可用坐标 */
  summary: string
}

/** 检查一条水准观测记录的两个端点。 */
export function inspectLevelingEndpoints(lev: EntryRow): LevelingEndpointReport {
  const startPoint = String(lev['起点号'] ?? '').trim()
  const endPoint = String(lev['终点号'] ?? '').trim()
  const start = resolveEndpoint(startPoint)
  const end = resolveEndpoint(endPoint)
  const missing = [start, end].filter((ep) => !ep.usable)
  const available = [start, end].filter((ep) => ep.usable)
  const regNo = String(lev['登记编号'] ?? '')
  let summary: string
  if (missing.length === 0) {
    summary = `水准观测 ${startPoint}-${endPoint} 两端控制点坐标均可用`
  } else {
    const names = missing.map((ep) => ep.point || '（空点号）').join('、')
    const detail = missing
      .map((ep) => `${ep.point || '（空点号）'}：${ep.reason}`)
      .join('；')
    const ledgerNote = available.length
      ? `；${available.map((ep) => `${ep.point} 已在控制点台账（${ep.regNo || ep.status}）`).join('，')}`
      : ''
    summary = `水准观测 ${startPoint}-${endPoint} 控制点缺失：${names} 无可用坐标（${detail}）${ledgerNote}`
  }
  return {
    levelingId: Number(lev.id),
    levelingRegNo: regNo,
    startPoint,
    endPoint,
    start,
    end,
    missing,
    available,
    summary,
  }
}
