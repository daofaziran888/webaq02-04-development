import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { inspectLevelingEndpoints, resolveEndpoint, supplementOrderId } from './endpoints'
import {
  getSupplementState,
  nextId,
  nowStamp,
  resetSupplementState,
  saveSupplementState,
  SUPPLEMENT_STORAGE_KEY,
  type AdjustmentClaim,
  type AdjustmentResult,
  type CoordinateSubmission,
  type EndpointSnapshot,
  type ObservationReading,
  type SupplementOrder,
  type SupplementState,
} from '@/data/supplement-store'

export interface SupplementResult<T = unknown> {
  ok: boolean
  message: string
  data?: T
}

/* ------------------------------------------------------------------ */
/* 工单派生：水准记录 + 控制点台账 → 按缺失端点的补测工单              */
/* ------------------------------------------------------------------ */

export function orderIdFor(lev: EntryRow, missingPoint: string): string {
  return supplementOrderId(lev['登记编号'], Number(lev.id), missingPoint)
}

function snapshotFromEndpoint(ep: ReturnType<typeof resolveEndpoint>): EndpointSnapshot {
  return {
    point: ep.point,
    role: '终点',
    inLedger: ep.inLedger,
    usable: ep.usable,
    status: ep.status,
    x: ep.x,
    y: ep.y,
    regNo: ep.regNo,
    reason: ep.reason,
  }
}

/** 由一条水准记录与一个缺失端点构造工单（不落盘）。 */
export function buildOrder(lev: EntryRow, missingPoint: string): SupplementOrder {
  const report = inspectLevelingEndpoints(lev)
  const roleOf = (point: string): EndpointSnapshot['role'] =>
    report.startPoint === point ? '起点' : '终点'
  const endpoints: EndpointSnapshot[] = [report.start, report.end].map((ep) => ({
    ...snapshotFromEndpoint(ep),
    role: roleOf(ep.point),
  }))
  const availablePoints = report.available.map((ep) => ep.point)
  const orderId = orderIdFor(lev, missingPoint)
  const suffix = String(lev['登记编号'] ?? `L${lev.id}`).replace(/^LEVE-/, '')
  const calc = listRows('calc').find((c) =>
    String(c['项目编号'] ?? '').replace('CALC-', 'LEVE-') === String(lev['登记编号'] ?? ''),
  )
  return {
    orderId,
    sourceModule: 'leveling',
    sourceId: Number(lev.id),
    levelingRegNo: String(lev['登记编号'] ?? ''),
    owner: String(lev['负责人'] ?? ''),
    startPoint: report.startPoint,
    endPoint: report.endPoint,
    endpoints,
    missingPoints: [missingPoint],
    availablePoints,
    items: [
      {
        itemId: `ITEM-${orderId}-${missingPoint}`,
        point: missingPoint,
        kind: '控制点补测',
        title: `${missingPoint} 控制点坐标补测（签认合格坐标 + 本轮起算依据）`,
        status: '可领取',
      },
    ],
    status: '待领取',
    createdAt: nowStamp(),
    calcRegNo: calc ? String(calc['项目编号'] ?? calc['登记编号'] ?? '') : undefined,
  }
}

/**
 * 扫描全部水准记录，把缺失端点同步为补测工单（已存在的工单保留办理状态，
 * 只刷新端点快照）。同时为每张工单补一条「原记录读数」。
 */
export function syncOrders(): SupplementState {
  const state = getSupplementState()
  const levelings = listRows('leveling')
  for (const lev of levelings) {
    const report = inspectLevelingEndpoints(lev)
    for (const missing of report.missing) {
      const orderId = orderIdFor(lev, missing.point)
      const existing = state.orders.find((o) => o.orderId === orderId)
      if (!existing) {
        state.orders.push(buildOrder(lev, missing.point))
      } else {
        // 刷新台账快照（例如补入控制点后可用状态变化），但保留流程字段。
        const fresh = buildOrder(lev, missing.point)
        existing.endpoints = fresh.endpoints
        existing.startPoint = fresh.startPoint
        existing.endPoint = fresh.endPoint
        existing.availablePoints = fresh.availablePoints
        existing.calcRegNo = fresh.calcRegNo
        existing.owner = fresh.owner || existing.owner
        // 同步补测项集合（按 point 保留已受理/已提交状态）
        for (const freshItem of fresh.items) {
          const oldItem = existing.items.find((i) => i.itemId === freshItem.itemId || i.point === freshItem.point)
          if (oldItem) {
            oldItem.title = freshItem.title
            if (oldItem.status === '可领取') oldItem.status = freshItem.status
          } else {
            existing.items.push(freshItem)
          }
        }
      }
      ensureOriginalReading(state, orderId, lev, report)
    }
  }
  saveSupplementState(state)
  return state
}

