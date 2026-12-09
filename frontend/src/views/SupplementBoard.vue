<template>
  <section class="page supplement-board" data-testid="supplement-board-page">
    <header class="page-head">
      <div>
        <h2>补测工单 · 按缺失端点领取</h2>
        <p class="page-desc">
          工单由水准观测记录与控制点台账自动比对生成：每张工单展示原记录的两个端点，
          只为没有可用坐标的缺失端点列出可领补测项；已在台账且坐标可用的点不会重复派工。
        </p>
      </div>
      <div class="page-actions">
        <RouterLink class="btn" data-testid="back-leveling" to="/leveling">返回水准观测</RouterLink>
        <button class="btn" data-testid="refresh-supplement" type="button" @click="reload">刷新工单</button>
        <button class="btn primary" data-testid="load-duplicate-scenario" type="button" @click="onLoadCheckpoint">
          载入 B3-B5 双组交坐标情景
        </button>
        <button class="btn ghost" data-testid="reset-supplement" type="button" @click="onReset">重置补测流程</button>
      </div>
    </header>

    <div class="stat-row">
      <article class="stat-card"><span class="stat-label">待领工单</span><strong class="stat-value">{{ vm?.stats.pendingClaim ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">受理/办理中</span><strong class="stat-value">{{ vm?.stats.inProgress ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">待平差领取</span><strong class="stat-value">{{ vm?.stats.readyForAdjustment ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">已办结</span><strong class="stat-value">{{ vm?.stats.closed ?? 0 }}</strong></article>
      <article class="stat-card"><span class="stat-label">坐标提交/已采用/未采用</span><strong class="stat-value">{{ vm?.stats.submissions ?? 0 }} / {{ vm?.stats.adopted ?? 0 }} / {{ vm?.stats.notAdopted ?? 0 }}</strong></article>
    </div>

    <p v-if="message" class="flow-message" :class="messageOk ? 'ok' : 'error-text'" data-testid="supplement-message">{{ message }}</p>

    <div v-if="!vm || vm.groups.length === 0" class="empty-state board-empty" data-testid="supplement-empty">
      暂无可列的缺失端点工单：所有水准端点都有可用坐标，或还没有水准观测记录。
      <RouterLink class="link" to="/leveling">前往水准观测登记</RouterLink>
    </div>

    <section
      v-for="group in vm?.groups ?? []"
      :key="group.missingPoint"
      class="missing-group"
      :data-testid="`missing-group-${group.missingPoint}`"
    >
      <h3 class="group-title">
        缺失端点：<span class="point-chip missing">{{ group.missingPoint }}</span>
        <span class="group-count">{{ group.orders.length }} 张按该端点列出的待领补测工单</span>
      </h3>

      <article
        v-for="order in group.orders"
        :key="order.orderId"
        class="order-card"
        :data-testid="`order-card-${order.orderId}`"
        :data-status="order.status"
      >
        <div class="order-head">
          <div>
            <h4 data-testid="order-title">{{ order.orderId }}</h4>
            <p class="order-sub">
              原水准单 <strong data-testid="order-leveling-reg">{{ order.levelingRegNo || `#${order.sourceId}` }}</strong>
              （{{ order.startPoint }} → {{ order.endPoint }}） · 原任务经办人：{{ order.owner || '—' }}
              <span v-if="order.calcRegNo"> · 关联平差单 {{ order.calcRegNo }}</span>
            </p>
          </div>
          <span class="order-status-badge" :class="statusClass(order.status)" data-testid="order-status">{{ order.status }}</span>
        </div>

        <h5 class="block-title">原记录两个端点</h5>
        <div class="table-scroll">
          <table class="data-table endpoint-table">
            <thead>
              <tr><th>角色</th><th>点号</th><th>控制点台账</th><th>台账状态</th><th>X 坐标</th><th>Y 坐标</th><th>登记编号</th><th>可用性</th></tr>
            </thead>
            <tbody>
              <tr v-for="ep in order.endpoints" :key="`${ep.role}-${ep.point}`" :data-testid="`endpoint-row-${ep.point}`">
                <td>{{ ep.role }}</td>
                <td><strong>{{ ep.point || '（空）' }}</strong></td>
                <td>{{ ep.inLedger ? '在台账' : '不在台账' }}</td>
                <td>{{ ep.status || '—' }}</td>
                <td>{{ ep.x ?? '—' }}</td>
                <td>{{ ep.y ?? '—' }}</td>
                <td>{{ ep.regNo || '—' }}</td>
                <td>
                  <span class="badge" :class="ep.usable ? 'badge-ok' : 'badge-missing'" :data-testid="`endpoint-usable-${ep.point}`">
                    {{ ep.usable ? '可用坐标' : '无可用坐标' }}
                  </span>
                  <span class="ep-reason">{{ ep.reason }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <h5 class="block-title">可领补测项（只列缺失端点）</h5>
        <ul class="item-list">
          <li v-for="item in order.items" :key="item.itemId" class="supplement-item" :data-testid="`supplement-item-${item.point}`">
            <div>
              <strong>{{ item.title }}</strong>
              <span class="item-meta">{{ item.itemId }} · 状态：{{ item.status }}<template v-if="item.assignee"> · 经办人 {{ item.assignee }}</template></span>
            </div>
            <span class="badge" :class="itemStatusClass(item.status)" data-testid="item-status">{{ item.status }}</span>
          </li>
        </ul>

        <div class="order-actions">
          <button
            v-if="order.status === '待领取'"
            class="btn"
            type="button"
            :data-testid="`accept-order-${order.orderId}`"
            @click="onAccept(order)"
          >班长受理补测</button>
          <button
            v-if="order.status === '待领取'"
            class="btn primary"
            type="button"
            :data-testid="`claim-order-${order.orderId}`"
            @click="onClaim(order)"
          >接手人领取工单</button>
          <button
            v-if="order.status === '已受理'"
            class="btn primary"
            type="button"
            :data-testid="`resume-order-${order.orderId}`"
            @click="onResume(order)"
          >接单者恢复办理</button>
          <button
            v-if="canSubmit(order)"
            class="btn"
            type="button"
            :data-testid="`toggle-submit-${order.orderId}`"
            @click="toggleSubmit(order)"
          >{{ submitForms[order.orderId]?.show ? '收起坐标表单' : '提交补测坐标/读数' }}</button>
          <button
            v-if="canRecordReading(order)"
            class="btn"
            type="button"
            :data-testid="`toggle-reading-${order.orderId}`"
            @click="toggleReading(order)"
          >补录欠缺观测</button>
          <RouterLink class="btn" :to="'/calc/claims'" :data-testid="`goto-calc-claims-${order.orderId}`">打开平差领取核对</RouterLink>
        </div>

        <!-- 提交坐标表单 -->
        <form
          v-if="submitForms[order.orderId]?.show"
          class="inline-form"
          :data-testid="`submit-form-${order.orderId}`"
          @submit.prevent="onSubmitCoordinate(order)"
        >
          <div class="form-grid">
            <label><span>补测点（固定为缺失端点）</span>
              <input :value="order.missingPoints.join('、')" disabled data-testid="submit-point" />
            </label>
            <label><span>B5 登记号（各组共用）</span>
              <input v-model="submitForms[order.orderId].regNo" data-testid="submit-regno" required />
            </label>
            <label><span>X 坐标</span>
              <input v-model="submitForms[order.orderId].x" inputmode="decimal" data-testid="submit-x" required />
            </label>
            <label><span>Y 坐标</span>
              <input v-model="submitForms[order.orderId].y" inputmode="decimal" data-testid="submit-y" required />
            </label>
            <label><span>组别性质</span>
              <select v-model="submitForms[order.orderId].groupKind" data-testid="submit-group-kind">
                <option value="原班派工">原班派工</option>
                <option value="并行补测组">并行补测组（另一组）</option>
              </select>
            </label>
            <label><span>组别名称</span>
              <input v-model="submitForms[order.orderId].group" data-testid="submit-group" required />
            </label>
            <label><span>提交人</span>
              <input v-model="submitForms[order.orderId].submittedBy" data-testid="submit-by" required />
            </label>
            <label><span>读数编号（哪一份读数）</span>
              <input v-model="submitForms[order.orderId].readingRef" data-testid="submit-reading-ref" />
            </label>
            <label><span>读数值/高差值</span>
              <input v-model="submitForms[order.orderId].readingValue" data-testid="submit-reading-value" />
            </label>
          </div>
          <div class="checkbox-row">
            <label><input type="checkbox" v-model="submitForms[order.orderId].signed" data-testid="submit-signed" /> 已签认</label>
            <label><input type="checkbox" v-model="submitForms[order.orderId].qualified" data-testid="submit-qualified" /> 坐标合格</label>
            <label><input type="checkbox" v-model="submitForms[order.orderId].verified" data-testid="submit-verified" /> 已独立核对、对本次适用</label>
            <label><input type="checkbox" v-model="submitForms[order.orderId].registerControl" data-testid="submit-register" /> 同时补入控制点台账</label>
          </div>
          <div class="page-actions">
            <button class="btn primary" type="submit" :data-testid="`submit-coordinate-${order.orderId}`">登记这份补测坐标</button>
          </div>
        </form>

        <!-- 补录读数表单 -->
        <form
          v-if="readingForms[order.orderId]?.show"
          class="inline-form"
          :data-testid="`reading-form-${order.orderId}`"
          @submit.prevent="onRecordReading(order)"
        >
          <div class="form-grid">
            <label><span>补录读数/高差值</span>
              <input v-model="readingForms[order.orderId].value" data-testid="reading-value" required />
            </label>
            <label><span>记录人</span>
              <input v-model="readingForms[order.orderId].observer" data-testid="reading-observer" />
            </label>
            <label class="wide"><span>备注</span>
              <input v-model="readingForms[order.orderId].note" data-testid="reading-note" placeholder="欠缺观测的补录说明" />
            </label>
          </div>
          <div class="page-actions">
            <button class="btn primary" type="submit" :data-testid="`record-reading-${order.orderId}`">保存补录观测</button>
          </div>
        </form>

        <!-- 坐标提交（可能两份：原班 + 另一组） -->
        <div v-if="(vm?.submissionsByOrder[order.orderId] ?? []).length" class="submission-list">
          <h5 class="block-title">已提交的补测坐标与读数（{{ vm?.submissionsByOrder[order.orderId].length }} 份）</h5>
          <article
            v-for="sub in vm?.submissionsByOrder[order.orderId] ?? []"
            :key="sub.submissionId"
            class="submission-card"
            :class="`adopt-${sub.adoption}`"
            :data-testid="`submission-card-${sub.submissionId}`"
          >
            <div class="submission-head">
              <strong>{{ sub.seq }}. {{ sub.group }}</strong>
              <span class="badge" :class="adoptionClass(sub.adoption)" :data-testid="`adoption-${sub.submissionId}`">{{ adoptionText(sub.adoption) }}</span>
            </div>
            <dl class="kv-grid">
              <dt>补测点 / 登记号</dt><dd>{{ sub.point }} · {{ sub.regNo }}</dd>
              <dt>坐标值</dt><dd>X={{ sub.x }}，Y={{ sub.y }}</dd>
              <dt>本轮起算依据</dt><dd>{{ sub.basisPoint }}（{{ sub.basisRegNo }}，X={{ sub.basisX }}，Y={{ sub.basisY }}）｜{{ sub.basisRef }}</dd>
              <dt>采用的读数</dt><dd>{{ sub.readingRef }} = {{ sub.readingValue || '—' }}</dd>
              <dt>提交人/时间</dt><dd>{{ sub.submittedBy }} · {{ sub.submittedAt }}</dd>
              <dt>核对状态</dt><dd>
                <span :class="sub.signed ? 'ok-text' : 'err-text'">已签认</span> /
                <span :class="sub.qualified ? 'ok-text' : 'err-text'">合格</span> /
                <span :class="sub.verified ? 'ok-text' : 'err-text'">
                  {{ sub.verified ? `已独立核对（${sub.verifiedBy ?? '核对员'}）` : '未独立核对' }}
                </span>
              </dd>
              <dt>台账补入</dt><dd>{{ sub.registeredControl ? '已补入控制点台账' : '尚未补入台账' }}</dd>
              <dt v-if="sub.notAdoptedReason">未采用说明</dt><dd v-if="sub.notAdoptedReason" class="muted">{{ sub.notAdoptedReason }}</dd>
            </dl>
            <div class="order-actions">
              <button v-if="!sub.verified" class="btn" type="button" :data-testid="`verify-${sub.submissionId}`" @click="onVerify(sub.submissionId)">独立核对通过</button>
              <button v-if="!sub.registeredControl && sub.adoption !== '未采用'" class="btn" type="button" :data-testid="`register-control-${sub.submissionId}`" @click="onRegister(sub.submissionId)">补入控制点台账</button>
            </div>
          </article>
        </div>

        <!-- 观测读数台账（原记录 + 补录） -->
        <div v-if="(vm?.readingsByOrder[order.orderId] ?? []).length" class="reading-list">
          <h5 class="block-title">观测读数记录</h5>
          <ul class="reading-rows">
            <li v-for="rd in vm?.readingsByOrder[order.orderId] ?? []" :key="rd.readingId" :data-testid="`reading-row-${rd.readingId}`">
              <span class="badge" :class="rd.kind === '补录' ? 'badge-warn' : 'badge-ok'">{{ rd.kind }}</span>
              <strong>{{ rd.point }}</strong>：{{ rd.value }}
              <span class="item-meta">{{ rd.readingId }}<template v-if="rd.observer"> · {{ rd.observer }}</template><template v-if="rd.recordedAt"> · {{ rd.recordedAt }}</template></span>
              <span v-if="rd.note" class="ep-reason">{{ rd.note }}</span>
            </li>
          </ul>
        </div>

        <!-- 外业报告（随采用结果变化） -->
        <div class="report-box">
          <button class="btn ghost" type="button" :data-testid="`field-report-btn-${order.orderId}`" @click="onFieldReport(order)">生成/查看当前外业报告</button>
          <pre v-if="reportText[order.orderId]" class="field-report-text" :data-testid="`field-report-${order.orderId}`">{{ reportText[order.orderId] }}</pre>
        </div>
      </article>
    </section>
  </section>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import {
  acceptOrder,
  claimOrder,
  resumeOrder,
  submitCoordinate,
  verifySubmission,
  registerControlFromSubmission,
  recordReading,
  listBoard,
  loadDuplicateCheckpoint,
  resetSupplementState,
  buildFieldReport,
  type BoardViewModel,
} from '@/domain/supplement'
import type { SupplementOrder, CoordinateSubmission } from '@/data/supplement-store'
import { RouterLink } from '@/router'

interface SubmitForm {
  show: boolean
  regNo: string
  x: string
  y: string
  groupKind: CoordinateSubmission['groupKind']
  group: string
  submittedBy: string
  readingRef: string
  readingValue: string
  signed: boolean
  qualified: boolean
  verified: boolean
  registerControl: boolean
}
interface ReadingForm {
  show: boolean
  value: string
  observer: string
  note: string
}

const vm = ref<BoardViewModel | null>(null)
const message = ref('')
const messageOk = ref(true)
const submitForms = reactive<Record<string, SubmitForm>>({})
const readingForms = reactive<Record<string, ReadingForm>>({})
const reportText = reactive<Record<string, string>>({})

function reload() {
  vm.value = listBoard()
}
reload()

function flash(result: { ok: boolean; message: string }) {
  messageOk.value = result.ok
  message.value = result.message
  reload()
}

function canSubmit(order: SupplementOrder): boolean {
  return ['已受理', '补测中', '待平差领取'].includes(order.status)
}
function canRecordReading(order: SupplementOrder): boolean {
  return order.status !== '已办结'
}

function ensureSubmitForm(order: SupplementOrder): SubmitForm {
  if (!submitForms[order.orderId]) {
    const orig = vm.value?.readingsByOrder[order.orderId]?.find((r) => r.kind === '原记录')
    const point = order.missingPoints[0] ?? ''
    submitForms[order.orderId] = {
      show: false,
      regNo: `CONT-${point}-${order.levelingRegNo.replace(/^LEVE-/, '')}`,
      x: '',
      y: '',
      groupKind: '原班派工',
      group: `原班（${order.owner || '原任务'}班组）`,
      submittedBy: order.owner || '原任务经办人',
      readingRef: order.levelingRegNo,
      readingValue: orig?.value ?? '',
      signed: true,
      qualified: true,
      verified: true,
      registerControl: false,
    }
  }
  return submitForms[order.orderId]
}

function toggleSubmit(order: SupplementOrder) {
  const form = ensureSubmitForm(order)
  form.show = !form.show
  if (form.show) ensureSubmitForm(order)
}
function toggleReading(order: SupplementOrder) {
  if (!readingForms[order.orderId]) {
    readingForms[order.orderId] = { show: false, value: '', observer: order.claimant ?? order.owner ?? '接单者', note: '' }
  }
  readingForms[order.orderId].show = !readingForms[order.orderId].show
}

function onAccept(order: SupplementOrder) {
  flash(acceptOrder(order.orderId))
}
function onClaim(order: SupplementOrder) {
  flash(claimOrder(order.orderId))
}
function onResume(order: SupplementOrder) {
  flash(resumeOrder(order.orderId))
}

function onSubmitCoordinate(order: SupplementOrder) {
  const form = ensureSubmitForm(order)
  flash(
    submitCoordinate(order.orderId, {
      point: order.missingPoints[0] ?? '',
      regNo: form.regNo,
      x: form.x,
      y: form.y,
      group: form.group,
      groupKind: form.groupKind,
      submittedBy: form.submittedBy,
      readingRef: form.readingRef,
      readingValue: form.readingValue,
      signed: form.signed,
      qualified: form.qualified,
      verified: form.verified,
      registerControl: form.registerControl,
    }),
  )
  if (messageOk.value) form.show = false
}

function onRecordReading(order: SupplementOrder) {
  const form = readingForms[order.orderId]
  if (!form) return
  flash(recordReading(order.orderId, { value: form.value, observer: form.observer, note: form.note }))
  if (messageOk.value) {
    form.value = ''
    form.note = ''
    form.show = false
  }
}

function onVerify(submissionId: string) {
  flash(verifySubmission(submissionId))
}
function onRegister(submissionId: string) {
  flash(registerControlFromSubmission(submissionId))
}
function onFieldReport(order: SupplementOrder) {
  const report = buildFieldReport(order.orderId)
  reportText[order.orderId] = report.text
  messageOk.value = report.ok
  message.value = report.ok ? `已生成 ${report.title}` : report.text
}

function onLoadCheckpoint() {
  loadDuplicateCheckpoint()
  reload()
  messageOk.value = true
  message.value = '已载入题目检查点：B3 在台账且可用，B5 缺失；班长已受理，原班与另一组各持一份同登记号、同 B3 依据但数值不同的签认坐标，均已独立核对，尚无平差采用结果。'
}
function onReset() {
  resetSupplementState()
  reload()
  messageOk.value = true
  message.value = '补测工单流程已重置；水准/控制点台账中的登记记录保持不变，刷新后会按台账重新派生待领工单。'
}

function statusClass(status: string): string {
  return {
    待领取: 'badge-missing',
    已受理: 'badge-warn',
    补测中: 'badge-warn',
    待平差领取: 'badge-info',
    已办结: 'badge-ok',
    已取消: 'badge-muted',
  }[status] ?? 'badge-muted'
}
function itemStatusClass(status: string): string {
  return {
    可领取: 'badge-missing',
    已受理: 'badge-warn',
    补测中: 'badge-warn',
    已提交: 'badge-info',
    已补入台账: 'badge-ok',
  }[status] ?? 'badge-muted'
}
function adoptionClass(adoption: string): string {
  return { 待采用: 'badge-warn', 已采用: 'badge-ok', 未采用: 'badge-muted' }[adoption] ?? 'badge-muted'
}
function adoptionText(adoption: string): string {
  return { 待采用: '待平差采用', 已采用: '本次已采用', 未采用: '未采用（可查回）' }[adoption] ?? adoption
}
</script>
