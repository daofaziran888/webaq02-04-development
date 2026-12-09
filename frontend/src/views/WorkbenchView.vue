<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <RouterLink
          v-if="meta.key === 'leveling'"
          class="btn primary"
          data-testid="open-supplement-board"
          to="/leveling/supplements"
        >补测工单视图（按缺失端点）</RouterLink>
        <RouterLink
          v-if="meta.key === 'calc'"
          class="btn primary"
          data-testid="open-calc-claims"
          to="/calc/claims"
        >复测结果领取核对</RouterLink>
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-if="meta.key === 'leveling'"
              class="link endpoint-link"
              type="button"
              :data-testid="endpointButtonTestId(row)"
              @click="openEndpoints(row)"
            >
              查看端点
            </button>
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <section v-if="meta.key === 'calc'" class="calc-embed-wrap" data-testid="calc-embedded-panel">
      <h3 class="calc-embed-title">复测结果领取与采用核对（同一个待确认水准单）</h3>
      <CalcClaimPanel />
    </section>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="showEndpointModal" class="modal-backdrop" data-testid="endpoint-modal" @click.self="showEndpointModal = false">
      <div class="modal endpoint-modal-box" role="dialog" aria-label="水准观测端点核对">
        <h3>查看端点 · {{ endpointReport?.levelingRegNo || endpointRow?.['登记编号'] }}</h3>
        <p class="page-desc">核对该次水准观测原记录的两个端点在控制点台账中的坐标可用性。</p>
        <div v-if="endpointReport" class="table-scroll">
          <table class="data-table">
            <thead>
              <tr><th>角色</th><th>点号</th><th>台账</th><th>状态</th><th>X / Y</th><th>登记编号</th><th>结论</th></tr>
            </thead>
            <tbody>
              <tr v-for="(ep, epi) in [endpointReport.start, endpointReport.end]" :key="`${ep.point}-${epi}`" :data-testid="`modal-endpoint-${ep.point}`">
                <td>{{ ep.point === endpointReport.startPoint ? '起点' : '终点' }}</td>
                <td><strong>{{ ep.point || '（空）' }}</strong></td>
                <td>{{ ep.inLedger ? '在台账' : '不在台账' }}</td>
                <td>{{ ep.status || '—' }}</td>
                <td>{{ ep.x ?? '—' }} / {{ ep.y ?? '—' }}</td>
                <td>{{ ep.regNo || '—' }}</td>
                <td>
                  <span class="badge" :class="ep.usable ? 'badge-ok' : 'badge-missing'" data-testid="modal-endpoint-usable">
                    {{ ep.usable ? '可用坐标' : '无可用坐标' }}
                  </span>
                  <div class="ep-reason">{{ ep.reason }}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="endpointReport && endpointReport.missing.length" class="error-text" data-testid="endpoint-missing-hint">
          {{ endpointReport.summary }}
          <span v-if="endpointOrderIds.length" class="endpoint-order-ids" data-testid="endpoint-order-ids">
            对应待领补测工单：{{ endpointOrderIds.join('、') }}
          </span>
        </p>
        <div class="page-actions">
          <RouterLink
            v-if="endpointReport && endpointReport.missing.length"
            class="btn primary"
            data-testid="endpoint-go-supplement"
            to="/leveling/supplements"
            @click="showEndpointModal = false"
          >按缺失端点领取补测工单</RouterLink>
          <button class="btn" type="button" data-testid="close-endpoint" @click="showEndpointModal = false">关闭</button>
        </div>
      </div>
    </div>

    <details class="cross-module-panel" data-testid="cross-module-panel" :open="showCrossModule">
      <summary class="cross-module-toggle" @click.prevent="toggleCrossModule">
        跨模块数据流分析（{{ relevantFlows.length }} 组关联）
        <span class="toggle-indicator">{{ showCrossModule ? '收起' : '展开' }}</span>
      </summary>
      <div v-if="showCrossModule" class="cross-module-body">
        <div v-if="relevantFlows.length === 0" class="empty-state">
          当前模块暂无跨模块数据流关联
        </div>
        <div v-for="flow in relevantFlows" :key="flow.id" class="flow-card">
          <div class="flow-card-header">
            <h4>{{ flow.name }}</h4>
            <span class="flow-badge" :class="flow.statusClass">{{ flow.outputCount }} 条输出</span>
          </div>
          <p class="flow-desc">{{ flow.description }}</p>
          <ul class="flow-output-list">
            <li
              v-for="(output, oi) in flow.outputs.slice(0, 5)"
              :key="oi"
              class="flow-output-item"
              :class="`status-${output.status}`"
            >
              <span class="output-dot"></span>
              <span class="output-summary">{{ output.summary }}</span>
              <span class="output-meta">({{ output.sourceModule }}#{{ output.sourceId }} → {{ output.targetModule }}#{{ output.targetId }})</span>
              <RouterLink
                v-if="output.supplementOrderIds && output.supplementOrderIds.length"
                class="link output-supplement-link"
                data-testid="cross-to-supplement"
                to="/leveling/supplements"
              >
                去领补测工单（{{ output.supplementOrderIds.join('、') }}）
              </RouterLink>
            </li>
          </ul>
          <p v-if="flow.outputs.length > 5" class="flow-more">… 还有 {{ flow.outputs.length - 5 }} 条输出</p>
        </div>
        <button class="btn ghost" data-testid="refresh-cross-module" @click="refreshCrossModule">
          刷新跨模块分析
        </button>
      </div>
    </details>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import type { CrossModuleFlow } from '@/domain/cross-module'
import { inspectLevelingEndpoints, supplementOrderId } from '@/domain/endpoints'
import type { LevelingEndpointReport } from '@/domain/endpoints'
import { RouterLink } from '@/router'

// 平差页内嵌的领取核对面板按需加载，不进入水准观测首屏脚本图。
const CalcClaimPanel = defineAsyncComponent(() => import('@/components/CalcClaimPanel.vue'))

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const showCrossModule = ref(false)

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

// ----- 跨模块数据流面板（展开时才动态加载分析逻辑，不计入首屏脚本） -----
const allFlows = ref<CrossModuleFlow[]>([])

async function refreshCrossModule() {
  const mod = await import('@/domain/cross-module')
  allFlows.value = mod.executeAllFlows()
}

const relevantFlows = computed(() => {
  return allFlows.value
    .filter(flow => flow.consumer === meta.key || flow.writer === meta.key)
    .map(flow => ({
      ...flow,
      outputCount: flow.outputs.length,
      statusClass:
        flow.outputs.every(o => o.status === 'linked') ? 'all-linked'
        : flow.outputs.some(o => o.status === 'linked') ? 'partial-linked'
        : 'none-linked',
    }))
})

function toggleCrossModule() {
  showCrossModule.value = !showCrossModule.value
  if (showCrossModule.value && allFlows.value.length === 0) {
    void refreshCrossModule()
  }
}
// ---------------------------

// ----- 水准观测「查看端点」弹窗（轻量解析，首屏可用） -----
const showEndpointModal = ref(false)
const endpointRow = ref<EntryRow | null>(null)
const endpointReport = ref<LevelingEndpointReport | null>(null)
const endpointOrderIds = ref<string[]>([])

function openEndpoints(row: EntryRow) {
  endpointRow.value = row
  endpointReport.value = inspectLevelingEndpoints(row)
  endpointOrderIds.value = endpointReport.value.missing.map((ep) =>
    supplementOrderId(row['登记编号'], Number(row.id), ep.point),
  )
  showEndpointModal.value = true
}

/**
 * 锚点情景单 LEVE-38-01 的「查看端点」额外挂一个稳定 testid，
 * 便于性能/冒烟脚本直接定位；其余行沿用 view-endpoints-<id> 约定。
 */
function endpointButtonTestId(row: EntryRow): string {
  return String(row['登记编号'] ?? '') === 'LEVE-38-01' ? 'view-endpoints' : `view-endpoints-${row.id}`
}
// --------------------------------------------------------

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