function ensureOriginalReading(
  state: SupplementState,
  orderId: string,
  lev: EntryRow,
  report: ReturnType<typeof inspectLevelingEndpoints>,
): void {
  const regNo = String(lev['登记编号'] ?? '')
  const exists = state.readings.some((r) => r.orderId === orderId && r.kind === '原记录')
  if (exists) return
  const reading: ObservationReading = {
    readingId: `RD-ORIG-${orderId}`,
    orderId,
    levelingRegNo: regNo,
    point: `${report.startPoint}→${report.endPoint}`,
    value: String(lev['高差值'] ?? ''),
    kind: '原记录',
    observer: String(lev['负责人'] ?? ''),
    recordedAt: '',
    note: '水准原记录高差值（该次补测所依据的读数）',
  }
  state.readings.push(reading)
}

export function getOrder(orderId: string): SupplementOrder | undefined {
  return getSupplementState().orders.find((o) => o.orderId === orderId)
}

/* ------------------------------------------------------------------ */
/* 工单办理：班长受理 → 接单者领取/恢复 → 提交坐标 → 补录观测           */
/* ------------------------------------------------------------------ */

/** 班长完成补测受理（尚未出发）。落点只能是缺失端点。 */
export function acceptOrder(orderId: string, operator = '赵班长（班长）', at?: string): SupplementResult<SupplementOrder> {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  if (!order) return { ok: false, message: `没有找到补测工单 ${orderId}` }
  if (order.status !== '待领取') {
    return { ok: false, message: `工单 ${orderId} 当前状态为「${order.status}」，受理只能进行一次` }
  }
  const stamp = at ?? nowStamp()
  order.status = '已受理'
  order.acceptedBy = operator
  order.acceptedAt = stamp
  for (const item of order.items) {
    if (item.status === '可领取') {
      item.status = '已受理'
      item.acceptedBy = operator
      item.acceptedAt = stamp
    }
  }
  saveSupplementState(state)
  const onlyMissing = order.missingPoints.join('、')
  const skipped = order.availablePoints.length
    ? `；已在控制点台账的 ${order.availablePoints.join('、')} 不重复派工`
    : ''
  return {
    ok: true,
    message: `班长已受理工单 ${orderId}：本轮补测只落 ${onlyMissing}${skipped}，可安排外业。`,
    data: order,
  }
}

/** 接手人/接单者领取待领工单。 */
export function claimOrder(orderId: string, operator = '林接（接单者）', at?: string): SupplementResult<SupplementOrder> {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  if (!order) return { ok: false, message: `没有找到补测工单 ${orderId}` }
  if (order.status === '已办结') return { ok: false, message: `工单 ${orderId} 已办结` }
  if (order.status === '补测中' && order.claimant) {
    return { ok: true, message: `工单 ${orderId} 已由 ${order.claimant} 领取办理`, data: order }
  }
  const stamp = at ?? nowStamp()
  order.claimant = operator
  order.claimedAt = order.claimedAt ?? stamp
  order.status = '补测中'
  for (const item of order.items) {
    if (item.status === '可领取' || item.status === '已受理') {
      item.status = '补测中'
      item.assignee = operator
    }
  }
  saveSupplementState(state)
  return {
    ok: true,
    message: `接单者 ${operator} 已领取工单 ${orderId}：原水准单 ${order.levelingRegNo}（${order.startPoint}-${order.endPoint}）对应补测点 ${order.missingPoints.join('、')}，起算依据 ${order.availablePoints.join('、') || order.startPoint}。`,
    data: order,
  }
}

/** 接单者恢复办理（班长已受理、期间发生并行测量后回到原班派工接续）。 */
export function resumeOrder(orderId: string, operator = '林接（接单者）', at?: string): SupplementResult<SupplementOrder> {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  if (!order) return { ok: false, message: `没有找到补测工单 ${orderId}` }
  if (order.status === '待领取') return claimOrder(orderId, operator, at)
  if (order.status === '已办结') return { ok: false, message: `工单 ${orderId} 已办结，不能恢复` }
  const stamp = at ?? nowStamp()
  order.claimant = operator
  order.claimedAt = order.claimedAt ?? stamp
  order.resumedAt = stamp
  order.status = '补测中'
  for (const item of order.items) {
    if (item.status === '已受理' || item.status === '可领取') {
      item.status = '补测中'
      item.assignee = operator
    }
  }
  saveSupplementState(state)
  return {
    ok: true,
    message: `接单者 ${operator} 已恢复办理 ${orderId}：可核对原任务对应点 ${order.missingPoints.join('、')} 与本轮 ${order.availablePoints.join('、')} 起算依据，并继续补录欠缺观测。`,
    data: order,
  }
}

