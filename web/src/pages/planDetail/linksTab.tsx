// 计划详情·关联用例页签（C1c：从 planDetail.tsx 抽出，自带取数）。
//
// 为什么整页签一起搬、而不是「页体保留 state + 传 props」：这一节的状态有 18 个
// （列表 / 分页 / 类型过滤 / 勾选 / 全选态 / 忙态 / 环境清单 / 成员名单 / 精确结论），
// 拆成 props 会得到一个 18 项签名的壳——行数没减，只是搬到了调用方。自带取数之后
// 页体只剩「给我 planId 与权限」，这一节的读写全部在这一个文件里闭环。
//
// 与外部只有两处耦合，都做成回调：
//   · refreshToken：页头「刷新」/「执行计划」后 +1，本页签跟着重取；
//   · onStatusChanged：摘除/加关联改变分母，页级状态卡（两个率、八个计数）必须同源重取。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Modal, Segmented, Select, Space, Table, Tag, Tooltip, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowDownOutlined, ArrowUpOutlined, PlusOutlined } from "../../ui/icons";
import { GripVertical } from "lucide-react";
import SelectScopeTitle from "../../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../../ui/useRowSelect";
import RowActions from "../../ui/RowActions";
import { BatchMenuProvider, type BatchMenuSpec } from "../../ui/batchMenu";
import EmptyState from "../../ui/EmptyState";
import { MAX_SELECT_ALL, fetchAllIds } from "../../shared/selectAll";
import { can } from "../../auth/perms";
import { ApiErr, get } from "../../api/client";
import { planApi, type PlanLinkRow, type PlanLinkUpdateBody, type PlanStatusOut,
  type PlanFunctionalCaseRow } from "../../api/plan";
import type { MemberRow, Page, EnvRow } from "../../api/api";
import { fmtTime } from "../../shared/timefmt";
import { ListPager } from "../../shared/listPagination";
import { PLAN_SUBJECT_TYPES } from "../../shared/runVocab";
import SectionCard from "../../ui/SectionCard";
import { EchoBlock, ENV_INHERIT, LINK_TYPE_ORDER, LinkResultCell,
  FuncResultCell, shortId } from "./cells";
import { FuncExecModal } from "./execModal";
import { LinkPickerModal } from "./linkPicker";
import { FunctionalHistoryDrawer } from "./historyDrawer";

