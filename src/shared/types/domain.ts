/**
 * 领域 DTO 全集（主/渲染两侧共享的数据契约）。
 *
 * 字段命名与 ER schema 列名一一对应（snake_case，如
 * SaleItem.product_name ↔ sale_items.product_name 快照列——G4），
 * 便于 repository 行映射零翻译。
 * 铁律 G1：金额一律整数分 `*_cents: number`，数量一律整数，
 * 元单位浮点只存在于 UI/导出层的边界格式化。
 */

import type { PaperWidth } from '../receipt/char-grid'

// ══════════════ 商品 ══════════════

/**
 * 商品计存类型（products.tracking——D-SN1）：
 * - 'quantity' 批量计商品（原逻辑：stock 整数计数）
 * - 'sn' SN 商品（一物一码，逐个录 SN；建后不可互转）
 */
export type ProductTracking = 'quantity' | 'sn'

/** 商品（products 表；允许负库存——D2） */
export interface Product {
  id: number
  /** UNIQUE + nullable（D17：无条码商品靠搜索加购） */
  barcode: string | null
  name: string
  /** 默认售价（分）；nullable——购物车自动带出可改 */
  default_price_cents: number | null
  /** 允许负数（D2：UI 负库存标红）；SN 商品=在库 SN 数冗余汇总（D-SN13） */
  stock: number
  /** 计存类型（建后不可改——D-SN1） */
  tracking: ProductTracking
  /** SN 前缀（空串=无前缀；仅进货侧扫 SN 自动匹配商品用——D-SN2） */
  sn_prefix: string
  created_at: string
  updated_at: string
}

/**
 * 商品列表行（products:list res 行）：Product + 删除影响计数——通道封闭
 * 约束下 UI 删除确认弹窗「N 条历史单据」引用数的唯一获取途径。
 * 定义在 shared 层：main（product.repo/product.service 产出）与
 * renderer（ProductsView 消费）同源，杜绝两侧手写镜像漂移。
 */
export interface ProductRow extends Product {
  /** 关联的 sale_items + purchase_items 行数（删除弹窗文案用） */
  willOrphan: number
}

/**
 * 购物车行（renderer 侧内存结构，不落库——D21）。
 * 重复扫码合并行规则（D16）：行 key = product_id + unit_price_cents。
 */
export interface CartItem {
  product_id: number
  name: string
  barcode: string | null
  quantity: number
  unit_price_cents: number
  /** SN 行标识；批量计行 null（SN 行 quantity 恒 1、禁合并——D-SN7） */
  sn: string | null
}

// ══════════════ 销售 ══════════════

/** 销售单状态（sales.status） */
export type SaleStatus = 'completed' | 'voided'

/** 销售单头（sales 表） */
export interface Sale {
  id: number
  /** yyyyMMdd-NNNN（D18 按日序列） */
  sale_no: string
  total_cents: number
  item_count: number
  status: SaleStatus
  voided_at: string | null
  created_at: string
}

/** 销售明细行（sale_items 表；含商品快照，product_id nullable——G4） */
export interface SaleItem {
  id: number
  sale_id: number
  product_id: number | null
  product_name: string
  barcode: string | null
  quantity: number
  unit_price_cents: number
  subtotal_cents: number
  /** SN 快照（D-SN12 小票/明细展示）；批量计行 null */
  sn: string | null
}

/** 销售单明细（头 + 行 + 附加信息，sales:detail / sales:updateExtra / printing:preview 消费） */
export interface SaleDetail extends Sale {
  items: SaleItem[]
  /**
   * 附加信息（sale_extras 旁挂行 + 平铺 customer，见下方 SaleExtraInfo）。
   * 旧单（迁移前/无附加行）整体为 null——禁止空对象冒充。
   */
  extras: SaleExtraInfo | null
}

/** 结账请求行（购物车行 → service 内查快照落库） */
export interface CheckoutItem {
  product_id: number
  /** SN 行恒 1（service 校验——D-SN7） */
  quantity: number
  unit_price_cents: number
  /** SN 行必填非空（service 校验）；批量计行 null */
  sn: string | null
}

