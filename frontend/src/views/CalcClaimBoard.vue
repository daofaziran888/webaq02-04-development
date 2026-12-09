<template>
  <section class="page calc-claims-page" data-testid="calc-claims-page">
    <header class="page-head">
      <div>
        <h2>平差列表 · 复测结果领取与采用核对</h2>
        <p class="page-desc">
          平差经办只打开同一个待确认水准单领取复测结果：一次实际领取只产生一份有效结果。
          两份 B5 坐标都已独立核对且对本轮适用时，由经办核对起终点、坐标与读数后选定一份；
          未被采用的提交仍保留「未采用」状态可查回。
        </p>
      </div>
      <div class="page-actions">
        <RouterLink class="btn" data-testid="back-calc" to="/calc">返回平差计算列表</RouterLink>
        <RouterLink class="btn" data-testid="goto-supplement-board" to="/leveling/supplements">补测工单视图</RouterLink>
      </div>
    </header>

    <CalcClaimPanel />
  </section>
</template>

<script setup lang="ts">
import CalcClaimPanel from '@/components/CalcClaimPanel.vue'
import { RouterLink } from '@/router'
</script>
