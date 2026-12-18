# 销存系统（selling-electron）

Windows 桌面销存系统（POS / 进销存）：Electron + Vue 3 + TypeScript + better-sqlite3，含商品、进货、销售、报表全链路与独立设计的小票打印子系统（ESC/POS 原始指令直发热敏打印机 + HTML 同源预览）。

## 功能

- **商品管理**：新增（条码/名称/初始库存）/ 编辑 / 删除 / 搜索（名称或条码）；库存调整留审计流水；**SN 商品**（一物一码，建档定类型不可互转，库存=在库 SN 数，SN 台账浏览与删除）；**改动记录**（编辑/调库存/删除/删 SN 全部留痕：原因必填 + 逐字段旧→新 + 时间，行内「记录」弹窗查最近 100 条）
- **进货管理**：采购入库单（多商品行 + SN 行逐个录入，扫码前缀自动匹配商品），事务内自动增加库存并写流水；**整单作废**（原因必填留档，库存冲减可为负，SN 台账回滚释放可重新进货，存在已售 SN 拒绝整单并指引先作废销售单）
- **销售结账**：扫码或双击加购、购物车数量/单价可改、自动合计；结账弹窗可填客户信息（姓名/电话/地址/客户备注，电话自动关联已有客户）与订单信息（是否参与国补/订单备注/销售人员，销售人员缓存最近输入快选）；事务扣库存后弹小票预览；允许负库存（商品列表标红提示）
- **客户管理**：客户档案（电话唯一去重），列表搜索 / 新增 / 编辑；结账与订单侧按电话自动建档关联，客户信息修改后历史订单实时显示最新
- **作废销售**：整单作废（事务回滚库存，报表自动剔除）
- **销售记录**：按日期/状态/客户姓名/电话/是否国补筛选，列表含国补/销售人员/订单备注/客户列，双击查看明细（可修改国补/订单备注/销售人员/客户关联），随时重打小票（使用当前模板）
- **报表**：日报 / 月报（按日分桶，日报含国补销售额小计与明细两列），导出 `.txt` / `.xlsx` / `.docx`
- **小票打印**：模板体系（表单式编辑 + 实时预览 + 可用变量说明区，58mm/80mm 双纸宽）、ESC/POS 指令直发（粗体/倍高倍宽/居中/自动切纸/Logo 光栅钳制纸宽）、四种通道（Windows spooler RAW 主通道 / tcp 辅 / 串口备 / driver 驱动渲染兜底——「云」打印机兼容）、打印串行队列（连续结账不交叠）
- **设置**：店铺信息、打印机通道配置、Logo 上传；**扫码设置**——扫码枪输入「强制输入」大小写（不做转换 / 大写 / 小写，仅作用于扫码枪输入的商品条码与 SN，手动输入与历史数据不变）；打印机诊断面板（一键采集 → 17 条规则判定 → L1/L2 修复建议与执行 → 三层报告导出）；打印高级选项（实验）——driver 通道显式 DPI / 驱动默认页尺寸两条 workaround 开关（值域校验 + 诊断报告观测留档）；编码探针——RAW 通道一张纸打八段探针（ASCII / UTF-8 / GBK+FS& / GS v 0 光栅 + 汉字模式×编码矩阵 S5–S7 + 光栅尺寸阶梯 S8），纸上结果直接定位系统打印通道的中文修法

## 架构（文字版）