// ══════════════ 客户与订单附加信息 ══════════════

/**
 * 客户（customers 表，7 列一一对应）。
 * phone NOT NULL UNIQUE：散客空串占位只可插一行（二插 UNIQUE 报错，repo 侧防）。
 */
export interface Customer {
  id: number
  name: string
  phone: string
  address: string
  note: string
  created_at: string
  updated_at: string
}

/**
 * 结账客户信息输入（sales:checkout extras.customer / sales:updateExtra
 * customer 的裸值形状；建新/匹配已有客户由 service 决定）。
 */
export interface CheckoutCustomerInput {
  name: string
  phone: string
  address: string
  note: string
}

/**
 * 结账附加信息（sales:checkout req.extras；整体可选——不传则不落 sale_extras 行）。
 * 字段与 sale_extras 列对应；salesperson 另写 settings 的
 * recent_salespersons 最近输入队列（定案：不进 AppSettings 白名单）。
 */
export interface CheckoutExtrasInput {
  customer?: CheckoutCustomerInput | null
  /** 国补标记（sale_extras.is_national_subsidy，SQLite INTEGER 0/1 → 布尔） */
  is_national_subsidy?: boolean
  /** 订单备注（sale_extras.order_note） */
  order_note?: string
  /** 销售人员（sale_extras.salesperson） */
  salesperson?: string
}

/**
 * 销售附加信息（sale_extras 行 + LEFT JOIN customers 平铺 customer）。
 * sale_extras.sale_id 兼 PRIMARY KEY（1:1 旁挂，同单天然至多一行）。
 */
export interface SaleExtraInfo {
  sale_id: number
  customer_id: number | null
  is_national_subsidy: boolean
  order_note: string | null
  salesperson: string | null
  /** customer_id 非空时关联行；无关联客户为 null */
  customer: Customer | null
}

/**
 * 日报明细行销售头（reports:daily 专用）：Sale + sale_extras 平铺列。
 * 不并入 Sale 本体——sales:list / printing 等消费方零波及（Sale 接口铁律不动）。
 */
export interface SaleWithExtras extends Sale {
  is_national_subsidy: boolean
  order_note: string | null
}

/**
 * 销售记录列表行（sales:list 专用）：Sale + 附加/客户平铺列（双 LEFT JOIN）。
 * 双 LEFT JOIN（sale_extras + customers）语义与 report.repo 的
 * SaleWithExtras 同源：无附加行/无客户列全为 null，is_national_subsidy
 * 无附加行归 false（与报表口径一致）。不并入 Sale 本体（Sale 铁律不动）。
 */
export interface SaleListItem extends Sale {
  is_national_subsidy: boolean
  salesperson: string | null
  order_note: string | null
  customer_name: string | null
  customer_phone: string | null
}

// ══════════════ 进货 ══════════════

/** 进货单状态（purchase_orders.status；作废不物理删除行——同销售 D3 哲学） */
export type PurchaseStatus = 'completed' | 'voided'

/** 进货单头（purchase_orders 表） */
export interface PurchaseOrder {
  id: number
  /** yyyyMMdd-NNNN（D18，与销售独立日序列） */
  order_no: string
  note: string | null
  status: PurchaseStatus
  /** 作废时间（status='voided' 时非空） */
  voided_at: string | null
  /** 作废原因（作废时必填落库） */
  void_reason: string | null
  created_at: string
}

/** 进货明细行（purchase_items 表；含商品快照——G4） */
export interface PurchaseItem {
  id: number
  order_id: number
  product_id: number | null
  product_name: string
  barcode: string | null
  quantity: number
  cost_price_cents: number
  /** SN 快照（SN 行每 SN 一行、quantity=1——D-SN10）；批量计行 null */
  sn: string | null
}

/** 进货单明细（头 + 行） */
export interface PurchaseOrderWithItems extends PurchaseOrder {
  items: PurchaseItem[]
}