export interface CoordinateInput {
  point: string
  regNo: string
  x: number | string
  y: number | string
  group: string
  groupKind?: CoordinateSubmission['groupKind']
  submittedBy: string
  readingRef?: string
  readingValue?: string
  signed?: boolean
  qualified?: boolean
  verified?: boolean
  verifiedBy?: string
  registerControl?: boolean
  at?: string
}

/** 某一组提交签认合格的 B5 坐标与读数。规则：只能补工单缺失端点，已可用端点不得再派。 */
export function submitCoordinate(orderId: string, input: CoordinateInput): SupplementResult<CoordinateSubmission> {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  if (!order) return { ok: false, message: `没有找到补测工单 ${orderId}` }
  if (order.status === '待领取') {
    return { ok: false, message: '工单尚待领取/受理，请先由班长受理或接单者领取后再提交坐标' }
  }
  if (order.status === '已办结') {
    return { ok: false, message: `工单 ${orderId} 已办结，补测结果已被领取采用` }
  }
  const point = String(input.point ?? '').trim()
  if (!point) return { ok: false, message: '请填写补测点号' }
  if (order.availablePoints.includes(point)) {
    return {
      ok: false,
      message: `补测只能落到缺失端点 ${order.missingPoints.join('、')}；${point} 已在控制点台账且坐标可用，不能把已有的 ${point} 再派一次。`,
    }
  }
  if (!order.missingPoints.includes(point)) {
    return { ok: false, message: `${point} 不是工单 ${orderId} 的缺失端点（缺失：${order.missingPoints.join('、')}）` }
  }
  const regNo = String(input.regNo ?? '').trim()
  if (!regNo) return { ok: false, message: '请填写该 B5 的控制点登记号（并行各组须使用同一个登记号）' }
  const x = typeof input.x === 'number' ? input.x : parseFloat(String(input.x))
  const y = typeof input.y === 'number' ? input.y : parseFloat(String(input.y))
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, message: '坐标 X/Y 必须是有效数字' }

  // 起算依据取工单上的可用端点（B3）快照
  const basis = order.endpoints.find((ep) => ep.usable) ?? order.endpoints.find((ep) => ep.role === '起点')
  if (!basis || basis.x === null || basis.y === null) {
    return { ok: false, message: '工单缺少可用的起算依据点（如 B3），无法登记本次补测依据' }
  }
  const lev = listRows('leveling').find((r) => Number(r.id) === order.sourceId)
  const readingRef = String(input.readingRef ?? order.levelingRegNo ?? '').trim() || order.levelingRegNo
  const readingValue = String(input.readingValue ?? (lev ? String(lev['高差值'] ?? '') : '')).trim()

  const orderSubs = state.submissions.filter((s) => s.orderId === orderId)
  const seq = orderSubs.length + 1
  const submission: CoordinateSubmission = {
    submissionId: nextId(state, 'SUB'),
    orderId,
    point,
    regNo,
    basisPoint: basis.point,
    basisRegNo: basis.regNo,
    basisX: basis.x,
    basisY: basis.y,
    basisRef: `${order.levelingRegNo} 本轮 ${basis.point} 起算依据`,
    x,
    y,
    group: String(input.group ?? '补测组').trim(),
    groupKind: input.groupKind ?? '并行补测组',
    submittedBy: String(input.submittedBy ?? '').trim() || '外业补测组',
    submittedAt: input.at ?? nowStamp(),
    signed: input.signed ?? true,
    qualified: input.qualified ?? true,
    verified: input.verified ?? false,
    verifiedBy: input.verifiedBy,
    readingRef,
    readingValue,
    seq,
    adoption: '待采用',
    registeredControl: false,
  }
  state.submissions.push(submission)
  for (const item of order.items) {
    if (item.point === point && item.status === '补测中') item.status = '已提交'
  }
  if (input.registerControl) {
    upsertControlFromSubmission(submission)
    submission.registeredControl = true
    for (const item of order.items) {
      if (item.point === point) item.status = '已补入台账'
    }
  }
  saveSupplementState(state)
  return {
    ok: true,
    message: `已登记 ${submission.group} 提交的 ${point} 签认坐标（${regNo}，序号 ${seq}），依据 ${basis.point}（${basis.regNo}）与读数 ${readingRef}=${readingValue || '—'}；当前尚无平差采用结果。`,
    data: submission,
  }
}

