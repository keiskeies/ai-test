// D47-a · 列表工具栏三件套（视图选择器 + 高级搜索 AND/OR + 列设置）。
//
// 照 MeterSphere v3 的 ms-advance-filter / MsColumnSetting 的**语义**做（读语义不抄码，
// docs/2026-11-20-metersphere-parity-audit.md §2.1.1；MS 是 Vue+Arco，我们是 React+AntD，
// 组件搬不过来也不该搬）。
//
// 四条约束是这一轮的裁定，不是随手写成这样：
// ① **字段清单与每字段可用操作符全部来自后端 `filter_meta`**。前端再列一份字段名或操作符
//    就是第二份真相（第 29 轮那条轴：手抄必漂）。前端唯一自带的镜像是 OPERATOR_LABELS
//    那份人话名表，由 listFilters.mirror.test.ts 逐字读后端源码核对。
// ② **`supported_view_types` 没列这一页，就不渲染可用的高级搜索入口**：后端不认的 view_type
//    两侧都 400，摆一个点开就报错的按钮比没按钮更糟（§13 纪律 1 假门禁令）。
// ③ 元数据「在路上 / 拉挂了 / 真不支持」是三句话，各说各的。混成一种，网络抖动就会把
//    功能说成「本页不支持高级搜索」——那是拿故障演事实。
// ④ 列设置**受控**：偏好由页面持有。工具栏只管画开关，被影响的是页面的表格；把 state
//    关在组件里，勾掉一列只写了 localStorage、列纹丝不动，就是「能设但不生效」的假功能。
import { Button, Checkbox, Divider, Dropdown, Input, InputNumber, Modal, Popover, Select,
  Space, Tooltip, Typography, message } from "antd";
import { ArrowDownOutlined, ArrowUpOutlined, BookmarkOutlined, DeleteOutlined,
  FilterOutlined, PlusOutlined, SaveOutlined, SettingOutlined, StarOutlined,
  TriangleAlertOutlined } from "../../ui/icons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pin } from "lucide-react";
import { ApiErr, del, get, post } from "../../api/client";
import {
  OPERATOR_LABELS, checkedKeys, columnPrefsKey, describeFilter, emptyFilter,
  hiddenFromChecked, incompleteConds, isFilterEmpty, loadColumnPrefs, opsFor, resetValueFor,
  saveColumnPrefs, timeFromLocalInput, timeToLocalInput,
  type ColumnChoice, type ColumnPref, type FieldMeta, type FilterDoc, type FilterMeta,
  type SavedView, type SearchMode,
} from "../listFilters";
import ModalShell from "../../ui/ModalShell";

const OPT = { silent: true } as const;
const enc = encodeURIComponent;

// value 收 boolean 是给 kind=bool 的列（如 is_system_admin）用：后端只收真布尔，
// 前端若把 "true" 当字符串送出去必 400——候选值的类型必须与契约同型。
export interface Option { label: string; value: string | boolean }

/** 快捷搜索：一枚输入框，Enter 就把这个词交给后端的「多列包含」。
 *
 * 搜索面**不在这里定**：`filter_meta.keyword_fields` 由各页自己登记（默认 = 该页所有
 * 可 CONTAINS 的文本列），接口页是「名称/路径/标签/说明」，报告页是「对象名称/环境/错误」…
 * 每页一份真相，前端不列字段名，也就没得漂。
 *
 * 为什么用 `filter.keyword` 而不是往条件组里塞 CONTAINS：条件组只有一种 search_mode，
 * 一个词要同时命中多列只能是 OR；一旦并进「或」组，用户已有的条件也会被拖成「或」。
 * 顶层 keyword 由后端与条件组**整体 AND**，语义与「搜索」二字一致。
 */

// ── 高级搜索能力元数据 ────────────────────────────────────────────────────────
// 三态分开是有内容的：加载中的入口画成 disabled + loading，拉挂了必须说「没取到」并给真
// 重试，真不支持才说「本页不支持」。混起来就是拿故障演事实。
export type MetaState =
  | { state: "loading" }
  | { state: "failed"; reason: string; retry: () => void }
  | { state: "ready"; meta: FilterMeta };

export function useFilterMeta(projectId: string, viewType: string): MetaState {
  const [meta, setMeta] = useState<FilterMeta | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let dead = false;
    setMeta(null); setReason(null);
    get<FilterMeta>(`/filter-meta?project_id=${enc(projectId)}&view_type=${enc(viewType)}`, OPT)
      .then((m) => {
        if (dead) return;
        // 形状不对当失败：拿 get<FilterMeta> 的类型标注当真，后端改形状就是把整页白屏
        // 换成一个未捕获 TypeError
        if (Array.isArray(m?.fields) && Array.isArray(m?.supported_view_types)) setMeta(m);
        else setReason("筛选配置返回的形状不对");
      })
      .catch((e) => {
        if (!dead) setReason(e instanceof ApiErr ? e.message : "筛选配置加载失败");
      });
    return () => { dead = true; };
  }, [projectId, viewType, nonce]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  if (meta) return { state: "ready", meta };
  if (reason) return { state: "failed", reason, retry };
  return { state: "loading" };
}

// ── 个人视图 ─────────────────────────────────────────────────────────────────
// 后端按 owner 隔离（saved_view.owner_id == 当前用户），所以这份列表天然就是「我的」。
export interface ViewState {
  state: "loading" | "ready" | "failed";
  views: SavedView[];
  reload: () => void;
  save: (name: string, conditions: FilterDoc) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
}

