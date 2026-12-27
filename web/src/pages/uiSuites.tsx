// UI 测试套件页（G04 任务一①）：套件列表 + 新建/编辑 + 回收站（恢复/彻底删除），
// 消费 api/uiSuite.ts 的 uiSuiteApi（后端 suite_services.py，0094 表）。
// 路由/菜单挂在 leader 属地（app.tsx / navMenu.tsx），本页只交根锚点
// data-testid="page-ui-suites"，挂载补丁写在交付报告里。
//
// 三个口径必须说在前面（都是实测出来的，不是设计偏好）：
// ① 回收站是**附加数组**不是第二视图接口：list(project_id, include_recycled=true) 一次
//   回 {items, recycled}（后端注释原话），所以「进/出回收站」只是本地换一摞显示 +
//   重新拉一次拿新鲜 case_count，视图位跟数据走（D180：取数成功那一刻才翻，失败不翻）。
// ② 回收站的「删除人」读 updated_by_name（后端 list 侧一次 IN 批量回填）。这一列差点
//   不存在：suite_services 一路把人名算好传进 _suite_out，但 UiSuiteOut 没声明该键，
//   Pydantic 直接丢弃（wire 实测无此字段）——查询白跑、列也画不出来。字段已在
//   schemas.UiSuiteOut 补上，前端跟手补列。查不到 = null → 画「—」，永远不许拿
//   updated_by（UUID）冒充人名。
// ③ 容器回收 ≠ 用例回收：删除/彻底删除套件都只动套件本身，组内用例只被摘掉 suite_id
//   （purge 回执 detached_cases 就是被摘的条数，删完必须把这条数报给用户，
//   「用例没事」不能只靠用户自己猜）。
// 「用例数」列读 case_count = 组内**未回收**用例数（与 GET /ui-cases?suite_id= 同口径，
// 后端注释原话）——列名与脚注都说实话，不承诺「全部」。
// ④（G04 ①-a）套件页**不内嵌第二张用例表**：用例的唯一真相在 /ui/cases，本页只给跳转
//   入口（行菜单「查看用例」+ 用例数列的链接，都带 ?suite=<id>）。在套件页里再画一张
//   用例小表 = 第二份真相——两处各拉各的数据、各裁各的列，套件页那份永远慢半拍，
//   「套件页显示 3 条、用例页筛出 2 条」的谎就是这么长出来的。跳转是唯一一份数据的
//   取景器，不是第二个副本。
//   入口的置灰口径：case_count === 0 的行菜单项禁用并挂 Tooltip
//   「这个套件里现在没有可见的用例」——这是**内容空**不是无权限：无权限位（ui:case:read
//   缺位）按本页纪律「隐藏不是禁用」整项不传，而空套件把入口收掉会让人找不到它去哪了，
//   禁用 + 一句话解释比消失诚实（RowActions 的「不可用项直接不传」管的是权限轴，
//   内容空这一轴要有话可说才有禁用 + Tooltip 这条例外）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert, Button, Input, InputNumber, Modal, Space, Tooltip, Typography, message,
} from "antd";
import {
  DeleteOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, UndoOutlined,
} from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions, { type RowActionItem, type RowOperatorItem } from "../ui/RowActions";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import UiAutomationTabs from "./uiAutomationTabs";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import ModalShell from "../ui/ModalShell";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { uiSuiteApi, type UiSuiteRow } from "../api/uiSuite";
import { fmtTime } from "../shared/timefmt";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect, SELECT_COL_WIDTH } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import type { ColumnsType } from "antd/es/table";
import { useColumnPrefs, ColumnSettingsPopover } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";

type Row = UiSuiteRow;

// 列设置候选（D1085）：键与列数组 key 逐字一致（applyColumnPrefs 按 key 匹配）。
// 正常视图的 5 个数据列全在册，默认全部可见——列数仍 5 数据 + 勾选 + 操作 = 7 格，默认列集不动。
// 回收站两列（delby/delat）随视图出现、行操作列（rowactions）随权限走：都 hideInSetting，不入候选（同 uiScenarios）。
const UI_SUITE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "desc", label: "描述" },
  { key: "case_count", label: "用例数" },
  { key: "sort", label: "排序" },
  { key: "upd", label: "更新时间" },
];
// D1241：描述列是唯一柔性列（无数值 width）。1024 展开时本页表容器实测 830，其余列
// （勾选 72 + 名称 220 + 用例数 96 + 排序 72 + 更新时间 132 + 操作 200 = 792）占完后只剩
// 38px，描述被压成竖排。给描述列一个 160 地板：表宽 792 + 160 = 952，多出的 122 走
// .ant-table-content 横向滚动（取舍同 uiCases F-14：宁可横滚，也不把字压到不可读）。
// 1152 容器实测 958 → 描述拿到 166 原样；1280/1440 的余量（294/454）照旧全给描述。
const UI_SUITE_DESC_FLOOR = 160;

