# 测绘外业记录

登记测区控制点与观测手簿，管理仪器台账与坐标转换，生成测绘成果报告。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 测区登记 | `zone` | 测区登记 | 测区名称、坐标范围、作业日期 |
| 控制点记 | `control` | 控制点记 | 点号、X坐标、Y坐标 |
| 水准观测 | `leveling` | 水准观测 | 起点号、终点号、高差值 |
| 导线记录 | `traverse` | 导线记录 | 测站编号、前视点、水平角 |
| 碎部点记 | `detail` | 碎部点记 | 点号、地物名称、连接关系 |
| 外业草图 | `sketch` | 外业草图 | 图幅编号、草图名称、绘制人员 |
| 卫星定位 | `gnss` | 卫星定位 | 点号、卫星数量、定位精度 |
| 实地拍照 | `photo` | 实地拍照 | 照片编号、拍摄对象、拍摄方位 |
| 仪器台账 | `instrument` | 仪器台账 | 仪器编号、检定日期、精度等级 |
| 标石记录 | `monument` | 标石记录 | 点号、标石类型、埋设日期 |
| 坐标转换 | `transform` | 坐标转换 | 源坐标系、目标系、转换参数 |
| 界址记录 | `boundary` | 界址记录 | 界址点号、相邻宗地、边长距离 |
| 内业审查 | `review` | 内业审查 | 图幅编号、审查结论、审查人员 |
| 测绘报告 | `report` | 测绘报告 | 项目名称、完成日期、提交单位 |
| 成果归档 | `archive` | 成果归档 | 档案编号、归档日期、保管期限 |
| 平差计算 | `calc` | 平差计算 | 项目编号、平差方法、闭合精度 |
| 元数据录 | `metadata` | 元数据录 | 项目编号、采用基准、比例尺 |
| 外业交接 | `handover` | 外业交接 | 交出人员、接手人员、交接区域 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `survey-field-desk:entries` 这一项，或调用 `resetModule(模块)`。

## B3-B5 水准缺端点补测链路（webaq02）

水准记录引用的端点必须在控制点台账中有**已签认的数字坐标**才算可用
（见 `frontend/src/domain/endpoints.ts`）。以种子情景 `LEVE-38-01（B3→B5）` 为例：
B3（`CONT-B3-202609`）已在台账且坐标可用，B5 无可用坐标，跨模块分析会把
`水准观测 B3-B5 控制点缺失` 细化到具体缺失端点，并按缺失端点派生补测工单
`SUP-LEVE-38-01-B5`（`frontend/src/domain/supplement.ts`，状态持久化在
`survey-field-desk:supplement-state:v1`）。

- 补测工单视图：`/leveling/supplements`（`frontend/src/views/SupplementBoard.vue`）。
  按缺失端点分组，每张工单展示原记录两个端点的台账/坐标状态与**可领补测项**；
  已可用端点不会生成补测项，提交 B3 坐标会被拒绝（补测只能落到 B5）。
- 办理动作：班长 `acceptOrder` 受理 → 接单者 `claimOrder/resumeOrder` 领取/恢复 →
  `submitCoordinate` 提交签认坐标与所依据读数（并行两组可各交一份，共用同一 B5 登记号
  与同一轮 B3 起算依据、坐标值不同）→ `recordReading` 补录欠缺观测 →
  `verifySubmission` 独立核对 → `registerControlFromSubmission` 补入控制点台账。
- 平差领取核对：`/calc/claims`（`frontend/src/views/CalcClaimBoard.vue` +
  `frontend/src/components/CalcClaimPanel.vue`，也内嵌在 `/calc` 工作台页）。
  `claimAdjustment` 对同一水准单**幂等领取一次**；多份已核对提交时由经办
  `adoptSubmission` 选定唯一一份，原子生成唯一一个 `AdjustmentResult`
  （起终点、坐标、登记号、读数全部快照自那次受理的补测结果），其余提交置为
  `未采用` 且可查回；`startDerivation` 依所选读数开始本轮引算，
  `buildFieldReport` 生成口径随采用份变化的外业报告（采用原班则用原班签认坐标）。
- 工单视图上的「载入 B3-B5 双组交坐标情景」按钮会装入题目并发检查点
  （两份待采用坐标、尚无领取结果），便于复核两条采用分支。
- 性能：路由视图、跨模块分析、补测/平差状态机与领域桶均为按需动态加载，
  自定义轻量历史路由（`frontend/src/router/index.ts`，替代 vue-router）；
  生产构建后用全新 Chromium 配置打开 `/leveling`、不展开跨模块详情时，
  全部脚本 `encodedBodySize` 合计约 42.8 KB（预算 47000 B）。

## 测试

```bash
cd frontend
npm test          # vitest：通用链路 95 例 + B3-B5 补测状态机 13 例
npm run build     # vue-tsc 类型检查 + 生产构建
```
