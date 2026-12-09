/**
 * 跨模块业务逻辑 — 测绘外业记录的真实数据流
 *
 * 每个数据流组成：消费者(Consumer) 读取 写入者(Writer) 的数据，通过 转换者(Transformer) 产出跨模块结果。
 *
 * 10 组跨模块数据流：
 * 1.  zone_control_bind       测区 → 控制点
 * 2.  control_leveling_closure 控制点 → 水准观测高差闭合
 * 3.  traverse_calc_adjust     导线记录 → 平差计算
 * 4.  control_transform        控制点 → 坐标转换
 * 5.  boundary_review_check    界址记录 → 内业审查
 * 6.  gnss_control_assist      GNSS → 控制点 → 平差
 * 7.  monument_control_bind    标石 → 控制点物理标记
 * 8.  leveling_calc_closure    水准 → 平差闭合
 * 9.  detail_sketch_link       碎部 → 草图关联
 * 10. handover_zone_bind       交接 → 测区关联
 */

import { listRows, allRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { inspectLevelingEndpoints } from './endpoints'
import { orderIdFor } from './supplement'

/* ------------------------------------------------------------------ */
/* 类型定义                                                           */
/* ------------------------------------------------------------------ */

/** 跨模块数据流描述 */
export interface CrossModuleFlow {
  /** 数据流唯一标识 */
  id: string
  /** 中文名称 */
  name: string
  /** 消费者模块 — 读取数据的一方 */
  consumer: string
  /** 写入者模块 — 产生数据的一方 */
  writer: string
  /** 转换逻辑的简短描述 */
  description: string
  /** 跨模块输出记录 */
  outputs: CrossModuleOutput[]
}

/** 跨模块输出项 */
export interface CrossModuleOutput {
  /** 源模块 */
  sourceModule: string
  /** 源记录 ID */
  sourceId: number
  /** 源特征字段 */
  sourceField: string
  /** 目标模块 */
  targetModule: string
  /** 目标记录 ID (0 表示未绑定) */
  targetId: number
  /** 转换结果摘要 */
  summary: string
  /** 状态: linked | unlinked | pending */
  status: 'linked' | 'unlinked' | 'pending'
  /** Flow 2 专用：不可用端点号 */
  missingPoints?: string[]
  /** Flow 2 专用：按缺失端点派生的补测工单 ID */
  supplementOrderIds?: string[]
}

/* ------------------------------------------------------------------ */
/* Flow 1: zone_control_bind — 测区关联控制点                        */
/* ------------------------------------------------------------------ */

export function flowZoneControlBind(): CrossModuleOutput[] {
  const zones = listRows('zone').filter(r => r.status === '已确认')
  const controls = listRows('control')
  const outputs: CrossModuleOutput[] = []

  for (const control of controls) {
    const zoneMatch = zones.find(z =>
      String(z['坐标范围']).includes(String(control['点号']).slice(0, 2))
    )
    outputs.push({
      sourceModule: 'zone',
      sourceId: zoneMatch ? Number(zoneMatch.id) : 0,
      sourceField: '坐标范围',
      targetModule: 'control',
      targetId: Number(control.id),
      summary: zoneMatch
        ? `控制点 ${control['点号']} 归属测区 ${zoneMatch['测区名称']}`
        : `控制点 ${control['点号']} 未关联任何测区`,
      status: zoneMatch ? 'linked' : 'unlinked',
    })
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 2: control_leveling_closure — 控制点坐标引算高差闭合         */
/* ------------------------------------------------------------------ */

export function flowControlLevelingClosure(): CrossModuleOutput[] {
  const levelings = listRows('leveling')
  const outputs: CrossModuleOutput[] = []

  for (const lev of levelings) {
    const report = inspectLevelingEndpoints(lev)
    if (report.missing.length === 0 && report.start.x !== null && report.end.x !== null && report.start.y !== null && report.end.y !== null) {
      const dx = (report.start.x ?? 0) - (report.end.x ?? 0)
      const dy = (report.start.y ?? 0) - (report.end.y ?? 0)
      const closure = Math.sqrt(dx * dx + dy * dy).toFixed(3)
      outputs.push({
        sourceModule: 'control',
        sourceId: Number(report.start.row?.id ?? 0),
        sourceField: 'X坐标',
        targetModule: 'leveling',
        targetId: Number(lev.id),
        summary: `起点 ${report.startPoint} → 终点 ${report.endPoint}，平面距离 ${closure}m`,
        status: 'linked',
      })
    } else {
      const missingPoints = report.missing.map((ep) => ep.point).filter(Boolean)
      const supplementOrderIds = report.missing.map((ep) => orderIdFor(lev, ep.point))
      outputs.push({
        sourceModule: 'control',
        sourceId: 0,
        sourceField: '点号',
        targetModule: 'leveling',
        targetId: Number(lev.id),
        // 保留题目中的原始提示前缀，同时点明具体缺失端点与台账现状。
        summary: report.summary,
        status: 'unlinked',
        missingPoints,
        supplementOrderIds,
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 3: traverse_calc_adjust — 导线水平角参与平差                 */
/* ------------------------------------------------------------------ */

export function flowTraverseCalcAdjust(): CrossModuleOutput[] {
  const traverses = listRows('traverse').filter(r => r.status === '已确认')
  const calcs = listRows('calc')
  const outputs: CrossModuleOutput[] = []

  for (const calc of calcs) {
    const relatedTraverses = traverses.filter(t =>
      String(t['测站编号']).includes(String(calc['项目编号']).replace('CALC-', 'TRAV-'))
    )
    if (relatedTraverses.length > 0) {
      const angleSum = relatedTraverses.reduce((sum, t) => {
        const angle = parseFloat(String(t['水平角']))
        return sum + (isNaN(angle) ? 0 : angle)
      }, 0)
      outputs.push({
        sourceModule: 'traverse',
        sourceId: Number(relatedTraverses[0].id),
        sourceField: '水平角',
        targetModule: 'calc',
        targetId: Number(calc.id),
        summary: `导线 ${relatedTraverses.length} 条，水平角累计 ${angleSum.toFixed(1)}°，参与 ${calc['平差方法']} 平差`,
        status: 'linked',
      })
    } else {
      outputs.push({
        sourceModule: 'traverse',
        sourceId: 0,
        sourceField: '测站编号',
        targetModule: 'calc',
        targetId: Number(calc.id),
        summary: `平差 ${calc['项目编号']} 未关联导线数据`,
        status: 'unlinked',
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 4: control_transform — 控制点坐标转换                        */
/* ------------------------------------------------------------------ */

export function flowControlTransform(): CrossModuleOutput[] {
  const controls = listRows('control').filter(r => r.status === '已确认')
  const transforms = listRows('transform')
  const outputs: CrossModuleOutput[] = []

  for (const trans of transforms) {
    // 判断转换参数中引用了哪些控制点
    const refPoints = controls.filter(c =>
      String(trans['转换参数']).includes(String(c['点号']))
    )
    if (refPoints.length > 0) {
      const transformed = refPoints.map(c => {
        const x = parseFloat(String(c['X坐标']))
        const y = parseFloat(String(c['Y坐标']))
        // 简化的七参数变换：仅演示 kx, ky 分量
        const kx = isNaN(x) ? 0 : x * 1.00005 + 12.5
        const ky = isNaN(y) ? 0 : y * 1.00005 - 8.3
        return `${c['点号']}(${kx.toFixed(3)},${ky.toFixed(3)})`
      })
      outputs.push({
        sourceModule: 'control',
        sourceId: Number(refPoints[0].id),
        sourceField: '点号',
        targetModule: 'transform',
        targetId: Number(trans.id),
        summary: `转换 ${trans['源坐标系']}→${trans['目标系']}，引用控制点 ${refPoints.length} 个: ${transformed.join('; ')}`,
        status: 'linked',
      })
    } else {
      outputs.push({
        sourceModule: 'control',
        sourceId: 0,
        sourceField: '点号',
        targetModule: 'transform',
        targetId: Number(trans.id),
        summary: `转换 ${trans['源坐标系']}→${trans['目标系']} 未引用控制点`,
        status: 'unlinked',
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 5: boundary_review_check — 界址边长内业审查                  */
/* ------------------------------------------------------------------ */

export function flowBoundaryReviewCheck(): CrossModuleOutput[] {
  const boundaries = listRows('boundary').filter(r => r.status === '已确认')
  const reviews = listRows('review')
  const outputs: CrossModuleOutput[] = []

  for (const review of reviews) {
    // 审查结论与相邻宗地关联
    const relatedBoundaries = boundaries.filter(b =>
      String(review['图幅编号']).includes(String(b['登记编号']).replace('BOUN-', '')) ||
      String(review['审查结论']).includes(String(b['相邻宗地']))
    )
    if (relatedBoundaries.length > 0) {
      const lengths = relatedBoundaries.map(b => String(b['边长距离']))
      outputs.push({
        sourceModule: 'boundary',
        sourceId: Number(relatedBoundaries[0].id),
        sourceField: '边长距离',
        targetModule: 'review',
        targetId: Number(review.id),
        summary: `审查图幅 ${review['图幅编号']}，核对界址 ${relatedBoundaries.length} 条，边长: ${lengths.join(', ')}m，结论: ${review['审查结论']}`,
        status: 'linked',
      })
    } else {
      outputs.push({
        sourceModule: 'boundary',
        sourceId: 0,
        sourceField: '界址点号',
        targetModule: 'review',
        targetId: Number(review.id),
        summary: `审查 ${review['图幅编号']} 未关联界址边长数据`,
        status: 'unlinked',
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 6: gnss_control_assist — GNSS辅助控制点精度                  */
/* ------------------------------------------------------------------ */

export function flowGnssControlAssist(): CrossModuleOutput[] {
  const gnssRecords = listRows('gnss').filter(r => r.status === '已确认')
  const controls = listRows('control')
  const outputs: CrossModuleOutput[] = []

  for (const gnss of gnssRecords) {
    const matchedControl = controls.find(c =>
      String(c['点号']) === String(gnss['点号'])
    )
    if (matchedControl) {
      const satCount = Number(gnss['卫星数量'])
      const precision = satCount >= 12 ? '高精度(≤2cm)' : satCount >= 8 ? '中精度(≤5cm)' : '低精度(>5cm)'
      outputs.push({
        sourceModule: 'gnss',
        sourceId: Number(gnss.id),
        sourceField: '卫星数量',
        targetModule: 'control',
        targetId: Number(matchedControl.id),
        summary: `GNSS ${gnss['点号']} 卫星${satCount}颗，${precision}，辅助控制点 ${matchedControl['点号']} 坐标解算`,
        status: 'linked',
      })
    } else {
      outputs.push({
        sourceModule: 'gnss',
        sourceId: Number(gnss.id),
        sourceField: '点号',
        targetModule: 'control',
        targetId: 0,
        summary: `GNSS ${gnss['点号']} 未匹配到对应控制点`,
        status: 'unlinked',
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 7: monument_control_bind — 标石标记控制点物理位置            */
/* ------------------------------------------------------------------ */

export function flowMonumentControlBind(): CrossModuleOutput[] {
  const monuments = listRows('monument').filter(r => r.status === '已确认')
  const controls = listRows('control')
  const outputs: CrossModuleOutput[] = []

  for (const mon of monuments) {
    const matchedControl = controls.find(c =>
      String(c['点号']) === String(mon['点号'])
    )
    outputs.push({
      sourceModule: 'monument',
      sourceId: Number(mon.id),
      sourceField: '点号',
      targetModule: 'control',
      targetId: matchedControl ? Number(matchedControl.id) : 0,
      summary: matchedControl
        ? `标石 ${mon['点号']} (${mon['标石类型']}) 已标记控制点 ${matchedControl['点号']}， 埋设 ${mon['埋设日期']}`
        : `标石 ${mon['点号']} 未匹配控制点记录`,
      status: matchedControl ? 'linked' : 'unlinked',
    })
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 8: leveling_calc_closure — 水准高差参与闭合精度计算          */
/* ------------------------------------------------------------------ */

export function flowLevelingCalcClosure(): CrossModuleOutput[] {
  const levelings = listRows('leveling').filter(r => r.status === '已确认')
  const calcs = listRows('calc')
  const outputs: CrossModuleOutput[] = []

  for (const calc of calcs) {
    const relatedLeveling = levelings.filter(l =>
      String(l['登记编号']).includes(String(calc['项目编号']).replace('CALC-', 'LEVE-'))
    )
    if (relatedLeveling.length > 0) {
      const heightSum = relatedLeveling.reduce((sum, l) => {
        const h = parseFloat(String(l['高差值']))
        return sum + (isNaN(h) ? 0 : h)
      }, 0)
      const isOk = Math.abs(heightSum) < 0.05
      outputs.push({
        sourceModule: 'leveling',
        sourceId: Number(relatedLeveling[0].id),
        sourceField: '高差值',
        targetModule: 'calc',
        targetId: Number(calc.id),
        summary: `水准 ${relatedLeveling.length} 段，高差累计 ${heightSum.toFixed(4)}m，闭合 ${isOk ? '合格' : '超限'}`,
        status: isOk ? 'linked' : 'pending',
      })
    } else {
      outputs.push({
        sourceModule: 'leveling',
        sourceId: 0,
        sourceField: '起点号',
        targetModule: 'calc',
        targetId: Number(calc.id),
        summary: `平差 ${calc['项目编号']} 未关联水准观测`,
        status: 'unlinked',
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 9: detail_sketch_link — 碎部点关联外业草图                   */
/* ------------------------------------------------------------------ */

export function flowDetailSketchLink(): CrossModuleOutput[] {
  const details = listRows('detail')
  const sketches = listRows('sketch')
  const outputs: CrossModuleOutput[] = []

  for (const sketch of sketches) {
    const linkedDetails = details.filter(d =>
      String(d['连接关系']).includes(String(sketch['图幅编号']))
    )
    if (linkedDetails.length > 0) {
      const featureNames = linkedDetails.map(d => String(d['地物名称']))
      outputs.push({
        sourceModule: 'detail',
        sourceId: Number(linkedDetails[0].id),
        sourceField: '地物名称',
        targetModule: 'sketch',
        targetId: Number(sketch.id),
        summary: `草图 ${sketch['草图名称']} (${sketch['图幅编号']}) 关联碎部 ${linkedDetails.length} 点: ${featureNames.join(', ')}`,
        status: 'linked',
      })
    } else {
      outputs.push({
        sourceModule: 'detail',
        sourceId: 0,
        sourceField: '点号',
        targetModule: 'sketch',
        targetId: Number(sketch.id),
        summary: `草图 ${sketch['草图名称']} 未关联碎部点`,
        status: 'unlinked',
      })
    }
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* Flow 10: handover_zone_bind — 外业交接关联测区                    */
/* ------------------------------------------------------------------ */

export function flowHandoverZoneBind(): CrossModuleOutput[] {
  const handovers = listRows('handover')
  const zones = listRows('zone')
  const outputs: CrossModuleOutput[] = []

  for (const handover of handovers) {
    const matchedZone = zones.find(z =>
      String(z['测区名称']).includes(String(handover['交接区域']))
    )
    outputs.push({
      sourceModule: 'handover',
      sourceId: Number(handover.id),
      sourceField: '交接区域',
      targetModule: 'zone',
      targetId: matchedZone ? Number(matchedZone.id) : 0,
      summary: matchedZone
        ? `交接 ${handover['交出人员']} → ${handover['接手人员']}，区域 ${handover['交接区域']} 归属测区 ${matchedZone['测区名称']}`
        : `交接区域 ${handover['交接区域']} 未匹配测区`,
      status: matchedZone ? 'linked' : 'unlinked',
    })
  }
  return outputs
}

/* ------------------------------------------------------------------ */
/* 聚合入口 — 全部跨模块数据流                                       */
/* ------------------------------------------------------------------ */

export const ALL_FLOWS: CrossModuleFlow[] = [
  {
    id: 'zone_control_bind',
    name: '测区→控制点关联',
    consumer: 'control',
    writer: 'zone',
    description: '将控制点通过坐标范围与所属测区建立归属关系',
    outputs: [],
  },
  {
    id: 'control_leveling_closure',
    name: '控制点→水准高差闭合',
    consumer: 'leveling',
    writer: 'control',
    description: '水准观测引用控制点坐标，计算平面距离辅助高差闭合检查',
    outputs: [],
  },
  {
    id: 'traverse_calc_adjust',
    name: '导线→平差计算',
    consumer: 'calc',
    writer: 'traverse',
    description: '导线记录的水平角数据累计后参与平差方法选择与闭合精度估算',
    outputs: [],
  },
  {
    id: 'control_transform',
    name: '控制点→坐标转换',
    consumer: 'transform',
    writer: 'control',
    description: '坐标转换参数在控制点上执行七参数变换后输出目标坐标系结果',
    outputs: [],
  },
  {
    id: 'boundary_review_check',
    name: '界址记录→内业审查',
    consumer: 'review',
    writer: 'boundary',
    description: '内业审查核对界址边长与相邻宗地数据，判定界址合法性',
    outputs: [],
  },
  {
    id: 'gnss_control_assist',
    name: 'GNSS→控制点辅助',
    consumer: 'control',
    writer: 'gnss',
    description: 'GNSS定位卫星数量决定精度等级，辅助控制点坐标解算',
    outputs: [],
  },
  {
    id: 'monument_control_bind',
    name: '标石→控制点标记',
    consumer: 'control',
    writer: 'monument',
    description: '标石记录将物理标志物与控制点号绑定，提供现场可寻址性',
    outputs: [],
  },
  {
    id: 'leveling_calc_closure',
    name: '水准→平差闭合',
    consumer: 'calc',
    writer: 'leveling',
    description: '水准观测高差值累计后判定闭合误差是否合格',
    outputs: [],
  },
  {
    id: 'detail_sketch_link',
    name: '碎部→草图关联',
    consumer: 'sketch',
    writer: 'detail',
    description: '碎部点通过连接关系字段映射到外业草图图幅',
    outputs: [],
  },
  {
    id: 'handover_zone_bind',
    name: '交接→测区关联',
    consumer: 'zone',
    writer: 'handover',
    description: '外业交接记录通过区域名称与测区建立归属关系',
    outputs: [],
  },
]

/** 执行所有跨模块数据流，返回带输出结果的 flows */
export function executeAllFlows(): CrossModuleFlow[] {
  const flowFnMap: Record<string, () => CrossModuleOutput[]> = {
    zone_control_bind: flowZoneControlBind,
    control_leveling_closure: flowControlLevelingClosure,
    traverse_calc_adjust: flowTraverseCalcAdjust,
    control_transform: flowControlTransform,
    boundary_review_check: flowBoundaryReviewCheck,
    gnss_control_assist: flowGnssControlAssist,
    monument_control_bind: flowMonumentControlBind,
    leveling_calc_closure: flowLevelingCalcClosure,
    detail_sketch_link: flowDetailSketchLink,
    handover_zone_bind: flowHandoverZoneBind,
  }

  return ALL_FLOWS.map(flow => ({
    ...flow,
    outputs: (flowFnMap[flow.id] || (() => []))(),
  }))
}

/** 获取跨模块数据流总览统计数据 */
export function crossModuleStats() {
  const flows = executeAllFlows()
  const allOutputs = flows.flatMap(f => f.outputs)
  return {
    totalFlows: flows.length,
    linkedFlows: flows.filter(f => f.outputs.some(o => o.status === 'linked')).length,
    linkedCount: allOutputs.filter(o => o.status === 'linked').length,
    unlinkedCount: allOutputs.filter(o => o.status === 'unlinked').length,
    pendingCount: allOutputs.filter(o => o.status === 'pending').length,
    flows,
  }
}