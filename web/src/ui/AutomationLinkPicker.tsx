// F-4：「关联测试用例」的**选对象**弹窗（功能用例详情那张卡的第二步）。
//
// 为什么要独立成件而不是留在 AutomationLinks.tsx 里：那一刀之后主卡约 300 行、本件约 290 行，
// 两个各近千行的组件测试挤在一个文件里没人读得动；同目录的先例也这么分
// （`ui/ReferencesDrawer.tsx` 303 行 + 自己的 `.test.tsx`）。本件不认功能用例，
// 它只回答「挑几条某类资产出来」，主卡只认「关联关系」。
//
// 四条硬口径（钉它们的测试在 `./AutomationLinks.test.tsx` —— 本件没有自己的 `.test.tsx`，
// 它只被主卡渲染，所以断言全在主卡那份测试里；写「被 .test.tsx 钉着」而找不到出处
// 等于没写，2026-12-13 逐条对账后的结果就标在每一条后面）：
// 1. **类型选项只画有读权限的那几类** —— 缺 `ui:case:read` 的人不该看见「UI 用例」这一项，
//    本仓口径是无权限的入口不渲染，不是置灰（`auth/perms.ts` 文件头：这里做少了是体验问题，
//    真正的门禁永远在后端）。
//    ← 钉它的用例：「候选只列有读权限的那几条轴；四条全读不到时连「关联」都不渲染」
//      （缺位时「UI 用例」不出现在浮层里 = 这条；这一条钉的是**本件**的选项列表，
//      主卡那颗把手不出现在同一条里）
// 2. **五类候选各用自己的端点**：后端五条列表端点的权限位互不相同，所以五条腿各查各的位。
//    ← 钉它的用例：「候选弹窗五条腿各查自己的端点…」—— 五条腿挨个换类型问到，
//      并断言 `api-case-view` 只被发一次（腿与腿串台也红）。
// 3. **候选自己分页**，`total` 只报服务端给的数（拿不到就不报），一次只装一页。
//    ← 钉它的用例：「候选端点不给 total → 不画「共 N 条」也不画「加载更多」」（2026-12-13 补：
//      此前这条**没人钉**，注释里那句「每条都被钉着」在这一条上是假的）
// 4. **失败与「没有」是两句话**：五条列表都是 `silent: true`（不发全局 toast），失败之后
//    屏上只剩一张空表 —— 那是把挂掉的请求演成「这类资产还没有」。
//    ← 钉它的用例：「候选取失败 → 弹窗说「没取到——这不代表这类对象不存在」…」（同上补）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Input, Select, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table/interface";
import { ApiErr } from "../api/client";
import { apiCaseViewApi } from "../api/apiCase";
import { adbCaseApi } from "../api/adbCase";
import { sceneApi } from "../api/scene";
import { uiApi } from "../api/ui";
import { perfApi } from "../api/performance";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { PLAN_SUBJECT_TYPES, SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
import { columnsScrollX, emptyFilter } from "../shared/listFilters";
import EmptyState from "./EmptyState";
import ModalShell from "./ModalShell";
import { SELECT_COL_WIDTH, useRowSelect } from "./useRowSelect";
import { BatchMenuProvider, rowSelBatch } from "./batchMenu";

/** 后端词表：`functional/schemas.py` 的 `AutomationLinkIn.subject_type`
 *  是 `Field(pattern="^(api_case|scenario|ui_case|adb_case|perf_case)$")`，词表外 = 422。
 *  顺序 = 界面上的展示序（接口 → UI → ADB → 场景 → 性能，按「最常用」排），不是词表的字母序。
 *  perf_case 是缺口⑤（用例关联性能用例）加的第五类：与后端 AUTOMATION_SUBJECT_TABLES 同名单。
 *  注意：它的中文名取自 PLAN_SUBJECT_TYPES（runVocab.ts:113-120）而不是 SUBJECT_TYPES——后者
 *  与执行域 `subject_type` pattern 逐字对表（runVocab.test.ts 从后端源码抠值），压测只写 perf_run、
 *  从不产 run_record，所以 perf_case 刻意不在那份里；两处各自诚实（同 PLAN_SUBJECT_TYPES 表头口径）。 */
const SUBJECTS = ["api_case", "ui_case", "adb_case", "scenario", "perf_case"] as const;
export type AutomationSubjectType = (typeof SUBJECTS)[number];
export { SUBJECTS };
/** 每类对象读它自己的列表要的那一枚位（逐条核实自后端 `@service(perm=…)`）：
 *  `api_test/case_services.py:347` / `ui_test` / `adb_test` / `scenario` 那一族端点。
 *  这张表是「候选类型下拉画不画这一项」的唯一判据；主卡（`AutomationLinks.tsx`）判断
 *  「连关联把手都不画还是画」也复用同一张表，不另抄一份位名（口径纪律：不各写一份）。 */
export const READ_PERM: Record<AutomationSubjectType, string> = {
  api_case: "api:case:read",
  ui_case: "ui:case:read",
  adb_case: "adb:case:read",
  scenario: "scenario:read",
  // 缺口⑤：性能用例的读位（`performance/services.py:561` 的 `perf_case_list`，perm=performance:case:read）。
  perf_case: "performance:case:read",
};

/** 一次拉多少条候选。依据：五条列表端点的 size 上限都是 `le=200`（后端 `CaseListIn` /
 *  `UiCaseListIn` / `AdbCaseListIn` / `ScenarioListIn` / `PerfCaseListIn` 同一个 Field 约束），
 *  这里取 200 的四分之一 = 50，够翻几页而单次响应不胖；翻页靠「加载更多」往上追加。 */
const PICKER_PAGE_SIZE = 50;

/** 取回来的候选（`subject_id` + 名字 + 类型中文名以外的东西这里一律不需要）。 */
type Candidate = { id: string; name: string };

type FetchPage = (projectId: string, keyword: string, current: number) => Promise<{
  items: Candidate[]; total: number | null;
}>;

/** 五类候选各走各的端点与各自的搜索口径。**每条腿都写清它为什么长成这样**：
 *  五条列表端点里 api/scenario/perf 三条自带关键词参数，UI/ADB 两家的搜索面在高级搜索
 *  白名单里，把「这条端点没这个能力」演成界面上的一个输入框就是假门。 */
function fetcherFor(t: AutomationSubjectType): FetchPage {
  if (t === "api_case") {
    // 走 `GET /api-case-view`（`api_test/case_view_services.py:87`）而不是 `GET /api-cases`：
    // 后者只吃 `project_id / definition_id / recycled / version_id / followed_by_me`
    // （`api_test/schemas.py:1125-1134`），**没有关键词也没有页码**，跨接口选一条用例做不了搜索。
    // view 端点是跨接口平铺的只读投影，自带 keyword 与 current/total（同文件 :51-57）。
    // 回收口径诚实：这条轴的「回收」住在**所属接口**上（`:99` 只排掉已回收接口下的用例），
    // 后端没有「只看未回收用例」这一档，前端因此不说自己筛掉了回收站。
    return async (pid, kw, cur) => {
      const r = await apiCaseViewApi.list({
        project_id: pid, keyword: kw || undefined, current: cur, size: PICKER_PAGE_SIZE,
      });
      return { items: r.items.map((x) => ({ id: x.id, name: x.name })), total: r.total ?? null };
    };
  }
  if (t === "scenario") {
    // `ScenarioListIn.keyword`（`scenario/schemas.py:157-160`）= 只打 name 一列的包含匹配。
    return async (pid, kw, cur) => {
      const r = await sceneApi.list({
        project_id: pid, keyword: kw || undefined, current: cur, size: PICKER_PAGE_SIZE,
      });
      return { items: r.items.map((x) => ({ id: x.id, name: x.name })), total: r.total ?? null };
    };
  }
  if (t === "perf_case") {
    // 缺口⑤：性能用例列表（`performance/services.py:565` 的 `perf_case_list`）自带 keyword
    // （`PerfCaseListIn.keyword`，`performance/schemas.py:213`：name/url/tags 三列 OR 包含匹配），
    // 所以这条腿与 api_case/scenario 一样直接把关键词交给后端，不走 UI/ADB 那种本地 filter。
    // size 上限同为 le=200（`performance/schemas.py:209`），取 PICKER_PAGE_SIZE 同一档。
    return async (pid, kw, cur) => {
      const r = await perfApi.list(pid, {
        keyword: kw || undefined, current: cur, size: PICKER_PAGE_SIZE,
      });
      return { items: r.items.map((x) => ({ id: x.id, name: x.name })), total: r.total ?? null };
    };
  }
  // UI / ADB：这两家**没有** keyword 入参（`ui_test/schemas.py:423-443`、
  // `adb_test/schemas.py:636-650` 逐行读过），搜索面在 `filter` 的白名单里：
  // `UI_CASE_LIST_FILTER` / `ADB_CASE_LIST_FILTER` 的 `name` 都是 kind="text"
  // （`ui_test/case_services.py:255`、`adb_test/case_services.py:47`），
  // 而 text 型合法收 CONTAINS（`app/shared/filters.py:55-56`）。
  // `conditions: []` 是「没筛选」的唯一合法写法（`app/shared/filters.py:251`：
  // 给了对象却没有 conditions 键 = 400），所以这里由 `emptyFilter()` 供、只往 conditions
  // 里加那一条名字条件，不手写 `{}`。
  return async (pid, kw, cur) => {
    const doc = emptyFilter();
    if (kw) doc.conditions.push({ field: "name", operator: "CONTAINS", value: kw });
    const q = { project_id: pid, current: cur, size: PICKER_PAGE_SIZE, filter: JSON.stringify(doc) };
    const r = t === "ui_case" ? await uiApi.listCases(q) : await adbCaseApi.listCases(q);
    return { items: r.items.map((x) => ({ id: x.id, name: x.name })), total: r.total ?? null };
  };
}

export interface AutomationLinkPickerProps {
  open: boolean;
  projectId: string;
  /** 已经关联过的对象 id：从候选里**排除**（前端口径；后端 409 `conflict` 是兜底，
   *  `functional/services.py:1772-1780`）。 */
  linkedIds: ReadonlySet<string>;
  /** 确认时把选中的对象交出去；由主卡逐条 POST 并按回执刷新。 */
  onSubmit: (picks: Array<{ subjectType: AutomationSubjectType; subjectId: string; name: string }>) => void;
  onClose: () => void;
  testId?: string;
}

export default function AutomationLinkPicker({
  open, projectId, linkedIds, onSubmit, onClose, testId = "auto-link-pick",
}: AutomationLinkPickerProps) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  // 类型选项 = 五类 ∩ 有读权限。空集是「这五类一类都读不到」，那时整个弹窗没意义，
  // 由调用方（主卡）决定连「关联」钮都不画；这里兜一道空选项不崩。
  const readable = useMemo(() => SUBJECTS.filter((t) => can(perms, READ_PERM[t])), [perms]);

  const [subjectType, setSubjectType] = useState<AutomationSubjectType | null>(null);
  const [keyword, setKeyword] = useState("");
  const [rows, setRows] = useState<Candidate[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  // 默认类型 = 第一个**读得到**的。派生而不是在 effect 里 setState：effect 跑在绘制之后，
  // 首帧会是「类型空格 + 一张空表」，那一帧说的是「这里还没有候选」，而真实原因是没选类型。
  const type = subjectType ?? readable[0] ?? null;

  const fetchPage = useMemo(() => (type ? fetcherFor(type) : null), [type]);
  // 关键词只在**按过搜索**之后参与请求（`searched`）：打字不该每敲一个字发一条 GET，
  // 口径同 `pages/api.tsx` 的 qText/kw 分裂（见该文件 D47-b 步4b 注释）。
  const [searched, setSearched] = useState("");

  // 竞态作废：换了类型/关键词之后，旧那一路的回包不许装进新的候选列表。
  // 同一个办法（`pages/api.tsx:670` 徽标 effect 的 `cancelled`）—— 本卡也在详情页里，
  // 人来回切类型很常见，不作废就是「切到 UI 用例却列出接口用例」。
  const seqRef = useRef(0);

  const load = useCallback(async (mode: "reset" | "more") => {
    if (!fetchPage || !type) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setFailed(null);
    const next = mode === "more" ? page + 1 : 1;
    try {
      const r = await fetchPage(projectId, searched, next);
      if (seq !== seqRef.current) return;
      setRows((prev) => (mode === "more" ? [...prev, ...r.items] : r.items));
      setTotal(r.total);
      setPage(next);
    } catch (e) {
      if (seq !== seqRef.current) return;
      if (mode !== "more") setRows([]);
      setFailed(e instanceof Error && e.message ? e.message : "候选列表没取到");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [fetchPage, type, projectId, searched, page]);

  // 换类型 / 换已提交关键词 / 重新打开 = 重头取第一页。
  useEffect(() => {
    if (!open) return;
    setRows([]);
    setTotal(null);
    setPage(1);
    setFailed(null);
    if (type) void load("reset");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, type, searched]);

  const visible = useMemo(() => rows.filter((r) => !linkedIds.has(r.id)), [rows, linkedIds]);
  const allRead = readable.length === SUBJECTS.length;

  // 换类型 / 换关键词时把勾选清掉：`resetKey` 变了 useRowSelect 自己 `clear()`
  // （`useRowSelect.tsx:80`），这里不另抄一份 selected 状态 —— 那是第二份真相，
  // 也是「留着上一类对象的勾选去确认」这个 bug 的源头（后端会因 subject_type 不匹配拒收）。
  const resetKey = `${type ?? ""}|${searched}`;
  const select = useRowSelect<Candidate>({
    rows: visible,
    getId: (r) => r.id,
    total,
    resetKey,
    testIdPrefix: testId,
  });
  const picked = useMemo(
    () => visible.filter((r) => select.selected.includes(r.id)),
    [visible, select.selected],
  );

  // 全站批量入口都收在表头竖排 ⋮ 里，不插横条（`product.contract.test.ts:127-136` 钉的就是这个）。
  // 这里唯一的批量动作就是「确认关联」本身，交给 rowSelBatch 换算成菜单 spec，
  // 再由 BatchMenuProvider 挂到下面那张 Table 的勾选列表头上。
  const batchSpec = rowSelBatch(select.bulk, [{
    key: "confirm",
    label: picked.length > 0 ? `关联这 ${picked.length} 条` : "关联",
    onClick: () => submit(),
    testId: testId + "-ok",
  }], testId + "-batch", loading);

  const columns: ColumnsType<Candidate> = [
    { title: "名称", dataIndex: "name", key: "name",
      render: (v: string) => v || <Typography.Text type="secondary">（没有名字）</Typography.Text> },
  ];
  // 表宽现算，不写死：同 `scrollX.contract.test.ts` 对全站的要求；本表只有一列，
  // 但勾选列是 antd 自己加宽度的，不写进这笔账就会在「加载更多」把名字列挤窄时溢出。
  const pickerScrollX = columnsScrollX(columns, SELECT_COL_WIDTH, 160);

  function submit(): void {
    if (!type || picked.length === 0) return;
    onSubmit(picked.map((r) => ({ subjectType: type, subjectId: r.id, name: r.name })));
  }

  // 类型下拉的中文名：perf_case 不在 SUBJECT_TYPES（那份与执行域 pattern 对表，压测不写 run_record），
  // 它在叠加了功能/性能用例的 PLAN_SUBJECT_TYPES 里。先查叠加表、查无再回落基础表（其余四类两边同值）。
  const typeOptions = readable.map((t) => ({ value: t,
    label: t in PLAN_SUBJECT_TYPES ? vocabMeta(PLAN_SUBJECT_TYPES, t).label : vocabMeta(SUBJECT_TYPES, t).label }));

  return (
    <ModalShell open={open} size="md" title="关联测试用例" destroyOnClose
      onCancel={onClose}
      footer={
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {total != null && (
              // 「共 N 条」只在 N 来自服务端 total 时出现；拿不到总数（游标端点根本没有这个键）
              // 就一个字都不画，不画「共 ?」也不画 0。
              <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-total"}>
                共 {total} 条
              </Typography.Text>
            )}
          </div>
          {total != null && rows.length < total && (
            <Button loading={loading} data-testid={testId + "-more"}
              onClick={() => void load("more")}>加载更多</Button>
          )}
          <Button data-testid={testId + "-cancel"} onClick={onClose}>取消</Button>
          <Button type="primary" disabled={picked.length === 0} data-testid={testId + "-submit"}
            onClick={submit}>
            {picked.length > 0 ? `关联这 ${picked.length} 条` : "关联"}
          </Button>
        </div>
      }>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Space size={8} wrap>
          <Typography.Text type="secondary">对象类型</Typography.Text>
          <Select value={type ?? undefined} options={typeOptions} style={{ width: 150 }}
            data-testid={testId + "-type"}
            onChange={(v: AutomationSubjectType) => setSubjectType(v)} />
          <Input.Search allowClear style={{ width: 240 }} value={keyword}
            placeholder="按名称搜索" data-testid={testId + "-search"}
            enterButton
            onChange={(e) => setKeyword(e.target.value)}
            onSearch={(v) => { setSearched(v.trim()); }} />
        </Space>

        {!allRead && readable.length > 0 && (
          // 少了类型不是说谎，但必须说明为什么少：否则「场景」这项不见了看起来像坏了。
          <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-narrow-note"}>
            这里只列出你有读权限的对象类型。
          </Typography.Text>
        )}

        {failed ? (
          <Alert type="error" showIcon data-testid={testId + "-failed"}
            message="候选列表没取到——这不代表这类对象不存在"
            description={failed}
            action={<Button size="small" data-testid={testId + "-retry"}
              onClick={() => void load("reset")}>重试</Button>} />
        ) : (
          <BatchMenuProvider value={batchSpec}>
            <Table<Candidate> rowKey="id" size="small" columns={columns} dataSource={visible}
              pagination={false} loading={loading && rows.length === 0}
              scroll={{ x: pickerScrollX }}
              rowSelection={select.rowSelection}
              data-testid={testId + "-table"}
              locale={{ emptyText: loading && rows.length === 0
                // 首帧不说「没有」：请求还在路上就说没有，是替一个还没回来的答案下结论
                // （口径同 pages/api.tsx:257-260 的 run-badge pending —— 那一帧不撒谎）。
                ? <Typography.Text type="secondary">正在取候选…</Typography.Text>
                : keyword && searched ? (
                  // 「清除搜索」是本弹窗就地状态（searched 字符串），不是「去别处点一个具名控件」——
                  // 这才是 emptyStateActions 规则 A′ 认的真把手；纯指路文字不算。
                  <EmptyState compact variant="filtered" title="当前搜索词下没有可关联的对象"
                    desc="换个关键词，或清掉搜索看看全部。"
                    primary={<Button data-testid={testId + "-clear-search"}
                      onClick={() => { setKeyword(""); setSearched(""); }}>清除搜索</Button>} />
                ) : (
                  // 「这一类里没有可关联的对象」是**查完之后的答案**（同
                  // `emptyStateActions.contract.test.ts:269-278` 给 ReferencesDrawer 那一站的判决：
                  // 反查出来的结论，世界上不存在「补一条候选」这个按钮，画钮就是假门）。
                  // 唯一能就地改变这一屏的事——换类型、改搜索——已经在上方常驻，不是隐藏入口。
                  <Typography.Text type="secondary" data-testid={testId + "-none"}>
                    这一类里没有可关联的对象。已经被关联过的不重复列出。
                  </Typography.Text>
                ) }} />
          </BatchMenuProvider>
        )}

        {type && rows.length > 0 && visible.length === 0 && (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-all-linked"}>
            这一页的对象都已经关联过了。
          </Typography.Text>
        )}

        {picked.length > 0 && (
          <Space size={4} wrap data-testid={testId + "-picked"}>
            <Typography.Text type="secondary" className="tp-text-sm">已选</Typography.Text>
            {picked.map((r) => <Tag key={r.id}>{r.name}</Tag>)}
          </Space>
        )}
      </Space>
    </ModalShell>
  );
}

/** 供主卡复用：把 ApiErr 的 code 说成一句人话（409 不是「失败」，是「已经关联过了」）。
 *  放在这里而不是主卡里，是因为这条判断的判据（code 字面量）跟四个 subject_type 端点的
 *  后端错误码表走，主卡只该管关联关系本身。 */
export function linkErrText(e: unknown): string {
  if (e instanceof ApiErr && e.code === "conflict") return "这条已经关联过了";
  return e instanceof Error && e.message ? e.message : "关联失败";
}