export function useSavedViews(projectId: string, viewType: string): ViewState {
  const [views, setViews] = useState<SavedView[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let dead = false;
    setLoading(true); setFailed(false);
    get<SavedView[]>(`/saved-views?project_id=${enc(projectId)}&view_type=${enc(viewType)}`, OPT)
      .then((rows) => {
        if (dead) return;
        if (Array.isArray(rows)) setViews(rows); else setFailed(true);
      })
      .catch(() => { if (!dead) setFailed(true); })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [projectId, viewType, nonce]);

  const save = useCallback(async (name: string, conditions: FilterDoc) => {
    try {
      const row = await post<SavedView>("/saved-views",
        { project_id: projectId, view_type: viewType, name, conditions });
      // pos/name 按「可能缺席」排：排序键来自服务端，缺一个就把整页换成未捕获 TypeError 不值当
      setViews((p) => [...p, row].sort((a, b) =>
        (a.pos ?? 0) - (b.pos ?? 0) || String(a.name ?? "").localeCompare(String(b.name ?? ""))));
      message.success(`视图「${name}」已保存（仅自己可见）`);
      return true;
    } catch (e) {
      // 同名 409 / 条件不合法都要让用户看见：静默失败就是「点了没反应」的假按钮
      message.error(e instanceof ApiErr ? e.message : "视图保存失败");
      return false;
    }
  }, [projectId, viewType]);

  const remove = useCallback(async (id: string) => {
    try {
      await del(`/saved-views/${enc(id)}`,
        { project_id: projectId, view_type: viewType, view_id: id });
      setViews((p) => p.filter((v) => v.id !== id));
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "视图删除失败");
    }
  }, [projectId, viewType]);

  const state = failed ? "failed" : loading ? "loading" : "ready";
  return { state, views, reload: () => setNonce((n) => n + 1), save, remove };
}

// ── 值控件：operator 决定单值/多值/区间，kind 决定用什么控件 ─────────────────
// 「为空/不为空」不配值控件（后端压根不看 value）——给它们摆输入框就是骗人。
// 时间用原生 datetime-local 而不是 AntD DatePicker：本仓**没有 dayjs 这个直接依赖**
// （antd 把它放在自己的依赖树里，没提到根，import 不到；为筛选项加直接依赖要走 §5 评审），
// 且 DatePicker 要求 value 是 dayjs 对象——写 `value={null}` 会让生效中的时间条件画成空框，
// 用户点「应用」就把它清了。原生控件的值是纯字符串，我们能完整读写它，往返如实。
function ValueControl(props: {
  field: FieldMeta; operator: string; value: unknown;
  options?: Record<string, Option[]>; onChange: (v: unknown) => void;
  /** testid 前缀：用户手加的行走 `lt-val`，预置行走 `lt-seed-val`——同一面板里两套控件
   *  重名会让 `getByTestId` 撞车，也会把「改的是哪一行」这件事搅成一锅。 */
  testPrefix?: string;
}) {
  const { field, operator, value, options, onChange, testPrefix = "lt-val" } = props;
  if (operator === "EMPTY" || operator === "NOT_EMPTY") return null;
  const opts = options?.[field.field];
  const range = operator === "BETWEEN";
  const multi = operator === "IN" || operator === "NOT_IN";

  if (field.kind === "time") {
    const cell = (v: unknown, on: (s: string) => void, testid: string) => (
      <Input type="datetime-local" size="small" style={{ width: 196 }} data-testid={testid}
        value={timeToLocalInput(v)} onChange={(e) => on(timeFromLocalInput(e.target.value) ?? "")} />
    );
    if (range) {
      const v = Array.isArray(value) ? (value as string[]) : [];
      return (
        <Space size={4}>
          {cell(v[0], (s) => onChange([s || undefined, v[1]]), `${testPrefix}-range-a`)}
          {cell(v[1], (s) => onChange([v[0], s || undefined]), `${testPrefix}-range-b`)}
        </Space>
      );
    }
    return cell(value, (s) => onChange(s || undefined), `${testPrefix}-time`);
  }
  if (field.kind === "number") {
    if (range) {
      const v = Array.isArray(value) ? (value as (number | undefined)[]) : [];
      return (
        <Space size={4}>
          <InputNumber size="small" style={{ width: 92 }} placeholder="下界" value={v[0]}
            onChange={(x) => onChange([x ?? undefined, v[1]])} />
          <InputNumber size="small" style={{ width: 92 }} placeholder="上界" value={v[1]}
            onChange={(x) => onChange([v[0], x ?? undefined])} />
        </Space>
      );
    }
    return <InputNumber size="small" style={{ width: 140 }} placeholder="数值"
      value={typeof value === "number" ? value : undefined}
      onChange={(x) => onChange(x ?? undefined)} />;
  }
  if (multi) {
    // 有候选 → multiple（只能选真值）；没候选 → tags（自由输入 + 回车加）。
    // tags 不拦错值，所以面板底部如实写了「值不校验，查不到就是空集」。
    return (
      <Select size="small" style={{ minWidth: 176 }} data-testid={`${testPrefix}-multi`}
        mode={opts ? "multiple" : "tags"} open={opts ? undefined : false}
        options={opts ?? []} placeholder={opts ? "可多选" : "回车可加多个"}
        value={Array.isArray(value) ? (value as string[]) : []}
        onChange={(v) => onChange(v)} />
    );
  }
  if (range) {
    const v = Array.isArray(value) ? (value as string[]) : [];
    return (
      <Space size={4}>
        <Input size="small" style={{ width: 92 }} placeholder="起" value={v[0] ?? ""}
          onChange={(e) => onChange([e.target.value || undefined, v[1]])} />
        <Input size="small" style={{ width: 92 }} placeholder="止" value={v[1] ?? ""}
          onChange={(e) => onChange([v[0], e.target.value || undefined])} />
      </Space>
    );
  }
  if (opts) {
    return <Select size="small" style={{ minWidth: 176 }} allowClear data-testid={`${testPrefix}-one`}
      options={opts} placeholder="选择" value={(value as string | boolean) ?? undefined}
      onChange={(v) => onChange(v)} />;
  }
  return <Input size="small" style={{ width: 176 }} allowClear data-testid={`${testPrefix}-text`}
    placeholder="填入值" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
}

