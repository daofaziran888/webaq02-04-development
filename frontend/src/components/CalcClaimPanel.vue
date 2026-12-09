<template>
  <div class="calc-claim-panel" data-testid="calc-claim-panel">
    <div class="panel-toolbar">
      <button class="btn" data-testid="refresh-calc-claims" type="button" @click="reload">刷新领取核对</button>
    </div>

    <p v-if="message" class="flow-message" :class="messageOk ? 'ok' : 'error-text'" data-testid="calc-claim-message">{{ message }}</p>

    <div v-if="!vm || vm.state.orders.length === 0" class="empty-state" data-testid="calc-claims-empty">
      还没有可领取的待确认水准单补测工单。请先在
      <RouterLink class="link" to="/leveling/supplements">补测工单视图</RouterLink>
      完成缺失端点补测。
    </div>

    <article
      v-for="order in vm?.state.orders ?? []"
      :key="order.orderId"
      class="claim-card"
      :data-testid="`claim-card-${order.orderId}`"
      :data-status="order.status"
    >
      <div class="order-head">
        <div>
          <h4 data-testid="claim-order-title">{{ order.levelingRegNo || `水准记录#${order.sourceId}` }} · {{ order.startPoint }}→{{ order.endPoint }}</h4>
          <p class="order-sub">
            工单 {{ order.orderId }} · 状态 <span class="badge" :class="orderStatusClass(order.status)">{{ order.status }}</span>
            <template v-if="order.calcRegNo"> · 平差单 {{ order.calcRegNo }}</template>
            · 缺失端点 {{ order.missingPoints.join('、') }}
          </p>
        </div>
        <button
          class="btn primary"
          type="button"
          :data-testid="`claim-adjustment-${order.orderId}`"
          @click="onClaim(order)"
        >{{ claimsOf(order.orderId).length ? '再次领取（幂等核对）' : '领取复测结果' }}</button>
      </div>

      <!-- 领取记录 -->
      <div v-for="claim in claimsOf(order.orderId)" :key="claim.claimId" class="claim-record" :data-testid="`claim-record-${claim.claimId}`">
        <p class="claim-meta">
          领取单 <strong>{{ claim.claimId }}</strong> · 领取人 {{ claim.operator }} · {{ claim.claimedAt }} ·
          状态：<span class="badge" :class="claim.status === '已采用结果' ? 'badge-ok' : 'badge-warn'" data-testid="claim-status">{{ claim.status }}</span>
        </p>

        <!-- 待选定采用：列出所有已核对合格的提交 -->
        <div v-if="claim.status === '待选定采用'" class="adopt-choice">
          <h5 class="block-title">核对本次补测的点与读数，选择唯一采用份</h5>
          <p v-if="candidates(order.orderId).length === 0" class="empty-state">
            该领取单下还没有「已签认 + 合格 + 独立核对」的坐标提交，请先到补测工单视图提交并核对。
          </p>
          <div class="adopt-grid">
            <article
              v-for="sub in candidates(order.orderId)"
              :key="sub.submissionId"
              class="adopt-card"
              :data-testid="`adopt-card-${sub.submissionId}`"
            >
              <div class="submission-head">
                <strong>{{ sub.seq }}. {{ sub.group }}</strong>
                <span class="badge badge-info">{{ sub.groupKind }}</span>
              </div>
              <dl class="kv-grid">
                <dt>起终点</dt><dd>{{ order.startPoint }} → {{ sub.point }}</dd>
                <dt>{{ sub.point }} 登记号</dt><dd>{{ sub.regNo }}</dd>
                <dt>{{ sub.point }} 坐标</dt><dd data-testid="adopt-coords">{{ sub.x }}, {{ sub.y }}</dd>
                <dt>B3 起算依据</dt><dd>{{ sub.basisPoint }}（{{ sub.basisRegNo }}，{{ sub.basisX }}, {{ sub.basisY }}）</dd>
                <dt>读数</dt><dd>{{ sub.readingRef }} = {{ sub.readingValue || '—' }}</dd>
                <dt>核对</dt><dd>已签认 / 合格 / 已独立核对（{{ sub.verifiedBy ?? '核对员' }}）</dd>
              </dl>
              <button
                class="btn primary"
                type="button"
                :data-testid="`adopt-${sub.submissionId}`"
                @click="onAdopt(claim.claimId, sub.submissionId)"
              >采用此份并发放唯一结果</button>
            </article>
          </div>
        </div>

        <!-- 已采用的唯一有效结果：起终点/坐标/读数必须对应真正受理的补测结果 -->
        <div v-if="resultOf(order.orderId)" class="result-panel" :data-testid="`result-panel-${resultOf(order.orderId)!.resultId}`">
          <h5 class="block-title">本次领取的唯一有效平差结果 <span class="badge badge-ok" data-testid="result-id">{{ resultOf(order.orderId)!.resultId }}</span></h5>
          <dl class="kv-grid result-kv">
            <dt>对应待确认水准单</dt><dd data-testid="result-leveling-reg">{{ resultOf(order.orderId)!.levelingRegNo }}</dd>
            <dt>起点及坐标</dt>
            <dd data-testid="result-start">
              {{ resultOf(order.orderId)!.startPoint }}（登记号 {{ resultOf(order.orderId)!.startRegNo || '—' }}）
              X={{ resultOf(order.orderId)!.startX }}，Y={{ resultOf(order.orderId)!.startY }}
            </dd>
            <dt>终点及坐标</dt>
            <dd data-testid="result-end">
              {{ resultOf(order.orderId)!.endPoint }}（登记号 {{ resultOf(order.orderId)!.endRegNo }}）
              X={{ resultOf(order.orderId)!.endX }}，Y={{ resultOf(order.orderId)!.endY }}
            </dd>
            <dt>采用的读数</dt><dd data-testid="result-reading">{{ resultOf(order.orderId)!.readingRef }} = {{ resultOf(order.orderId)!.readingValue || '—' }}</dd>
            <dt>真正受理的补测提交</dt><dd data-testid="result-submission">{{ resultOf(order.orderId)!.submissionId }} · {{ resultOf(order.orderId)!.group }}（{{ resultOf(order.orderId)!.groupKind }}）</dd>
            <dt>采用人/时间</dt><dd>{{ resultOf(order.orderId)!.adoptedBy }} · {{ resultOf(order.orderId)!.adoptedAt }}</dd>
          </dl>
          <div class="order-actions">
            <button
              class="btn primary"
              type="button"
              :data-testid="`start-derivation-${resultOf(order.orderId)!.resultId}`"
              @click="onDerive(resultOf(order.orderId)!.resultId)"
            >{{ resultOf(order.orderId)!.derivationStarted ? '重新查看本轮引算' : '依这份读数立即开始本轮引算' }}</button>
            <button class="btn" type="button" :data-testid="`calc-field-report-btn-${order.orderId}`" @click="onReport(order.orderId)">查看当前外业报告</button>
          </div>
          <p v-if="derivationNote[resultOf(order.orderId)!.resultId]" class="derivation-note" data-testid="derivation-note">
            {{ derivationNote[resultOf(order.orderId)!.resultId] }}
          </p>
          <pre v-if="reportText[order.orderId]" class="field-report-text" :data-testid="`calc-field-report-${order.orderId}`">{{ reportText[order.orderId] }}</pre>
        </div>
      </div>

      <!-- 全部提交的采用状态（含未采用可查回） -->
      <div class="submission-status-list">
        <h5 class="block-title">该工单全部坐标提交（采用状态可查回）</h5>
        <ul>
          <li v-for="sub in submissionsOf(order.orderId)" :key="sub.submissionId" :data-testid="`calc-submission-${sub.submissionId}`">
            <span class="badge" :class="adoptionClass(sub.adoption)" :data-testid="`calc-adoption-${sub.submissionId}`">{{ adoptionText(sub.adoption) }}</span>
            <strong>{{ sub.group }}</strong> · {{ sub.point }} {{ sub.regNo }}（{{ sub.x }}, {{ sub.y }}）· 读数 {{ sub.readingRef }}={{ sub.readingValue || '—' }}
            <span v-if="sub.notAdoptedReason" class="ep-reason" data-testid="not-adopted-reason">{{ sub.notAdoptedReason }}</span>
          </li>
        </ul>
      </div>
    </article>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import {
  listBoard,
  claimAdjustment,
  adoptSubmission,
  startDerivation,
  buildFieldReport,
  type BoardViewModel,
} from '@/domain/supplement'
import type { AdjustmentClaim, AdjustmentResult, CoordinateSubmission, SupplementOrder } from '@/data/supplement-store'
import { RouterLink } from '@/router'