/** 新建 / 编辑弹窗的两种打开态共用一个 state：new 无初值，edit 带整行。 */
type FormOpen = { mode: "new" } | { mode: "edit"; row: Row } | null;

function SuitesWorkbench() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:suite:create");
  const canUpdate = can(perms, "ui:suite:update");
  const canDelete = can(perms, "ui:suite:delete");
  // G04 ①-a：跳转入口的权限轴。/ui/cases 页对无 ui:case:read 的人只会是一张 403 脸，
  // 递过去的门牌号指着一扇打不开的门就是说谎——无位整项不传（隐藏不是禁用，文件头④）。
  const canCaseRead = can(perms, "ui:case:read");
  // G04 ③：执行入口的权限轴。跑的是用例，所以认的是 `ui:case:run`（与后端
  // ui_suite_run 的 ctx.require 同一位）——套件的 create/update/delete 位都够不着执行。
  const canRun = can(perms, "ui:case:run");
  // 跳转只带 ?suite=<id>：用例页首屏接手这个参数落到套件筛选（G04 ①-b），
  // 数据仍是 /ui-cases 那一份，本页不留副本（文件头④「第二份真相」）。
  const goSuiteCases = (id: string): void => { nav("/ui/cases?suite=" + encodeURIComponent(id)); };

  const [items, setItems] = useState<Row[]>([]);
  const [recycled, setRecycled] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  // 失败文案要能复述后端原话（不吞成一句「加载失败」）；非 null 即「这次没取到」。
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：视图模板读 shownRecycled——只在取数成功那一刻跟行一起翻，失败不翻。
  const [shownRecycled, setShownRecycled] = useState(false);
  const inRecycledRef = useRef(false);
  // 套件是本地小表（一次全量、无服务端分页），关键词就地过滤即可；
  // 「共 N 个」报的是**当前这一摞**的全量，筛后行不配报「共」。
  const [kw, setKw] = useState("");
  // D1085：列设置入口（同 uiScenarios/uiCases 的 useColumnPrefs；落盘键 tp.listCols.ui_suite）。
  const [colPref, setColPref] = useColumnPrefs("ui_suite", UI_SUITE_COL_CHOICES.map((c) => c.key));

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      // include_recycled 恒取 true：回收站与正常列表一次拿齐（见文件头口径①）
      const r = await uiSuiteApi.list(pid, true);
      setItems(r.items ?? []);
      setRecycled(r.recycled ?? []);
      setShownRecycled(inRecycledRef.current);
    } catch (e) {
      setItems([]); setRecycled([]);
      setLoadError(e instanceof ApiErr ? e.message : "套件列表没取到（网络或后端故障）");
    } finally { setLoading(false); }
  }, [pid]);
  useEffect(() => { void load(); }, [load]);

  function toggleRecycled(v: boolean): void {
    inRecycledRef.current = v;
    setInRecycled(v);
    // 重新拉一次：视图位仍等取数成功才跟 shownRecycled 翻（失败停在原视图 + 报错）
    void load();
  }

  const isFiltered = kw.trim() !== "";
  const rows = useMemo(() => {
    const src = shownRecycled ? recycled : items;
    const q = kw.trim().toLowerCase();
    if (!q) return src;
    return src.filter((r) => r.name.toLowerCase().includes(q)
      || (r.description ?? "").toLowerCase().includes(q));
  }, [shownRecycled, items, recycled, kw]);
  // 勾选列全站统一（ui/useRowSelect.tsx）。套件只有「放入回收站 / 恢复」两个真动作，
  // 回收站视图与正常视图各给自己的那个；无权限位的人退化为导出所选。
  const sel = useRowSelect<Row>({
    rows, getId: (r) => r.id, testIdPrefix: "ui-suite",
    resetKey: pid + "|" + shownRecycled + "|" + kw,
  });
  const [batchBusy, setBatchBusy] = useState(false);
  // 只读用户导出用的列（与表同源的字段；表格自己的列是内联的，不为此搬动整段 JSX）。
  const exportCols: ColumnsType<Row> = [
    { title: "名称", dataIndex: "name" },
    { title: "描述", dataIndex: "description" },
    { title: "用例数", dataIndex: "case_count" },
    { title: "排序", dataIndex: "sort" },
    { title: "更新时间", dataIndex: "updated_at" },
  ];

  // —— 新建 / 编辑（一个弹窗两种用途；PATCH 只带改过的字段）——
  const [form, setForm] = useState<FormOpen>(null);
  const [fName, setFName] = useState("");
  const [fDesc, setFDesc] = useState("");
  const [fSort, setFSort] = useState(0);
  const [busy, setBusy] = useState(false);
  function openNew(): void {
    setFName(""); setFDesc(""); setFSort(0); setForm({ mode: "new" });
  }
  function openEdit(r: Row): void {
    setFName(r.name); setFDesc(r.description ?? ""); setFSort(r.sort); setForm({ mode: "edit", row: r });
  }

  async function submitForm(): Promise<void> {
    if (!form) return;
    const v = fName.trim();
    if (!v) { message.warning("套件名必填"); return; }
    setBusy(true);
    try {
      if (form.mode === "new") {
        await uiSuiteApi.create({
          project_id: pid, name: v,
          description: fDesc.trim() === "" ? null : fDesc.trim(), sort: fSort,
        });
        message.success("套件已创建");
      } else {
        const r = form.row;
        // PATCH 缺省 = 不改：只带真改过的键。描述清空必须走 description_set=true
        // （UiSuiteUpdateBody 的声明位语义，同 steps_set 手法）。
        const body: Parameters<typeof uiSuiteApi.update>[1] = { project_id: pid };
        if (v !== r.name) body.name = v;
        const desc = fDesc.trim() === "" ? null : fDesc.trim();
        if (desc !== (r.description ?? null)) {
          body.description = desc;
          body.description_set = true;
        }
        if (fSort !== r.sort) body.sort = fSort;
        // 一个字段都没改就不发这个 PATCH：空 body 的请求「收了、什么都没做」，
        // 成功后还会刷一遍列表——看着像保存过，其实是无事发生。
        if (Object.keys(body).length === 1) { setForm(null); return; }
        await uiSuiteApi.update(r.id, body);
        message.success("套件已保存");
      }
      setForm(null);
      await load();
    } catch { /* 409 重名（含回收站墓碑）：client 已 toast，弹窗留着改名重试 */ }
    finally { setBusy(false); }
  }

  // —— 回收：容器专属，组内用例一条都不动（见文件头口径③）——
  async function removeOne(r: Row): Promise<void> {
    try {
      await uiSuiteApi.remove(pid, r.id);
      message.success(r.case_count > 0
        ? `套件已放入回收站，组内 ${r.case_count} 条用例没动（仍各自保留）`
        : "套件已放入回收站");
      await load();
    } catch { /* toast */ }
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await uiSuiteApi.restore(pid, r.id);
      message.success("已恢复");
      await load();
    } catch { /* 同名被占 409：不静默改名，toast 说人话 */ }
  }

  /** 批量回收 / 恢复：后端只有单行接口，逐条串行并逐条记账（shared/batchRun.ts）。 */
  function batchRecycle(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id) && r.status !== "recycled");
    if (!targets.length) return;
    Modal.confirm({
      centered: true, title: "把选中的 " + targets.length + " 个套件放入回收站？",
      content: "软删，可恢复；组内用例一条都不动（仍各自保留）。", okText: "放入回收站",
      cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets, (r) => uiSuiteApi.remove(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已放入回收站");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  function batchRestore(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true, title: "恢复选中的 " + targets.length + " 个套件？",
      content: "恢复后它们回到正常列表；同名被占的那几个会逐条报错，不会静默改名。",
      okText: "恢复", cancelText: "取消",
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets, (r) => uiSuiteApi.restore(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已恢复");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // —— 执行这组（G04 ③，裁定 ledger §L31）——
  // 语义 = 投 N 条**独立**执行记录（run_record 没有 batch 列，不造聚合 run），
  // 名单是后端按下这一刻现查的「组内可见且未回收」，与用例数徽标同源同谓词。
  // 这里不做环境覆盖：缺省 env_id = 每条用例各用自己保存的环境（套件是编组单位、
  // 不是配置单位）；scenes.tsx 的批量执行要环境弹窗是因为场景有跨环境执行需求，
  // 这一处照抄就是给不需要选择的人摆一个必须点的下一步。
  // 「不跳到某一条 run」这条没变：N 条 run 各有各的 run_id，跳到任何一条都在谎称
  // "这就是你刚跑的那次"。L-1 改的是后半句：原话让用户「自己按时间去报告页找」，
  // 把找的工作推回给人 —— 而这批记录的出生时刻后端知道（enqueued_from = 这批
  // created_at 的最小值，不是客户端当下：客户端取要赌两端时钟同步，偏几分钟就落到
  // 一张不含自己刚跑那批的列表）。所以给的是**这批的水位线** + 时间筛选，
  // 落点仍是列表（不假装位置），但"按时间自己找"变成"已经到了那个时间窗"。
  // 拿不到水位线（enqueued=0，或后端没回这一格）就退回原话，不编一个当下时刻冒充。
  // `!= null` 而不是 `!== null`：api 层是 `json() as UiSuiteRunOut` 的裸转型，键缺失时
  // 运行时是 undefined，用严格不等就把 undefined 当成"有水位线"，跳到 ?since=undefined。
  const seeBatch = (out: { enqueued: number; enqueued_from: string | null }): boolean =>
    out.enqueued_from != null && out.enqueued > 0 && canCaseRead;

  // 计划 §L-1：把「逐条结果到 UI 报告页按时间看」这句自述去处，换成真的带时间窗过去。
  function goBatchReports(since: string): void {
    // 跳转只带 ?since=：与 goSuiteCases 的 ?suite= 同形（数据仍是 UI 报告那一份，
    // 本页不留副本），encodeURIComponent 必需 —— 水位线可能带 `+00:00`（created_at 是
    // UtcDateTime 列，iso_dt 的出形跟着列走，见 shared/timefmt.ts 文件头），
    // 不编码的话 `+` 在 query 里按字面加号解析，落地就是「时间筛选格式应为 ISO 8601」。
    nav("/ui/reports?since=" + encodeURIComponent(since));
  }

  async function runSuite(r: Row): Promise<void> {
    try {
      const out = await uiSuiteApi.run(r.id, { project_id: pid, suite_id: r.id });
      if (out.failed.length === 0) {
        message.success(out.enqueued === 0
          ? `「${out.suite_name}」里没有可跑的用例，这次一条都没入队`
          : `已入队 ${out.enqueued} 条独立执行${seeBatch(out) ? "，正在打开这批的结果" : "，逐条结果到 UI 报告页按时间看"}`);
        if (seeBatch(out)) goBatchReports(out.enqueued_from as string);
        return;
      }
      // 有没投递成功的：一条都不概括成"成功"，逐条列后端原话（scenes.tsx 同口径）。
      Modal.warning({
        title: `「${out.suite_name}」：${out.enqueued} 条已入队，${out.failed.length} 条没投进去`,
        content: (
          <div data-testid="ui-suite-run-failed">
            {out.failed.map((f) => (
              <div key={f.case_id} className="tp-text-sm">· {f.message}</div>
            ))}
            {/* 「其余几条自己去看」和「其余几条我替你去」是同一个口径的两种力度：
                有水位线又看得到报告页，就直接给把手（"照常执行"仍在句子里，没被按钮替掉）。 */}
            <Typography.Text type="secondary" className="tp-text-sm">
              {seeBatch(out)
                ? <>已入队的 {out.enqueued} 条照常执行，
                    <Typography.Link data-testid="ui-suite-run-goto" className="tp-text-sm"
                      onClick={() => goBatchReports(out.enqueued_from as string)}>
                      去看这批结果
                    </Typography.Link>
                  </>
                : `已入队的 ${out.enqueued} 条照常执行，逐条结果到 UI 报告页按时间看。`}
            </Typography.Text>
          </div>
        ),
        // 「知道了」改「关闭」：这条对话框多了一个真把手，按钮还写"知道了"就在说
        // "这里只有信息、没有下一步"。两个都不承诺下一步，所以都不算谎。
        okText: seeBatch(out) ? "关闭" : "知道了",
      });
    } catch { /* 整批没跑成（套件被回收 409 / 执行器不可用 503 等），client 已 toast */ }
  }

  /** 执行确认：数字口径说清"按当下的名单、N 条各自一份记录"，不承诺聚合视图。 */
  function confirmRun(r: Row): void {
    Modal.confirm({
      title: `执行套件「${r.name}」`,
      content: (
        <div data-testid="ui-suite-run-confirm">
          按这一刻组内可见的用例启 <strong>{r.case_count}</strong> 条独立执行，
          每条一份执行记录；每条用它自己保存的环境跑。
        </div>
      ),
      okText: "入队执行", cancelText: "取消",
      onOk: async () => { await runSuite(r); },
    });
  }

  // —— 彻底删除：逐字输名（同元素库口径）；回执 detached_cases 必须报出来 ——
  const [purge, setPurge] = useState<Row | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      const out = await uiSuiteApi.purge(pid, purge.id, purgeName);
      message.success(out.detached_cases > 0
        ? `已彻底删除，${out.detached_cases} 条用例回到未编组（用例本身没删）`
        : "已彻底删除，套件名可以重新使用");
      setPurge(null); setPurgeName("");
      await load();
    } catch { /* name_mismatch 等保持弹窗打开，改名重试或取消 */ }
    finally { setPurging(false); }
  }

  // —— 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传当前可见的行）——
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await uiSuiteApi.sort({ project_id: pid, ids });
      await load(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  // D1085：列设置候选/偏好接进表格；列对象本身不动（按偏好过滤/排序的地方在 applyColumnPrefs）。
  // 显式 ColumnsType<Row> 标注让 render 回调参数获得上下文类型（同 uiScenarios；内联进 applyColumnPrefs 会丢推断）。
  const suiteCols: Array<ColumnsType<Row>[number] & { hideInSetting?: boolean; defaultHidden?: boolean }> = [
            { title: "名称", key: "name", dataIndex: "name", width: 220, render: (v: string) => (
              <span data-testid="ui-suite-row-name">{v}</span>) },
            { title: "描述", key: "desc", dataIndex: "description", ellipsis: true,
              render: (v: string | null) => (v
                ? <Typography.Text type="secondary" className="tp-text-sm">{v}</Typography.Text>
                : <Typography.Text type="secondary" className="tp-text-sm">—</Typography.Text>) },
            { title: "用例数", key: "case_count", dataIndex: "case_count", width: 96, render: (v: number, r: Row) => (
              // 口径：组内**未回收**用例数（后端 _suite_out 与 GET /ui-cases?suite_id= 同口径）
              // G04 ①-a：>0 时这个数本身就是取景器——点它跳 /ui/cases?suite=<id>，
              // 用例永远只有一份真相（文件头④，禁止在本页内嵌第二张小表）。
              // 0 时不可点并挂 Tooltip 解释「为什么点不动」；无 ui:case:read 位整格退回
              // 纯文本（隐藏不是禁用——那扇门本来就不归这个人开）。内层冻结锚点一字未动。
              // 回收行不给链接：用例页只把正常摞套件当合法落点（uiCases.tsx 拉候选处
              // 原话「回收的容器不是筛选目标」），从这里跳过去就是一个界面上选不中的筛子。
              canCaseRead && v > 0 && r.status !== "recycled" ? (
                <Typography.Link data-testid={"ui-suite-cases-" + r.id} onClick={() => goSuiteCases(r.id)}>
                  <span data-testid="ui-suite-case-count">{v}</span>
                </Typography.Link>
              ) : (
                <Tooltip title={canCaseRead && v === 0 ? "这个套件里现在没有可见的用例" : undefined}>
                  <span data-testid="ui-suite-case-count">{v}</span>
                </Tooltip>
              )) },
            { title: "排序", key: "sort", dataIndex: "sort", width: 72 },
            // §11.4.18 回收站「删除人/删除时间」两列 —— 模板整组读 shownRecycled
            // （D180：跟数据走），单元格再按 r.status 逐行兜底；口径逐字同
            // uiElements.tsx:522-543 / uiCases.tsx:602-618。
            // 为什么必须守卫：同一份 updated_by/updated_at 在正常行上是「最后编辑人/时间」
            // （ui_suite_update 也写它们，suite_services.py:156），标成「删除人」就是说谎；
            // 只有回收站里每行都是回收过的，最后那次写才恰好是回收本身
            // （回收落 updated_by 见 suite_services.py:182），「删除人」才名副其实。
            // 回收站里同时撤掉「更新时间」列：它就是同一条 updated_at、同一 fmtTime，
            // 并排两列一模一样只会让人怀疑其中一个算错了。元素页曾有这处重复
            // （L17 记下等 Wave 3 判），本轮已同口径收窄（uiElements.tsx 的 upd 列现在
            // 也进回收站守卫）——两页这一族口径重新一致，别再把它当漂移"修回去"。
            ...(shownRecycled ? [
              { title: "删除人", key: "delby", width: 96, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 非回收行不画（混合/陈旧数据里画了就是说谎）；查不到人落「—」，
                // 绝不退化成渲染 r.updated_by（那是 UUID，冒充人名的假列）。
                r.status === "recycled"
                  ? <span data-testid="ui-suite-recycled-by">{r.updated_by_name ?? "—"}</span>
                  : <span>—</span>) },
              { title: "删除时间", key: "delat", width: 132, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 宽度推导同元素页 D423：值「2026-11-15 11:24」16 字符 tabular-nums
                // ≈112 + middle 内边距 16 ≈128 → 132；表头 4 字×12=48+16=64 ≤132 整词不折。
                r.status === "recycled" ? (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-suite-recycled-at">
                    {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                  </Typography.Text>) : <span>—</span>) },
            ] : []),
            // 正常视图的「最后编辑时间」：回收站视图由上面的「删除时间」承担（同源同格式）。
            ...(shownRecycled ? [] : [
              { title: "更新时间", key: "upd", width: 132, render: (_: unknown, r: Row) => (
                <Typography.Text type="secondary" className="tp-text-sm">
                  {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                </Typography.Text>) },
            ]),
            // 行操作（对位 MeterSphere 列表操作列）：操作列宽 200、固定右；正常行核心动作
            // 画成圆形图标（执行这组 / 编辑 / 放入回收站），「查看用例」留在 ⋯；
            // 回收行只给恢复 + 彻底删除两枚圆形图标。行身份按 r.status 逐行判（D180），
            // 恢复/彻底删除绝不落到正常行，正常行也不给回收入口；无权限位不渲染（隐藏不是禁用）。
            { title: "操作", key: "rowactions", width: 200, fixed: "right", hideInSetting: true,
              render: (_: unknown, r) => {
                if (r.status === "recycled") {
                  if (!(canUpdate || canDelete)) return null;
                  const ops: RowOperatorItem[] = [
                    ...(canUpdate ? [{ key: "restore", label: "恢复", icon: <UndoOutlined />,
                      tone: "primary" as const, testId: "ui-suite-restore",
                      onClick: () => void restoreOne(r) }] : []),
                    ...(canDelete ? [{ key: "purge", label: "彻底删除", icon: <DeleteOutlined />,
                      tone: "danger" as const, testId: "ui-suite-purge",
                      onClick: () => { setPurge(r); setPurgeName(""); } }] : []),
                  ];
                  return <RowActions testId="ui-suite-row-actions" operators={ops} />;
                }
                // G04 ③：整块的门扩成 (canUpdate||canDelete||canRun)——**不是**给跳转开缝
                // （跳转是读轴，本来就归 canCaseRead 管），是执行位本身要能开门：
                // 项目里可以有"只许跑、不许改套件"的角色，把操作列锁在套件写位后面，
                // 那种角色连按「入队执行」的地方都找不到。READONLY 仍一个都不进来
                // （`*:read` 兜不住 ui:case:run），冻结断言「无操作位不渲染行操作」照绿。
                if (!(canUpdate || canDelete || canRun)) return null;
                const ops: RowOperatorItem[] = [
                  // 「执行这组」：跑的是用例，认 ui:case:run（与后端 ctx.require 同位）。
                  // case_count=0 禁用：case_count 与后端执行名单同谓词同源
                  // （suite_services.ui_suite_run 注释原话），0 就是"按下也一条都不会入队"。
                  ...(canRun ? [{
                    key: "run", label: "执行这组", icon: <PlayCircleOutlined />,
                    tone: "info" as const, disabled: r.case_count === 0,
                    testId: "ui-suite-row-run-" + r.id,
                    onClick: () => confirmRun(r),
                  }] : []),
                  ...(canUpdate ? [{ key: "edit", label: "编辑", icon: <EditOutlined />,
                    tone: "primary" as const, testId: "ui-suite-edit",
                    onClick: () => openEdit(r) }] : []),
                  ...(canDelete ? [{ key: "del", label: "放入回收站", icon: <DeleteOutlined />,
                    tone: "danger" as const, testId: "ui-suite-delete",
                    onClick: () => void removeOne(r) }] : []),
                ];
                // G04 ①-a：「查看用例」留菜单（查看类入口），跳 /ui/cases?suite=<id>
                // （文件头④：跳转是取景器，不是第二份真相）。无 ui:case:read 整项不传
                // （隐藏不是禁用）；case_count=0 禁用 + Tooltip 说清「为什么点不动」。
                const items: RowActionItem[] = [
                  ...(canCaseRead ? [{ key: "cases",
                    label: r.case_count === 0
                      ? <Tooltip title="这个套件里现在没有可见的用例"><span>查看用例</span></Tooltip>
                      : "查看用例",
                    disabled: r.case_count === 0,
                    testId: "ui-suite-row-cases-" + r.id,
                    onClick: () => goSuiteCases(r.id) }] : []),
                ];
                return <RowActions testId="ui-suite-row-actions" operators={ops} items={items} />;
              } },
  ];
  // D1241：表宽现算 = 可见列声明宽 + 勾选列 72 + 描述列地板 160（尺子同 uiCases:1212）。
  // 走 AdminTable 的 --tp-table-min CSS 保底（tableMinWidth + styles.css:1251 的
  // min-width），不用官方 scroll.x —— AdminTable 文件头写明 scroll.x 在 jsdom 下会多
  // 渲染一套表头，把「正常列表不许出现删除时间」这类负断言打挂（实测）。
  const shownSuiteCols = applyColumnPrefs(suiteCols, colPref);
  const suiteMinWidth = columnsScrollX(shownSuiteCols, SELECT_COL_WIDTH, UI_SUITE_DESC_FLOOR);
  // D1462：本页没有视口收列，唯一的一把尺子就是表卡实测宽。四档实测（expanded）：
  // 1024 表体 830 对 952 差 122 → 收「排序」72 后 880 仍差 50 → 再收「更新时间」132 后 748 过；
  // 1216/1280/1344/1440 均 1022 起 ≥952 原样。collapsed 1024 表体 936 → 只收「排序」就 880 过。
  // 先例 uiElements.tsx:200-214 / D1160：jsdom 量不到（clientWidth=0）→ null，仍按全列渲染，
  // 既有 --tp-table-min: 952px 断言不变。本页 tp-tablecard 不吃剩余高（ListPanel 下不是 flex 列），
  // 包裹层只给 minWidth:0 让它能收窄，不给 flex:1 以免改掉现有高度。
  const [tableBoxEl, setTableBoxEl] = useState<HTMLDivElement | null>(null);
  const [tableBoxW, setTableBoxW] = useState<number | null>(null);
  useEffect(() => {
    if (!tableBoxEl) { setTableBoxW(null); return undefined; }
    const measure = () => setTableBoxW(tableBoxEl.clientWidth > 0 ? tableBoxEl.clientWidth : null);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(tableBoxEl);
    return () => ro.disconnect();
  }, [tableBoxEl]);
  let suiteColsForWidth = shownSuiteCols;
  if (tableBoxW != null) {
    for (const k of ["sort", "upd", "case_count"] as const) {
      if (columnsScrollX(suiteColsForWidth, SELECT_COL_WIDTH, UI_SUITE_DESC_FLOOR) <= tableBoxW) break;
      suiteColsForWidth = suiteColsForWidth.filter((c) => c.key !== k);
    }
  }
  const suiteTableMinWidth = tableBoxW != null
    ? columnsScrollX(suiteColsForWidth, SELECT_COL_WIDTH, UI_SUITE_DESC_FLOOR)
    : suiteMinWidth;

  return (
    <>
      <ListPanel toolbar={(
        <FilterBar
          actions={(<>
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="ui-suite-reload"
              aria-label="刷新" onClick={() => void load()} /></Tooltip>
            <ColumnSettingsPopover allColumns={UI_SUITE_COL_CHOICES} pref={colPref}
              onChange={setColPref} />
            {/* 回收站是这一页唯一的视图轴（附加数组同一次取数，见文件头口径①）。 */}
            <Button data-testid="ui-suite-recycled" type={inRecycled ? "primary" : "default"}
              onClick={() => toggleRecycled(!inRecycled)}>
              {inRecycled ? "退出回收站" : "♻ 回收站"}
            </Button>
            {canCreate && !inRecycled && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="ui-suite-new"
                onClick={openNew}>新建套件</Button>
            )}
          </>)}>
          <Input.Search data-testid="ui-suite-search" allowClear style={{ width: 220 }}
            placeholder="搜套件名/描述" value={kw} onChange={(e) => setKw(e.target.value)} />
        </FilterBar>
      )}>
        {/* 刻意不给 ×：空态与脚注都读 loadError，关掉这条会把「套件没取到」
            擦成「还没有套件」——能消证的错误提示比没有更会骗人（uiCases 同口径）。 */}
        {loadError && (
          <Alert type="error" showIcon style={{ margin: "0 12px 8px" }} data-testid="ui-suite-load-error"
            message="套件列表加载失败" description={loadError} />
        )}
        {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 AdminTable 的 batchMenu。 */}
        <div ref={setTableBoxEl} style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
        <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
          dragSort={canUpdate && !shownRecycled && rows.length > 1
            ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "ui-suite" } : undefined}
          batchMenu={rowSelBatch(sel.bulk, shownRecycled
            ? (canUpdate
              ? [{ key: "restore", label: "批量恢复", testId: "ui-suite-batch-restore", onClick: batchRestore }]
              : [{
                key: "export", label: "导出所选", testId: "ui-suite-batch-export",
                onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), exportCols, "UI 套件"),
              }])
            : (canDelete
              ? [{ key: "recycle", label: "批量放入回收站", danger: true, testId: "ui-suite-batch-recycle", onClick: batchRecycle }]
              : [{
                key: "export", label: "导出所选", testId: "ui-suite-batch-export",
                onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), exportCols, "UI 套件"),
              }]), "ui-suite-batch-bar", batchBusy)}
          rowSelection={sel.rowSelection}
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="套件列表没取到，以上方的加载失败提示为准"
              primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
          ) : (
            // D417：变体与把手读同一条 isFiltered；回收站不是筛选（uiCases 裁定 B 同口径），
            // 空回收站不塞 CTA；无新建权限那句直说，不指路右上角。
            <EmptyState
              variant={shownRecycled ? "first" : isFiltered ? "filtered" : "first"}
              title={shownRecycled ? "回收站是空的"
                : isFiltered ? "当前筛选下没有套件"
                : canCreate ? "还没有套件" : "还没有套件（你没有新建权限）"}
              desc={shownRecycled
                ? "套件放入回收站后，组内用例仍各自保留；这里可恢复或彻底删除。" : undefined}
              primary={shownRecycled ? undefined : isFiltered ? (
                <Button size="small" data-testid="ui-suite-empty-clear" onClick={() => setKw("")}>清除筛选</Button>
              ) : canCreate ? (
                <Button type="primary" icon={<PlusOutlined />} data-testid="ui-suite-new-empty"
                  onClick={openNew}>新建套件</Button>
              ) : undefined} />
          ) }}
          columns={suiteColsForWidth}
          tableMinWidth={suiteTableMinWidth}
        />
        </div>
        <div className="tp-panel-foot">
          <Typography.Text type="secondary" className="tp-text-sm">
            {loadError ? "计数不作数（列表没取到）"
              : shownRecycled ? `回收站共 ${recycled.length} 个`
              : isFiltered ? `筛出 ${rows.length} 个（未回收共 ${items.length} 个）`
              : `未回收共 ${items.length} 个`}
            {" · 用例数只数组内未回收用例；删除套件不动用例"}
          </Typography.Text>
        </div>
      </ListPanel>

      {/* 新建 / 编辑套件共用一扇窗：字段一样，只是初值与提交的请求不同。
          同名撞 409（含回收站墓碑）由 client toast 说人话，弹窗留在原地改名重试。 */}
      <ModalShell centered open={form !== null} size="sm"
        title={form?.mode === "edit" ? "编辑套件" : "新建套件"}
        data-testid="ui-suite-form-modal"
        okText="保存" cancelText="取消" confirmLoading={busy}
        okButtonProps={{ "data-testid": "ui-suite-form-ok" }}
        onOk={() => void submitForm()} onCancel={() => setForm(null)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="ui-suite-form-name" maxLength={200} value={fName} autoFocus
            placeholder="套件名，如「登录冒烟」（项目内唯一）" onChange={(e) => setFName(e.target.value)} />
          <Input.TextArea data-testid="ui-suite-form-desc" maxLength={500} rows={2} value={fDesc}
            placeholder="描述（可选；清空保存会写真话的空，不是留着不改）"
            onChange={(e) => setFDesc(e.target.value)} />
          <Space size={6}>
            <Typography.Text type="secondary" className="tp-text-sm">排序</Typography.Text>
            <InputNumber data-testid="ui-suite-form-sort" min={0} value={fSort}
              onChange={(v) => setFSort(typeof v === "number" ? v : 0)} />
            <Typography.Text type="secondary" className="tp-text-sm">数字小的排前面；0 = 不指定，排在拖拽排过的行之后</Typography.Text>
          </Space>
        </Space>
      </ModalShell>

      {/* 彻底删除（回收站出口）：逐字输名二确（同元素库 R53 口径）。
          后果文案说的是实测语义：用例不陪葬，只被摘掉 suite_id 回到未编组。 */}
      <ModalShell centered open={purge !== null} size="sm" title="彻底删除套件"
        data-testid="ui-suite-purge-modal"
        okText="彻底删除" cancelText="取消" confirmLoading={purging}
        okButtonProps={{ danger: true, disabled: purgeName !== (purge?.name ?? "\u0000"),
          "data-testid": "ui-suite-purge-ok" }}
        onOk={() => void submitPurge()} onCancel={() => { setPurge(null); setPurgeName(""); }}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Paragraph>
            彻底删除「{purge?.name}」后不可恢复，套件名会空出来。
            {(purge?.case_count ?? 0) > 0
              ? `组内 ${purge?.case_count} 条用例不会被删除，只会回到未编组。`
              : "组内没有用例。"}
          </Typography.Paragraph>
          <Input data-testid="ui-suite-purge-name" value={purgeName} autoFocus
            placeholder={"逐字输入套件名：" + (purge?.name ?? "")}
            onChange={(e) => setPurgeName(e.target.value)}
            onPressEnter={() => { if (purgeName === (purge?.name ?? "\u0000")) void submitPurge(); }} />
        </Space>
      </ModalShell>
    </>
  );
}

export default function UiSuitesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-suites" className="tp-fill-stack">
      <PageHead title="UI 测试套件"
        desc="把相关 UI 用例编成一组：套件只是容器，回收/彻底删除都不动用例本身。" />
      <UiAutomationTabs active="suite" />
      <ProjectGate>
        {project ? <SuitesWorkbench /> : null}
      </ProjectGate>
    </div>
  );
}