/**
 * 进货入库请求行（联合类型——D-SN9/10）：
 * - quantity 批量计行（原逻辑）
 * - sn 行：sns 逐个录入，落库展开为每 SN 一行独立 cost_price_cents（值相同）
 */
export type PurchaseInputItem =
  | { kind: 'quantity'; product_id: number; quantity: number; cost_price_cents: number }
  | { kind: 'sn'; product_id: number; sns: string[]; cost_price_cents: number }

/**
 * SN 台账行（商品管理 SN 浏览 / findSn 用——D-SN16）。
 * 已售行带关联销售单号（listSns JOIN sale_items 取，跳转用）；在库为 null。
 */
export interface ProductSn {
  id: number
  product_id: number
  sn: string
  status: 'in_stock' | 'sold'
  sale_id: number | null
  sale_no: string | null
  created_at: string
}

// ══════════════ 商品改动记录 ══════════════

/**
 * 改动动作（product_change_logs.action CHECK 约束）：
 * - 'update' 编辑保存（名称/售价/SN 前缀，批量计可含库存联动——单事务一条记录）
 * - 'stock' 独立手动调库（products:updateStock 通道）
 * - 'delete' 删除商品（软删）
 * - 'sn_delete' 删除在库 SN（stock-1 联动）
 */
export type ProductChangeAction = 'update' | 'stock' | 'delete' | 'sn_delete'

/**
 * 单字段变更明细（changes_json 数组元素）：old/new 保留原始类型
 * （金额=整数分、null 保留 null、字符串原样）；元浮点只在 UI 边界转换（G1）。
 * field='sn' 仅 sn_delete 动作（old=被删 SN，new=null）。
 */
export interface ProductChangeEntry {
  field: 'name' | 'default_price_cents' | 'sn_prefix' | 'stock' | 'sn'
  old: string | number | null
  new: string | number | null
}

/**
 * 商品改动记录（product_change_logs 表 DTO）：一次保存一条（用户定案），
 * changes 由 main 侧解析 changes_json 产出（renderer 不碰 JSON 字符串；
 * 脏 JSON 防御性回落空数组）。软删商品行仍在，FK 有效、历史可查。
 */
export interface ProductChangeLog {
  id: number
  product_id: number
  action: ProductChangeAction
  /** 改动原因（必填非空——service 层校验） */
  reason: string
  /** 逐字段旧→新明细（delete 动作为空数组） */
  changes: ProductChangeEntry[]
  created_at: string
}

// ══════════════ 库存流水 ══════════════

/**
 * 流水来源（stock_movements.source CHECK 约束）：
 * sale_void=销售作废回滚 / purchase_void=进货作废冲减（source_id 各指
 * sale_id / purchase order_id，来源类型自包含、无需 JOIN 推断）
 */
export type StockMovementSource =
  | 'sale'
  | 'purchase'
  | 'manual'
  | 'sale_void'
  | 'purchase_void'

/** 库存流水（stock_movements 表；审计链全覆盖——G5） */
export interface StockMovement {
  id: number
  product_id: number
  /** 正=入库 负=出库 */
  change_qty: number
  before_stock: number
  after_stock: number
  source: StockMovementSource
  /** sale_id / purchase order_id / null(manual) */
  source_id: number | null
  created_at: string
}

// ══════════════ 报表 ══════════════

/** 日报（剔除 voided——D3；date=业务日 yyyy-MM-dd） */
export interface DailyReport {
  date: string
  total_cents: number
  order_count: number
  /** 当日国补单合计（is_national_subsidy=1 单的 total_cents 之和；无国补单为 0） */
  subsidy_total_cents: number
  /** 当日销售详细记录（含国补标记/订单备注平铺列——日报明细行展示用） */
  sales: SaleWithExtras[]
}

/** 月报按日分桶行（date=yyyy-MM-dd；T14 上提 shared，结构与导出层历史 MonthlyBucket 逐字段一致） */
export interface DailyBucket {
  date: string
  total_cents: number
  order_count: number
}

