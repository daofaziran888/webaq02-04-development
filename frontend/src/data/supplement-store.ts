/**
 * 补测工单工作流的本地持久化层。
 *
 * 与 `survey-field-desk:entries`（18 个登记模块的通用行存储）分开：
 * 补测工单 / 双组坐标提交 / 平差领取采用 / 补录读数 是一条独立的状态机，
 * 但工单本身始终由 entries 里的水准记录 + 控制点台账派生（见 domain/supplement.ts），
 * 因此向 entries 注入 B3/B5/LEVE-38-01 情景后，工单视图无需额外播种即可列出待领工单。
 */

export const SUPPLEMENT_STORAGE_KEY = 'survey-field-desk:supplement-state:v1'

export type OrderStatus =
  | '待领取'
  | '已受理'
  | '补测中'
  | '待平差领取'
  | '已办结'
  | '已取消'

export type ItemStatus = '可领取' | '已受理' | '补测中' | '已提交' | '已补入台账'

export type AdoptionStatus = '待采用' | '已采用' | '未采用'

/** 原记录端点快照（来自控制点台账解析） */
export interface EndpointSnapshot {
  point: string
  role: '起点' | '终点'
  inLedger: boolean
  usable: boolean
  status: string
  x: number | null
  y: number | null
  regNo: string
  reason: string
}

/** 可领补测项：一个缺失端点对应一项，已可用的端点不会生成补测项 */
export interface SupplementItem {
  itemId: string
  point: string
  kind: '控制点补测'
  title: string
  status: ItemStatus
  assignee?: string
  acceptedBy?: string
  acceptedAt?: string
}

/** 某一组提交的 B5 签认合格坐标与所依据的读数 */
export interface CoordinateSubmission {
  submissionId: string
  orderId: string
  /** 补测落点，必须是工单的缺失端点（如 B5） */
  point: string
  /** 同一个 B5 登记号 —— 并行两组提交共用同一登记号 */
  regNo: string
  /** 本轮起算依据点（如 B3） */
  basisPoint: string
  basisRegNo: string
  basisX: number
  basisY: number
  /** 起算依据说明，如 LEVE-38-01 本轮 B3 起算依据 */
  basisRef: string
  x: number
  y: number
  /** 提交组别名称 */
  group: string
  /** 原班派工 / 并行补测组 */
  groupKind: '原班派工' | '并行补测组'
  submittedBy: string
  submittedAt: string
  /** 已签认 */
  signed: boolean
  /** 坐标合格 */
  qualified: boolean
  /** 已独立核对、对本次适用 */
  verified: boolean
  verifiedBy?: string
  verifiedAt?: string
  /** 采用的是哪一份读数（读数编号 / 水准登记号） */
  readingRef: string
  readingValue: string
  /** 提交先后序号（先交者序号小） */
  seq: number
  adoption: AdoptionStatus
  adoptedClaimId?: string
  resultId?: string
  notAdoptedReason?: string
  /** 是否已据此补入控制点台账 */
  registeredControl: boolean
}

/** 观测读数（原记录读数 + 接单者补录的欠缺观测） */
export interface ObservationReading {
  readingId: string
  orderId: string
  levelingRegNo: string
  point: string
  value: string
  kind: '原记录' | '补录'
  observer: string
  recordedAt: string
  note?: string
}

/** 一次实际领取产生的唯一有效平差结果 */
export interface AdjustmentResult {
  resultId: string
  claimId: string
  orderId: string
  levelingRegNo: string
  calcRegNo: string
  startPoint: string
  startX: number
  startY: number
  startRegNo: string
  endPoint: string
  endX: number
  endY: number
  endRegNo: string
  readingRef: string
  readingValue: string
  submissionId: string
  group: string
  groupKind: CoordinateSubmission['groupKind']
  adoptedBy: string
  adoptedAt: string
  /** 本轮引算是否已开始 */
  derivationStarted: boolean
  derivationAt?: string
  derivationNote?: string
}

/** 平差经办对同一个待确认水准单的领取记录（幂等：一单一领） */
export interface AdjustmentClaim {
  claimId: string
  orderId: string
  levelingId: number
  levelingRegNo: string
  calcRegNo: string
  operator: string
  claimedAt: string
  /** 待选定采用（领取时未指定组别） | 已采用结果 */
  status: '待选定采用' | '已采用结果'
  adoptedSubmissionId?: string
  resultId?: string
}

/** 补测工单 */
export interface SupplementOrder {
  orderId: string
  sourceModule: 'leveling'
  sourceId: number
  levelingRegNo: string
  /** 原任务经办人（水准记录负责人） */
  owner: string
  startPoint: string
  endPoint: string
  endpoints: EndpointSnapshot[]
  /** 缺失端点号列表（补测只能落到这些点） */
  missingPoints: string[]
  /** 已可用端点（禁止重复派工） */
  availablePoints: string[]
  items: SupplementItem[]
  status: OrderStatus
  /** 班长受理人 / 时间 */
  acceptedBy?: string
  acceptedAt?: string
  /** 接单者（接手人） */
  claimant?: string
  claimedAt?: string
  resumedAt?: string
  createdAt: string
  calcRegNo?: string
}

export interface SupplementState {
  version: 1
  orders: SupplementOrder[]
  submissions: CoordinateSubmission[]
  readings: ObservationReading[]
  claims: AdjustmentClaim[]
  results: AdjustmentResult[]
  seq: number
}

export function emptySupplementState(): SupplementState {
  return { version: 1, orders: [], submissions: [], readings: [], claims: [], results: [], seq: 0 }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readState(): SupplementState {
  const fallback = emptySupplementState()
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(SUPPLEMENT_STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(SUPPLEMENT_STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as SupplementState
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(SUPPLEMENT_STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: SupplementState | null = null

export function getSupplementState(): SupplementState {
  if (cache === null) {
    cache = readState()
  }
  return cache
}

export function saveSupplementState(state: SupplementState): void {
  cache = state
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(SUPPLEMENT_STORAGE_KEY, JSON.stringify(state))
  }
}

export function resetSupplementState(): SupplementState {
  const state = emptySupplementState()
  saveSupplementState(state)
  return state
}

/** 生成带前缀的递增 ID */
export function nextId(state: SupplementState, prefix: string): string {
  state.seq += 1
  return `${prefix}-${String(state.seq).padStart(4, '0')}`
}

export function nowStamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