/** 对某份提交做独立核对（两份 B5 都可独立核对通过、对本次适用）。 */
export function verifySubmission(submissionId: string, operator = '内业核对员', at?: string): SupplementResult<CoordinateSubmission> {
  const state = getSupplementState()
  const sub = state.submissions.find((s) => s.submissionId === submissionId)
  if (!sub) return { ok: false, message: `没有找到坐标提交 ${submissionId}` }
  if (sub.adoption === '未采用') return { ok: false, message: '该提交已标记未采用，不能再核对' }
  sub.verified = true
  sub.verifiedBy = operator
  sub.verifiedAt = at ?? nowStamp()
  saveSupplementState(state)
  return { ok: true, message: `提交 ${submissionId}（${sub.group}，${sub.point} ${sub.regNo}）已独立核对：坐标合格、对本轮 ${sub.basisPoint} 起算与 ${sub.readingRef} 读数适用。`, data: sub }
}

/** 把某份提交的坐标补入控制点台账（按点号/登记号 upsert，状态已确认）。 */
export function registerControlFromSubmission(submissionId: string): SupplementResult<CoordinateSubmission> {
  const state = getSupplementState()
  const sub = state.submissions.find((s) => s.submissionId === submissionId)
  if (!sub) return { ok: false, message: `没有找到坐标提交 ${submissionId}` }
  upsertControlFromSubmission(sub)
  sub.registeredControl = true
  const order = state.orders.find((o) => o.orderId === sub.orderId)
  if (order) {
    for (const item of order.items) if (item.point === sub.point) item.status = '已补入台账'
  }
  saveSupplementState(state)
  return {
    ok: true,
    message: `已将 ${sub.group} 的 ${sub.point} 坐标（${sub.x}, ${sub.y}，登记号 ${sub.regNo}）补入控制点台账并签认。`,
    data: sub,
  }
}

function upsertControlFromSubmission(sub: CoordinateSubmission): EntryRow {
  const rows = listRows('control')
  const idx = rows.findIndex((r) => String(r['点号']) === sub.point || String(r['登记编号']) === sub.regNo)
  const base: EntryRow = {
    id: idx >= 0 ? Number(rows[idx].id) : Math.max(0, ...rows.map((r) => Number(r.id) || 0)) + 1,
    status: '已确认',
    pending: false,
    abnormal: false,
    点号: sub.point,
    X坐标: String(sub.x),
    Y坐标: String(sub.y),
    登记编号: sub.regNo,
    负责人: sub.submittedBy,
    生效版本: `${sub.group}签认坐标`,
    附注: `补测工单 ${sub.orderId}；起算依据 ${sub.basisPoint}(${sub.basisRegNo},${sub.basisX},${sub.basisY})；读数 ${sub.readingRef}=${sub.readingValue || '—'}；提交 ${sub.submissionId}`,
  }
  if (idx >= 0) {
    rows[idx] = { ...rows[idx], ...base, id: rows[idx].id }
  } else {
    rows.push(base)
  }
  saveRows('control', rows)
  return base
}

/** 接单者继续补录欠缺的观测读数。 */
export function recordReading(orderId: string, input: { value: string; observer?: string; note?: string; point?: string; at?: string }): SupplementResult<ObservationReading> {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  if (!order) return { ok: false, message: `没有找到补测工单 ${orderId}` }
  if (order.status === '已办结') return { ok: false, message: '工单已办结，不能再补录观测' }
  const value = String(input.value ?? '').trim()
  if (!value) return { ok: false, message: '请填写补录读数/高差值' }
  const reading: ObservationReading = {
    readingId: nextId(state, 'RD'),
    orderId,
    levelingRegNo: order.levelingRegNo,
    point: String(input.point ?? `${order.startPoint}→${order.endPoint}`).trim(),
    value,
    kind: '补录',
    observer: String(input.observer ?? order.claimant ?? '接单者').trim(),
    recordedAt: input.at ?? nowStamp(),
    note: input.note ?? '接单者恢复办理后补录的欠缺观测',
  }
  state.readings.push(reading)
  saveSupplementState(state)
  return { ok: true, message: `已为 ${order.levelingRegNo} 补录观测读数 ${value}（${reading.readingId}），与原记录读数一并可查。`, data: reading }
}

/* ------------------------------------------------------------------ */
/* 平差领取与采用：同一待确认水准单只领一次，只产生一份有效结果          */
/* ------------------------------------------------------------------ */

