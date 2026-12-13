// F-24：用户管理批量「加入项目 / 组织 / 工作空间」的选目标弹窗（一个件、kind 三选一）。
//
// 为什么三个动作共用一个弹窗而不是三个弹窗：三件事的形状本来就相同 ——「选一个目标 +
// 选一个角色 → 确认」，不同的只是目标数据源、角色候选。分开写三份会把同一段
// 「取不到 / 空 / 都管不了 / 提交中」的分叉逻辑抄三遍，而这三份抄本早晚分叉。
// 形状照 `ui/PlanPickerModal.tsx`（本仓最新的「选目标 + 提交 + busy」独立件范本）：
// 弹窗自己拥有取数、提交与 busy 上报，页面只负责「这一批是谁 + 跑 runEach + 清选择重取」。
//
// 弹窗只从 props 拿身份（同 `ui/AutomationLinkPicker.tsx` 接受 linkedIds 而不自己查）：
// 系统管理员身份由页面算好传 `isSystemAdmin`。理由不是洁癖：成员管理权是**逐目标**的
// （后端三条端点都是 dynamic_perm，授权在体内按你在该目标里的角色判），
// 一个全局位判不了「这个目标能不能加人」，所以候选必须逐行判、管不了的整条不给选。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Select, Space, Typography } from "antd";
import ModalShell from "../ui/ModalShell";
import { get } from "../api/client";
import { can, patternsForProject } from "../auth/perms";
import { orgApi } from "../api/org";
import { workspaceApi, WORKSPACE_ROLE_OPTIONS } from "../api/workspaces";
import { projectsApi, type ProjectRow } from "../api/projects";
import type { Page, RoleRow } from "../api/api";

export type AddTargetKind = "project" | "org" | "workspace";

/** 组织角色候选。逐字对齐后端 `org_schemas._ROLE = ^(ORG_ADMIN|ORG_MEMBER)$` ——
 *  那是封闭二值，写第三项后端直接 422。中文与 `settings/OrgTab.tsx` 里那份 ROLE_LABEL 同词，
 *  但那份是页面私有常量（未导出），这里不反向 import 页面内部件。
 *  工作空间那一档直接用 `api/workspaces` 导出的 `WORKSPACE_ROLE_OPTIONS`（仓里唯一一份）。 */
const ORG_ROLE_OPTIONS: { value: string; label: string }[] = [
  { value: "ORG_MEMBER", label: "组织成员" },
  { value: "ORG_ADMIN", label: "组织管理员" },
];

/** 目标行的三值形状：三种目标各填自己的（主键、显示名、这一条我给得起成员管理权吗）。 */
export interface AddTarget {
  id: string;
  name: string;
  /** false = 发出去必被后端逐目标授权拒掉，所以整条不给选（不给一个点了就 403 的假候选）。 */
  manageable: boolean;
}

const KIND_LABEL: Record<AddTargetKind, string> = {
  project: "项目", org: "组织", workspace: "工作空间",
};

/** 目标种类的中文名：弹窗标题与页面的结果播报共用这一份，不在页面里再抄一遍词表。 */
export const ADD_TARGET_KIND_LABEL = KIND_LABEL;

/** set/upsert 语义的诚实话术：已在目标里不是错误，而是一次改角色。
 *  这是本任务里唯一有破坏性语义的地方 —— 说不清楚就是把别人的角色静默改了。 */
const UPSERT_NOTE: Record<AddTargetKind, string> = {
  project: "已在项目中的成员会被改角色（不是新增、也不是报错）。",
  org: "已在组织中的成员会被改角色（不是新增、也不是报错）。",
  workspace: "已在空间中的成员会被改角色（不是新增、也不是报错）。",
};

export interface UserBatchAddModalProps {
  open: boolean;
  kind: AddTargetKind;
  /** 这一批人（页面按勾选顺序传，弹窗不改顺序 —— 逐条记账的「第几条失败」跟着它）。 */
  selected: Array<{ id: string; account: string }>;
  isSystemAdmin: boolean;
  onClose: () => void;
  /** 目标定下后由页面跑 runEach；弹窗只管取目标、选角色、报 busy。 */
  onSubmit: (args: { target: AddTarget; roleCode: string }) => Promise<void>;
  onSubmittingChange?: (busy: boolean) => void;
  testId: string;
}

