// 数据集页（§11.4.5）：左列表右编辑。粘贴优先——数据本来躺在 Excel 里，
// 让用户一格一格敲等于逼他放弃数据驱动。解析在前端（csv.ts），后端只认结构。
import { useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Col, Input, Modal, Row, Space, Table, Tag, Tooltip, Typography, message,
} from "antd";
import { CopyOutlined, DeleteOutlined, LockOutlined, PlusOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import type { ColumnsType } from "antd/es/table";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import { get, patch, post } from "../api/client";
import type { DatasetRow, Page } from "../api/api";
import { parseTabular } from "../api/csv";
import type { PasteResult } from "../api/csv";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, filterQuery, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { useResizableSide } from "../ui/useResizableSide";
import "../ui/sideDrag.css";

// 粘贴示例：TSV（Excel 复制出来就是 Tab 分隔），首行是列名
const PASTE_SAMPLE = ["order_id\tstatus", "1\tPAID", "2\tNEW"].join("\n");

// D223：列设置面板（列表两列，操作列不在内）。「引用」这一列同时展示两个数
// （used_by 徽标 + scenario_held 锁标记），所以不能拆成两列藏。
const DATASET_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "used", label: "引用" },
];

function DatasetsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "api:dataset:create");
  const canUpdate = can(perms, "api:dataset:update");
  const canDelete = can(perms, "api:dataset:delete");
  const [items, setItems] = useState<DatasetRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sel, setSel] = useState<string | "new" | null>(null);
  const [name, setName] = useState("");
  const [columns, setColumns] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [saving, setSaving] = useState(false);
  // D223：高级搜索条件 + 列偏好（键 dataset，与后端 view_type 同字）。
  // 条件是列表的 WHERE，与右侧编辑器无关：改条件只重拉左列，不碰正在编辑的内容。
  // D1131：≤1200（narrow）左栏 440→420，把 20px 还给右编辑器。
  // 真浏览器 1024 展开实测：左栏 440 时右卡工具栏被挤成 3 行（112px、「关闭」单独掉一行），
  // 420 时回到 2 行（72px）；左栏自己的 ListToolbar 仍是 64px 不折行、名称单元格仍是单行（49px）。
  // 430 实测已回到 3 行（112），420 是仍能保住两行的上限；再窄（≤390）名称会折成两行（61px）。
  const narrow = useNarrowLayout();
  // D1672：数据集左列表是「主从两栏」的定宽左栏（原 440 不可拖）。改为同一把 px 拖拽尺子：
  // 默认 440（D1131 量车：1440 宽左栏 440 让 ListToolbar 一行 + 名称列单行），
  // 下限 420 = D1131 在 1024 展开实测的「右卡工具栏仍两行」的最小宽度（再窄「关闭」掉第三行），
  // 上限 640 = 1440 展开态主区 1354 减列距 16 后右栏剩 698，数据集网格是列名+值两列，
  // 左列表再宽只是留白（此外 640 已能容纳名称 + 引用两列定宽 + 勾选/操作列）。
  // 窄档 ≤1200 仍定宽 420（D1131 回归），不画把手。
  const sideResize = useResizableSide({
    storageKey: "datasets.split.width",
    defaultWidth: 440,
    minWidth: 420,
    maxWidth: 640,
    projectId: pid,
    label: "调整数据集列表宽度",
    enabled: !narrow,
  });
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("dataset", DATASET_COL_CHOICES.map((c) => c.key));
  // 勾选列全站统一（2026-12-11）：resetKey 只收筛选，不收页码（本页无页码，留作口径统一）。
  // 变量名不叫 sel：sel 在本页是「右栏正在编辑的数据集」，两个选择不能共用一处真值。
  const rowSel = useRowSelect<DatasetRow>({
    rows: items, getId: (r) => r.id, testIdPrefix: "ds",
    resetKey: pid + "|" + JSON.stringify(advFilter),
  });
  const [batchBusy, setBatchBusy] = useState(false);

  // 边粘边解析：预览与告警必须在点「导入」之前就看到，导入后才发现行宽不齐只能重来
  const parsed = useMemo(() => (pasteOpen ? parseTabular(pasteText) : null), [pasteOpen, pasteText]);

  async function load(): Promise<void> {
    setLoading(true);
    setFailed(false);
    try {
      // D223：空条件不拼 filter（filterQuery 负责），后端把空串读成「没筛选」只是兜底。
      const r = await get<Page<DatasetRow>>(
        "/datasets?project_id=" + encodeURIComponent(pid) + filterQuery(advFilter), { silent: true });
      setItems(r.items);
    } catch { setItems([]); setFailed(true); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [pid, advFilter]);

  function open(d: DatasetRow | "new"): void {
    if (d === "new") {
      setSel("new"); setName(""); setColumns([]); setRows([]); return;
    }
    setSel(d.id);
    setName(d.name); setColumns([...d.columns]); setRows(d.rows.map((r) => [...r]));
  }

  function applyPaste(r: PasteResult): void {
    setColumns(r.columns); setRows(r.rows); setPasteOpen(false); setPasteText("");
    if (sel === null) setSel("new");
    const bits = [r.rows.length + " 行 × " + r.columns.length + " 列"];
    if (r.padded.length) bits.push("补齐 " + r.padded.length + " 行短行");
    if (r.overflow.length) bits.push("截断 " + r.overflow.length + " 行长行");
    if (r.capped) bits.push("超过 2000 行，第 2001 行起没有导入");
    if (r.duplicates.length) bits.push("重复列名（" + r.duplicates.join("、") + "），保存会被拦下：列名不能重复");
    message.success(bits.join("；"));
  }

  const setCell = (r: number, c: number, v: string): void => {
    const next = rows.map((x) => [...x]);
    next[r][c] = v; setRows(next);
  };

  async function save(): Promise<void> {
    const v = name.trim();
    if (!v) { message.warning("数据集名必填"); return; }
    if (columns.length === 0) { message.warning("先粘贴或添加列：数据集至少要有列头"); return; }
    setSaving(true);
    try {
      const body = { project_id: pid, name: v, columns, rows };
      if (sel === "new") await post<DatasetRow>("/datasets", body);
      else if (sel) await patch<DatasetRow>("/datasets/" + sel, { ...body, dataset_id: sel });
      message.success("数据集已保存");
      setSel(null);
      await load();
    } catch { /* 409 重名、422 行宽不齐：client 已 toast，留在编辑态不丢内容 */ } finally { setSaving(false); }
  }

  async function remove(d: DatasetRow): Promise<void> {
    try {
      await post("/datasets/" + d.id + "/delete", { project_id: pid });
      message.success("数据集已删除");
      if (sel === d.id) setSel(null);
      await load();
    } catch { /* 409 文案已写明被几条用例引用 */ }
  }

  /** 批量删除：后端只有单行 /datasets/{id}/delete，逐条串行发并逐条记账；
   *  被用例引用的那条会 409，runEach 把失败条数与原因如实播报，不假装整批成功。 */
  function batchRemove(): void {
    const targets = items.filter((r) => rowSel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个数据集？",
      content: "硬删除，不可恢复。被用例绑着的数据集会被后端拦下（409）——失败条数与原因会如实播报。",
      okText: "删除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "ds-batch-delete-ok" },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (d) => post("/datasets/" + d.id + "/delete", { project_id: pid }).then(() => undefined),
            (d) => d.id, (d) => d.name);
          announceBatch(res, "已删除");
          // 右栏开着的正是被删掉的那条时，编辑器不能继续对着一个已不存在的对象
          if (sel !== null && targets.some((d) => d.id === sel)) setSel(null);
          rowSel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  const addColumn = (): void => {
    setColumns([...columns, "列" + (columns.length + 1)]);
    setRows(rows.map((r) => [...r, ""]));   // 补一行空串：新列宽度和已有行保持齐平
  };
  const addRow = (): void => setRows([...rows, columns.map(() => "")]);
  const delRow = (i: number): void => setRows(rows.filter((_, k) => k !== i));
  // D-4(b)：网格能不能改按「当前编辑对象的写位」判——新建空稿走 POST（create 位），
  // 已有数据集走 PATCH（update 位）。此前只有删行列有门，单元格/保存对只读角色全开：
  // 敲得进去、点得下去，最后吃一发 403，等于「能编辑」的假门。缺位时单元格画文本、
  // 保存/粘贴/加列/加行整枚不渲染（隐藏不是禁用，同本页新建钮口径）。
  const gridWritable = sel !== null && (sel === "new" ? canCreate : canUpdate);
  const cols: ColumnsType<DatasetRow> = [
    { title: "名称", key: "name", dataIndex: "name", render: (v: string, r: DatasetRow) => (
      <span>{v} <Tag data-testid="ds-rows-tag">{r.row_count} 行</Tag></span>
    ) },
    { title: "引用", key: "used", width: 84, render: (_: unknown, r: DatasetRow) => (
      // 两个数各说各的：used_by 是「几条活用例绑着它」，锁标记是「绑定它的用例
      // （含回收站里的）还被未回收场景扣着」。缺了后者，徽标会在删除 409 时说谎。
      <Space size={4}>
        <Tooltip title="绑定这个数据集的未回收用例数，大于 0 删不掉">
          <Tag data-testid="ds-usedby" color={(r.used_by ?? 0) > 0 ? "purple" : "default"}>{r.used_by ?? 0}</Tag>
        </Tooltip>
        {r.scenario_held && (
          <Tooltip title="绑定它的用例还被未回收场景引用：就算这里显示 0，删除也会被拦下。要先在场景里改掉引用，或彻底删除那些用例">
            <Typography.Text type="warning">
              <LockOutlined data-testid="ds-held" />
            </Typography.Text>
          </Tooltip>
        )}
      </Space>
    ) },
  ];
  // §3.1：这一行只有一个动作（整行点击即打开编辑器，页内注释明确拒绝再加「查看」列），
  // 所以只给主操作、不画 ⋯。二确从 Popconfirm 换成 Modal.confirm——气泡那三条逐行算出来的
  // 后果文案（held / used_by>0 / 零引用）原样搬进 title+content，一个字没改：
  // 「没点开前没有弹层」这条断言仍成立，delete 仍只在确认后发出。
  function confirmDelete(r: DatasetRow): void {
    Modal.confirm({
      centered: true,
      title: "删除「" + r.name + "」？",
      content: r.scenario_held
        ? "绑定它的用例还被场景引用，现在删不掉"
        // 后端 data_set_delete 在 used_by≥1 时必 409：绑着用例时「失去数据源」根本不会发生，
        // 用户点之前需要听到的是「这刀会被拦下」。
        : (r.used_by ?? 0) > 0
          ? (r.used_by ?? 0) + " 条用例绑着它，删除会被拦下：先在用例里解绑或回收"
          // D124：used_by 只数未回收用例；回收站里绑它的用例恢复时会 409 dataset_missing
          // （case_services 恢复出口，R82）——「不影响任何用例」对回收绑定是假话。
          // 前端拿不到回收绑定数，不许编「N 条」，只承认可能存在并说清恢复前要做什么。
          : "没有未回收用例绑着它；回收站里绑它的用例（如有）恢复前需先重新绑定数据集",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => void remove(r),
    });
  }
  if (canDelete) cols.push({ title: "", key: "ops", width: 96, fixed: "right",
    render: (_: unknown, r: DatasetRow) => (
      <RowActions testId="datasets-row-actions"
        primary={{ label: "删除", testId: "ds-del", onClick: () => confirmDelete(r) }} />
    ) });
  // 网格：列头本身就是输入框（改列名不用开第二个弹窗），单元格直接改值。
  // 行宽齐平由粘贴解析负责，这里只管显示与编辑。
  // D-4(b)：无写位时同一批 data-testid（ds-col-*/ds-cell-*）换画文本节点——
  // 测试锚点与诚实口径不搬家，只是「能敲的框」变成「能看的字」。
  type Cell = { i: number; r: string[] };
  const gridCols: ColumnsType<Cell> = columns.map((c, ci) => ({
    title: gridWritable ? (
      <Input size="small" variant="borderless" data-testid={"ds-col-" + ci} value={c} maxLength={100}
        onChange={(e) => { const nx = [...columns]; nx[ci] = e.target.value; setColumns(nx); }} />
    ) : (
      <Typography.Text data-testid={"ds-col-" + ci}>{c}</Typography.Text>
    ),
    render: (_: unknown, rec: Cell) => (gridWritable ? (
      <Input size="small" variant="borderless" data-testid={"ds-cell-" + rec.i + "-" + ci}
        aria-label={"第" + (rec.i + 1) + "行" + (c || "列" + (ci + 1))}
        value={rec.r[ci] ?? ""} onChange={(e) => setCell(rec.i, ci, e.target.value)} />
    ) : (
      <Typography.Text data-testid={"ds-cell-" + rec.i + "-" + ci}
        aria-label={"第" + (rec.i + 1) + "行" + (c || "列" + (ci + 1))}>
        {rec.r[ci] ?? ""}
      </Typography.Text>
    )),
  }));
  // D-4(b)：删行列与单元格同进同退（原来按 canUpdate||canCreate 判——只有 create 位的人
  // 打开**已有**数据集时，格是只读的、删行钮却在，删了又没保存钮，是半扇假门）。
  if (gridWritable) {
    gridCols.push({ title: "", key: "ops", width: 44, render: (_: unknown, rec: Cell) => (
      <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={"删第" + (rec.i + 1) + "行"}
        onClick={() => delRow(rec.i)} />
    ) });
  }
  return (
    /* 版式与接口管理页同构（2026-11-26 统一）：左 = 数据集列表面板卡，右 = 编辑面板卡。
       两栏都是「工具栏在卡内 / 内容吃剩余高度 / 脚注在卡底」。此前工具栏横在两张卡之上、
       直接画在页面底色里——业主点名的「筛选和按钮放外边」正是这一处。 */
    <div className="tp-fill">
    <Row gutter={0} wrap={false}
        style={{ flex: "1 1 auto", minHeight: 0, gap: "var(--tp-metric-col-gap)", position: "relative" }}>
      <Col flex={narrow ? "420px" : `0 0 ${sideResize.width}px`} className="tp-fill-body tp-fill-side">
        {/* 工具栏进左卡：它筛的就是这张列表（视图 / 高级搜索 / 列设置 + 新建）。
            左卡 440（可用 416）：视图 118（compact）+ 已存 32 + 高级搜索 ~108 + 列设置 32
            + 新建 72 + 6 个 8px 间距 ≈ 410——一行放得下，不会把列设置单独挤到第二行
            （420 宽实测就差十几像素，齿轮掉下去成了孤零零一行）。
            左栏 360 → 440：名称列（唯一不定宽）终于有呼吸。 */}
        <ListPanel toolbar={(<>
          <ListToolbar
            projectId={pid} viewType="dataset"
            filter={advFilter} onFilterChange={setAdvFilter}
            quickSearch
            allColumns={DATASET_COL_CHOICES}
            columnPref={colPref} onColumnPrefChange={setColPref}
            canSaveView canDeleteView compact
            extra={canCreate ? (
              <Button size="small" type="primary" icon={<PlusOutlined />} data-testid="ds-new"
                onClick={() => open("new")}>新建</Button>
            ) : undefined}
          />
          {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 batchMenu。 */}
        </>)}>
        <AdminTable<DatasetRow> rowKey="id" loading={loading} dataSource={items}
          batchMenu={rowSelBatch(rowSel.bulk, canDelete
            ? [{ key: "delete", label: "批量删除", danger: true, testId: "ds-batch-delete", onClick: batchRemove }]
            // 无 api:dataset:delete 的人也有勾选列：给一个真能用的动作（导出所选），
            // 而不是点了就 403 的假删除。
            : [{
              key: "export", label: "导出所选", testId: "ds-batch-export",
              onClick: () => exportRowsCsv(items.filter((r) => rowSel.selected.includes(r.id)), cols, "数据集"),
            }], "ds-batch-bar", batchBusy)}
          rowSelection={rowSel.rowSelection}
          // 选中行高亮：左右两栏是主从关系，右卡开着哪一条要在左卡上看得出来
          rowClassName={(r) => r.id === sel ? "ant-table-row-selected" : ""}
          // 整行可点开编辑：数据集一般十几条，再来一列「查看」纯属浪费。
          // 勾选列的点击会冒泡到行上——那不是「打开这条」，先把它摘出去，否则勾一下就换编辑器。
          onRow={(r) => ({
            onClick: (e: React.MouseEvent<HTMLElement>) => {
              if ((e.target as HTMLElement).closest(".ant-table-selection-column")) return;
              open(r);
            },
            style: { cursor: "pointer" },
            "data-testid": "ds-row",
          } as React.HTMLAttributes<HTMLTableRowElement>)}
          locale={{ emptyText: (
            <div data-testid="ds-empty">
              {/* 失败 ≠ 空：403/500/断网都落到这里，说「还没有数据集」是编造测量结果。
                  筛选空手 ≠ 库里没货：带条件时得让用户看见是条件挡掉的。
                  D417：三档各配一枚真把手——失败给重试、筛空给清除筛选、真没建过给新建
                  （复用工具栏同一个 open("new")，不另造第二条创建路径）。 */}
              <EmptyState compact variant={failed ? "error" : isFilterEmpty(advFilter) ? "first" : "filtered"}
                title={failed ? "数据集列表没取到"
                  : isFilterEmpty(advFilter) ? "还没有数据集"
                  : "当前筛选下没有数据集"}
                desc={failed ? "网络不通或权限变了，可重试。"
                  : isFilterEmpty(advFilter) ? "新建后直接粘贴表格即可。" : undefined}
                primary={failed ? <Button size="small" onClick={() => void load()}>重试</Button>
                  : isFilterEmpty(advFilter) ? (canCreate ? (
                    <Button size="small" type="primary" icon={<PlusOutlined />}
                      data-testid="ds-new-empty" onClick={() => open("new")}>新建</Button>
                  ) : undefined) : (
                    <Button size="small" data-testid="ds-empty-clear"
                      onClick={() => setAdvFilter(emptyFilter())}>清除筛选</Button>
                  )} />
            </div>
          ) }}
          columns={applyColumnPrefs(cols, colPref)}
        />
        {/* 卡底脚注：计数与删除口径同一行（原来「数据集（4）」是卡内标题行，占掉一整行
            而只说了一个数；挪到脚注后卡头只留工具栏）。 */}
        <div className="tp-panel-foot">
          <Typography.Text type="secondary" className="tp-text-sm">
            {failed ? "计数不作数（列表没取到）" : `共 ${items.length} 个`}
            {" · 引用数为 0 才可删除（硬删，需先解绑用例）"}
          </Typography.Text>
        </div>
        </ListPanel>
      </Col>
      {!narrow ? (
        <div data-testid="datasets-split-drag" className="tp-side-drag"
          style={{ left: `calc(${sideResize.width}px + var(--tp-metric-col-gap) / 2)` }}
          {...sideResize.handleProps} />
      ) : null}
      <Col flex="1 1 0" className="tp-fill-body tp-fill-side" style={{ minWidth: 0 }}>
        {sel === null ? (
          <ListPanel>
            <div className="tp-empty-fill">
              {/* D417 判定：主从式占位，正当无把手。左列表常在这枚空态旁边，「新建」
                  （ds-new）就在左卡工具栏、canCreate 时无条件渲染；右栏再挂一枚是把同
                  一个动作画两遍（裁定 M 同族），无权限者挂了则是假门。「左侧选一个」
                  这半句是选主指引，不是「点右上角新建」那种把动作支使到视野外的指路句。 */}
              <EmptyState compact variant="filtered" title="左侧选一个数据集，或新建一个" />
            </div>
          </ListPanel>
        ) : (
        /* ds-editor 仍包住整块编辑器（工具栏 → 网格 → 变量名提示）：既有测试按
           「这四段在同一个容器里、且顺序如此」钉版式。 */
        <div data-testid="ds-editor" className="tp-fill-body"
          style={{ minHeight: 0, display: "flex", flexDirection: "column" }}>
          <ListPanel toolbar={(
            /* 名称是这张卡的对象名（左），其余全是动作（右）；保存恒为右组最末的主按钮。 */
            <FilterBar actions={(
              <>
                {/* D-4(b)：粘贴/加列/加行/保存都是有写位才给的动作——只读角色点了
                    不是禁用而是吃 403，不如整枚不渲染（隐藏不是禁用，同 ds-new 口径）。
                    「关闭」是纯退出动作，无权限也要能退出编辑器。 */}
                {gridWritable && (<>
                  <Button icon={<CopyOutlined />} data-testid="ds-paste"
                    onClick={() => { setPasteText(""); setPasteOpen(true); }}>粘贴表格</Button>
                  <Button size="small" onClick={addColumn}>加列</Button>
                  {columns.length > 0 && <Button size="small" onClick={addRow}>加行</Button>}
                  <Button type="primary" data-testid="ds-save" loading={saving} onClick={() => void save()}>保存</Button>
                </>)}
                <Button type="text" onClick={() => setSel(null)}>关闭</Button>
              </>
            )}>
              {/* ds-name 无写位时 readOnly：仍是一只 Input（testid/尺寸/占位不动），
                  只是敲不进字——只读也要看得见对象名。 */}
              <Input data-testid="ds-name" style={{ width: 240 }} maxLength={200} value={name}
                readOnly={!gridWritable}
                placeholder="数据集名，如「订单参数」" onChange={(e) => setName(e.target.value)} />
            </FilterBar>
          )}>
            <div className="tp-ds-grid">
            {columns.length === 0 ? (
              /* D-4(b)：这句是指路句，指向「粘贴表格/加列」两枚钮——无写位的人面前
                 没有这两枚钮，指过去就是假门。可写侧原文一字不动（测试 :261/:290 逐字钉着）。 */
              gridWritable ? (
                <Alert type="info" showIcon message="还没有列：点「粘贴表格」从 Excel/CSV 贴进来（首行=列名），或者手动加列" />
              ) : (
                <Alert type="info" showIcon message="还没有列：这个数据集还没有内容，你当前没有编辑权限" />
              )
            ) : (
              <Table size="small" rowKey="i" pagination={{ pageSize: 20, hideOnSinglePage: true }}
                dataSource={rows.map((r, i) => ({ i, r }))}
                columns={gridCols}
              />
            )}
            </div>
            <div className="tp-panel-foot">
              <Typography.Text type="secondary" className="tp-text-sm">
                {"列名就是变量名：用例绑定数据集后，用 ${列名} 取值（调试取首行，批量执行在 1B）。"}
              </Typography.Text>
            </div>
          </ListPanel>
        </div>
        )}
      </Col>
      {/* Modal 走 portal，挂在 Row 外不参与分栏布局 */}
      <ModalShell open={pasteOpen} size="md" centered destroyOnHidden title="粘贴表格（首行=列名，Tab 或逗号分隔）"
        data-testid="ds-paste-modal" okText="导入" cancelText="取消"
        okButtonProps={{ disabled: !parsed || parsed.columns.length === 0, "data-testid": "ds-paste-confirm" }}
        onCancel={() => setPasteOpen(false)} onOk={() => { if (parsed) applyPaste(parsed); }}>
        <Input.TextArea data-testid="ds-paste-text" rows={8} className="tp-mono" value={pasteText}
          placeholder={PASTE_SAMPLE}
          onChange={(e) => setPasteText(e.target.value)} />
        {pasteText.trim() !== "" && parsed && (
          <div data-testid="ds-paste-preview" style={{ marginTop: 8 }}>
            {parsed.columns.length === 0 ? (
              <Typography.Text type="danger">没解析出列：检查一下是否整行都是空的</Typography.Text>
            ) : (
              <>
                <Typography.Text>解析出 {parsed.rows.length} 行 × {parsed.columns.length} 列</Typography.Text>
                {parsed.padded.length > 0 && (
                  <Alert style={{ marginTop: 6 }} type="warning" showIcon
                    message={"第 " + parsed.padded.join("、") + " 行比列头短，已用空串补齐"} />
                )}
                {parsed.overflow.length > 0 && (
                  <Alert style={{ marginTop: 6 }} type="warning" showIcon
                    message={"第 " + parsed.overflow.join("、") + " 行比列头长，多出来的列被丢弃（先加列头再重新粘就能留下）"} />
                )}
                {parsed.capped && (
                  <Alert style={{ marginTop: 6 }} type="warning" showIcon
                    message="粘贴内容超过 2000 行，第 2001 行起没有导入" />
                )}
                {parsed.duplicates.length > 0 && (
                  <Alert style={{ marginTop: 6 }} type="warning" showIcon
                    message={"列名重复：" + parsed.duplicates.join("、") + "，保存会被拦下：列名不能重复"} />
                )}
                <Typography.Text className="tp-text-sm" type="secondary">
                  导入后是可直接编辑的表格，不是只读预览；列名会当成变量名。
                </Typography.Text>
              </>
            )}
          </div>
        )}
      </ModalShell>
    </Row>
    </div>
  );
}

export default function DatasetsPage() {
  return (
    <div data-testid="page-datasets" className="tp-fill-stack">
      <PageHead title="数据集"
        desc="场景参数化的数据来源：CSV 粘贴或导入，执行时逐行喂给步骤。" />
      <ProjectGate>
        <DatasetsWorkbench />
      </ProjectGate>
    </div>
  );
}