```
shared/types/ipc.ts ── IPC 契约唯一真源（IpcChannels：通道名 + req + res）
    │  main 侧 typedHandle 把 res 类型钉在装配入口（注册即收集，契约注册
    │  完整性有运行时测试兜底）；renderer 侧 createTypedInvoke 按契约收窄调用
renderer (Vue 3 + Element Plus, hash router)
    │  views/* 页面编排壳 + components/*（cart/common/pos/products/purchases/
    │  receipt/sales/scanner/settings/template-editor——受控组件 props+emits）
    │  window.api（typed invoke，无魔法字符串）
preload (contextBridge API surface——PosApi 由 IpcReq<K>/IpcRes<K> 从契约派生，
    │    无手写重复声明)
    │  IPC（typed IpcChannels 契约）
main (Electron 主进程)
    ├── ipc/*          薄装配层：typedHandle 注册 + 参数校验 + 调 service
    │                  （ipc 间禁止横向 import——ESLint 护栏）
    ├── services/*     业务核心（纯 TS + DI，vitest 免 Electron 可测；
    │                  settings 域已 service 化——纯映射/校验/Logo 文件助手）
    ├── common/        跨层共享词汇：5 个 ServiceError 业务错误类
    │                  （db 与 services 同引，打断 repo↔service 循环依赖）
    ├── db/            better-sqlite3（WAL + PRAGMA user_version 迁移）
    │     └── repositories/*  DAL（SQL + 领域错误；禁 import services/ipc——ESLint 护栏）
    ├── printing/      ★ 打印子系统（全进程唯一串行队列，结账/测试打印/探针同队）
    │     ├── escpos/  ESC/POS 纯函数生成器（GBK 编码 + 生僻字降级 '?' + Logo 光栅钳制纸宽/8 点对齐）
    │     │            + 字符网格数学（58mm=32 列 / 80mm=48 列，三渲染同源）
    │     ├── driver/  收据 HTML 生成器（driver 通道载荷——驱动渲染兜底的第三渲染器）
    │     ├── channels/ spooler(主) / tcp(辅) / serial(备) / driver(驱动渲染兜底) + 串行队列
    │     └── diagnostics/ 打印机诊断（PowerShell 采集 → 规则引擎 17 条 → L1/L2 修复动作 → 渲染自检 → 三层报告导出）
    │           └── collect/ 采集子模块（stdout 解析 / 打印机组装 / 状态映射 /
    │                          应用段 / 原语——collect.runner 只留编排）
    ├── export/        txt / xlsx / docx 导出器
    └── scanner/       扫码枪检测器（纯函数状态机 + before-input-event 桥）

模板 JSON（print_templates 表）是唯一事实源：
  同一模板 + 共享字符网格数学 → [ESC/POS 字节流] 与 [HTML 预览] 与 [driver 渲染 HTML] 三渲染同源

架构护栏：ESLint no-restricted-imports 锁进程边界（renderer/preload/shared 禁反向依赖）
  + main 内部分层（db ← services ← ipc 单向）+ max-lines 防巨型文件回潮——违例即 lint 报错
```

数据模型（13 表）：`products`、`purchase_orders` + `purchase_items`、`sales` + `sale_items`、`customers` + `sale_extras`（1:1 订单附加：客户引用/国补/订单备注/销售人员）、`stock_movements`（审计链，来源五值 sale/purchase/manual/sale_void/purchase_void）、`product_sns`（SN 台账，一物一码）、`product_change_logs`（商品改动记录，逐字段旧→新 + 必填原因）、`logos`、`print_templates`、`settings`。销售/进货明细行均含**商品快照字段**；客户信息为引用（改档案后历史订单显示最新）；商品删除为逻辑删除（软删行保留，`product_id` 引用持续有效），历史单据与审计链完整可读；进货单支持整单作废（不物理删除行，头表留档原因与时间）。

## 技术栈

| 层 | 技术 |
|---|---|
| 框架 | Electron 44 + electron-vite 6（rolldown）+ Vue 3.5 + TypeScript 5.9 |
| UI | Element Plus 2.x（中文 locale） |
| 存储 | better-sqlite3 v13（N-API prebuilds，免 rebuild；WAL 模式；`PRAGMA user_version` 迁移） |
| 打印 | node-thermal-printer（ESC/POS 指令生成，纯函数零 I/O） |
| 导出 | exceljs（xlsx）/ docx（.docx）/ 原生 txt（UTF-8 BOM + CRLF） |
| 测试 | vitest（单元 + golden 字节矩阵，1116 用例）+ Playwright `_electron`（E2E 108 场景，含打印机诊断 11 场景） |
| 质量护栏 | ESLint 10（vue3 recommended + TS recommended + no-restricted-imports 架构分层锁 + max-lines） |
| 打包 | electron-builder 26（NSIS） |

## 开发

环境要求：Node.js ≥ 22.12，npm ≥ 9。Linux/macOS 亦可开发（Windows-only 功能已 mock/skip）。

```bash
npm install        # postinstall 自动补齐 Electron 二进制（install-electron）
npm run dev        # 启动开发（HMR）
npm run typecheck  # 类型检查（node + web 两侧）
npm run lint       # ESLint（vue3 + TS recommended + 架构分层/文件行数护栏）
npm test           # vitest 单元测试（1116 用例）
npm run test:e2e   # Playwright E2E（globalSetup 自动先构建 out/）
npm run build      # 构建 out/（main/preload/renderer）
```