export default function UserBatchAddModal({
  open, kind, selected, isSystemAdmin, onClose, onSubmit, onSubmittingChange, testId,
}: UserBatchAddModalProps) {
  const [targets, setTargets] = useState<AddTarget[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 「重试」的信号量：清单取失败后原地重取（口径同 PlanPickerModal 的 retryTick）。 */
  const [retryTick, setRetryTick] = useState(0);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [roleCode, setRoleCode] = useState<string>("");
  const [roles, setRoles] = useState<RoleRow[]>([]);
  /** 角色候选取失败：与「取到但只有一个角色」是两句话，不许把失败摊成空下拉。 */
  const [rolesFailed, setRolesFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const kindLabel = KIND_LABEL[kind];
  const roleOptions = kind === "project"
    ? roles.map((r) => ({ value: r.code, label: r.name }))
    : kind === "org" ? ORG_ROLE_OPTIONS : WORKSPACE_ROLE_OPTIONS;
  // 默认角色照 MembersTab 的口径落在「成员」档：弹窗文案不许承诺一个下拉里没选中的值。
  const defaultRole = kind === "project" ? "MEMBER" : kind === "org" ? "ORG_MEMBER" : "WORKSPACE_MEMBER";

  // 每次打开把上一次的目标/错误全部清掉：留着「上一次那个目标」按这一批人是另一个 bug。
  // 取数不在这里发 —— 下面两个 effect 都以 open 为依赖，打开即各取一次；这里再 bump
  // retryTick 会让同一次打开发两遍清单请求。
  useEffect(() => {
    if (!open) return;
    setTargetId(null); setLoadError(null); setSubmitError(null);
    setRoleCode(defaultRole);
  }, [open, defaultRole]);

  // 项目角色候选走全局 GET /roles（与 `settings/MembersTab.tsx:72` 同源，别在页面里抄一份
  // 角色清单）。这一路**不并**自定义角色：那份要按项目查（GET /custom-roles?project_id=…），
  // 而这里的候选是 N 个项目，逐项目拉就是 N 次请求 —— 宁缺不猜。取失败也不拦这一步：
  // 后端 GET /roles 不收权限位、而真门禁在 PUT 里逐条判（逐条失败原话由 runEach 播报）。
  useEffect(() => {
    if (!open || kind !== "project") return;
    let dead = false;
    setRolesFailed(false);
    get<Page<RoleRow>>("/roles", { silent: true }).then(
      (r) => { if (!dead) setRoles(r.items); },
      () => { if (!dead) { setRoles([]); setRolesFailed(true); } },
    );
    return () => { dead = true; };
  }, [open, kind]);

  const fetchTargets = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      if (kind === "project") {
        // 项目清单不收 keyword 参数，业主钦定的方案是前端本地筛（api/projects.ts 头部注释）；
        // listAll 内部按 size=200（后端 paginate 的硬上限）翻页并带截断安全网。
        const r = await projectsApi.listAll();
        // 逐行按服务端投影的 my_perms 判（patternsForProject 优先用服务端那份；它已含
        // 后端 _project_scoped 加的 `-system:*` 拒绝）。与 `pages/projects.tsx:283` 同一把尺子。
        setTargets(r.items.map((p: ProjectRow) => ({
          id: p.id, name: p.name,
          manageable: can(patternsForProject(p, isSystemAdmin), "project:member:manage"),
        })));
      } else if (kind === "org") {
        const r = await orgApi.list();
        setTargets(r.items.map((o) => ({
          id: o.id, name: o.name,
          // 组织逐行投影 my_perms（D270）；isSystemAdmin 这一腿是旧快照（my_perms 缺省）的兜底。
          manageable: (o.my_perms ?? []).includes("system:org:member:manage") || isSystemAdmin,
        })));
      } else {
        const r = await workspaceApi.list();
        setTargets(r.items.map((w) => ({
          id: w.id, name: w.name,
          // 工作空间逐行只投影 my_role（WorkspaceItem 没有 my_perms），管理权 = 平台管理员
          // 或该空间管理员（`settings/WorkspaceTab.tsx:37` 的同一判据）。
          manageable: w.my_role === "SYSTEM_ADMIN" || w.my_role === "WORKSPACE_ADMIN" || isSystemAdmin,
        })));
      }
    } catch (e) {
      // 「没取到」与「取到了但为空」是两句话（三态不混用）：失败必须留错误态 + 重试，
      // 不许 catch 里清空后画一句「你没有可加入的X」。
      setTargets([]);
      setLoadError(e instanceof Error ? e.message : "目标清单没取到");
    } finally {
      setLoading(false);
    }
  }, [kind, isSystemAdmin]);

  // 只在真的打开时取（全站口径：入口不画 = 一条请求都不发）。
  useEffect(() => {
    if (!open) return;
    let dead = false;
    void (async () => {
      const p = fetchTargets();
      if (dead) return;
      await p;
    })();
    return () => { dead = true; };
  }, [open, fetchTargets, retryTick]);

  const targetOptions = useMemo(
    () => targets.filter((t) => t.manageable).map((t) => ({ value: t.id, label: t.name })),
    [targets],
  );
  const unmanageable = targets.length - targetOptions.length;
  const picked = targets.find((t) => t.id === targetId) ?? null;

  async function submit(): Promise<void> {
    if (!picked) return;
    setSubmitting(true);
    onSubmittingChange?.(true);
    setSubmitError(null);
    try {
      await onSubmit({ target: picked, roleCode });
    } catch (e) {
      // 单条失败由页面 runEach 逐条记账并 toast，这里接住的只可能是提交前的意外；
      // 原地留一句是说清「为什么窗还开着」（同 PlanPickerModal 的 submit-error 口径）。
      setSubmitError(e instanceof Error ? e.message : "提交失败");
    } finally {
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  }

  return (
    <ModalShell open={open} onCancel={onClose} size="md" centered destroyOnHidden
      title={"把勾选的 " + selected.length + " 人加入哪个" + kindLabel}
      desc="单选一个目标。"
      footer={(
        <>
          <Button data-testid={testId + "-cancel"} onClick={onClose}>取消</Button>
          <Button type="primary" loading={submitting} disabled={!picked}
            data-testid={testId + "-submit"} onClick={() => void submit()}>
            加入{kindLabel}
          </Button>
        </>
      )}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {loadError ? (
          // 取不到 ≠ 没有：错误态说「没取到」并给重试（形状照 PlanPickerModal 的 list-error，
          // 不画空态 —— 弹窗里没有「去新建一个项目」这个职责，摆假钮比没钮更坏）。
          <Alert type="error" showIcon data-testid={testId + "-list-error"}
            message="目标清单没取到" description={loadError}
            action={<Button size="small" data-testid={testId + "-list-retry"}
              onClick={() => setRetryTick((n) => n + 1)}>重试</Button>} />
        ) : !loading && targets.length === 0 ? (
          // 「查完之后的答案」用说明文字而不是空态 first：这一步没有可就地按的把手
          // （建项目/建空间不在本弹窗职责里），同 PlanPickerModal 的 -none 那一站的先例。
          <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-none"}>
            眼前没有你能管成员的{kindLabel}。加入这一步要先有一个目标，而且你在目标里得有成员管理权
            —— 缺它时这里一条都不给选，这不代表平台里没有{kindLabel}。
          </Typography.Text>
        ) : null}

        <div>
          <Typography.Text type="secondary">目标{kindLabel}</Typography.Text>
          <Select showSearch optionFilterProp="label" style={{ width: "100%" }}
            data-testid={testId + "-target"} value={targetId ?? undefined}
            loading={loading}
            placeholder={loading ? "加载中…" : "选一个" + kindLabel}
            notFoundContent={loading ? "加载中…" : "没有可加入的" + kindLabel}
            onChange={(v: string) => setTargetId(v)}
            options={targetOptions} />
          {/* 取到了但你一条都管不了 / 管不了的被去掉几条：这两句必须说，否则空下拉会被
              读成「平台里没东西」—— 那是假话（与上面那句同一口径：看不到 ≠ 没有）。 */}
          {targets.length > 0 && targetOptions.length === 0 && (
            <Typography.Text type="secondary" className="tp-text-sm"
              data-testid={testId + "-no-manage"}>
              取到 {targets.length} 个{kindLabel}，但你在其中都没有成员管理权，所以这里一条都不给选。
            </Typography.Text>
          )}
          {unmanageable > 0 && targetOptions.length > 0 && (
            <Typography.Text type="secondary" className="tp-text-sm"
              data-testid={testId + "-hidden-count"}>
              另有 {unmanageable} 个{kindLabel}你没有成员管理权，已从候选里去掉。
            </Typography.Text>
          )}
        </div>

        <div>
          <Typography.Text type="secondary">角色</Typography.Text>
          <Select style={{ width: "100%" }} value={roleCode || undefined}
            data-testid={testId + "-role"}
            notFoundContent={rolesFailed ? "角色候选没取到，重新打开弹窗可重试" : "没有可选角色"}
            onChange={(v: string) => setRoleCode(v)} options={roleOptions} />
          {kind === "project" && (
            <Typography.Text type="secondary" className="tp-text-sm"
              data-testid={testId + "-role-note"}>
              角色候选只列内置角色：自定义角色要按项目单独取，而这里一次面对多个项目。
            </Typography.Text>
          )}
        </div>

        <Typography.Paragraph type="secondary" className="tp-text-sm"
          style={{ marginBottom: 0 }} data-testid={testId + "-note"}>
          {UPSERT_NOTE[kind]}
          加入走的是 set 语义：目标里还没有的人新增，已经在的人改角色。按勾选顺序逐条提交，
          一条被拒不影响其余各条，最后按「成功几条、失败几条」逐条播报，不假装整批都成。
        </Typography.Paragraph>

        <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-hint"}>
          将提交 {selected.length} 人
          {picked ? "到「" + picked.name + "」" : ""}
          （提交后本弹窗关闭，勾选清空并重新取用户列表）。
        </Typography.Text>

        {submitError && (
          <Alert type="error" showIcon data-testid={testId + "-submit-error"}
            message="提交没做完（原话回显）" description={submitError} />
        )}
      </Space>
    </ModalShell>
  );
}