/**
 * 平差经办打开同一个待确认水准单并「领取复测结果」。
 * 幂等：同一工单已有领取记录时直接返回原记录，绝不发放第二次。
 * 若只有一份已独立核对且合格的提交，领取即采用；有多份时进入「待选定采用」，
 * 由平差经办在核对两份都适用后选择其中一份。
 */
export function claimAdjustment(orderId: string, operator = '沈算（平差经办）', at?: string): SupplementResult<AdjustmentClaim> {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  if (!order) return { ok: false, message: `没有找到补测工单 ${orderId}` }
  const existing = state.claims.find((c) => c.orderId === orderId)
  if (existing) {
    return {
      ok: true,
      message: `水准单 ${order.levelingRegNo} 已由 ${existing.operator} 领取（${existing.claimId}），一次实际领取只发一份有效结果，不重复发放。`,
      data: existing,
    }
  }
  const claim: AdjustmentClaim = {
    claimId: nextId(state, 'CLM'),
    orderId,
    levelingId: order.sourceId,
    levelingRegNo: order.levelingRegNo,
    calcRegNo: order.calcRegNo ?? `CALC-${order.levelingRegNo.replace(/^LEVE-/, '')}`,
    operator,
    claimedAt: at ?? nowStamp(),
    status: '待选定采用',
  }
  state.claims.push(claim)

  const candidates = state.submissions.filter((s) => s.orderId === orderId && s.verified && s.qualified && s.adoption === '待采用')
  if (candidates.length === 1) {
    const adopted = adoptSubmission(claim.claimId, candidates[0].submissionId, operator, at)
    if (!adopted.ok) {
      saveSupplementState(state)
      return { ok: false, message: adopted.message, data: claim }
    }
    return { ok: true, message: `平差经办已领取 ${order.levelingRegNo} 的复测结果，并核对唯一可用提交 ${candidates[0].submissionId}（${candidates[0].group}，${candidates[0].point} ${candidates[0].regNo}）。`, data: claim }
  }
  saveSupplementState(state)
  if (candidates.length === 0) {
    return { ok: true, message: `已领取待确认水准单 ${order.levelingRegNo}；目前还没有已独立核对合格的补测坐标，领取记录 ${claim.claimId} 待结果提交后采用。`, data: claim }
  }
  return {
    ok: true,
    message: `平差经办已领取同一个待确认水准单 ${order.levelingRegNo}（${claim.claimId}）；存在 ${candidates.length} 份均已独立核对、对本轮适用的 B5 坐标，请核对起终点与读数后选定一份采用。`,
    data: claim,
  }
}

/**
 * 选定某一份提交作为本次领取的唯一采用结果。
 * 原子不变量：每张领取单/每张工单最多一个 AdjustmentResult；
 * 其余提交全部置为「未采用」且仍可查回。
 */