## 打包与 CI

本地（Linux 开发机）可做**冒烟级**打包验证：

```bash
npm run build
npx electron-builder --dir    # 产出 release/linux-unpacked（asar 产物直接可跑）
npx electron-builder --win nsis   # Linux 上产出未含 uninstaller 的 stub（见下）
```

> **注意**：完整的 Windows NSIS 安装包在 **GitHub Actions（windows-latest）** 上产出——NSIS 的
> uninstaller 提取步骤在非 Windows 平台需要 wine，本项目不作此依赖。推送到 GitHub 后 CI 自动执行：

CI（`.github/workflows/release.yml`）——**正式发布流程**：推送 `v*` tag（与 package.json 版本一致，如 `v0.3.0`）→ 全质量门 → 自动发布到 GitHub Releases：

1. **test**（windows-latest）：lint → typecheck → vitest → Playwright E2E（驱动真实 Electron 窗口，含 tcp mock 打印场景）
2. **release**（windows-latest，依赖 test）：tag 与版本号防呆校验 → `npm run build` → `electron-builder --win nsis --publish never` 产包 → gh CLI 幂等发布（规避 electron-builder v26 双 draft 竞态）→ GitHub Releases 上架 `selling-electron-setup-<版本>.exe`（中文安装向导、可选安装目录）

> GitHub 侧日常 push 验证的旧 ci.yml 已停用（`ci.yml.bak` 留档）；日常快速反馈由 **GitCode 侧
> ci.yml**（Linux）承担：push/PR 到 main 触发 lint → typecheck → vitest → build 秒级质量门。
> GitCode 镜像的 Release 同步为手动（GitHub Releases 下载 exe → GitCode Release 页上传）。

## 数据位置与手动备份

所有业务数据保存在单个 SQLite 文件中（WAL 模式）：

| 系统 | 路径 |
|---|---|
| Windows | `%APPDATA%\selling-electron\pos.db`（即 `C:\Users\<用户名>\AppData\Roaming\selling-electron\`） |

**手动备份步骤**：

1. **先完全关闭**「销存系统」（数据写入中直接复制可能得到不一致快照）
2. 打开数据目录，复制 `pos.db`；若同目录存在 `pos.db-wal`、`pos.db-shm`，一并复制
3. 恢复：关闭应用后，将备份文件复制回原位置（覆盖）即可

WAL 说明：`.db` 是主数据库文件；`.db-wal` 是预写日志（应用运行期间的最近写入暂存）；`.db-shm` 是 WAL 共享内存索引。应用正常退出时 WAL 日志会自动合并回 `.db`（此时目录里可能只剩 `pos.db`）——但备份时**三文件一起复制最稳妥**。

> **旧版本数据库不兼容提示（1.0.0-beta）**：本版本的数据库 schema 已改为单文件直接初始化（历史增量迁移已合并）。
> 升级安装后首次启动若检测到旧版本数据库，会弹出确认框：点击「删除旧数据并继续」将自动删除
> `pos.db`（连同 `pos.db-wal`、`pos.db-shm`）并重建全新库；点击「退出」则不做任何改动，
> 可自行备份数据目录后再处理。该询问仅 1.0.0-beta 版本生效。

## 真机验证

安装包与打印/扫码等真机环节的逐项验证指引：**[docs/windows-manual-checklist.md](docs/windows-manual-checklist.md)**（13 项：安装建库、打印机列表、spooler 测试打印、结账打印全要素、tcp 通道、扫码枪（含中文输入法状态）、连续结账串行、生僻字降级、数据备份、打印机诊断（含 spike 验证）、v2 真机闭环（已回填）、v3 复测与编码探针、v3.1 细笔画白点复测）。

## 已知设计边界

- 无登录/操作员体系（打开即用，用户决策）
- 购物车不持久化（关应用即弃，用户决策）
- 无自动更新 / 崩溃上报 / 遥测（锁定清单）
- 重打小票使用**当前**模板（非销售时点模板）
- GBK 外字符（部分生僻字/emoji）在小票纸上降级为 `?`（数据不受影响）
- 打印失败不影响销售落库（销售先保存，打印异步 best-effort，可从销售记录重打）