/** 月报（剔除 voided；month=yyyy-MM） */
export interface MonthlyReport {
  month: string
  total_cents: number
  order_count: number
  /** 按日分桶（SQL strftime 分桶；仅含有销售的日；空月为 []——T14 补齐 T3 契约缺口） */
  buckets: DailyBucket[]
}

// ══════════════ 打印模板 ══════════════

/** 打印模板元数据（print_templates 表；config_json 反序列化后即 shared/receipt ReceiptTemplate） */
export interface PrintTemplate {
  id: number
  name: string
  paper_width: PaperWidth
  /** 模板 JSON 字符串（结构见 shared/receipt/template-schema） */
  config_json: string
  /** DB INTEGER 0/1 → 布尔映射 */
  is_default: boolean
  created_at: string
  updated_at: string
}

// ══════════════ 系统设置 ══════════════

/**
 * 打印通道（settings.printer_channel；spooler 主 / tcp 辅 / 串口备——D5；
 * driver = Windows 打印机驱动 GDI 渲染兜底通道——收据 HTML → 隐藏窗口
 * webContents.print，面向「固件无中文字模：RAW 文本的中文一律被吃字节空推进
 * （`GS v 0` 光栅反而可用）」的机型如得力 DL-5801PW（20261118 F1 探针实证，
 * 见 docs/windows-manual-checklist.md §11.3 回填与 main/printing/driver/）。
 */
export type PrinterChannel = 'spooler' | 'tcp' | 'serial' | 'driver'

/**
 * 扫码枪输入大小写强制模式（settings.scanner_case）。
 * - 'none'：不做转换（默认，保持扫码枪原始输出）
 * - 'upper'：仅扫码枪输入统一转大写
 * - 'lower'：仅扫码枪输入统一转小写
 * 仅作用于扫码枪输入（商品条码 / SN），手动输入与既有数据不变。
 */
export type ScannerCase = 'none' | 'upper' | 'lower'

/** 应用设置（settings key-value 行 → 对象映射；settings:get/set 消费） */
export interface AppSettings {
  shop_name: string
  shop_phone: string
  receipt_note: string
  printer_channel: PrinterChannel
  printer_name: string | null
  tcp_host: string | null
  tcp_port: number | null
  com_port: string | null
  auto_cut: boolean
  /** 扫码枪输入大小写强制模式；默认 'none'（不做转换） */
  scanner_case: ScannerCase
  /**
   * driver 通道实验：显式 DPI（printer-diagnostics v2——Electron print options
   * dpi Record 的标量来源，GDI 静默打印已知问题群 #31705/#50481/#39179 的
   * workaround 之一）。KV 键 driver_dpi；null ≡ '' = 未设置走驱动缺省。
   * 可选字段——DB 无行时 settings:get 不产出该键（旧消费方零感知）。
   */
  driver_dpi?: number | null
  /**
   * driver 通道实验：使用驱动默认页尺寸（Electron 44 usePrinterDefaultPageSize，
   * 与自定义 pageSize 互斥——启用后不下发测量页宽高）。KV 键
   * driver_use_default_page_size；缺省 false。可选字段语义同 driver_dpi。
   */
  driver_use_default_page_size?: boolean
}

/**
 * 测试打印 / RAW 编码探针请求（printing:testPrint / printing:rawProbe req）：
 * AppSettings 的打印子集——设置页「打印设置」卡片当前表单值。
 * 定义在 shared 层：main（printing.ipc 消费）与 preload/renderer（发起方）同源。
 */
export type PrintTestRequest = Pick<
  AppSettings,
  'printer_channel' | 'printer_name' | 'tcp_host' | 'tcp_port' | 'com_port'
>

// ══════════════ Logo（多 Logo 架构） ══════════════

/**
 * Logo 信息（settings:listLogos / uploadLogo / deleteLogo 返回行）。
 * data_url 由主进程读 logos 目录文件转 dataURL（MIME 固定 image/png——
 * 上传已限定；renderer 无任意文件读权限）；文件缺失的行被跳过。
 */
export interface LogoInfo {
  id: number
  display_name: string
  /** PNG dataURL（data:image/png;base64,...） */
  data_url: string
}
