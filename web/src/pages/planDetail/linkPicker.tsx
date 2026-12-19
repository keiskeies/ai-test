// 计划详情·「加关联」选择器（从 planDetail.tsx 拆出）。
// 口径 ⑥ 的全部约束都在这一个文件里：哪些端点支持服务端 keyword、哪类对象有启停、
// 缺读权限时怎么留 ID 通路。原来它和页面状态挤在同一个 useEffect 里，谁都不敢动。
import { useEffect, useState } from "react";
import {
  Alert, Input, Select, Space, Spin, Tag, Typography, message,
} from "antd";
import { ApiErr, get } from "../../api/client";
import type { CaseRow, EnvRow, Page } from "../../api/api";
import { planApi } from "../../api/plan";
import { sceneApi } from "../../api/scene";
import { uiApi } from "../../api/ui";
import { adbCaseApi } from "../../api/adbCase";
import { perfApi } from "../../api/performance";
import { functionalApi } from "../../api/functional";
import { uiScenarioApi } from "../../api/uiScenario";
import { can } from "../../auth/perms";
import { PLAN_SUBJECT_TYPES } from "../../shared/runVocab";
import ScrollArea from "../../ui/ScrollArea";
import { tpv } from "../../theme";
import { EchoBlock, ENV_INHERIT, shortId } from "./cells";
import ModalShell from "../../ui/ModalShell";

// ── 「加关联」选择器（口径 ⑥） ───────────────────────────────────────────────

export interface PickerRow {
  id: string; name: string;
  /** D306：UI/ADB 用例的启用态（只有这两类有这列传上来）。false = 后端 plan_link_create 会
   *  以 409 subject_disabled 拒绝入列——行上先标出来，别让用户点了「挂入计划」才挨一句拒绝。 */
  disabled?: boolean;
}

/** 四种 subject 的读法：perm 位逐条对后端注册表现核
 *  （api:case:read / scenario:read / ui:case:read / adb:case:read / functional:case:read），
 *  fetch 全部 recycled=false + size=200（200 是各端点 size 上限，不是拍的）；scenario 与
 *  functional_case 的入参模型有 keyword（实测 schemas.CaseListIn），其余三个没有——
 *  传了也会被 pydantic 静默丢掉，摆了就是假门。 */
export const PICKERS: Record<string, { perm: string; serverSearch: boolean;
  fetch: (pid: string, keyword?: string) => Promise<PickerRow[]> }> = {
  api_case: {
    perm: "api:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await get<Page<CaseRow>>("/api-cases?" + new URLSearchParams(
        { project_id: pid, recycled: "false", size: "200" }).toString(), { silent: true });
      return r.items.map((c) => ({ id: c.id, name: c.name }));
    },
  },
  scenario: {
    perm: "scenario:read", serverSearch: true,
    fetch: async (pid, kw) => {
      const r = await sceneApi.list({ project_id: pid, recycled: false, size: 200,
        keyword: kw || undefined });
      return r.items.map((s) => ({ id: s.id, name: s.name }));
    },
  },
  ui_case: {
    perm: "ui:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await uiApi.listCases({ project_id: pid, recycled: false, size: 200 });
      return r.items.map((c) => ({ id: c.id, name: c.name, disabled: !c.enabled }));
    },
  },
  // 2026-12-12：UI 场景（多步合一实体）进计划词表；列表端点支持 keyword 服务端搜索，
  // enabled 与 ui_case 同义（停用场景后端 409 subject_disabled 拒收，行上先标）。
  ui_scenario: {
    perm: "ui:scenario:read", serverSearch: true,
    fetch: async (pid, kw) => {
      const r = await uiScenarioApi.list(pid, { includeRecycled: false, current: 1, size: 200,
        keyword: kw || undefined });
      return r.items.map((s) => ({ id: s.id, name: s.name, disabled: !s.enabled }));
    },
  },
  adb_case: {
    perm: "adb:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await adbCaseApi.listCases({ project_id: pid, recycled: false, size: 200 });
      return r.items.map((c) => ({ id: c.id, name: c.name, disabled: !c.enabled }));
    },
  },
  functional_case: {
    perm: "functional:case:read", serverSearch: true,
    fetch: async (pid, kw) => {
      const r = await functionalApi.listCases({ project_id: pid, recycled: false,
        current: 1, size: 200, keyword: kw || undefined });
      return r.items.map((c) => ({ id: c.id, name: c.name }));
    },
  },
  // D340：性能用例进计划（读侧）。回收站同样排除；perf_case 没有 enabled 停用开关
  // （_subject 对 perf 不读 enabled，回收站=status!=normal 已拦），所以不标 disabled。
  perf_case: {
    perm: "performance:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await perfApi.list(pid, { recycled: false, size: 200 });
      return r.items.map((c) => ({ id: c.id, name: c.name }));
    },
  },
};