export interface ListToolbarProps {
  projectId: string;
  viewType: string;
  filter: FilterDoc;
  onFilterChange: (f: FilterDoc) => void;
  /** 列设置要的列（key 必须与 AntD columns 的 key 一致，否则隐藏不生效——由页面侧测试钉住）。 */
  /** 可选：页面若已把列设置交给 ProTable（options.setting），这里不传即可隐藏自建面板。 */
  allColumns?: ColumnChoice[];
  columnPref?: ColumnPref | null;
  onColumnPrefChange?: (next: ColumnPref | null) => void;
  /** 候选值由页面给：模块树、成员表、方法词表都已经在页面手里，共享组件不去拉第二遍。
   *  这是**页面既有词表的复用**，不是新抄一份（method 用 src/api/req.ts 的 METHODS，
   *  与编辑器下拉同源）。后端声明 enum 候选是后续刀。 */
  valueOptions?: Record<string, Option[]>;
  canSaveView: boolean;
  canDeleteView: boolean;
  /** 页面自己的**筛选件**（关键词框 / 标签 / 状态下拉…）：排在左组末尾，
   *  与「视图/高级搜索/列设置」同侧——筛选影响「看到什么」，天然在左。 */
  filters?: React.ReactNode;
  /** 画不画快捷搜索框。搜索面（打哪几列）由后端 `filter_meta.keyword_fields` 决定：
   *  本页没登记可搜的列就不画——画一个敲了必 400 的框，比没有框更糟。
   *  页面自己已经有服务端 keyword 参数时（接口/缺陷/场景…）不传，避免两个搜索口。 */
  quickSearch?: boolean;
  /** 页面自带的主搜索位（服务端已有 keyword 参数的页面用：接口页的「名称/路径/标签/说明」）。
   *
   *  恒在工具栏最前，**不随 `filtersCollapsible` 收进筛选弹层**：搜索是常用动作，
   *  藏在「筛选」按钮后面等于没有——接口页此前就是这样，页面上看不见任何搜索框。 */
  lead?: React.ReactNode;
  /** 把 `filters` 收进「高级搜索」面板，工具栏恒定一行（业主 2026-12-05 裁定：
   *  一个漏斗就够了，预设筛选作为高级搜索面板的上半段）。
   *
   *  为什么需要：报告页 8 个筛选件、缺陷页 5 个、功能用例 5 个，平铺时合计 900–1100px，
   *  1440 视口下必然折成 2–3 行、吃掉 70–110px 高度，且每次折行位置随窗口宽抖动。
   *  不传 = 保持平铺（老页面零改动，也不改变任何既有断言）。 */
  filtersCollapsible?: boolean;
  /** 折叠态按钮上的生效条件数（页面算，工具栏不猜）。0/未传只显示「筛选」。 */
  activeFilterCount?: number;
  /** 折叠面板底部的「清空筛选」；不传则只给「完成」。 */
  onResetFilters?: () => void;
  /** 页面自己的**动作**（刷新/导入/导出/回收站/新建…）：靠右对齐，主按钮放最右。 */
  extra?: React.ReactNode;
  /** 已提交的快捷关键词（页面持有）：只用于条件 chips 展示与单条清除。 */
  quickKeyword?: string;
  onQuickClear?: () => void;
  /** 窄栏模式（左卡片只有 360~420 宽时）：视图下拉收窄 150 → 118，让「视图+已存+高级搜索+
   *  列设置+页面动作」仍能挤进一行。默认关闭——宽表页保持 150 的可读宽度。 */
  compact?: boolean;
}

/**
 * D426：列设置浮层从 ListToolbar 本体抽出成导出组件——**实现仍只有一份**，
 * ListToolbar 自己消费的也就是这一个（同文件抽出，不复制不另起）。
 *
 * 为什么要单独露：三件套里「高级搜索/视图」的前提是后端登记了该页的 filter_meta，
 * 而**列设置不需要后端**——它只吃页面自带的 ColumnChoice 清单与受控偏好。
 * `/performance-reports` 正是这种页：筛选是客户端关键词，后端没有登记它的 view_type
 * （backend 全仓 grep `view_type=` 无 perf 条目），接整条 ListToolbar 会拖出一颗
 * 没有字段的「高级搜索」钮 = 假门（AGENTS.md §13 纪律 1 / 本文件头裁定②）。
 * 假门禁令拦的是"点了必报错的按钮"，不该连坐纯显示偏好，所以这一颗单独可拆。
 *
 * testid（lt-cols / lt-col-panel / lt-colrow-*）随组件走：所有吃它的页面同一把尺，
 * 既有 e2e 与页面测试（runs.d425 的 toggleColumn）零改动继续成立。
 */