export function adoptSubmission(
  claimIdOrOrderId: string,
  submissionId: string,
  operator = '沈算（平差经办）',
  at?: string,
): SupplementResult<AdjustmentResult> {
  const state = getSupplementState()
  const claim =
    state.claims.find((c) => c.claimId === claimIdOrOrderId) ??
    state.claims.find((c) => c.orderId === claimIdOrOrderId)
  if (!claim) return { ok: false, message: '请先在平差列表领取该待确认水准单' }
  if (claim.status === '已采用结果' && claim.resultId) {
    return { ok: false, message: `领取单 ${claim.claimId} 已产生唯一有效结果 ${claim.resultId}，不能再次采用两份坐标` }
  }
  if (state.results.some((r) => r.orderId === claim.orderId)) {
    return { ok: false, message: `工单 ${claim.orderId} 已存在有效平差结果，一次领取不得发放两次` }
  }
  const sub = state.submissions.find((s) => s.submissionId === submissionId)
  if (!sub || sub.orderId !== claim.orderId) return { ok: false, message: '待采用提交不属于该水准单的补测工单' }
  if (!sub.signed || !sub.qualified) return { ok: false, message: '该坐标未经签认或不合格，不能采用' }
  if (!sub.verified) return { ok: false, message: '该提交尚未完成独立核对，不能作为本次采用依据' }

  const order = state.orders.find((o) => o.orderId === claim.orderId)!
  const startEp = order.endpoints.find((ep) => ep.role === '起点') ?? order.endpoints.find((ep) => ep.usable)
  if (!startEp || startEp.x === null || startEp.y === null) {
    return { ok: false, message: '原记录起点（B3 起算依据）坐标不可用，无法发放引算结果' }
  }
  const stamp = at ?? nowStamp()
  const result: AdjustmentResult = {
    resultId: nextId(state, 'ADJ'),
    claimId: claim.claimId,
    orderId: order.orderId,
    levelingRegNo: order.levelingRegNo,
    calcRegNo: claim.calcRegNo,
    startPoint: startEp.point,
    startX: startEp.x,
    startY: startEp.y,
    startRegNo: startEp.regNo,
    endPoint: sub.point,
    endX: sub.x,
    endY: sub.y,
    endRegNo: sub.regNo,
    readingRef: sub.readingRef,
    readingValue: sub.readingValue,
    submissionId: sub.submissionId,
    group: sub.group,
    groupKind: sub.groupKind,
    adoptedBy: operator,
    adoptedAt: stamp,
    derivationStarted: false,
  }
  state.results.push(result)
  claim.status = '已采用结果'
  claim.adoptedSubmissionId = sub.submissionId
  claim.resultId = result.resultId

  sub.adoption = '已采用'
  sub.adoptedClaimId = claim.claimId
  sub.resultId = result.resultId
  // 同一工单的其他提交：保留数据、标记未采用，可随时查回
  for (const other of state.submissions.filter((s) => s.orderId === order.orderId && s.submissionId !== sub.submissionId)) {
    other.adoption = '未采用'
    other.notAdoptedReason = `同一水准单 ${order.levelingRegNo} 一次领取仅发放一份有效结果（${result.resultId}）；本次采用 ${sub.submissionId}（${sub.group}），本份坐标保留可查。`
  }
  order.status = '已办结'
  for (const item of order.items) item.status = '已补入台账'
  // 采用坐标即本轮正式 B5 坐标，补入控制点台账
  upsertControlFromSubmission(sub)
  sub.registeredControl = true
  saveSupplementState(state)
  return {
    ok: true,
    message: `已采用 ${sub.group} 的 ${sub.point} 坐标（${sub.x}, ${sub.y}，登记号 ${sub.regNo}）与读数 ${sub.readingRef}=${sub.readingValue || '—'}，发放唯一有效结果 ${result.resultId}；其余提交已标记未采用。`,
    data: result,
  }
}

/** 依采用结果与读数立即开始本轮引算（幂等）。 */
export function startDerivation(resultId: string): SupplementResult<AdjustmentResult> {
  const state = getSupplementState()
  const result = state.results.find((r) => r.resultId === resultId)
  if (!result) return { ok: false, message: `没有找到平差结果 ${resultId}` }
  if (!result.derivationStarted) {
    const dist = Math.hypot(result.endX - result.startX, result.endY - result.startY)
    result.derivationStarted = true
    result.derivationAt = nowStamp()
    result.derivationNote =
      `以起算点 ${result.startPoint}（登记号 ${result.startRegNo || '—'}，X=${result.startX}, Y=${result.startY}）为本轮起算依据，` +
      `依读数 ${result.readingRef}（高差值 ${result.readingValue || '—'}）引算终点 ${result.endPoint}，` +
      `采用 ${result.group} 签认坐标（X=${result.endX}, Y=${result.endY}，登记号 ${result.endRegNo}）；起终平面距离 ${dist.toFixed(3)} m。`
    saveSupplementState(state)
  }
  return { ok: true, message: result.derivationNote ?? '本轮引算已开始', data: result }
}

/** 当前外业报告：必须使用本次真正采用的那份坐标（原班接续则用原班签认坐标）。 */
export function buildFieldReport(orderId: string): { ok: boolean; title: string; text: string; result?: AdjustmentResult } {
  const state = getSupplementState()
  const order = state.orders.find((o) => o.orderId === orderId)
  const result = state.results.find((r) => r.orderId === orderId)
  if (!order) return { ok: false, title: '外业报告', text: `没有找到工单 ${orderId}` }
  if (!result) {
    const pending = state.submissions.filter((s) => s.orderId === orderId)
    const lines = [
      `外业补测报告（${order.levelingRegNo}）`,
      `原水准线路：${order.startPoint} → ${order.endPoint}；缺失端点：${order.missingPoints.join('、')}`,
      `工单状态：${order.status}；班长受理：${order.acceptedBy ?? '—'}；接单者：${order.claimant ?? '—'}`,
      `已收到坐标提交 ${pending.length} 份，平差尚未领取采用，本报告暂不固化 B5 坐标。`,
      ...pending.map((s) => `· ${s.group}：${s.point} 登记号 ${s.regNo}（${s.x}, ${s.y}），采用状态：${s.adoption}`),
    ]
    return { ok: true, title: `外业报告 ${order.levelingRegNo}（待采用）`, text: lines.join('\n') }
  }
  const lines = [
    `外业补测报告 · ${order.levelingRegNo}（工单 ${order.orderId}）`,
    `一、原记录端点：起点 ${order.startPoint}（台账 ${order.endpoints.find((e) => e.role === '起点')?.regNo || '—'}）→ 终点 ${order.endPoint}（补测）。`,
    `二、本轮起算依据：${result.startPoint} 控制点（登记号 ${result.startRegNo || '—'}，X=${result.startX}，Y=${result.startY}），来源水准单 ${result.levelingRegNo}。`,
    `三、补测落点：${result.endPoint}，B5 登记号 ${result.endRegNo}。`,
    `四、本次实际采用：${result.group} 签认合格坐标 X=${result.endX}，Y=${result.endY}（提交 ${result.submissionId}，结果 ${result.resultId}，采用人 ${result.adoptedBy}）。`,
    `五、对应读数：${result.readingRef}（高差值 ${result.readingValue || '—'}），已依该读数开始本轮引算。`,
    `六、报告口径：${result.groupKind === '原班派工' ? '保留对原班派工的接续，本报告使用原班签认的 B5 坐标。' : '采用先交/并行补测组的坐标，本报告使用该组签认的 B5 坐标。'}`,
  ]
  return { ok: true, title: `外业报告 ${order.levelingRegNo}`, text: lines.join('\n'), result }
}