export type PickerList =
  | { kind: "loading" }
  | { kind: "denied"; perm: string }
  | { kind: "error"; msg: string }
  | { kind: "ok"; rows: PickerRow[] };

export function LinkPickerModal({ open, planId, projectId, perms, canEnvRead, envs, envsError, onClose, onCreated }: {
  open: boolean;
  planId: string;
  projectId: string;
  perms: string[];
  canEnvRead: boolean;
  envs: EnvRow[];
  envsError: boolean;
  onClose: () => void;
  onCreated: (subjectType: string) => void;
}) {
  const [subjectType, setSubjectType] = useState("api_case");
  const [keyword, setKeyword] = useState("");
  const [list, setList] = useState<PickerList>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [idInput, setIdInput] = useState("");
  const [envId, setEnvId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // 每次打开重置（上次选的类型/关键词/选中都不该活到下一次）。
  useEffect(() => {
    if (!open) return;
    setSubjectType("api_case"); setKeyword(""); setSelectedId(null);
    setIdInput(""); setEnvId(undefined); setErr(null);
  }, [open]);

  // 非 scenario 类型的 keyword 不进 effect 依赖：客户端过滤不该触发重新请求
  // （触发=每次敲键一条 GET，而那三个端点根本不认 keyword）。
  const serverKeyword = PICKERS[subjectType]?.serverSearch ? keyword : "";

  useEffect(() => {
    if (!open) return;
    const meta = PICKERS[subjectType];
    if (!meta) return;
    if (!can(perms, meta.perm)) { setList({ kind: "denied", perm: meta.perm }); return; }
    let dead = false;
    setList({ kind: "loading" });
    setSelectedId(null);
    meta.fetch(projectId, serverKeyword || undefined).then(
      (rows) => { if (!dead) setList({ kind: "ok", rows }); },
      (e: unknown) => {
        if (dead) return;
        // 服务端也回 403（本地位判定只是第一道）：同一条诚实路。
        if (e instanceof ApiErr && e.status === 403) setList({ kind: "denied", perm: meta.perm });
        else setList({ kind: "error", msg: e instanceof ApiErr ? e.message : "对象列表没取到" });
      },
    );
    return () => { dead = true; };
  }, [open, subjectType, serverKeyword, projectId, perms]);

  const meta = PICKERS[subjectType];
  const loaded = list.kind === "ok" ? list.rows : [];
  const rows = meta?.serverSearch
    ? loaded
    : loaded.filter((r) => keyword === "" || r.name.includes(keyword) || r.id.includes(keyword));
  // D306：选中的是停用用例 → 提交前就说清楚（后端 409 是唯一判据，这里只是不让用户白点一次）
  const pickedDisabled = rows.find((r) => r.id === selectedId)?.disabled === true;

  async function submit(): Promise<void> {
    const sid = (selectedId ?? idInput.trim()) || "";
    if (!sid) { message.warning("从列表选一条，或在「按 ID 直接关联」里填对象 id"); return; }
    setBusy(true);
    setErr(null);
    try {
      // 没选环境就**整个省略 env_id**：省略 = 后端抄 subject 自己的 env（services.py:386-389）；
      // 送 null 语义相同但会让 body 多一个键，按后端口径原样镜像——body 恰好
      // {project_id, subject_type, subject_id}（+ 选了就加 env_id），不夹带计划 id 之类的键。
      const body: Parameters<typeof planApi.createLink>[1] = {
        project_id: projectId, subject_type: subjectType, subject_id: sid,
      };
      if (envId) body.env_id = envId;
      await planApi.createLink(planId, body);
      onCreated(subjectType);
    } catch (e: unknown) {
      if (e instanceof ApiErr) setErr(e.message); // 409 已挂 / 404 不存在·跨项目·回收站：原话直出
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} size="md" centered destroyOnHidden title="加关联（给计划挂执行对象）"
      okText="挂入计划" okButtonProps={{ loading: busy, "data-testid": "plan-picker-submit" }}
      cancelText="取消" onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>对象类型</Typography.Text>
          <Select data-testid="plan-picker-type" style={{ width: "100%" }} value={subjectType}
            onChange={(v: string) => setSubjectType(v)}
            options={Object.keys(PICKERS).map((t) => ({
              value: t, label: (PLAN_SUBJECT_TYPES[t]?.label ?? t) + "（" + t + "）",
            }))} />
        </div>
        <div>
          <Typography.Text strong>按名称挑</Typography.Text>
          <Input data-testid="plan-picker-search" allowClear value={keyword}
            placeholder="输入名称片段" onChange={(e) => setKeyword(e.target.value)} />
          {/* 诚实标签（纪律 1）：三个列表后端不支持按名搜索——搜索只在已加载的 200 条里生效。 */}
          <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", marginTop: 4 }}
            data-testid="plan-picker-filter-note">
            {meta?.serverSearch
              ? `场景支持后端搜索；当前清单 ${loaded.length} 条。`
              : `在本页已加载的 ${loaded.length} 条里筛——这个列表后端不支持按名搜索，筛不到 ≠ 不存在（长尾走「按 ID 直接关联」）。`}
          </Typography.Text>
          {list.kind === "loading" && <Spin size="small" data-testid="plan-picker-loading" style={{ margin: 8 }} />}
          {list.kind === "denied" && (
            // 缺读权限 ≠ 没有对象：明说读不到，并把 ID 通路留在同一屏上。
            <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="plan-picker-perm-note"
              message={`没有 ${list.perm} 权限，这个类型的对象清单读不到——这不代表项目里没有`}
              description="可在下方「按 ID 直接关联」填 id 挂入：id 对不对由后端校验，它会原话告诉你为什么不行。" />
          )}
          {list.kind === "error" && (
            <Alert type="error" showIcon style={{ marginTop: 8 }} data-testid="plan-picker-error"
              message="对象列表没取到" description={<EchoBlock text={list.msg} />} />
          )}
          {/* 局部滚动走 ScrollArea（C0）：上限 240 + 渐隐 + 滚动阴影，
              不再手写 maxHeight/overflow —— 后者在深色下没有边缘提示，滚到底也看不出来。 */}
          {list.kind === "ok" && (
            <ScrollArea testId="plan-picker-list" label="可关联对象清单" maxHeight={240} className="tp-picker-list">
              {rows.length === 0 ? (
                <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", padding: 8 }}>
                  {`已加载的 ${loaded.length} 条里没有匹配项（列表只拉前 200 条且不含回收站）——换关键词，或用「按 ID 直接关联」。`}
                </Typography.Text>
              ) : rows.map((r) => (
                <div key={r.id} data-testid={"plan-picker-row-" + r.id}
                  onClick={() => setSelectedId(r.id)}
                  style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 8px",
                    cursor: "pointer",
                    background: selectedId === r.id ? tpv.bg.selected : undefined }}>
                  {/* 选中行底色引 theme Token（tpv.bg.selected）——手抄那个同值 hex 会被
                      theme.tokens.test.ts 的棘轮当场拦下（6a 在 tpv.bg.layout 上撞过同款；
                      棘轮连注释一起数，这句里都不许写 hex 原值）。 */}
                  <input type="radio" readOnly checked={selectedId === r.id}
                    style={{ pointerEvents: "none" }} />
                  <Typography.Text className="tp-text-sm" style={{ flex: 1, minWidth: 0 }}
                    ellipsis={{ tooltip: r.name }}>{r.name}</Typography.Text>
                  {/* D306：停用的用例后端拒收（409 subject_disabled），这里先标出来——
                      点进去再挨一句「已停用」是把可预见的状态留给用户自己撞。 */}
                  {r.disabled && (
                    <Tag color="default" data-testid={"plan-picker-disabled-" + r.id} style={{ marginInlineEnd: 0 }}>
                      已停用
                    </Tag>
                  )}
                  <Typography.Text type="secondary" className="tp-text-xs tp-mono">{shortId(r.id)}</Typography.Text>
                </div>
              ))}
            </ScrollArea>
          )}
        </div>
        <div>
          <Typography.Text strong>按 ID 直接关联（长尾出口）</Typography.Text>
          <Input data-testid="plan-picker-id" value={idInput} allowClear
            placeholder="对象 id——不存在/跨项目/在回收站都会撞回后端原话"
            onChange={(e) => setIdInput(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>执行环境覆盖（可选）</Typography.Text>
          {canEnvRead ? (
            <Select data-testid="plan-picker-env" allowClear style={{ width: "100%" }}
              value={envId} placeholder={envsError ? "环境清单没取到（可刷新页面重试）" : "不选 = " + ENV_INHERIT}
              onChange={(v: string | undefined) => setEnvId(v)}
              options={envs.map((e) => ({ value: e.id, label: e.name }))} />
          ) : (
            // 缺 env:config:read：不摆一个永远空的假下拉；不覆盖=后端抄 subject 默认。
            <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block" }}
              data-testid="plan-picker-env-note">
              没有 env:config:read 权限，这里不提供环境覆盖——挂入后沿用对象自己的默认环境。
            </Typography.Text>
          )}
        </div>
        {pickedDisabled && (
          <Alert type="warning" showIcon data-testid="plan-picker-disabled-note"
            message="选中的用例已停用，挂入计划会被拒绝"
            description="停用 = 拒绝入列（业主定调）。先到用例详情里把它启用，再回来挂。" />
        )}
        {err && (
          <Alert type="error" showIcon data-testid="plan-picker-save-error"
            message="后端拒绝（原话回显）" description={<EchoBlock text={err} testid="plan-picker-save-error-text" />} />
        )}
      </Space>
    </ModalShell>
  );
}