export function ColumnSettingsPopover(props: {
  allColumns: ColumnChoice[];
  pref: ColumnPref | null;
  onChange: (next: ColumnPref | null) => void;
}) {
  const { allColumns, pref, onChange } = props;
  const [open, setOpen] = useState(false);
  return (
    <Popover trigger="click" open={open} onOpenChange={setOpen} title="列设置"
      content={(
        <div style={{ width: 232 }} data-testid="lt-col-panel">
          {(() => {
            const all = allColumns;
            const checkedSet = new Set(checkedKeys(all, pref ?? null));
            const baseOrder = pref?.order ?? all.map((c) => c.key);
            const order = [
              ...baseOrder.filter((k) => all.some((c) => c.key === k)),
              ...all.map((c) => c.key).filter((k) => !baseOrder.includes(k)),
            ];
            const byKey = new Map(all.map((c) => [c.key, c]));
            const pinLeft = new Set(pref?.pinned?.left ?? []);
            const pinRight = new Set(pref?.pinned?.right ?? []);
            const commit = (keys: Set<string>, nextOrder: string[], nextPinned = pref?.pinned) => {
              onChange({
                ...hiddenFromChecked(all, Array.from(keys)),
                order: nextOrder,
                pinned: nextPinned,
              });
            };
            /** 固定循环：不钉 → 左 → 右 → 不钉。 */
            const pinCycle = (key: string) => {
              const left = new Set(pinLeft);
              const right = new Set(pinRight);
              if (left.has(key)) { left.delete(key); right.add(key); }
              else if (right.has(key)) { right.delete(key); }
              else { left.add(key); }
              commit(checkedSet, order, { left: Array.from(left), right: Array.from(right) });
            };
            const toggle = (key: string, on: boolean) => {
              const next = new Set(checkedSet);
              if (on) next.add(key); else next.delete(key);
              commit(next, order);
            };
            const move = (key: string, dir: -1 | 1) => {
              const i = order.indexOf(key);
              const j = i + dir;
              if (i < 0 || j < 0 || j >= order.length) return;
              const next = order.slice();
              [next[i], next[j]] = [next[j], next[i]];
              commit(checkedSet, next);
            };
            return (
              <div className="tp-colrows">
                {order.map((k, idx) => {
                  const c = byKey.get(k);
                  if (!c) return null;
                  return (
                    <div className="tp-colrow" key={k} data-testid={"lt-colrow-" + k}>
                      <Checkbox checked={checkedSet.has(k)} onChange={(e) => toggle(k, e.target.checked)}>
                        {c.label}
                      </Checkbox>
                      <span className="tp-colrow-move">
                        <Button type="text" size="small"
                          aria-label={`固定 ${c.label}（当前：${pinLeft.has(k) ? "左" : pinRight.has(k) ? "右" : "未固定"}）`}
                          data-testid={"lt-col-pin-" + k}
                          icon={<Pin size={12} style={pinLeft.has(k) || pinRight.has(k) ? undefined : { opacity: 0.35 }} />}
                          onClick={() => pinCycle(k)} />
                        <Button type="text" size="small" aria-label={`上移 ${c.label}`} disabled={idx === 0}
                          data-testid={"lt-col-up-" + k} icon={<ArrowUpOutlined size={12} />}
                          onClick={() => move(k, -1)} />
                        <Button type="text" size="small" aria-label={`下移 ${c.label}`} disabled={idx === order.length - 1}
                          data-testid={"lt-col-down-" + k} icon={<ArrowDownOutlined size={12} />}
                          onClick={() => move(k, 1)} />
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })()}
          <Divider style={{ margin: "8px 0" }} />
          {/* 只回报「恢复默认」，删键由 useColumnPrefs 做：受控组件不碰 localStorage，
              否则落盘逻辑两处各一份，早晚分叉（写盘与写 state 只中一个就是假设置）。 */}
          <Button size="small" data-testid="lt-col-reset"
            onClick={() => onChange(null)}>恢复默认</Button>
        </div>
      )}>
      <Tooltip title="列设置"><Button icon={<SettingOutlined />} aria-label="列设置"
        data-testid="lt-cols" /></Tooltip>
    </Popover>
  );
}

export function ListToolbar(props: ListToolbarProps) {
  const { projectId, viewType, filter, onFilterChange, allColumns, valueOptions,
    filters, extra, canSaveView, canDeleteView, columnPref, onColumnPrefChange, compact,
    filtersCollapsible, activeFilterCount, onResetFilters, quickSearch, lead,
    quickKeyword, onQuickClear } = props;
  const metaState = useFilterMeta(projectId, viewType);
  const views = useSavedViews(projectId, viewType);

  const [searchOpen, setSearchOpen] = useState(false);
  const [draft, setDraft] = useState<FilterDoc>(filter);
  const [naming, setNaming] = useState(false);
  const [viewName, setViewName] = useState("");
  /** 快捷搜索框里**正在敲**的字符（尚未 Enter）：不参与请求，也不写进条件组。 */
  const [kwDraft, setKwDraft] = useState("");
  /** 高级搜索的默认预置行（照 MS 弹窗：打开先给前四个可筛字段各一行，空值不随查询发出）。 */
  const [seeds, setSeeds] = useState<SeedRow[]>([]);

  // 面板每次打开都以「屏幕上正在生效的条件」为草稿：选视图、清空条件之后再开面板，
  // 面板里看到的必须就是列表现在筛的东西，否则「应用」会悄悄覆盖刚才的选择。
  useEffect(() => { if (searchOpen) setDraft(filter); }, [searchOpen, filter]);

  const meta = metaState.state === "ready" ? metaState.meta : null;
  const supported = !!meta && meta.supported_view_types.includes(viewType);
  const fields = meta?.fields ?? [];
  // 每次打开都重建预置行：字段目录换了（切视图类型、重新取到 meta）旧字段可能已不存在。
  // 依赖用字段名的拼接串而不是 fields 数组：meta 每次都给出新数组，依赖数组会无限重跑。
  const fieldsKey = fields.map((f) => f.field).join("|");
  useEffect(() => {
    if (!searchOpen) return;
    setSeeds(fields.slice(0, 4).map((f) => {
      const op = seedDefaultOp(f.ops);
      return { field: f.field, operator: op, value: resetValueFor(op) };
    }));
  }, [searchOpen, fieldsKey]);

  // 当前条件正好等于某个已存视图 → 视图选择器显示它的名字（而不是「全部数据」+ 一长串条件）
  const appliedView = useMemo(() => {
    if (isFilterEmpty(filter)) return null;
    const key = JSON.stringify(filter);
    return views.views.find((v) => JSON.stringify(v.conditions) === key) ?? null;
  }, [filter, views.views]);

  // 快捷搜索的词**从条件组派生**，不另存一份真相：在高级搜索里清空、切换视图、
  // 点「清空条件」之后，框里必须同步变空——框里留着词而列表没筛，是最典型的假控件。
  const keyword = filter.keyword ?? "";
  useEffect(() => { setKwDraft(keyword); }, [keyword]);
  // 搜索面来自后端：本页没登记可搜列 → 不画框（敲了必 400 的输入框比没有更糟）。
  // 但「不知道」不等于「没有」：meta 还在路上或取失败时**照画**（占位文案退回通用说法）。
  // 曾经把这两个状态混成一个条件，后端还跑着旧代码（响应里没有 keyword_labels）时，
  // 全站 17 个页面的搜索框集体消失，页面上看不出任何异常——控件不该因为一次元数据没拿到就不存在。
  const kwLabels = meta?.keyword_labels ?? [];
  const showQuick = !!quickSearch && (meta === null || kwLabels.length > 0);

  /** Enter / 放大镜 / 清空 三个提交口走同一个函数：空词 = 把 keyword 整个摘掉。 */
  function submitKeyword(raw: string): void {
    const q = raw.trim();
    if (q === keyword) return;
    const next: FilterDoc = { ...filter };
    if (q) next.keyword = q; else delete next.keyword;
    onFilterChange(next);
  }

  function applyView(id: string): void {
    if (!id) { onFilterChange(emptyFilter()); return; }
    const hit = views.views.find((v) => v.id === id);
    // 找不到就是视图刚被删掉：说清楚，不清空条件假装什么都没发生
    if (hit) onFilterChange(hit.conditions);
    else message.warning("这个视图刚被删除，列表保持当前条件");
  }

  async function doSaveView(): Promise<void> {
    const name = viewName.trim();
    if (!name) { message.warning("给视图起个名字"); return; }
    if (await views.save(name, filter)) { setNaming(false); setViewName(""); }
  }

  const canPreset = !!(filters && filtersCollapsible);
  // 高级搜索与预设筛选合并成一个入口（业主 2026-12-05 裁定）：一个**浮层**，
  // 上段是页面预设筛选件，下段是后端字段条件组。两者仍各打各的参数，互不冒充——
  // tag / version / env / followed 不在 filter 白名单，塞进条件组必 400。
  // 浮层而不是就地展开（业主 2026-12-05 二次裁定）：条件一多就地展开会把表格挤没，
  // 打开面板绝不能改变列表可用高度。
  const searchLabel = isFilterEmpty(filter)
    ? (activeFilterCount ? `高级搜索 · ${activeFilterCount}` : "高级搜索")
    : `${describeFilter(filter, fields)}${activeFilterCount ? ` · ${activeFilterCount}` : ""}`;
  const panel = (
    <div className="tp-adv-panel" data-testid="lt-panel">
      {canPreset && (
        <>
          <div className="tp-adv-presets" data-testid="lt-filter-shelf">{filters}</div>
          <div className="tp-adv-presets-foot">
            {onResetFilters && (
              <Button size="small" data-testid="lt-filters-reset"
                onClick={() => onResetFilters()}>重置筛选</Button>
            )}
            <span style={{ flex: 1 }} />
            <Button size="small" data-testid="lt-filters-done"
              onClick={() => setSearchOpen(false)}>完成</Button>
          </div>
          <Divider style={{ margin: "10px 0" }} />
        </>
      )}
      {!supported && (
        <div style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
            {metaState.state === "loading" ? "高级条件加载中…"
              : metaState.state === "failed" ? "筛选配置未取到"
                : "本页不支持按字段组合筛选"}
          </Typography.Text>
          {metaState.state === "failed" && (
            <Button size="small" type="link" data-testid="lt-retry-in-panel"
              onClick={metaState.retry}>重试</Button>
          )}
        </div>
      )}
      {supported && (<div>
      <div className="tp-adv-mode">
        <Typography.Text>条件之间</Typography.Text>
        <Select<SearchMode> size="small" style={{ width: 148 }} data-testid="lt-mode"
          value={draft.search_mode}
          options={[{ value: "AND", label: "且（同时满足）" }, { value: "OR", label: "或（任一满足）" }]}
          onChange={(search_mode) => setDraft((d) => ({ ...d, search_mode }))} />
      </div>
      {draft.conditions.map((c, i) => {
        const fm = fields.find((f) => f.field === c.field);
        const ops = fm ? fm.ops : opsFor(meta, c.field);
        return (
          <div className="tp-adv-row" key={i} data-testid="lt-cond-row">
            <Select size="small" style={{ width: 132 }} value={c.field} placeholder="字段"
              data-testid="lt-cond-field"
              options={fields.map((f) => ({ value: f.field, label: f.label }))}
              onChange={(field) => {
                const nf = fields.find((f) => f.field === field);
                const op = nf?.ops[0] ?? "EQUALS";
                setDraft((d) => withCond(d, i, { field, operator: op, value: resetValueFor(op) }));
              }} />
            <Select size="small" style={{ width: 104 }} value={c.operator} data-testid="lt-cond-op"
              options={ops.map((op) => ({ value: op, label: OPERATOR_LABELS[op] ?? op }))}
              // 换操作符必须清值：留着上一个操作符的值会发出 {operator:"IN", value:"串"}
              // 这种后端必 400 的条件，而界面上看着什么都没改
              onChange={(operator) => setDraft((d) =>
                withCond(d, i, { ...c, operator, value: resetValueFor(operator) }))} />
            {/* 值格恒在（字段不在 meta 里时为空）：少一格，删除钮就会顶到第三列、列全错位 */}
            <div className="tp-adv-val">
              {fm && (
                <ValueControl field={fm} operator={c.operator} value={c.value} options={valueOptions}
                  onChange={(value) => setDraft((d) => withCond(d, i, { ...c, value }))} />
              )}
            </div>
            <Tooltip title="删除这条条件">
              <Button size="small" type="text" icon={<DeleteOutlined />} aria-label="删除这条条件"
                data-testid="lt-cond-del" onClick={() => setDraft((d) => ({
                  ...d, conditions: d.conditions.filter((_, j) => j !== i),
                }))} />
            </Tooltip>
          </div>
        );
      })}
      {seeds.map((s, i) => {
        const fm = fields.find((f) => f.field === s.field);
        return (
          <div className="tp-adv-row" key={`seed-${i}`} data-testid="lt-seed-row">
            <Select size="small" style={{ width: 132 }} value={s.field} data-testid="lt-seed-field"
              options={fields.map((f) => ({ value: f.field, label: f.label }))}
              onChange={(field) => {
                const nf = fields.find((f) => f.field === field);
                const op = seedDefaultOp(nf?.ops ?? []);
                setSeeds((rs) => rs.map((r, j) => (j === i
                  ? { field, operator: op, value: resetValueFor(op) } : r)));
              }} />
            <Select size="small" style={{ width: 104 }} value={s.operator} data-testid="lt-seed-op"
              options={(fm?.ops ?? []).map((op) => ({ value: op, label: OPERATOR_LABELS[op] ?? op }))}
              onChange={(operator) => setSeeds((rs) => rs.map((r, j) => (j === i
                ? { ...r, operator, value: resetValueFor(operator) } : r)))} />
            <div className="tp-adv-val">
              {fm && (
                <ValueControl field={fm} operator={s.operator} value={s.value} options={valueOptions}
                  testPrefix="lt-seed-val"
                  onChange={(value) => setSeeds((rs) => rs.map((r, j) => (j === i ? { ...r, value } : r)))} />
              )}
            </div>
            <Tooltip title="移除预置条件">
              <Button size="small" type="text" icon={<DeleteOutlined />} aria-label="移除预置条件"
                data-testid="lt-seed-del" onClick={() => setSeeds((rs) => rs.filter((_, j) => j !== i))} />
            </Tooltip>
          </div>
        );
      })}
      <div className="tp-adv-add">
        <Button size="small" type="link" icon={<PlusOutlined />} data-testid="lt-add-cond"
          disabled={fields.length === 0}
          onClick={() => {
            const f = fields[0];
            if (!f) return;
            const op = f.ops[0] ?? "EQUALS";
            setDraft((d) => ({ ...d,
              conditions: [...d.conditions, { field: f.field, operator: op, value: resetValueFor(op) }] }));
          }}>添加筛选条件</Button>
      </div>
      <div className="tp-adv-foot">
        <Button size="small" autoInsertSpace={false} data-testid="lt-clear" onClick={() => {
          onFilterChange(emptyFilter()); setDraft(emptyFilter()); setSeeds([]); setSearchOpen(false);
        }}>重置</Button>
        <Button size="small" type="primary" autoInsertSpace={false} data-testid="lt-apply" onClick={() => {
          const conds = draft.conditions.filter((c) => c.field);
          const missing = incompleteConds({ ...draft, conditions: conds }, fields);
          // 半填的条件不发：后端对缺 value 的 CONTAINS 是 400，对空串是 LIKE '%%' 命中全表，
          // 两种都比「不让你点」糟——所以点名是哪一条没填，让用户补而不替他猜。
          if (missing.length > 0) {
            message.warning(`这些条件还没填完：${[...new Set(missing)].join("、")}`);
            return;
          }
          // 预置行空着就不发；EMPTY / NOT_EMPTY 不带 value 键（后端按精确形状认）。
          const seedConds = seeds.filter(seedHasValue).map((s) => (
            s.operator === "EMPTY" || s.operator === "NOT_EMPTY"
              ? { field: s.field, operator: s.operator }
              : { field: s.field, operator: s.operator, value: s.value }));
          onFilterChange({ ...draft, conditions: [...conds, ...seedConds] });
          setSearchOpen(false);
        }}>查询</Button>
      </div>
      <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block", marginTop: 10 }}>
        字段与操作符由后端给出；未列候选的列按原值精确匹配，填错不会报错、只是查不到。
        {meta && Object.keys(meta.unavailable ?? {}).length > 0 && (
          <>暂不支持：{Object.keys(meta.unavailable).join("、")}。</>
        )}
      </Typography.Text>
      </div>)}
    </div>
  );

  return (
    <div className="tp-filterbar" data-testid="list-toolbar">
      {/* 左 = 影响「看到什么」的筛选件（视图 / 已存视图 / 高级搜索 / 列设置 / 页面筛选框）；
          右 = 页面自己的动作（extra：刷新/导入/导出/新建…）。
          两段分区（.tp-filterbar-main / -actions）：筛选项多了在左段内部换行，
          动作始终待在右边那一列，不会被挤到筛选框下面去（2026-11-26 统一）。 */}
      <div className="tp-filterbar-main">
      {/* 页面自带的主搜索位（服务端 keyword 参数的页面）：恒在最前、不进筛选弹层。 */}
      {lead}
      {/* 快捷搜索紧随其后：常用一刀（一个词）不该逼人开面板排条件。
          打字零请求——Enter / 放大镜 / 清空才提交，与接口页关键词框同一条纪律。
          占位文案直接列出后端登记的搜索列（前三个，多了省略）：用户看得见"会在哪几列里找"，
          比一句"输入关键词"有用。 */}
      {showQuick && (
        <Input.Search data-testid="lt-quick" allowClear
          style={{ width: compact ? 132 : 240 }}
          placeholder={kwLabels.length > 0
            ? `搜索 ${kwLabels.slice(0, 3).join("/")}${kwLabels.length > 3 ? "…" : ""}`
            : "搜索关键词（回车）"}
          value={kwDraft}
          onChange={(e) => {
            setKwDraft(e.target.value);
            // allowClear 只触发 onChange：清空要立刻撤条件，不能等用户再按一次 Enter
            if (e.target.value === "") submitKeyword("");
          }}
          onSearch={(v) => submitKeyword(v)} />
      )}
      {/* 视图收成一枚图标钮（业主 2026-12-03）：132px 的下拉只为了显示一个名字，太贵。
          点开才是菜单（全部数据 + 自己的视图，当前那条打勾）；有视图在生效时钮变 primary，
          名字在 title / aria-label 里，不占版面。
          只在真有视图时出现：一个只有「全部数据」一项的入口，点开和点没点一样。 */}
      {views.views.length > 0 && (
        <Dropdown trigger={["click"]} placement="bottomLeft"
          menu={{
            selectable: true,
            selectedKeys: appliedView ? [appliedView.id] : [""],
            items: [
              { key: "", label: "全部数据" },
              ...views.views.map((v) => ({ key: v.id, label: v.name })),
            ],
            onClick: ({ key }) => applyView(key),
          }}>
          <Button data-testid="lt-view" icon={<BookmarkOutlined />}
            type={appliedView ? "primary" : "default"}
            aria-label={appliedView ? `视图 ${appliedView.name}` : "视图"}
            title={appliedView ? `视图：${appliedView.name}（点开切换）` : "视图（已存的筛选方案）"} />
        </Dropdown>
      )}
      {views.state === "failed" && (
        <Button size="small" type="link" data-testid="lt-view-retry" onClick={views.reload}>重试视图</Button>
      )}

      {/* 三态各画各的：没有预设筛选时，加载中不给可点入口、拉挂了指向重试、真不支持才说「不支持」。
          有预设筛选时（canPreset）三态都必须能开面板——否则后端一抖，整页快捷筛选跟着进不去。 */}
      {metaState.state === "loading" && !canPreset && (
        <Tooltip title="高级搜索：筛选配置加载中">
          <Button icon={<FilterOutlined />} loading disabled aria-label="高级搜索加载中"
            data-testid="lt-search-loading" />
        </Tooltip>
      )}
      {metaState.state === "failed" && !canPreset && (
        <Tooltip title={metaState.reason + "（点此重试）"}>
          {/* 故障必须在按钮上显形（icon-only 只把原因藏进 tooltip，等于把故障画小了）：
              保留「未取到」三个字，去掉后半句长文案，宽度减半。 */}
          <Button icon={<TriangleAlertOutlined />} danger type="text" size="small"
            data-testid="lt-search-failed" onClick={metaState.retry}>筛选配置未取到</Button>
        </Tooltip>
      )}
      {metaState.state === "ready" && !supported && !canPreset && (
        <Tooltip title="这一页还没有登记可筛字段">
          <Button icon={<FilterOutlined />} disabled aria-label="本页不支持高级搜索"
            data-testid="lt-search-unsupported" />
        </Tooltip>
      )}
      {/* 高级搜索是 MS 式对话框（ModalShell）：宽度/滚动交给弹窗外壳，触发器只负责开合。 */}
      {(supported || canPreset) && (
        <Button icon={<FilterOutlined />} onClick={() => setSearchOpen((o) => !o)}
          type={!isFilterEmpty(filter) || !!activeFilterCount || searchOpen ? "primary" : "default"}
          className={activeFilterCount ? "tp-filter-active" : undefined}
          aria-expanded={searchOpen} data-testid="lt-search">
          {searchLabel}
        </Button>
      )}

      {/* 存/删视图跟在**搜索之后**（业主 2026-12-03）：没有快捷搜索框的页面（接口管理）
          上它原本是整条工具栏第一个，看着像工具栏从「保存」开始，主次颠倒。
          语义上也更顺：先有「筛了什么」（高级搜索），才有「把这组条件存下来」。 */}
      {canSaveView && (
        <Tooltip title="把当前筛选存成个人视图（仅自己可见）">
          <Button icon={<SaveOutlined />} data-testid="lt-save-view" aria-label="存为视图"
            disabled={isFilterEmpty(filter)} onClick={() => setNaming(true)} />
        </Tooltip>
      )}
      {canDeleteView && appliedView && (
        <Tooltip title={`删除视图「${appliedView.name}」（不影响列表数据）`}>
          {/* 钮上写死「删除视图」，视图名放 title 与 aria-label：按钮文案里带变量会让这一格
              按不定长文本抖。名字已经在旁边的视图钮上，这里重复不增加信息。 */}
          <Button icon={<StarOutlined />} data-testid="lt-delete-view"
            aria-label={`删除视图 ${appliedView.name}`}
            onClick={() => void views.remove(appliedView.id)} />
        </Tooltip>
      )}

      {/* D426：浮层本体抽到同文件的 ColumnSettingsPopover（列设置不依赖后端 meta，
          纯显示偏好的页面可单独吃它）——这里仍由 ListToolbar 消费，实现只有一份。 */}
      {(allColumns && allColumns.length > 0) && (
        <ColumnSettingsPopover allColumns={allColumns} pref={columnPref ?? null}
          onChange={(next) => onColumnPrefChange?.(next)} />
      )}

      {/* 左右分区：筛选件在左（跟着三件套一条线扫下来），动作在右（主按钮恒最右）。
          两段各自可换行，但**不会互相串位**——此前页面把筛选和按钮塞进同一个 extra，
          窄屏上按钮就跑到筛选框前面去了。
          2026-12-05：预设筛选搬进「高级搜索」面板，工具栏不再有第二颗漏斗按钮。
          不折叠的页面保持筛选件平铺（老页面零改动）。 */}
      {filters && !filtersCollapsible && filters}
      </div>
      {extra && <div className="tp-filterbar-actions">{extra}</div>}
      {/* 条件 chips（交互规范 §6.3）：生效条件常驻可见、可单条移除。
          没有条件时整行不占高度；与「筛选」面板是同一份 filter 状态。 */}
      {(!isFilterEmpty(filter) || quickKeyword?.trim()) && (
        <div className="tp-filter-chips" data-testid="lt-chips">
          {quickKeyword?.trim() ? (
            <span className="tp-chip" data-testid="lt-chip-quick">
              搜索 “{quickKeyword.trim()}”
              <button type="button" aria-label="清除快捷搜索" onClick={() => onQuickClear?.()}>×</button>
            </span>
          ) : null}
          {filter.keyword?.trim() && filter.keyword.trim() !== quickKeyword?.trim() ? (
            <span className="tp-chip" data-testid="lt-chip-keyword">
              搜索 “{filter.keyword.trim()}”
              <button type="button" aria-label="清除关键词"
                onClick={() => onFilterChange({ ...filter, keyword: undefined })}>×</button>
            </span>
          ) : null}
          {filter.conditions.map((c, i) => {
            const label = fields.find((f) => f.field === c.field)?.label ?? c.field;
            const op = OPERATOR_LABELS[c.operator] ?? c.operator;
            const val = Array.isArray(c.value) ? c.value.join("~") : c.value == null ? "" : String(c.value);
            return (
              <span className="tp-chip" key={label + i} data-testid={"lt-chip-" + c.field}>
                {label} {op}{val ? " " + val : ""}
                <button type="button" aria-label={`移除条件 ${label}`}
                  onClick={() => onFilterChange({ ...filter, conditions: filter.conditions.filter((_, j) => j !== i) })}>×</button>
              </span>
            );
          })}
          <Button type="link" size="small" data-testid="lt-chips-clear"
            onClick={() => onFilterChange(emptyFilter())}>清空</Button>
        </div>
      )}
      <Modal centered open={naming} title="存为视图" okText="保存" cancelText="取消"
        onCancel={() => { setNaming(false); setViewName(""); }} onOk={() => void doSaveView()}
        okButtonProps={{ "data-testid": "lt-view-name-ok" }}
        cancelButtonProps={{ "data-testid": "lt-view-name-cancel" }}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          当前条件：{describeFilter(filter, fields)}
        </Typography.Paragraph>
        <Input data-testid="lt-view-name" placeholder="视图名称，如「我的 GET 接口」"
          value={viewName} maxLength={128}
          onChange={(e) => setViewName(e.target.value)}
          onPressEnter={() => void doSaveView()} />
      </Modal>
      <ModalShell size="xl" centered open={searchOpen} onCancel={() => setSearchOpen(false)}
        title="高级搜索" footer={null} destroyOnHidden>
        {panel}
      </ModalShell>
    </div>
  );
}

type SeedRow = { field: string; operator: string; value: unknown };

/** 预置行的默认操作符：跳过「为空 / 不为空」这类无值操作符。
 *  操作符清单由后端按字典序给出（EMPTY 常排在 EQUALS / IN 前面），照 ops[0] 取会让空预置行
 *  一出生就是「为空」——seedHasValue 当成用户已经填了，点「查询」就悄悄多出一条筛选
 *  （D1120 回归：functionalCases D219/D235 的 filter 多出 priority EMPTY）。
 *  真要按空值筛，得由用户在下拉里自己选「为空」，不能替他选。 */
function seedDefaultOp(ops: string[]): string {
  return ops.find((op) => op !== "EMPTY" && op !== "NOT_EMPTY") ?? ops[0] ?? "EQUALS";
}

/** 预置行算不算「填了」：0 是值，空串/空数组/半边的 BETWEEN 都不算。口径同 incompleteConds。 */
function seedHasValue(s: SeedRow): boolean {
  if (s.operator === "EMPTY" || s.operator === "NOT_EMPTY") return true;
  const blank = (v: unknown) => v === undefined || v === null
    || (typeof v === "string" && v.trim() === "");
  if (s.operator === "BETWEEN") {
    const v = Array.isArray(s.value) ? (s.value as unknown[]) : [];
    return !blank(v[0]) && !blank(v[1]);
  }
  if (s.operator === "IN" || s.operator === "NOT_IN") {
    const v = Array.isArray(s.value) ? (s.value as unknown[]) : [];
    return v.some((x) => !blank(x));
  }
  return !blank(s.value);
}

function withCond(d: FilterDoc, i: number, c: FilterDoc["conditions"][number]): FilterDoc {
  const conditions = d.conditions.slice();
  conditions[i] = c;
  return { ...d, conditions };
}

/** 页面持有的列设置偏好：读本地偏好 + 「改偏好」（落盘与重渲染一起做）。
 *  为什么偏好放页面而不放工具栏里：工具栏只管画开关，被影响的是**页面的表格**——
 *  把 state 关在组件内部，勾掉一列只写了 localStorage、列纹丝不动，
 *  正是「看起来能设、其实不影响表格」那类假功能。落盘逻辑也只有这一处。
 *
 *  「恢复默认」= 传 null = **删键**（不写空隐藏集）：删了下次才读回 null（真没设过，
 *  用列自己的默认显隐）；写空集会把「设过且全显示」说成「没设过」，日后某列默认改成
 *  隐藏会被这份空集压住。 */
export function useColumnPrefs(viewType: string, allKeys: string[]):
  [ColumnPref | null, (next: ColumnPref | null) => void] {
  const [pref, setPref] = useState<ColumnPref | null>(() => loadColumnPrefs(viewType, allKeys));
  const key = allKeys.join("|");
  useEffect(() => {
    setPref(loadColumnPrefs(viewType, key === "" ? [] : key.split("|")));
  }, [viewType, key]);
  const set = useCallback((next: ColumnPref | null) => {
    if (next === null) {
      try { localStorage.removeItem(columnPrefsKey(viewType)); } catch { /* 偏好丢了不毁页面 */ }
      setPref(null);
      return;
    }
    saveColumnPrefs(viewType, next);
    setPref(next);
  }, [viewType]);
  return [pref, set];
}