/* ------------------------------------------------------------------ */
/* 情景装载：B3/B5/LEVE-38-01/CALC-38-01 台账行 + 双组交坐标检查点     */
/* ------------------------------------------------------------------ */

/** 确保 entries 通用存储里存在任务情景的三条记录（按登记号/点号 upsert）。 */
export function ensureScenarioEntries(): void {
  // 控制点 B3（已在台账、坐标可用；B5 故意不存在）
  const controls = listRows('control')
  if (!controls.some((r) => String(r['点号']) === 'B3')) {
    controls.push({
      id: Math.max(0, ...controls.map((r) => Number(r.id) || 0)) + 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      点号: 'B3',
      X坐标: '500123.456',
      Y坐标: '3120456.789',
      登记编号: 'CONT-B3-202609',
      负责人: '控制点台账',
      生效版本: '2026 本轮起算基准',
      附注: '北岭环线水准 LEVE-38-01 的本轮起算点，坐标已签认。',
    })
    saveRows('control', controls)
  }
  const levelings = listRows('leveling')
  if (!levelings.some((r) => String(r['登记编号']) === 'LEVE-38-01')) {
    levelings.push({
      id: Math.max(0, ...levelings.map((r) => Number(r.id) || 0)) + 1,
      status: '待确认',
      pending: true,
      abnormal: false,
      起点号: 'B3',
      终点号: 'B5',
      高差值: '0.8426',
      登记编号: 'LEVE-38-01',
      负责人: '陆原',
      生效版本: 'v2026-12-09 本轮',
      附注: '北岭环线第 38 号水准单；B3 为本轮起算依据，B5 暂无可用坐标，待补测。',
    })
    saveRows('leveling', levelings)
  }
  const calcs = listRows('calc')
  if (!calcs.some((r) => String(r['项目编号']) === 'CALC-38-01' || String(r['登记编号']) === 'CALC-38-01')) {
    calcs.push({
      id: Math.max(0, ...calcs.map((r) => Number(r.id) || 0)) + 1,
      status: '待确认',
      pending: true,
      abnormal: false,
      项目编号: 'CALC-38-01',
      平差方法: '水准附合平差',
      闭合精度: '0.018',
      登记编号: 'CALC-38-01',
      负责人: '沈算',
      生效版本: '待领取复测',
      附注: '对应同一个待确认水准单 LEVE-38-01，等待 B5 补测结果领取。',
    })
    saveRows('calc', calcs)
  }
}

/**
 * 装载题目所述的并发检查点：
 * 班长已受理但原班尚未出发时另一组先测完 B5；随后原班也交来签认坐标。
 * 两份坐标共用 B5 登记号与 B3 起算依据、数值不同、均独立核对合格；
 * 此时尚无平差采用结果、无领取记录。
 */
