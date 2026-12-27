// 平台用户（§11.4.27 Tab2，仅系统管理员可见）。
// 重置密码是「管理员设新密码」而不是「看回旧密码」：后端只存哈希，所以这里必须写清楚
// 明文不会留在平台上，靠线下转交——不写这句话，管理员会以为系统里有地方能查。
// D171：编辑弹窗带 name/email/password 三项（user_update 本就收 UserUpdateIn 三字段）；
// created_at 出参后端已吐，列渲染走 shared/timefmt 的 UTC→展示时区口径。
import { useCallback, useEffect, useState } from "react";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import { Alert, Button, Form, Input, Modal, Select, Space, Switch, Tag, Tooltip, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined, UploadOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import RowActions from "../ui/RowActions";
import { get, patch, post, put } from "../api/client";
import { usersApi } from "../api/users";
import { groupsApi, groupTypeLabel, type GroupRow } from "../api/groups";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { orgApi } from "../api/org";
import { workspaceApi, type WorkspaceRole } from "../api/workspaces";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import type { Page, UserRow } from "../api/api";
import { sourceMeta } from "../shared/userSourceVocab";
import { fmtTime } from "../shared/timefmt";
import UserImportWizard from "./UserImportWizard";
import UserBatchAddModal, {
  ADD_TARGET_KIND_LABEL, type AddTarget, type AddTargetKind,
} from "./UserBatchAddModal";
import StateView from "../ui/StateView";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";

const PAGE = 50;

// D244：列设置面板要露的列（key 与下方 cols 的 key 逐字一致；ops 是操作钮，不可隐藏）。
const USER_COL_CHOICES: ColumnChoice[] = [
  // D1640：MS 用户列表表头（r9-sys 2026-12-27 实时站点 #/setting/user 实测）：
  // checkbox / ID / 名称 / 用户组 / 邮箱 / 状态 / 创建时间 / 用户来源 / 操作。
  // MS 的「ID」是登录账号（admin），「名称」是姓名（Administrator）；本地原先这两个表头
  // 正好写反（账号叫「名称」、姓名叫「姓名」），本次按 MS 词表搬回，值仍是 account / name，
  // data-testid 一字未动。
  { key: "account", label: "ID" },
  { key: "name", label: "名称" },
  // D1640：表格列序跟 MS 实测一致（ID / 名称 / 用户组 / 邮箱 / 状态 / 创建时间 ...）。
  // D1440：用户组列接真数据——后端 UserOut.groups 由列表接口批量注入（一次 JOIN 查询）。
  { key: "groups", label: "用户组" },
  { key: "email", label: "邮箱" },
  { key: "status", label: "状态" },
  { key: "created", label: "创建时间" },
  // D691（缺口 S5）：来源是 P2 元信息，默认收起（首屏 ≤8 纪律，AGENTS §6）。
  { key: "source", label: "用户来源", defaultHidden: true },
  // 0130：手机号/ID 是 P1 补齐字段，首屏列预算已满（含勾选列与操作列 ≤8），默认收起。
  { key: "phone", label: "手机号", defaultHidden: true },
  // D1640：类型列 defaultHidden 了——MS 首屏 6 个数据列是 ID/名称/用户组/邮箱/状态/创建时间，
  // 本地含勾选与操作为 8 列（AGENTS §6 上限），「用户来源」与「类型」进列设置候选按需勾出。
  { key: "admin", label: "类型", defaultHidden: true },
  // D1640：登录账号列已叫「ID」，内部 uuid 列改名「记录 ID」避免同名两列。
  { key: "id", label: "记录 ID", defaultHidden: true },
];

// 高级搜索候选：状态与类型直接用页面渲染词表（启用/停用、平台管理员/普通用户）。
// 布尔列候选的 value 必须是真布尔（后端 kind=bool 只收 JSON true/false）。
const USER_VALUE_OPTIONS: Record<string, Option[]> = {
  status: [{ value: "active", label: "启用" }, { value: "disabled", label: "停用" }],
  is_system_admin: [{ value: true, label: "平台管理员" }, { value: false, label: "普通用户" }],
};

// D171：UserOut 已带 created_at，但 api.ts 的 UserRow 与 schema.d.ts（生成物，D149）
// 都还没跟上——本地扩展，不动生成物。0130 同理补 phone（UserOut.phone 已吐）。
// D1440：UserOut.groups 的组引用形状（与后端 GroupRefOut 逐字段一致）。
export type UserGroupRef = { id: string; name: string; type: string; scope_id?: string | null; is_global?: boolean };
type UserRowOut = UserRow & { created_at?: string | null; phone?: string | null; groups?: UserGroupRef[] };

export default function UsersTab({ projectId, canCreate, canUpdate, canDisable, selfId, canDelete = false }: {
  projectId: string; canCreate: boolean; canUpdate: boolean; canDisable: boolean; selfId: string;
  /** 0130：system:user:delete。缺省 false 保旧宿主/旧测试口径。 */
  canDelete?: boolean;
}) {
  const [items, setItems] = useState<UserRowOut[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [pwFor, setPwFor] = useState<UserRowOut | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const [pwForm] = Form.useForm();
  // D244：高级搜索条件组 + 列设置偏好（视图按当前项目存；用户表本身是平台级）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("user", USER_COL_CHOICES.map((c) => c.key));
  // D954：D931 左栏 ≤1200 固定后，1024 展开平台用户实测容器 562、可见列宽合计 562，但
  // 「名称/姓名/邮箱」三列只剩 36/37/37px（一字一行）。≤1200 收起「创建时间」150 与
  // 「类型」110 ⇒ 可见定宽降到 351，三列各 ~107；1024 收起态 668→408、1152 展开 690→430。
  // 宽档（>1200）列集与宽度一个像素不动。导出仍用完整 cols；编辑弹窗里补这两项。
  const narrowLayout = useNarrowLayout();
  // 勾选列全站统一（2026-12-11）：筛选一变就清空勾选；游标翻页不算筛选，切页不清。
  const sel = useRowSelect<UserRowOut>({
    rows: items, getId: (u) => u.id, testIdPrefix: "user",
    resetKey: projectId + JSON.stringify(advFilter),
  });
  const [batchBusy, setBatchBusy] = useState(false);
  // F-24：批量「加入项目 / 组织 / 工作空间」。三枚门各自独立（不挂 canDisable —— 那是
  // system:user:disable，与成员管理毫无关系；拿它当门等于给没有成员权的人画假入口，
  // 或给有成员权的人少画一个真入口）。位名同源：
  //   project:member:manage    ← settings.tsx:50 的 canManageMembers（MembersTab 用的那一枚）
  //   system:org:member:manage ← api/org.ts:8 ORG_CAP.member（后端 org_member_set 的 perm）
  //   system:workspace:member:manage ← 后端 workspace_member_set 的 perm
  // 身份从 useAuth 现取而不是加 prop：本页宿主只有一个（pages/platformUsers.tsx），且
  // 文件封闭集不许改宿主；取法与宿主逐字同形（patternsForProject + can）。
  const { project, user } = useAuth();
  const authPatterns = patternsForProject(project, user?.is_system_admin);
  const isSystemAdmin = Boolean(user?.is_system_admin);
  const canAddProject = can(authPatterns, "project:member:manage");
  const canAddOrg = can(authPatterns, "system:org:member:manage");
  const canAddWorkspace = can(authPatterns, "system:workspace:member:manage");
  const [addKind, setAddKind] = useState<AddTargetKind | null>(null);
  /** 点开某一项时快照下来的那批人（见 openAdd 里「快照而非活引用」那句）。 */
  const [addRows, setAddRows] = useState<UserRowOut[]>([]);
  // 0130：编辑弹窗里的用户组多选归属（GET/POST /system/users/{id}/groups）。
  const [groupOpts, setGroupOpts] = useState<GroupRow[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [origGroupIds, setOrigGroupIds] = useState<string[]>([]);
  const [groupsReady, setGroupsReady] = useState(false);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsErr, setGroupsErr] = useState<string | null>(null);
  // 0130：批量加入用户组（POST /system/users/groups/batch-add）。
  const [batchGroupOpen, setBatchGroupOpen] = useState(false);
  const [batchGroupRows, setBatchGroupRows] = useState<UserRowOut[]>([]);
  const [batchGroupOptions, setBatchGroupOptions] = useState<GroupRow[]>([]);
  const [batchGroupPick, setBatchGroupPick] = useState<string[]>([]);
  const [batchGroupErr, setBatchGroupErr] = useState<string | null>(null);
  const [batchGroupResult, setBatchGroupResult] = useState<string[] | null>(null);

  const load = useCallback(async (reset: boolean): Promise<void> => {
    setLoading(true);
    setFailed(false);
    try {
      const next = reset ? null : cursor;
      const q = new URLSearchParams({ size: String(PAGE) });
      // D244：空条件不拼参数（URL 里不出现骗人的 filter=），非空才交给后端编 WHERE。
      if (!isFilterEmpty(advFilter)) q.set("filter", JSON.stringify(advFilter));
      if (next) q.set("cursor", next);
      const r = await get<Page<UserRowOut>>("/system/users?" + q.toString(), { silent: true });
      setItems((prev) => (next === null ? r.items : [...prev, ...r.items]));
      setCursor(r.next_cursor);
    } catch { setFailed(true); if (reset) { setItems([]); setCursor(null); } }
    finally { setLoading(false); }
  }, [cursor, advFilter]);

  // D244：条件变化必须重查（reset 语义），否则面板里改了条件、表还是旧行。
  // load 自己不进依赖——写 items/cursor 的是它，把 load 放进 effect 依赖就是无限回路
  // （cursor 变 → load 换身份 → effect 重跑 → 再取一页）。同 AuditTab.tsx:66 的口径。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(true); }, [advFilter]);
  const refresh = () => void load(true);

  async function create(): Promise<void> {
    // validateFields 失败必须就地吞掉：字段旁已经有红字，再 toast 是噪音；而 onOk 是
    // `void create()`，让它 reject 出去就是一条 unhandled rejection（控制台噪音，且 vitest
    // 会当成未处理异常）。ChangePasswordModal.tsx:24-29 同款，这里此前漏了。
    let v: Record<string, unknown>;
    try {
      v = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      // 0130：phone 可选；空串/空白不送键（UserCreateIn.phone 缺省 None）。
      const payload: Record<string, unknown> = { ...v };
      if (typeof payload.phone === "string") {
        const phone = (payload.phone as string).trim();
        if (phone) payload.phone = phone;
        else delete payload.phone;
      }
      await post("/system/users", payload);
      message.success("用户已创建，请把密码转告本人");
      setOpen(false); form.resetFields();
      await load(true);
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  async function loadUserGroups(userId: string): Promise<void> {
    setGroupsErr(null);
    setGroupsReady(false);
    setGroupsLoading(true);
    try {
      const cur = await usersApi.groups(userId);
      setGroupIds(cur.group_ids);
      setOrigGroupIds(cur.group_ids);
      setGroupsReady(true);
    } catch (e) {
      setGroupsErr(e instanceof Error ? e.message : "用户组归属没取到");
    }
    // 候选清单依赖 system:user_group:read（与 system:user:update 是两枚位）：单独取，
    // 取不到只禁本段多选，不拖累改姓名/邮箱/手机号。
    try {
      const all = await groupsApi.list({});
      setGroupOpts(all.items);
    } catch (e) {
      setGroupOpts([]);
      setGroupsReady(false);
      setGroupsErr(e instanceof Error ? e.message : "用户组清单没取到");
    } finally {
      setGroupsLoading(false);
    }
  }

  function openEdit(u: UserRowOut): void {
    setPwFor(u);
    pwForm.resetFields();
    setGroupIds([]); setOrigGroupIds([]); setGroupsReady(false);
    setGroupsErr(null); setGroupOpts([]);
    if (canUpdate) void loadUserGroups(u.id);
  }

  async function resetPassword(): Promise<void> {
    if (!pwFor) return;
    let v: { name: string; email?: string; phone?: string; password?: string };
    try {
      v = await pwForm.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      // D171：后端 user_update 收 name/email/password 三项（user_services.py:66-78），
      // 弹窗此前只 PATCH password，改姓名/邮箱没有入口。密码留空 = 不带键：
      // 后端 `if payload.password is not None` 不触哈希，编辑资料不该强制重置密码。
      // 0130：phone 只有在改过时才带键——后端 None=不改、""=清除，未改就送 "" 会把
      // 存量手机号静默清掉；这同时让「只改资料」的请求体保持 D171 的形状。
      const body: Record<string, unknown> = {
        name: v.name,
        email: v.email ? v.email : null,  // 清空邮箱落 null，不落空串（UserOut.email 可空）
        ...(v.password ? { password: v.password } : {}),
      };
      const nextPhone = (v.phone ?? "").trim();
      if (nextPhone !== (pwFor.phone ?? "").trim()) body.phone = nextPhone;
      await patch("/system/users/" + pwFor.id, body);
      // 用户组整体替换只在真的改过勾选时发：否则每次改资料都会多一发 409 风险请求
      // （用户已不是某空间成员时，原样回送旧组归属会被后端按新加入校验拒掉）。
      const norm = (xs: string[]) => [...xs].sort().join("|");
      if (canUpdate && groupsReady && norm(groupIds) !== norm(origGroupIds)) {
        await usersApi.setGroups(pwFor.id, groupIds);
      }
      message.success(v.password ? "密码已重置，请转告本人尽快修改" : "用户资料已更新");
      setPwFor(null); pwForm.resetFields();
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  /** 删除用户：后端拒删自己与最后一个可用管理员，并清理成员/组/密钥关系（历史审计保留）。 */
  async function removeUser(u: UserRowOut): Promise<void> {
    try {
      await usersApi.remove(u.id);
      message.success("用户已删除");
      await load(true);
    } catch { /* client 已 toast（400 自删/最后管理员、403 无权限） */ }
  }

  function confirmDelete(u: UserRowOut): void {
    Modal.confirm({
      centered: true,
      title: "删除用户「" + u.name + "」？",
      content: "删除后其项目/组织/工作空间成员身份、用户组关系与 API Key 一并清理；历史审计保留。"
        + (u.is_system_admin ? "若这是最后一个可用的平台管理员，后端会拦下这一步。" : ""),
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => removeUser(u),
    });
  }

  async function openBatchGroups(): Promise<void> {
    if (!sel.selected.length) {
      message.warning("先勾选要加入的账号");
      return;
    }
    setBatchGroupRows(items.filter((u) => sel.selected.includes(u.id)));
    setBatchGroupPick([]);
    setBatchGroupResult(null);
    setBatchGroupErr(null);
    setBatchGroupOpen(true);
    try {
      const all = await groupsApi.list({});
      setBatchGroupOptions(all.items);
      setBatchGroupErr(null);
    } catch (e) {
      setBatchGroupOptions([]);
      setBatchGroupErr(e instanceof Error ? e.message : "用户组清单没取到");
    }
  }

  async function submitBatchGroups(): Promise<void> {
    if (!batchGroupRows.length) return;
    if (!batchGroupPick.length) {
      message.warning("先选至少一个用户组");
      return;
    }
    setBatchBusy(true);
    try {
      const res = await usersApi.batchAddGroups(batchGroupRows.map((u) => u.id), batchGroupPick);
      const gname = (gid: string) => batchGroupOptions.find((g) => g.id === gid)?.name ?? gid;
      const uname = (uid: string) => batchGroupRows.find((u) => u.id === uid)?.account ?? uid;
      const lines = [
        "已加入用户组：新增 " + res.added + " 条，跳过（已在组内）" + res.skipped
          + " 条，失败 " + res.failures.length + " 条",
        ...res.failures.map((f) => uname(f.user_id) + " → " + gname(f.group_id) + "：" + f.reason),
      ];
      setBatchGroupResult(lines);
      if (res.failures.length) message.warning(lines[0]);
      else message.success(lines[0]);
      sel.clear();
      await load(true);
    } catch { /* client 已 toast（404 用户组不存在） */ }
    finally { setBatchBusy(false); }
  }

  async function setStatus(u: UserRow, status: string): Promise<void> {
    try {
      await post("/system/users/" + u.id + "/status", { user_id: u.id, status });
      message.success(status === "active" ? "已启用" : "已停用");
      await load(true);
    } catch { await load(true); }
  }

  // 三行按三种后端结局分句（user_services.py:89-98）：自己的账号这里直接不给钮，
  // 因为后端 `user_id == ctx.user_id` 必 400「不能禁用自己的账号」——
  // 给一个注定被拒的确认框，等于让用户对着自己的名字读一句「无法登录」。
  // 平台管理员那一行多一句预告：后端在「这是最后一个可用的系统管理员」时也会 400，
  // 而列表这一行看不出是不是最后一个，所以只能说「会被拦下」而不是「一定拦得下」。
  // 原先这套文案挂在行内 Popconfirm 上；⋯ 弹层里放不下第二层气泡，确认改走 Modal.confirm。
  function confirmStatus(u: UserRowOut): void {
    const active = u.status === "active";
    Modal.confirm({
      centered: true,
      title: active
        ? "停用后该账号无法登录"
          + (u.is_system_admin ? "；若这是最后一个可用的平台管理员，后端会拦下这一步" : "")
        : "恢复该账号登录",
      okText: "确定", cancelText: "取消", okButtonProps: { danger: active } as never,
      onOk: () => void setStatus(u, active ? "disabled" : "active"),
    });
  }

  /** 批量启停：逐条走与行内同一个 /system/users/{id}/status，串行发并逐条记账。
   *  自己的账号跳过（后端必 400「不能禁用自己的账号」）；只挑状态需要变的那几行，
   *  否则「已停用 3 条」里会混进本来就是停用的。 */
  function batchStatus(status: "active" | "disabled"): void {
    const targets = items.filter((u) => sel.selected.includes(u.id) && u.id !== selfId
      && (status === "active" ? u.status !== "active" : u.status === "active"));
    if (!targets.length) {
      message.warning("所选里没有需要" + (status === "active" ? "启用" : "停用") + "的账号");
      return;
    }
    const doRun = async (): Promise<void> => {
      setBatchBusy(true);
      try {
        const res = await runEach(targets,
          (u) => post("/system/users/" + u.id + "/status", { user_id: u.id, status }).then(() => undefined),
          (u) => u.id, (u) => u.account);
        announceBatch(res, status === "active" ? "已启用" : "已停用");
        sel.clear();
        await load(true);
      } finally { setBatchBusy(false); }
    };
    if (status === "disabled") {
      Modal.confirm({
        centered: true,
        title: "停用选中的 " + targets.length + " 个账号？",
        content: "停用后这些账号无法登录；若其中包含最后一个可用的平台管理员，后端会拦下。",
        okText: "停用", cancelText: "取消", okButtonProps: { danger: true },
        onOk: doRun,
      });
      return;
    }
    void doRun();
  }

  /** 批量「加入」的三条动作共用这一个跑法：目标与角色由 UserBatchAddModal 选好，
   *  这里只负责「按勾选顺序逐条发 + 逐条记账」（形状照上面的 batchStatus）。
   *  三条各是一次独立的 runEach —— 键不同（项目用 user_id 在 URL 上、组织/空间用 account 在
   *  body 里）、位不同、目标对象也不同，合成一条就得到一份「哪个键喂哪个端点」的隐藏分支表。 */
  function openAdd(kind: AddTargetKind): void {
    if (!sel.selected.length) {
      // 空选择给一句人话（batchStatus 里那句「所选里没有…」是范本），不静默返回。
      message.warning("先勾选要加入的账号");
      return;
    }
    // 快照而非活引用：弹窗标题承诺「N 人」，那这一批就必须是 N 个人 —— 提交时
    // sel.clear()/load() 会把勾选清掉，若弹窗读的是实时勾选，收尾那一帧会变成「0 人」。
    setAddRows(items.filter((u) => sel.selected.includes(u.id)));
    setAddKind(kind);
  }

  async function submitAdd(kind: AddTargetKind, target: AddTarget,
    roleCode: string, rows: UserRowOut[]): Promise<void> {
    // rows 已是勾选顺序 = items 顺序（openAdd 里按表序过滤）：播报里的「第几条失败」
    // 要对着眼前这张表数得出来，不能按点击顺序。
    if (!rows.length) {
      message.warning("先勾选要加入的账号");
      return;
    }
    // **不许预先过滤掉「在任项目管理员」**：后端 project_services.set_member 在无别的管理员时
    // 拒这次降级（`_require_another_admin`，409 last_project_admin）。前端看不出「是不是最后
    // 一个」，所以既不许替后端挑掉这些行、也不许把它们说成成功 —— 让它们逐条发出去、
    // 逐条失败、原话进失败清单，正是 runEach + announceBatch 存在的理由。
    const run = kind === "project"
      // 项目按 user_id（PUT .../members/{user_id}，upsert：无行则建、有行则整体覆盖 role_code）
      ? (u: UserRowOut): Promise<void> => put("/projects/" + target.id + "/members/" + u.id,
        { role_code: roleCode }).then(() => undefined)
      : kind === "org"
        // 组织/空间按 account 定位（后端 OrgMemberSetIn 注释：平台级操作回显 id 对界面没意义）
        ? (u: UserRowOut): Promise<void> => orgApi.setMember(target.id, u.account, roleCode).then(() => undefined)
        : (u: UserRowOut): Promise<void> => workspaceApi
          .setMember(target.id, u.account, roleCode as WorkspaceRole).then(() => undefined);
    const res = await runEach(rows, run, (u) => u.id, (u) => u.account);
    // 播报的动词：全成时 announceBatch 拼成「已加入项目「X」 N 条」。已在目标里的那些其实是
    // **改角色**（upsert），但用户表没有目标维度、这一侧看不出哪几条原本就在，所以只能说中性
    // 的「已加入」而不能编一句「已新增 N 人」—— 破坏性那半句在提交前的弹窗里已逐字说过。
    announceBatch(res, "已加入" + ADD_TARGET_KIND_LABEL[kind] + "「" + target.name + "」");
    sel.clear();
    await load(true);
  }

  // 三项「加入」的菜单项：无权限的那一项整条不进数组（= 不在 DOM，不是 disabled 假门）。
  // 每一项的 testId 走本页既有命名风格（user-batch-*）。
  const addableBatchActions = [
    ...(canAddProject ? [{
      key: "add-project", label: "加入项目", testId: "user-batch-project", onClick: () => openAdd("project"),
    }] : []),
    ...(canAddOrg ? [{
      key: "add-org", label: "加入组织", testId: "user-batch-org", onClick: () => openAdd("org"),
    }] : []),
    ...(canAddWorkspace ? [{
      key: "add-workspace", label: "加入工作空间", testId: "user-batch-workspace",
      onClick: () => openAdd("workspace"),
    }] : []),
  ];

  // 0130：批量加入用户组（system:user:update 位；与上面三枚成员位各自独立）。
  if (canUpdate) {
    addableBatchActions.push({
      key: "add-group", label: "加入用户组", testId: "user-batch-group",
      onClick: () => void openBatchGroups(),
    });
  }

  // D244：key 与 USER_COL_CHOICES 逐字一致——applyColumnPrefs 只按 key 过滤，
  // 只写 dataIndex 的列永远藏不掉（列设置会变成「勾了没反应」的假开关）。
  // D691：AdminTable 列类型（带 defaultHidden/hideInSetting），让来源列能默认收起。
  const cols: Array<ColumnsType<UserRowOut>[number] & { hideInSetting?: boolean; defaultHidden?: boolean }> = [
    { title: "ID", key: "account", dataIndex: "account", render: (v: string) => (
      <Typography.Text data-testid="user-account">{v}</Typography.Text>) },
    { title: "名称", key: "name", dataIndex: "name" },
    // D1640：列序与 MS 实测一致；用户组默认显示，宽度 120（原 160）给名称/邮箱留伸缩位。
    { title: "用户组", key: "groups", width: 120, render: (_: unknown, r: UserRowOut) => (
      (r.groups ?? []).length === 0
        ? <span className="tp-text-sm" data-testid="user-groups">—</span>
        : <Space size={4} wrap data-testid="user-groups">
          {(r.groups ?? []).map((g) => <Tag key={g.id}>{g.name}</Tag>)}
        </Space>) },
    { title: "邮箱", key: "email", dataIndex: "email", render: (v: string | null) => v ?? "—" },
    // 0130：手机号/ID 列默认收起（见 USER_COL_CHOICES 注释）。
    { title: "手机号", key: "phone", dataIndex: "phone", width: 130, defaultHidden: true, render: (v: string | null | undefined) => (
      <span data-testid="user-phone">{v || "—"}</span>) },
    { title: "状态", key: "status", dataIndex: "status", width: 88, render: (v: string) => (
      <Tag data-testid="user-status" color={v === "active" ? "green" : "red"}
        >{v === "active" ? "启用" : "停用"}</Tag>) },
    { title: "创建时间", key: "created", dataIndex: "created_at", width: 150, render: (v: string | null | undefined) => (
      <span data-testid="user-created">{fmtTime(v) ?? "—"}</span>) },
    // D691（缺口 S5）：来源列。词表 shared/userSourceVocab.ts，查不到原样出码。
    { title: "用户来源", key: "source", dataIndex: "source", width: 96, defaultHidden: true, render: (v: string | undefined) => {
      const m = sourceMeta(v);
      return <Tag data-testid="user-source" color={m.color}>{m.label}</Tag>;
    } },
    { title: "类型", key: "admin", dataIndex: "is_system_admin", width: 110, defaultHidden: true, render: (v: boolean) => (
      v ? <Tag color="gold" data-testid="user-admin">平台管理员</Tag> : <Tag>普通用户</Tag>) },
    { title: "记录 ID", key: "id", dataIndex: "id", width: 180, defaultHidden: true, render: (v: string) => (
      <span className="tp-mono tp-text-sm" data-testid="user-id">{v}</span>) },
    // 2026-12-03 §3：编辑 + 启停收成「编辑 + ⋯」。启停是有后果的方向性动作（停用即挡登录），
    // 收进菜单并把确认框单独起一层；三句确认文案逐字搬过去，不改一个字。
    // 0130：删除按 system:user:delete 门（缺省不渲染），自己的行不给（后端必 400）。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r: UserRowOut) => (
      (canUpdate || canDisable || canDelete) && (
        <RowActions testId="users-row-actions"
          primary={canUpdate ? {
            label: "编辑", testId: "user-pw",
            onClick: () => openEdit(r),
          } : undefined}
          items={[
            ...((canDisable && r.id !== selfId) ? [{
              key: "toggle", label: r.status === "active" ? "停用" : "启用", testId: "user-toggle",
              danger: r.status === "active", onClick: () => confirmStatus(r),
            }] : []),
            ...((canDelete && r.id !== selfId) ? [{
              key: "del", label: "删除", testId: "user-delete",
              danger: true, separatorBefore: true, onClick: () => confirmDelete(r),
            }] : []),
          ]} />
      )) },
  ];

  const visibleCols = narrowLayout
    // D1640：≤1200 收起顺序：创建时间 > 用户组（160 宽装不进 1024 的 410px 表身）> 类型。
    ? cols.filter((c) => c.key !== "created" && c.key !== "admin" && c.key !== "groups")
    : cols;

  return (
    <div data-testid="tab-users" className="tp-fill-tab">
      {/* D244：高级搜索三件套。条件是 WHERE（后端 USER_LIST_FILTER），平台用户表本身
          没有项目维度，视图按当前项目存。本 Tab 只对能读平台用户的角色渲染，
          保存/删除视图按后端 search:view:* 权限位放行（系统管理员为 *）。 */}
      <ListToolbar projectId={projectId} viewType="user"
        filter={advFilter} onFilterChange={setAdvFilter}
        quickSearch
        allColumns={USER_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
        valueOptions={USER_VALUE_OPTIONS} canSaveView canDeleteView
        /* 一条线口径（同接口页）：人数说明放左槽，动作放右槽且只有一个 primary 在最右。
           此前这是 ListToolbar 之下的第二条工具栏——同一页两条工具栏。 */
        filters={(
          <Typography.Text type="secondary" className="tp-text-sm">
            {failed ? "用户列表没取到（见下方提示）" : loading ? "加载中…" : `平台用户 ${items.length} 人`}
          </Typography.Text>
        )}
        extra={(<>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            loading={loading} onClick={refresh} /></Tooltip>
          {/* D1280：对齐 MS #/setting/user 顶部两枚按钮——先「创建用户」、后「导入用户」，
              两枚都带文字（原导入只有上传图标，靠 Tooltip 才知道是什么）。
              权限位、data-testid、点击处理器与 D40 接线逐字未动。 */}
          {canCreate && (
            <Button icon={<PlusOutlined />} data-testid="user-create"
              onClick={() => { setOpen(true); form.resetFields(); }}>创建用户</Button>
          )}
          {canCreate && (
            <Tooltip title="导入用户">
              <Button icon={<UploadOutlined />} aria-label="导入用户" data-testid="user-batch-import"
                onClick={() => setImportOpen(true)}>导入用户</Button>
            </Tooltip>
          )}
        </>)} />
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          message="用户列表没取到" description="可能是网络不通，点「刷新」重试" />
      )}
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没有启停权的人勾选列照常出现，
          动作退化为真能用的「导出所选」。 */}
      {/* 外壳只有 AdminTable 自己那一层 tp-tablecard（与 MembersTab/AuditTab 同口径，
          此前多包一层 tp-card 是双白卡双描边 + 4px 手抄 padding）。 */}
      <AdminTable<UserRowOut> rowKey="id" loading={loading}
        rowSelection={sel.rowSelection}
        batchMenu={rowSelBatch(sel.bulk,
          // 顺序按「只读 → 中性（加入）→ 改状态 → 危险」：三项「加入」排在启停之前，
          // 无权限的那一项整条不进数组 = **不在 DOM**（不是 disabled 假门，全站口径）。
          // canDisable 为假时仍留「导出所选」这一条真能用的只读动作，与三项加入并列。
          [...addableBatchActions, ...(canDisable
            ? [
              { key: "enable", label: "批量启用", testId: "user-batch-enable", onClick: () => batchStatus("active") },
              { key: "disable", label: "批量停用", danger: true, testId: "user-batch-disable", onClick: () => batchStatus("disabled") },
            ]
            : [{
              key: "export", label: "导出所选", testId: "user-batch-export",
              onClick: () => exportRowsCsv(items.filter((u) => sel.selected.includes(u.id)), cols, "平台用户"),
            }])], "user-batch-bar", batchBusy)}
        columns={applyColumnPrefs(visibleCols, colPref)} dataSource={items}
        locale={{ emptyText: failed
          // 第 9 处「取失败摊成空列表」（datasets/reports/runs/scenes/api/adbCases/CaseList…）：
          // catch 里 setItems([])，500 与「平台真没用户」在这一格长得一模一样。
          ? <StateView compact kind="error" title="用户列表没取到，以上方的加载失败提示为准"
              action={<Button size="small" onClick={refresh} loading={loading}>重试</Button>} />
          : <StateView compact title="还没有用户"
              // D427：本页无筛选轴，空就是首屏为空——挂工具栏同一枚 user-create 的同一个
              // 处理器、同一 canCreate 门（裁定 A；按钮文案与工具栏一致，无第二扇门）。
              // 标题逐字未动（UsersTab.test 按「还没有用户」断言）。
              action={canCreate ? (
                <Button size="small" type="primary" icon={<PlusOutlined />}
                  onClick={() => { setOpen(true); form.resetFields(); }}>新建用户</Button>
              ) : undefined} /> }}
        cardFooter={(cursor ? (
          // 「加载更多」住进卡底（同列表页脚注口径：卡有边有角，控件不该散在卡外的页面底色上）。
          <div className="tp-cardfoot--center">
            <Button data-testid="users-more" onClick={() => void load(false)} loading={loading}>加载更多</Button>
          </div>) : undefined)} />
      <Modal centered open={open} title="新建用户" data-testid="user-modal" okText="创建" cancelText="取消"
        okButtonProps={{ loading: saving, "data-testid": "user-create-ok" } as never}
        onOk={() => void create()} onCancel={() => setOpen(false)} destroyOnHidden>
        <Form form={form} layout="vertical" data-testid="user-form">
          <Form.Item name="account" label="账号" rules={[{ required: true, min: 2, max: 64 },
            { pattern: /^[a-zA-Z0-9_.-]+$/, message: "只能有字母数字 _ . -" }]}>
            <Input data-testid="user-field-account" placeholder="zhangsan" />
          </Form.Item>
          <Form.Item name="name" label="姓名" rules={[{ required: true, message: "请输入姓名" }]}>
            <Input data-testid="user-field-name" />
          </Form.Item>
          <Form.Item name="email" label="邮箱" rules={[{ type: "email", message: "邮箱格式不对" }]}>
            <Input data-testid="user-field-email" />
          </Form.Item>
          <Form.Item name="phone" label="手机号" rules={[{ max: 32, message: "最多 32 位" }]}>
            <Input data-testid="user-field-phone" />
          </Form.Item>
          <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8, message: "至少 8 位" }]}>
            <Input.Password data-testid="user-field-password" />
          </Form.Item>
          <Form.Item name="is_system_admin" label="平台管理员" valuePropName="checked">
            <Switch data-testid="user-field-admin" />
          </Form.Item>
        </Form>
        <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
          新密码将告知用户，平台不保存明文（只存哈希；忘记密码同样只能重置）。
        </Typography.Paragraph>
      </Modal>
      <Modal centered open={pwFor !== null} title={"编辑用户 · " + (pwFor?.name ?? "")} data-testid="pw-modal"
        okText="保存" cancelText="取消"
        okButtonProps={{ loading: saving, "data-testid": "pw-ok" } as never}
        onOk={() => void resetPassword()} onCancel={() => setPwFor(null)} destroyOnHidden>
        {/* destroyOnHidden 每次开窗都重挂 Form，initialValues 就是「打开时预填本人当前值」；
            清空邮箱送 null——UserUpdateIn.email 的 None 在后端是「不改」，
            把它表达成「改成空」需要后端先给 UserUpdateIn 一条清除语义（D171 记账）。 */}
        <Form form={pwForm} layout="vertical"
          initialValues={pwFor ? {
            name: pwFor.name, email: pwFor.email ?? "", phone: pwFor.phone ?? "",
          } : undefined}>
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary">用户 ID：</Typography.Text>
            <Typography.Text className="tp-mono" data-testid="pw-id">{pwFor?.id ?? ""}</Typography.Text>
          </div>
          {narrowLayout && (
            <Typography.Paragraph type="secondary" className="tp-text-sm" data-testid="pw-narrow-meta"
              style={{ marginBottom: 12 }}>
              类型：{pwFor?.is_system_admin ? "平台管理员" : "普通用户"} · 创建时间：{fmtTime(pwFor?.created_at) ?? "—"}
            </Typography.Paragraph>
          )}
          <Form.Item name="name" label="姓名" rules={[{ required: true, message: "请输入姓名" }]}>
            <Input data-testid="pw-field-name" />
          </Form.Item>
          <Form.Item name="email" label="邮箱" rules={[{ type: "email", message: "邮箱格式不对" }]}>
            <Input data-testid="pw-field-email" />
          </Form.Item>
          <Form.Item name="phone" label="手机号" rules={[{ max: 32, message: "最多 32 位" }]}>
            <Input data-testid="pw-field-phone" />
          </Form.Item>
          <Form.Item name="password" label="新密码（留空 = 不改密码）" rules={[{ min: 8, message: "至少 8 位" }]}>
            <Input.Password data-testid="pw-field" />
          </Form.Item>
          {canUpdate && (
            <Form.Item label="用户组" extra="工作空间/项目用户组要求该用户已是对应成员，否则后端会拒绝。">
              {groupsErr && (
                <Alert type="warning" showIcon style={{ marginBottom: 8 }} data-testid="pw-groups-error"
                  message={groupsErr}
                  action={<Button size="small" onClick={() => { if (pwFor) void loadUserGroups(pwFor.id); }}>重试</Button>} />
              )}
              <Select mode="multiple" style={{ width: "100%" }} data-testid="pw-groups"
                loading={groupsLoading} disabled={!groupsReady || Boolean(groupsErr)}
                value={groupIds} onChange={(v) => setGroupIds(v as string[])}
                optionFilterProp="label" placeholder="选择所属用户组（可多选）"
                options={groupOpts.map((g) => ({
                  value: g.id,
                  label: g.name + "（" + groupTypeLabel(g.type) + "）",
                }))} />
            </Form.Item>
          )}
        </Form>
        <Alert type="info" showIcon message="新密码将告知用户，平台不保存明文"
          description="重置密码请留线下渠道转给本人，并提醒尽快自助修改；只改资料则密码留空。" />
      </Modal>
      <UserImportWizard open={importOpen} onClose={() => setImportOpen(false)} onImported={refresh} />
      {/* F-24：三条「加入」共用一个弹窗件（kind 三选一），提交在这里各自跑一次 runEach。 */}
      <Modal centered open={batchGroupOpen} title={"批量加入用户组（" + batchGroupRows.length + " 人）"}
        data-testid="user-batch-group-modal" okText="加入" cancelText="取消"
        okButtonProps={{ loading: batchBusy, "data-testid": "user-batch-group-ok" } as never}
        onOk={() => void submitBatchGroups()}
        onCancel={() => { setBatchGroupOpen(false); setBatchGroupResult(null); }} destroyOnHidden>
        <div data-testid="user-batch-group-body">
          {batchGroupErr && (
            <Alert type="warning" showIcon style={{ marginBottom: 8 }} data-testid="user-batch-group-error"
              message={batchGroupErr} />
          )}
          <Select mode="multiple" style={{ width: "100%" }} data-testid="user-batch-group-select"
            loading={batchBusy} disabled={Boolean(batchGroupErr)}
            value={batchGroupPick} onChange={(v) => setBatchGroupPick(v as string[])}
            optionFilterProp="label" placeholder="选择要加入的用户组（可多选）"
            options={batchGroupOptions.map((g) => ({
              value: g.id,
              label: g.name + "（" + groupTypeLabel(g.type) + "）",
            }))} />
          <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: "8px 0 0" }}>
            已在组内的成员会被跳过；工作空间/项目用户组要求目标已是该作用域成员，不符合的逐条记失败并给出原因。
          </Typography.Paragraph>
          {batchGroupResult && (
            <Alert type={batchGroupResult.some((l) => l.includes("失败 0 条")) ? "success" : "warning"}
              showIcon style={{ marginTop: 8 }} data-testid="user-batch-group-result"
              message={batchGroupResult[0]}
              description={batchGroupResult.length > 1 ? <ul style={{ margin: 0, paddingLeft: 18 }}>
                {batchGroupResult.slice(1).map((l, i) => <li key={i}>{l}</li>)}
              </ul> : undefined} />
          )}
        </div>
      </Modal>
      <UserBatchAddModal open={addKind !== null} kind={addKind ?? "project"}
        selected={addRows.map((u) => ({ id: u.id, account: u.account }))}
        isSystemAdmin={isSystemAdmin}
        onClose={() => setAddKind(null)}
        onSubmittingChange={setBatchBusy}
        onSubmit={({ target, roleCode }) => {
          if (!addKind) return Promise.resolve();
          return submitAdd(addKind, target, roleCode, addRows).then(() => { setAddKind(null); });
        }}
        testId="user-add-modal" />
    </div>
  );
}