export default function LinksTab({
  planId, projectId, perms, status, archived, refreshToken, onStatusChanged,
}: {
  planId: string;
  projectId: string;
  perms: string[];
  /** /status 的实时明细：结论 join 与环境列计数都从这里来（页面不再另取一份）。 */
  status: PlanStatusOut | null;
  archived: boolean;
  /** 页头刷新 / 执行计划后 +1 —— 本页签按它重取，不引用页面的函数。 */
  refreshToken: number;
  onStatusChanged: () => void;
}) {
  const canLinkRead = can(perms, "testplan:link:read");
  const canLinkCreate = can(perms, "testplan:link:create");
  const canLinkUpdate = can(perms, "testplan:link:update");
  const canLinkDelete = can(perms, "testplan:link:delete");
  const canEnvRead = can(perms, "env:config:read");
  // D204：人工结论的写门是 testplan:functional:execute（读走 link:read）。
  const canFuncExec = can(perms, "testplan:functional:execute");

  const [links, setLinks] = useState<PlanLinkRow[]>([]);
  const [linkTotal, setLinkTotal] = useState<number | null>(null);
  const [linkCurrent, setLinkCurrent] = useState(1);
  const [linkPageSize, setLinkPageSize] = useState(50); // = 后端 PlanLinkListIn size 默认
  // D300：关联用例的**类型过滤**（null = 全部）。MS 的计划详情把用例按类型分页签；
  // 本仓的关联是一张混排表 + 服务端分页，所以按类型看必须是**后端过滤**——
  // 拿一页 50 条本地分组会让分页分母不对（页码跳、total 骗人）。
  const [linkType, setLinkType] = useState<string | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [busyLinkId, setBusyLinkId] = useState<string | null>(null);
  /** 正在拖的行 id（拖拽排序用；dataTransfer 在 jsdom 里不存在，判断只认这个）。 */
  const [dragId, setDragId] = useState<string | null>(null);
  // D206：勾选行（批量摘除）+ 项目成员名单（执行人下拉；拉不到就画短 id，不编名字）。
  const [picked, setPicked] = useState<string[]>([]);
  // D398：表头「选择所有数据 / 选择可见数据」（只在关联用例表；与场景页 D291 同口径）。
  const [linkSelAll, setLinkSelAll] = useState(false);
  const [linkSelAllBusy, setLinkSelAllBusy] = useState(false);
  const linkSelAllRef = useRef(false);
  const linkSelAllSigRef = useRef("");
  const [members, setMembers] = useState<MemberRow[]>([]);
  // 功能用例的**精确结论**（none/pass/fail/blocked/skip）单独取一份：/status 只有
  // passed/failed 两轴，画不出「阻塞」与「跳过」。取不到就画「—」，不拿 status 冒充。
  const [funcMap, setFuncMap] = useState<Map<string, PlanFunctionalCaseRow>>(new Map());
  const [execTarget, setExecTarget] = useState<PlanLinkRow | null>(null);
  // D218：结论历史 Drawer 的目标行（null=关；打开即按这条 link 取第 1 页）
  const [histTarget, setHistTarget] = useState<PlanLinkRow | null>(null);

  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [envsError, setEnvsError] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  /** D398：关联列表条件的唯一组装点——loadLinks 与「选择所有数据」共用。 */
  const buildLinkQuery = useCallback((sizeArg: number, currentArg: number) => ({
    project_id: projectId, current: currentArg, size: sizeArg,
    ...(linkType ? { subject_type: linkType } : {}),
  }), [projectId, linkType]);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；类型页签变化即退出。 */
  const linkFilterSig = JSON.stringify([projectId, planId, linkType]);

  const loadLinks = useCallback(async (): Promise<void> => {
    if (!canLinkRead) return;
    // D398：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
    if (linkSelAllRef.current && linkSelAllSigRef.current !== linkFilterSig) {
      linkSelAllRef.current = false;
      setLinkSelAll(false);
      setPicked([]);
    }
    try {
      const page = await planApi.listLinks(planId, buildLinkQuery(linkPageSize, linkCurrent));
      setLinks(page.items);
      setLinkTotal(page.total ?? null); // total 只从响应来；缺键 → null → ListPager 整块不渲染
      // 翻页后勾选只剩本页还存在的行：跨页勾选不能悄悄留着一批看不见的 id（批量摘除会误伤）。
      // D398：全选模式是显式例外——用户主动选了跨页全量，翻页不裁剪。
      if (!linkSelAllRef.current) {
        setPicked((prev) => prev.filter((pid) => page.items.some((l) => l.id === pid)));
      }
      setLinksError(null);
    } catch (e: unknown) {
      setLinks([]); setLinkTotal(null);
      setLinksError(e instanceof ApiErr ? e.message : "关联列表加载失败");
    }
  }, [canLinkRead, planId, buildLinkQuery, linkFilterSig, linkCurrent, linkPageSize]);
  useEffect(() => { void loadLinks(); }, [loadLinks, refreshToken]);

  /** D206：执行人下拉的名单（只读页面也拉：没有名单就把「已指派」画成短 id，不编名字）。
   *  拉不到不报错——成员名单是展示增强，不是这一节的读门（读门仍是 link:read）。 */
  useEffect(() => {
    if (!canLinkRead) return;
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>(
          "/projects/" + encodeURIComponent(projectId) + "/members", { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [canLinkRead, projectId]);

  // 环境清单只在「真的会摆 env 控件」时拉（缺 update 或缺 env 读位就不发这条请求）。
  useEffect(() => {
    if (!canLinkRead || !canEnvRead || (!canLinkUpdate && !canLinkCreate)) return;
    void (async () => {
      try {
        const r = await get<Page<EnvRow>>(
          "/envs?project_id=" + encodeURIComponent(projectId) + "&size=200", { silent: true });
        setEnvs(r.items); setEnvsError(false);
      } catch { setEnvs([]); setEnvsError(true); }
    })();
  }, [canLinkRead, canEnvRead, canLinkUpdate, canLinkCreate, projectId]);

  /** 只在本页**确实有功能用例行**时发这条请求（size 取后端上限 200；本页关联页大小
   *  默认 50，覆盖得住）。失败一律空 Map → 画「—」，不猜结论。 */
  useEffect(() => {
    if (!canLinkRead) return;
    if (!links.some((l) => l.subject_type === "functional_case")) {
      setFuncMap(new Map());
      return;
    }
    void (async () => {
      try {
        const r = await planApi.listFunctional(planId, { project_id: projectId, current: 1, size: 200 });
        setFuncMap(new Map(r.items.map((x) => [x.link_id, x])));
      } catch {
        setFuncMap(new Map());
      }
    })();
  }, [canLinkRead, planId, projectId, links]);

  // join 的唯一键：status.links[i].link_id == PlanLinkOut.id（services.py:605-606 现核）。
  const statusMap = useMemo(
    () => new Map((status?.links ?? []).map((l) => [l.link_id, l])),
    [status],
  );
  const envName = useCallback((envId: string): string =>
    envs.find((e) => e.id === envId)?.name ?? shortId(envId), [envs]);

  // D206：执行人显示名与下拉选项（名单外的 id 画短 id——生码是证据，编名是撒谎）。
  const executorName = useCallback((uid: string): string => {
    const m = members.find((x) => x.user_id === uid);
    return m?.name || m?.account || shortId(uid);
  }, [members]);
  const memberOptions = useMemo(
    () => members.map((m) => ({ value: m.user_id, label: m.name || m.account || shortId(m.user_id) })),
    [members],
  );
  // 排序只在「本页装得下计划内全部关联」时摆把手：后端要求 link_ids 覆盖全部（422 incomplete_sort），
  // 跨页时摆一个只能排前 50 条的把手 = 假门。D300：按类型过滤时同样不摆——重排一个子集
  // 得到的是「这个子集内部的相对序」，回到「全部」时它和别的类型怎么交错，没有答案。
  const canSortLinks = canLinkUpdate && linkTotal !== null && links.length > 1
    && linkTotal === links.length && linkType === null;

  // D300：各类型计数从 /status 的 links 现算——那份明细本来就是全计划的逐条状态，
  // 为页签角标再开一条统计口就是同一个数字两份真相。status 没取到就不带数字（不编 0）。
  const linkTypeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of status?.links ?? []) m.set(l.subject_type, (m.get(l.subject_type) ?? 0) + 1);
    return m;
  }, [status]);

  // ── D398：关联用例表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）─────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisibleLinks(on: boolean): void {
    linkSelAllRef.current = false;
    setLinkSelAll(false);
    setPicked(on ? links.map((r) => r.id) : []);
  }
  async function selectAllLinks(): Promise<void> {
    setLinkSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await planApi.listLinks(planId, buildLinkQuery(200, cur));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      linkSelAllRef.current = true;
      linkSelAllSigRef.current = linkFilterSig;
      setLinkSelAll(true);
      setPicked(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 条关联");
    } catch {
      message.error("全选失败：没有取完当前筛选下的关联，请重试");
    } finally {
      setLinkSelAllBusy(false);
    }
  }
  /** 批量动作成功后清空选择并退出全选模式 */
  function clearPicked(): void {
    linkSelAllRef.current = false;
    setLinkSelAll(false);
    setPicked([]);
  }

  function removeLink(row: PlanLinkRow): void {
    Modal.confirm({
      title: `从计划摘除「${row.subject_name}」？`,
      content: "摘挂只删关联行，用例对象本身毫发无损；已生成的报告是快照副本，也不动。",
      okText: "摘除", okButtonProps: { danger: true, "data-testid": "plan-link-remove-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        setBusyLinkId(row.id);
        try {
          await planApi.deleteLink(row.plan_id, row.id, { project_id: projectId });
          message.success("已摘除");
          void loadLinks();
          onStatusChanged(); // 分母变了：计数与两个率跟着变
        } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
      },
    });
  }

  /** env 编辑的互斥两路（422「env_id 与 clear_env 不能同时给」由类型堵死，见
   *  PlanLinkUpdateBody）：选了环境发 {env_id}，清空发 {clear_env:true}，永远只带一个。 */
  async function saveLinkEnv(row: PlanLinkRow, next: string | undefined): Promise<void> {
    setBusyLinkId(row.id);
    const body: PlanLinkUpdateBody = next === undefined
      ? { project_id: projectId, clear_env: true }
      : { project_id: projectId, env_id: next };
    try {
      const out = await planApi.updateLink(row.plan_id, row.id, body);
      setLinks((prev) => prev.map((l) => (l.id === out.id ? out : l)));
      message.success("环境已更新");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** D206：指派/取消指派执行人（null = 取消；后端会验「是本项目成员」）。 */
  async function saveLinkExecutor(row: PlanLinkRow, uid: string | undefined): Promise<void> {
    setBusyLinkId(row.id);
    try {
      await planApi.assignLinks(row.plan_id, {
        project_id: projectId, link_ids: [row.id], executor_id: uid ?? null,
      });
      setLinks((prev) => prev.map((l) => (l.id === row.id ? { ...l, executor_id: uid ?? null } : l)));
      message.success(uid ? "执行人已更新" : "已取消指派");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** D206：上移/下移一格——重排本页 id 列表后整批提交（后端要求全覆盖）。 */
  async function moveLink(row: PlanLinkRow, delta: number): Promise<void> {
    const idx = links.findIndex((l) => l.id === row.id);
    const to = idx + delta;
    if (idx < 0 || to < 0 || to >= links.length) return;
    const ids = links.map((l) => l.id);
    [ids[idx], ids[to]] = [ids[to], ids[idx]];
    setBusyLinkId(row.id);
    try {
      await planApi.sortLinks(row.plan_id, { project_id: projectId, link_ids: ids });
      await loadLinks(); // 以服务端返回的权威序重画（不拿本地猜测当结果）
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** 拖拽排序（2026-12-11，照 MS 的六点把手）：把 fromId 挪到 toId 的位置，整批提交同一端点。
   *  与上移/下移共用 canSortLinks 门（后端要求 link_ids 覆盖全部关联，子集会撞 sort_order）。 */
  async function moveLinkTo(fromId: string, toId: string): Promise<void> {
    const ids = links.map((l) => l.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    setBusyLinkId(fromId);
    try {
      await planApi.sortLinks(planId, { project_id: projectId, link_ids: ids });
      await loadLinks();
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** D206：批量摘除（勾选行；只删关联行与该行人工结论，用例本体不动）。 */
  function removePicked(): void {
    if (picked.length === 0) return;
    Modal.confirm({
      title: `从计划批量摘除 ${picked.length} 条关联？`,
      content: "只删关联行和这一行的人工结论/历史，用例对象本身毫发无损；已生成的报告是快照副本，也不动。",
      okText: "摘除", okButtonProps: { danger: true, "data-testid": "plan-link-batch-remove-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await planApi.batchDeleteLinks(planId, { project_id: projectId, link_ids: picked });
          clearPicked();
          message.success("已摘除");
          void loadLinks();
          onStatusChanged(); // 分母变了
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  const linkColumns: ColumnsType<PlanLinkRow> = [
    { title: "对象", key: "subject",
      render: (_: unknown, r) => (
        <Space size={4} data-testid={"plan-link-row-" + r.id}>
          <Tag style={{ marginInlineEnd: 0 }}
            color={PLAN_SUBJECT_TYPES[r.subject_type]?.color ?? "default"}>
            {PLAN_SUBJECT_TYPES[r.subject_type]?.label ?? r.subject_type}
          </Tag>
          <Typography.Text className="tp-text-sm">{r.subject_name}</Typography.Text>
        </Space>
      ) },
    { title: "对象 id", dataIndex: "subject_id", key: "subject_id", width: 120,
      render: (v: string) => (
        <Typography.Text type="secondary" className="tp-mono tp-text-xs" title={v}>{shortId(v)}</Typography.Text>) },
    { title: "执行人", key: "executor", width: 170,
      render: (_: unknown, r: PlanLinkRow) => {
        const uid = r.executor_id ?? null;
        const label = uid
          ? <span data-testid={"plan-link-executor-" + r.id}>{executorName(uid)}</span>
          : <Typography.Text type="secondary" className="tp-text-sm"
              data-testid={"plan-link-executor-" + r.id}>未指派</Typography.Text>;
        // 没有 link:update 就不摆一个点不动的下拉（只读角色看名字即可）。
        if (!canLinkUpdate) return label;
        return (
          <Select size="small" allowClear data-testid={"plan-link-executor-edit-" + r.id}
            style={{ width: 150 }} value={uid ?? undefined} placeholder="未指派"
            disabled={busyLinkId === r.id} options={memberOptions}
            onChange={(v: string | undefined) => void saveLinkExecutor(r, v)} />
        );
      } },
    // D206 排序把手：只在 canSortLinks（本页覆盖全部关联）时出现——后端要求全覆盖。
    // 2026-12-11 加六点拖拽把手（MS 同款）：拖到目标行即整批提交，与上移/下移同一端点。
    { title: "顺序", key: "sort", width: 120,
      render: (_: unknown, r: PlanLinkRow) => {
        if (!canSortLinks) return null;
        const idx = links.findIndex((l) => l.id === r.id);
        const busy = busyLinkId === r.id;
        return (
          <Space size={2}>
            <span className={"tp-draghandle" + (dragId === r.id ? " tp-draghandle--active" : "")}
              draggable data-testid={"plan-link-drag-" + r.id} title="拖动调整顺序"
              onDragStart={(e) => {
                setDragId(r.id);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragId(null)}>
              <GripVertical size={14} strokeWidth={2} />
            </span>
            <Tooltip title={idx <= 0 ? "已在最前" : "上移一格"}>
              <Button size="small" type="text" icon={<ArrowUpOutlined />}
                data-testid={"plan-link-up-" + r.id} disabled={busy || idx <= 0}
                onClick={() => void moveLink(r, -1)} />
            </Tooltip>
            <Tooltip title={idx >= links.length - 1 ? "已在最后" : "下移一格"}>
              <Button size="small" type="text" icon={<ArrowDownOutlined />}
                data-testid={"plan-link-down-" + r.id} disabled={busy || idx >= links.length - 1}
                onClick={() => void moveLink(r, 1)} />
            </Tooltip>
          </Space>
        );
      } },
    { title: "执行结论", key: "result", width: 150,
      render: (_: unknown, r) => r.subject_type === "functional_case"
        ? <FuncResultCell row={funcMap.get(r.id)} linkId={r.id} />
        : <LinkResultCell st={statusMap.get(r.id)} rowId={r.id} /> },
    { title: "环境", key: "env", width: 240,
      render: (_: unknown, r) => {
        // 有 env id 但清单没取到/查不到名字：画短 id（生码），不编名字（schedules 同款）。
        const label = r.env_id
          ? (canEnvRead ? envName(r.env_id) : shortId(r.env_id))
          : <Tooltip title="未单独覆盖：执行时沿用该对象自己的默认环境（后端建关联时抄 subject 的环境）">
              <Typography.Text className="tp-text-sm" type="secondary">{ENV_INHERIT}</Typography.Text>
            </Tooltip>;
        // env 编辑把手同时要求 link:update 与 env:config:read：缺 env 读位时摆一个
        // 永远拉不出选项的空下拉，就是假门（§13 纪律 1）。
        if (!canLinkUpdate || !canEnvRead) return <span data-testid={"plan-link-env-" + r.id}>{label}</span>;
        return (
          <Space size={6} style={{ width: "100%" }}>
            <span className="tp-text-sm" data-testid={"plan-link-env-" + r.id} style={{ maxWidth: 96, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "inline-block" }}>
              {label}
            </span>
            <Select size="small" data-testid={"plan-link-env-edit-" + r.id} allowClear
              style={{ width: 130 }} value={r.env_id ?? undefined}
              disabled={busyLinkId === r.id}
              placeholder={envsError ? "环境清单没取到" : "覆盖…"}
              onChange={(v: string | undefined) => void saveLinkEnv(r, v)}
              options={envs.map((e) => ({ value: e.id, label: e.name }))} />
          </Space>
        );
      } },
    { title: "挂入时间", dataIndex: "created_at", key: "created_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plan-link-created">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) },
    // 行操作（规范 §3.1）：这一列最多三个把手（记录结论 / 历史 / 摘除），合并成
    // 「主操作 + ⋯」；只有一个把手的行不套 ⋯（单动作按原样画），零把手不渲染。
    // 主操作取该行当下点得动的最高频动作：能记结论就记结论，否则退到「历史」这条查看入口。
    { title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, row: PlanLinkRow) => {
        const isFunc = row.subject_type === "functional_case";
        // 功能用例的人工执行入口：权限位 + 归档终态双门（归档后后端 409，不摆假把手）。
        const canExec = isFunc && canFuncExec && !archived;
        // D218：历史入口不看归档/写权限——结论改判后的旧账是事实，只读成员也该看得见
        const actCount = (canExec ? 1 : 0) + (isFunc ? 1 : 0) + (canLinkDelete ? 1 : 0);
        if (actCount < 2) {
          if (canExec) {
            return <Button size="small" data-testid={"plan-func-exec-" + row.id}
              onClick={() => setExecTarget(row)}>记录结论</Button>;
          }
          if (isFunc) {
            return <Button size="small" data-testid={"plan-func-history-" + row.id}
              onClick={() => setHistTarget(row)}>历史</Button>;
          }
          if (canLinkDelete) {
            return <Button size="small" danger data-testid={"plan-link-remove-" + row.id}
              disabled={busyLinkId === row.id} onClick={() => removeLink(row)}>摘除</Button>;
          }
          return null;
        }
        return (
          <RowActions testId="plan-link-row-actions"
            primary={canExec
              ? { label: "记录结论", testId: "plan-func-exec-" + row.id, onClick: () => setExecTarget(row) }
              : { label: "历史", testId: "plan-func-history-" + row.id, onClick: () => setHistTarget(row) }}
            items={[
              ...(canExec ? [{ key: "history", label: "历史", testId: "plan-func-history-" + row.id,
                onClick: () => setHistTarget(row) }] : []),
              ...(canLinkDelete ? [{
                key: "del", label: "摘除", danger: true, separatorBefore: true,
                testId: "plan-link-remove-" + row.id, disabled: busyLinkId === row.id,
                onClick: () => removeLink(row),
              }] : []),
            ]} />
        );
      } },
  ];

  if (!canLinkRead) {
    return (
      <Alert type="warning" showIcon data-testid="plan-detail-links-noread"
        message="当前项目没有 testplan:link:read 权限"
        description="关联用例清单需要读权限，缺位时这一节整块不演空表。" />
    );
  }

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  const linkBatchMenu: BatchMenuSpec | null = !canLinkDelete || picked.length === 0 ? null : {
    count: picked.length,
    scope: linkSelAll ? "all" : "page",
    onClear: clearPicked,
    testId: "plan-link-batch-bar",
    actions: [
      { key: "remove", label: `批量摘除（${picked.length}）`, danger: true,
        testId: "plan-link-batch-remove", onClick: removePicked },
    ],
  };

  return (
    <SectionCard title="关联用例" testId="plan-detail-links"
      actions={canLinkCreate && (
        <Button type="primary" size="small" icon={<PlusOutlined />}
          data-testid="plan-link-create" onClick={() => setPickerOpen(true)}>加关联</Button>
      )}>
      {/* 批量入口收进行首竖排 ⋮ 菜单（2026-12-11）：勾选了才在菜单里出现，卡头不摆永远多余的按钮。 */}
      {linksError && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-links-error"
          message="关联列表加载失败" description={<EchoBlock text={linksError} />} />
      )}
      {/* D300：按类型看（MS 计划详情的类型页签）。这是**后端过滤**：
          total 跟着缩，分页脚才会给出真的页数；本地分组会让分母不对。 */}
      <div style={{ marginBottom: 8 }}>
        <Segmented size="small" data-testid="plan-link-type"
          value={linkType ?? "all"}
          onChange={(v) => {
            setLinkType(v === "all" ? null : String(v)); setLinkCurrent(1);
            linkSelAllRef.current = false; setLinkSelAll(false); setPicked([]);
          }}
          options={[
            { value: "all", label: (
              <span data-testid="plan-link-type-all">
                全部{status ? " " + status.links.length : ""}
              </span>) },
            ...LINK_TYPE_ORDER.map((t) => ({
              value: t,
              label: (
                <span data-testid={"plan-link-type-" + t}>
                  {PLAN_SUBJECT_TYPES[t]?.label ?? t}
                  {status ? " " + (linkTypeCounts.get(t) ?? 0) : ""}
                </span>),
            })),
          ]} />
      </div>
      <BatchMenuProvider value={linkBatchMenu}>
      <Table<PlanLinkRow> size="small" rowKey="id" dataSource={links} columns={linkColumns}
        pagination={false}
        onRow={(r) => (canSortLinks ? {
          // 拖拽排序（2026-12-11）：把手是行内六点；落在哪一行就插到哪一行之前/之后。
          onDragOver: (e) => { if (dragId) e.preventDefault(); },
          onDrop: (e) => {
            e.preventDefault();
            if (dragId && dragId !== r.id) void moveLinkTo(dragId, r.id);
            setDragId(null);
          },
        } : {})}
        rowSelection={canLinkDelete ? {
          selectedRowKeys: picked,
          // D398：手动勾/取消 = 退出「所有数据」模式
          onChange: (keys) => {
            linkSelAllRef.current = false; setLinkSelAll(false); setPicked(keys.map(String));
          },
          getCheckboxProps: (r: PlanLinkRow) => ({ disabled: busyLinkId === r.id }),
          // 表头有「选择范围」箭头，用带箭头的那一档宽度（72 会让 ⋮ 越出勾选列）。
          columnWidth: SELECT_COL_WIDTH_SCOPE,
          columnTitle: (
            <SelectScopeTitle testIdPrefix="plan-link"
              allSelected={linkSelAll}
              pageAll={links.length > 0 && links.every((r) => picked.includes(r.id))}
              pageSome={links.some((r) => picked.includes(r.id))}
              visibleCount={links.length} totalCount={linkTotal} busy={linkSelAllBusy}
              onToggle={(on) => pickVisibleLinks(on)}
              onPickVisible={(on) => pickVisibleLinks(on)}
              onSelectAll={() => void selectAllLinks()} />
          ),
        } : undefined}
        locale={{ emptyText: <EmptyState
          variant={linksError ? "error" : linkType ? "filtered" : "first"}
          title={linksError
            ? "没取到关联——原因见上方错误条，点右上角「刷新」重试"
            : linkType
              ? "这个类型在计划里还没有用例（切到「全部」看其他类型）"
              : canLinkCreate ? "还没有关联" : "还没有关联（你没有 testplan:link:create 权限）"}
          // D417：主钮复用卡头「加关联」的同一个 handler，指路句换成把手本身。
          // 按类型筛空这一支不递「清除筛选」——唯一的条件就是卡内那枚类型分段器，
          // 切回「全部」一次点击就在眼前，再加一枚按钮是重复把手。
          primary={!linksError && !linkType && canLinkCreate ? (
            <Button type="primary" icon={<PlusOutlined />}
              data-testid="plan-link-create-empty" onClick={() => setPickerOpen(true)}>加关联</Button>
          ) : undefined} /> }} />
      </BatchMenuProvider>
      {/* 页码与脚注并成一排（卡内脚注格 .tp-cardfoot，口径同列表页）：省下卡体里整整一行。 */}
      <div className="tp-cardfoot">
        <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
            「执行结论」按 link_id join 实时状态——join 不上画「—」（跨页时是常态，不是没跑过）；
            「执行中」来自 executing 布尔，不混进结论词表。
            「执行人」是指派（executor_id），不是真实执行人（后者见功能结论/报告）；
            排序要求整页装下全部关联，跨页或按类型看时这一列不出把手。
        </Typography.Text>
        <ListPager current={linkCurrent} pageSize={linkPageSize} total={linkTotal}
          // D398：全选模式下翻页保留跨页全量；普通勾选仍按旧口径清空
          onPage={(p) => { if (!linkSelAllRef.current) setPicked([]); setLinkCurrent(p); }}
          onPageSize={(n) => { if (!linkSelAllRef.current) setPicked([]); setLinkPageSize(n); }} />
      </div>

      <LinkPickerModal open={pickerOpen} planId={planId} projectId={projectId} perms={perms}
        canEnvRead={canEnvRead} envs={envs} envsError={envsError}
        onClose={() => setPickerOpen(false)}
        onCreated={(st: string) => {
          setPickerOpen(false);
          // D300：正在按类型看、而刚加的不是这一类 → 切到刚加的那一类。
          // 否则「加成功了但列表里没有」会被读成失败。切类型本身会触发重取（依赖变了），
          // 这里不再叠一次 loadLinks——一次写动作只该有一条读请求。
          if (linkType !== null && linkType !== st) { setLinkType(st); setLinkCurrent(1); }
          else void loadLinks();
          onStatusChanged(); // 新增一条关联 = 分母变了，状态卡跟着重取
        }} />

      <FuncExecModal open={execTarget !== null} row={execTarget} planId={planId}
        projectId={projectId} onClose={() => setExecTarget(null)}
        onDone={() => {
          setExecTarget(null);
          // 结论变了：精确结论（本表）与两率（状态卡）一起重取，两个数字同源不同出口。
          void loadLinks();
          onStatusChanged();
        }} />

      <FunctionalHistoryDrawer target={histTarget} planId={planId} projectId={projectId}
        executorName={executorName} onClose={() => setHistTarget(null)} />
    </SectionCard>
  );
}