export function loadDuplicateCheckpoint(): SupplementState {
  ensureScenarioEntries()
  resetSupplementState()
  const state = getSupplementState()
  syncOrders()
  const order = state.orders.find((o) => o.levelingRegNo === 'LEVE-38-01')
  if (!order) throw new Error('情景装载失败：未派生 LEVE-38-01 工单')
  order.status = '待平差领取'
  order.acceptedBy = '赵班长（班长）'
  order.acceptedAt = '2026-12-09 08:40:00'
  order.claimant = '林接（接单者）'
  order.claimedAt = '2026-12-09 08:55:00'
  order.resumedAt = '2026-12-09 09:00:00'
  for (const item of order.items) {
    item.status = '已提交'
    item.assignee = '林接（接单者）'
    item.acceptedBy = '赵班长（班长）'
    item.acceptedAt = '2026-12-09 08:40:00'
  }

  const sharedRegNo = 'CONT-B5-38-01'
  const base = {
    orderId: order.orderId,
    point: 'B5',
    regNo: sharedRegNo,
    basisPoint: 'B3',
    basisRegNo: 'CONT-B3-202609',
    basisX: 500123.456,
    basisY: 3120456.789,
    basisRef: 'LEVE-38-01 本轮 B3 起算依据',
    readingRef: 'LEVE-38-01',
    readingValue: '0.8426',
    signed: true,
    qualified: true,
    verified: true,
    verifiedBy: '内业核对员',
    registeredControl: false,
    adoption: '待采用' as const,
  }
  const first: CoordinateSubmission = {
    ...base,
    submissionId: nextId(state, 'SUB'),
    x: 500126.88,
    y: 3120458.22,
    group: '北岭二组（另一组）',
    groupKind: '并行补测组',
    submittedBy: '韩竞（另一组）',
    submittedAt: '2026-12-09 09:12:30',
    seq: 1,
  }
  const second: CoordinateSubmission = {
    ...base,
    submissionId: nextId(state, 'SUB'),
    x: 500126.742,
    y: 3120458.096,
    group: '原班（陆原班组）',
    groupKind: '原班派工',
    submittedBy: '陆原（原任务经办人）',
    submittedAt: '2026-12-09 10:05:12',
    seq: 2,
  }
  state.submissions.push(first, second)
  saveSupplementState(state)
  return state
}

/* ------------------------------------------------------------------ */
/* 看板视图模型                                                        */
/* ------------------------------------------------------------------ */

export interface BoardViewModel {
  state: SupplementState
  groups: { missingPoint: string; orders: SupplementOrder[] }[]
  submissionsByOrder: Record<string, CoordinateSubmission[]>
  readingsByOrder: Record<string, ObservationReading[]>
  claimsByOrder: Record<string, AdjustmentClaim[]>
  resultsByOrder: Record<string, AdjustmentResult>
  stats: {
    pendingClaim: number
    inProgress: number
    readyForAdjustment: number
    closed: number
    submissions: number
    adopted: number
    notAdopted: number
  }
}

export function listBoard(): BoardViewModel {
  syncOrders()
  const state = getSupplementState()
  const submissionsByOrder: BoardViewModel['submissionsByOrder'] = {}
  const readingsByOrder: BoardViewModel['readingsByOrder'] = {}
  const claimsByOrder: BoardViewModel['claimsByOrder'] = {}
  const resultsByOrder: BoardViewModel['resultsByOrder'] = {}
  for (const s of state.submissions) {
    ;(submissionsByOrder[s.orderId] ??= []).push(s)
  }
  for (const r of state.readings) {
    ;(readingsByOrder[r.orderId] ??= []).push(r)
  }
  for (const c of state.claims) {
    ;(claimsByOrder[c.orderId] ??= []).push(c)
  }
  for (const r of state.results) {
    resultsByOrder[r.orderId] = r
  }
  for (const list of Object.values(submissionsByOrder)) list.sort((a, b) => a.seq - b.seq)
  const groupMap = new Map<string, SupplementOrder[]>()
  for (const order of state.orders) {
    const key = order.missingPoints[0] ?? '未知端点'
    const arr = groupMap.get(key) ?? []
    arr.push(order)
    groupMap.set(key, arr)
  }
  const groups = [...groupMap.entries()]
    .map(([missingPoint, orders]) => ({ missingPoint, orders }))
    .sort((a, b) => a.missingPoint.localeCompare(b.missingPoint, 'zh-Hans-CN'))
  return {
    state,
    groups,
    submissionsByOrder,
    readingsByOrder,
    claimsByOrder,
    resultsByOrder,
    stats: {
      pendingClaim: state.orders.filter((o) => o.status === '待领取').length,
      inProgress: state.orders.filter((o) => ['已受理', '补测中'].includes(o.status)).length,
      readyForAdjustment: state.orders.filter((o) => o.status === '待平差领取').length,
      closed: state.orders.filter((o) => o.status === '已办结').length,
      submissions: state.submissions.length,
      adopted: state.submissions.filter((s) => s.adoption === '已采用').length,
      notAdopted: state.submissions.filter((s) => s.adoption === '未采用').length,
    },
  }
}

export { resetSupplementState, SUPPLEMENT_STORAGE_KEY }
