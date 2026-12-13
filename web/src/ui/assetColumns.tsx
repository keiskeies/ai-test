// F-14：五站资产列表（接口 / 场景 / UI 用例 / 设备用例 / 性能用例）的公共列模板。
//
// 这份文件的存在理由是台账那句结论：五个域各自写了一份列定义，**同一个概念五种画法**
// （`.superpowers/sdd/2026-12-12-ux-polish-plan/inventory-asset-columns.md` D1–D16）。
// 但「像」不等于「能抽」——本模板只收**画法已经逐字相同**的列，其余一律留在各页。
// 判断口径是台账 D 表的「有几站画了这列 + 那几站的画法是否同构」，不是列名像不像：
//
//   收进来的（本文件）
//   · 更新时间 D8：key 五站都是 `upd`，换算都是 `fmtTime(x, { seconds: false }) ?? "—"`，
//     分歧只有宽度与默认显隐 ⇒ 宽度做成入参，画法收一份。
//   · 优先级 D10：`PRIO_COLOR` 那张表在三个文件里逐字重复三遍 ⇒ 副本就是债，收掉最划算。
//   · 操作列 D9：五站最统一的一行（同名 `""` / 同 key `ops` / 同宽 96 / 同 `fixed:"right"`），
//     但每页各写一遍 `width: 96, fixed: "right"` ⇒ 只收这**两个数**。列对象本身仍由各页
//     自己写：testId、primary、items 是各页权限矩阵的产物（台账 D9 记下三处分歧：
//     hideInSetting 只有接口页带、testId 拼 id 的写法两站有、回收行是否保留 primary 三种做法），
//     一个都不许模板化。
//
//   **不收**（简报的减法表，一条都没碰，别在这儿加）
//   · 回收站「删除人/删除时间」D13 —— key（delby vs deleter）、宽度（96 vs 100）、
//     非回收行单元格（`—` vs 什么都不画）三处都不通用，抽一份必带着一站改口径。
//     台账 :229 要求的修法是给那两列**各页补 `hideInSetting: true`**（轻量、就地），
//     不是抽函数；本次按 :229 的说法逐页补，不合并。
//   · 状态列 D2 —— 只有 2/5 站有，且接口页是 draft/complete/recycled 三值、性能页只有
//     normal/recycled 二值，公共列必须传词表才能覆盖，传词表的「公共列」等于各页自己画。
//   · 版本列 D3 —— 场景画的是 int 乐观锁计数，UI/设备两域后端**零字段**。
//   · 环境列 D5 —— 设备域后端无 env 字段；哨兵三种（`—` / 「未配环境」文字 / Tag）。
//   · 启用列 D11 —— 可写列（`<Switch>`），且无位时的只读态两站不同（StatusDot vs Tag）。
//   · 最近结果列 D6 —— 四渲染件、三词表、两数据源；只有接口页分得开「取数失败」与「没跑过」。
//   · 通过率列 D7 —— 只有 2/5 站有，数据源是一次额外调用。
//   · 名称列 D1 —— 五站五种双行/单行/内嵌环境 Tag 的画法，列名本身还分歧一处（接口页叫「接口」）。
//   · 责任人列 D4 —— 三站读 `owner_id` + 前端成员表、两站读后端名字，而性能页读的是
//     **另一个概念**（`created_by_name`：创建人 ≠ 负责人）。合并就是把两件事说成一件。
import type { ReactNode } from "react";
import { Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { fmtTime } from "../shared/timefmt";

/** 返回类型取 antd 列协议的**那一个元素**，而不是 `Record<string, unknown>`：
 *  页面把模板产物铺进自己的列数组时（`Array<ColumnsType<Row>[number] & {...}>`），
 *  `Record<string, unknown>` 会被判成「缺 dataIndex/render 那两个必选成员」而整片红。
 *  `defaultHidden` / `hideInSetting` 是 `ui/AdminTable.tsx:78` 在 antd 列类型上补的两个键，
 *  这里照样补一遍，模板才能填进同一个数组。 */
export type AssetColumn<R> = ColumnsType<R>[number] & {
  hideInSetting?: boolean;
  defaultHidden?: boolean;
};

/** 时间列的画法只有这一份：UTC 存、Asia/Shanghai 显示、**不画秒**（D8 里四站已是这个口径，
 *  第五站即性能页 `{ seconds: true }` 默认画到秒 —— 那处分歧本任务不动它，见报告）。 */
export function assetTimeCell(v: string | null | undefined): ReactNode {
  return fmtTime(v, { seconds: false }) ?? "—";
}

/** 更新时间列（D8：key 五站都是 `upd`）。
 *  **默认 defaultHidden: true** —— 计划 F-14 的原话是「默认隐藏策略统一：通过率与更新时间
 *  默认隐藏，保证首屏 ≤8 列」，而接口页（`API_DEFAULT_HIDDEN` 含 `upd`）与 UI/设备两站
 *  （列上写 defaultHidden）本来就是这个口径；唯一相反的是场景页（它的 `upd` 可见且靠
 *  `useNarrowColumns` 在窄屏收）。让模板默认收起、场景页显式传 `defaultHidden: false`，
 *  好处是「默认收起」这件事只在这一个文件里表述一次，而不是各页各记一份布尔。
 *  宽度**故意做成必填参数**：五站现存 120/132/150/150/160 四档，统一取哪一档都会改到
 *  某几站的实测排版，而台账把宽度分歧记为「现状」而不是「待修」。 */
export function assetUpdatedColumn<R>(opts: {
  get: (row: R) => string | null | undefined;
  width: number;
  defaultHidden?: boolean;
  /** 静态 data-testid：场景页这列本来就带 `data-testid="scene-updated"`，
   *  而 testid 是本仓的冻结口径（简报硬约束「冻结的东西一字不动」）—— 抽模板不许顺手
   *  把锚点抽掉。不传就不画这个属性（uiCases / adbCases / 性能页三站原先也没有）。 */
  testId?: string;
}): AssetColumn<R> {
  return {
    title: "更新时间",
    key: "upd",
    dataIndex: "updated_at",
    width: opts.width,
    ...(opts.defaultHidden === false ? {} : { defaultHidden: true }),
    render: (_: unknown, r: R) => (
      <Typography.Text type="secondary" className="tp-text-sm"
        {...(opts.testId ? { "data-testid": opts.testId } : {})}>
        {assetTimeCell(opts.get(r))}
      </Typography.Text>
    ),
  };
}

/** 优先级配色（D10：这张表原先在 `scenes.tsx:91` / `uiCases.tsx:71` / `adbCases.tsx:62`
 *  逐字重复三份）。P0 最重 → 红，P3 最轻 → 无底色。查不到的码位落 `default` 而不是崩，
 *  单元格则**原样出码**（词表纪律：查不到就画原码，不现编中文）。 */
export const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

/** 优先级列（D10：三站同宽 80、同 `<Tag>`、同 `dataIndex: "priority"`，只有 key 分歧
 *  `prio`/`priority` ⇒ key 做成入参由各页传，统一 key 会连带改掉列设置里的 localStorage 形状。
 *  `testId` 也只有场景页用（`scene-prio-<码>`），另两站的测试是按文本查的，不硬塞。
 *  `defaultHidden` **默认给「可见」**（不写这个键）：三站里 uiCases / adbCases 两站的优先级
 *  都在首屏，只有场景页把它收进「更多列」（`SCENARIO_COL_CHOICES` 与列对象两边都标了
 *  `defaultHidden: true`，`scenes.test.tsx:2217` 还逐字钉着面板）。所以少数派显式传 true，
 *  而不是让两站各写一遍 false —— 口径与 `assetUpdatedColumn` 相反方向是**有意的**：
 *  那边的多数派（3/5）是收起，这边的多数派（2/3）是可见。 */
export function assetPriorityColumn<R>(opts: {
  key: string;
  width?: number;
  testId?: (row: R) => string;
  defaultHidden?: boolean;
}): AssetColumn<R> {
  const { key, width = 80, testId } = opts;
  return {
    title: "优先级",
    key,
    dataIndex: "priority",
    width,
    ...(opts.defaultHidden === true ? { defaultHidden: true } : {}),
    render: (v: string, r: R) => (
      <Tag {...(testId ? { "data-testid": testId(r) } : {})} color={PRIO_COLOR[v] ?? "default"}>{v}</Tag>
    ),
  };
}

/** 操作列的三个数（D9：五站逐字相同 —— title 都是空串、同 key `ops`、同宽 96、同 `fixed:"right"`）。
 *  列对象由各页自己写 —— 见文件头那段「只收这几个数」。`ASSET_OPS_WIDTH` 同时被
 *  `product.contract.test.ts` 那条「key:"ops" 列宽 ≤120」的门间接受益：写一处就不会有站漂过线。 */
export const ASSET_OPS_TITLE = "";
export const ASSET_OPS_WIDTH = 96;
export const ASSET_OPS_FIXED = "right" as const;