const vm = ref<BoardViewModel | null>(null)
const message = ref('')
const messageOk = ref(true)
const derivationNote = reactive<Record<string, string>>({})
const reportText = reactive<Record<string, string>>({})

function reload() {
  vm.value = listBoard()
  for (const r of vm.value.state.results) {
    if (r.derivationStarted && r.derivationNote) derivationNote[r.resultId] = r.derivationNote
  }
}
reload()

function flash(result: { ok: boolean; message: string }) {
  messageOk.value = result.ok
  message.value = result.message
  reload()
}

function claimsOf(orderId: string): AdjustmentClaim[] {
  return vm.value?.claimsByOrder[orderId] ?? []
}
function submissionsOf(orderId: string): CoordinateSubmission[] {
  return vm.value?.submissionsByOrder[orderId] ?? []
}
function candidates(orderId: string): CoordinateSubmission[] {
  return submissionsOf(orderId).filter((s) => s.verified && s.qualified && s.signed && s.adoption === '待采用')
}
function resultOf(orderId: string): AdjustmentResult | undefined {
  return vm.value?.resultsByOrder[orderId]
}

function onClaim(order: SupplementOrder) {
  flash(claimAdjustment(order.orderId))
}
function onAdopt(claimId: string, submissionId: string) {
  flash(adoptSubmission(claimId, submissionId))
}
function onDerive(resultId: string) {
  const result = startDerivation(resultId)
  if (result.ok && result.data?.derivationNote) derivationNote[resultId] = result.data.derivationNote
  flash(result)
}
function onReport(orderId: string) {
  const report = buildFieldReport(orderId)
  reportText[orderId] = report.text
  messageOk.value = report.ok
  message.value = report.ok ? `已生成 ${report.title}` : report.text
}

function orderStatusClass(status: string): string {
  return {
    待领取: 'badge-missing',
    已受理: 'badge-warn',
    补测中: 'badge-warn',
    待平差领取: 'badge-info',
    已办结: 'badge-ok',
    已取消: 'badge-muted',
  }[status] ?? 'badge-muted'
}
function adoptionClass(adoption: string): string {
  return { 待采用: 'badge-warn', 已采用: 'badge-ok', 未采用: 'badge-muted' }[adoption] ?? 'badge-muted'
}
function adoptionText(adoption: string): string {
  return { 待采用: '待采用', 已采用: '本次已采用', 未采用: '未采用' }[adoption] ?? adoption
}

defineExpose({ reload })
</script>

<style scoped>
.panel-toolbar { display: flex; justify-content: flex-end; margin: 6px 0 2px; }
.calc-claim-panel .claim-card:first-of-type { margin-top: 10px; }
</style>
