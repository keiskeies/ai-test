// 项目配额（0130，对齐 MS MxProjectQuota）：工作空间的项目默认配额 + 各项目配额列表。
// 端点：GET /system/projects/quota/default、POST /system/projects/quota/default/update、
// GET /system/projects/quota/list、GET /system/projects/quota、POST .../update|reset|delete。
// 授权：系统管理员或项目所属工作空间管理员（后端 dynamic_perm 复核；前端按同一谓词门）。
// 诚实口径：limits 留空 = 不限；扩展项（并发/时长/VUM/资源池）留空不会清除已存值，
// 回到默认走「重置为默认」；VUM 总量上限 99999999 来自 MS QuotaManagementService。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Card, Drawer as AntDrawer, Input, InputNumber, Modal, Select, Space,
  Switch, Tag, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import AdminTable from "../ui/AdminTable";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import StateView from "../ui/StateView";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { columnsScrollX } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { workspaceApi, type WorkspaceItem } from "../api/workspaces";
import {
  MODULE_LABELS, QUOTA_KEYS, QUOTA_LABELS, QUOTA_MODULES, VUM_TOTAL_MAX,
} from "../api/workspaces";
import {
  projectQuotaApi, type ProjectQuotaDefaultOut, type ProjectQuotaDetail, type ProjectQuotaRow,
  type ProjectQuotaUpdateBody,
} from "../api/quota";

type LimitMap = Record<string, number | null>;
type ModMap = Record<string, boolean>;

const emptyLimits = (): LimitMap =>
  Object.fromEntries(QUOTA_KEYS.map((k) => [k, null])) as LimitMap;
const allModules = (): ModMap =>
  Object.fromEntries(QUOTA_MODULES.map((m) => [m, true])) as ModMap;
const fullModules = (src: Record<string, boolean> | undefined): ModMap =>
  Object.fromEntries(QUOTA_MODULES.map((m) => [m, src?.[m] !== false])) as ModMap;

const exceededText = (exceeded: string[]) =>
  exceeded.map((k) => QUOTA_LABELS[k] ?? k).join("、");

function QuotaFields({ limits, modules, maxThreads, duration, vumTotal, pools, useDefault,
  onLimits, onModules, onMaxThreads, onDuration, onVumTotal, onPools, idPrefix }: {
  limits: LimitMap; modules: ModMap;
  maxThreads: number | null; duration: number | null; vumTotal: number | null;
  pools: string[]; useDefault: boolean;
  onLimits: (v: LimitMap) => void; onModules: (v: ModMap) => void;
  onMaxThreads: (v: number | null) => void; onDuration: (v: number | null) => void;
  onVumTotal: (v: number | null) => void; onPools: (v: string[]) => void;
  idPrefix: string;
}) {
  return (
    <div data-testid={idPrefix + "-fields"}>
      <Typography.Title level={5}>计数限额（留空 = 不限）</Typography.Title>
      {QUOTA_KEYS.map((k) => (
        <div key={k} className="tp-quota-row" style={{ marginBottom: 8 }}>
          <span style={{ display: "inline-block", width: 110 }}>{QUOTA_LABELS[k]}</span>
          <InputNumber min={0} precision={0} style={{ width: 120 }} disabled={useDefault}
            data-testid={idPrefix + "-limit-" + k} placeholder="不限"
            value={limits[k] ?? null}
            onChange={(v) => onLimits({ ...limits, [k]: v ?? null })} />
        </div>
      ))}
      <Typography.Title level={5} style={{ marginTop: 12 }}>模块开关</Typography.Title>
      {QUOTA_MODULES.map((m) => (
        <div key={m} className="tp-quota-row" style={{ marginBottom: 8 }}>
          <Switch size="small" disabled={useDefault} data-testid={idPrefix + "-module-" + m}
            checked={modules[m] !== false}
            onChange={(v) => onModules({ ...modules, [m]: v })} />
          <span style={{ marginLeft: 8 }}>{MODULE_LABELS[m]}</span>
        </div>
      ))}
      <Typography.Title level={5} style={{ marginTop: 12 }}>并发 / 时长 / VUM / 资源池</Typography.Title>
      <div className="tp-quota-row" style={{ marginBottom: 8 }}>
        <span style={{ display: "inline-block", width: 110 }}>最大线程数</span>
        <InputNumber min={0} precision={0} style={{ width: 120 }} disabled={useDefault}
          data-testid={idPrefix + "-max-threads"} placeholder="不限"
          value={maxThreads} onChange={(v) => onMaxThreads(v ?? null)} />
      </div>
      <div className="tp-quota-row" style={{ marginBottom: 8 }}>
        <span style={{ display: "inline-block", width: 110 }}>压测时长</span>
        <InputNumber min={0} precision={0} style={{ width: 120 }} disabled={useDefault}
          data-testid={idPrefix + "-duration"} placeholder="不限"
          value={duration} onChange={(v) => onDuration(v ?? null)} />
      </div>
      <div className="tp-quota-row" style={{ marginBottom: 8 }}>
        <span style={{ display: "inline-block", width: 110 }}>VUM 总量</span>
        <InputNumber min={0} max={VUM_TOTAL_MAX} style={{ width: 140 }} disabled={useDefault}
          data-testid={idPrefix + "-vum-total"} placeholder="不限"
          value={vumTotal} onChange={(v) => onVumTotal(v ?? null)} />
      </div>
      <div className="tp-quota-row" style={{ marginBottom: 8 }}>
        <span style={{ display: "inline-block", width: 110 }}>资源池绑定</span>
        <Select mode="tags" style={{ minWidth: 240 }} disabled={useDefault}
          data-testid={idPrefix + "-resource-pool"} value={pools}
          placeholder="输入资源池标识后回车添加"
          onChange={(v) => onPools(v as string[])} />
      </div>
    </div>
  );
}

function ProjectQuotaDrawer({ target, canManage, onClose, onChanged }: {
  target: { id: string; name: string } | null;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<ProjectQuotaDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [useDefault, setUseDefault] = useState(true);
  const [limits, setLimits] = useState<LimitMap>(emptyLimits);
  const [modules, setModules] = useState<ModMap>(allModules);
  const [maxThreads, setMaxThreads] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [vumTotal, setVumTotal] = useState<number | null>(null);
  const [vumUsed, setVumUsed] = useState<number | null>(null);
  const [pools, setPools] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) { setDetail(null); setErr(null); return; }
    let alive = true;
    setLoading(true);
    void projectQuotaApi.get(target.id).then((d) => {
      if (!alive) return;
      setDetail(d);
      setErr(null);
      setUseDefault(Boolean(d.use_default));
      setLimits({ ...emptyLimits(), ...(d.limits ?? {}) });
      setModules(fullModules(d.enabled_modules));
      setMaxThreads(d.max_threads ?? null);
      setDuration(d.duration ?? null);
      setVumTotal(d.vum_total ?? null);
      setVumUsed(d.vum_used ?? null);
      setPools(d.resource_pool ?? []);
    }).catch((e) => {
      if (!alive) return;
      setDetail(null);
      setErr((e as Error).message);
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [target]);

  const save = async (): Promise<void> => {
    if (!target) return;
    setSaving(true);
    try {
      const body: ProjectQuotaUpdateBody = useDefault
        ? { use_default: true }
        : {
          use_default: false, limits, enabled_modules: modules,
          max_threads: maxThreads, duration, vum_total: vumTotal, vum_used: vumUsed,
          resource_pool: pools,
        };
      const d = await projectQuotaApi.update(target.id, body);
      setDetail(d);
      setUseDefault(Boolean(d.use_default));
      message.success("项目配额已保存");
      onChanged();
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  };

  const reset = (): void => {
    if (!target) return;
    Modal.confirm({
      centered: true,
      title: "重置为使用工作空间的项目默认配额？",
      content: "将清空本项目的自定义限额、模块偏离与扩展项（保留 VUM 已用）。",
      okText: "重置", cancelText: "取消",
      onOk: async () => {
        try {
          const d = await projectQuotaApi.reset(target.id);
          setDetail(d); setUseDefault(Boolean(d.use_default));
          setLimits({ ...emptyLimits(), ...(d.limits ?? {}) });
          setModules(fullModules(d.enabled_modules));
          setMaxThreads(d.max_threads ?? null); setDuration(d.duration ?? null);
          setVumTotal(d.vum_total ?? null); setPools(d.resource_pool ?? []);
          message.success("已重置为项目默认");
          onChanged();
        } catch { /* client 已 toast */ }
      },
    });
  };

  const remove = (): void => {
    if (!target) return;
    Modal.confirm({
      centered: true,
      title: "删除该项目的配额行？",
      content: "删除后按 MS 语义保留 VUM 已用并回落使用项目默认；项目本身与数据不受影响。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await projectQuotaApi.remove(target.id);
          message.success("项目配额已删除");
          onClose();
          onChanged();
        } catch { /* client 已 toast */ }
      },
    });
  };

  return (
    <AntDrawer title={target ? `项目配额 · ${target.name}` : "项目配额"}
      open={Boolean(target)} onClose={onClose} width={640} destroyOnClose>
      {target && (
        <div data-testid="project-quota-drawer">
          {err && <Alert type="error" showIcon data-testid="project-quota-drawer-error"
            message={err} action={<Button size="small" onClick={() => onClose()}>关闭</Button>} />}
          {loading && !detail && <Typography.Text type="secondary">读取中…</Typography.Text>}
          {detail && (<>
            {detail.exceeded.length > 0 && (
              <Alert type="error" showIcon style={{ marginBottom: 12 }}
                data-testid="project-quota-exceeded"
                message={detail.hard_enforce
                  ? `已超限：${exceededText(detail.exceeded)}（硬拦截开启，超限的新增会被拒绝）`
                  : `已超限：${exceededText(detail.exceeded)}（未开硬拦截，只告警不阻断）`} />
            )}
            {!detail.configured && (
              <Alert type="info" showIcon style={{ marginBottom: 12 }}
                data-testid="project-quota-unconfigured"
                message="该项目尚未配置项目配额：当前只受工作空间配额约束。" />
            )}
            <Space style={{ marginBottom: 12 }}>
              <Switch data-testid="project-quota-use-default" checked={useDefault}
                disabled={!canManage} onChange={setUseDefault} />
              <span>使用工作空间的项目默认配额（开启后清空本项目偏离与扩展项，保留 VUM 已用）</span>
            </Space>
            {useDefault && (
              <Alert type="info" showIcon style={{ marginBottom: 12 }}
                data-testid="project-quota-default-preview"
                message="当前生效值来自工作空间的项目默认配额（下方字段在下拉切换为自定义后可编辑）。" />
            )}
            <QuotaFields idPrefix="project-quota" limits={limits} modules={modules}
              maxThreads={maxThreads} duration={duration} vumTotal={vumTotal} pools={pools}
              useDefault={useDefault || !canManage}
              onLimits={setLimits} onModules={setModules} onMaxThreads={setMaxThreads}
              onDuration={setDuration} onVumTotal={setVumTotal} onPools={setPools} />
            <Space style={{ marginTop: 12 }}>
              <span style={{ display: "inline-block", width: 110 }}>VUM 已用</span>
              <InputNumber min={0} max={VUM_TOTAL_MAX} style={{ width: 140 }}
                disabled={useDefault || !canManage} data-testid="project-quota-vum-used"
                placeholder="—" value={vumUsed} onChange={(v) => setVumUsed(v ?? null)} />
            </Space>
            <div style={{ marginTop: 8 }} data-testid="project-quota-usage">
              <Typography.Text type="secondary" className="tp-text-sm">
                用量：{QUOTA_KEYS.map((k) => `${QUOTA_LABELS[k]} ${detail.usage[k] ?? 0}`).join(" · ")}
              </Typography.Text>
            </div>
            {canManage && (
              <Space style={{ marginTop: 20 }} wrap>
                <Button type="primary" loading={saving} data-testid="project-quota-save"
                  onClick={() => void save()}>保存</Button>
                <Button data-testid="project-quota-reset" onClick={reset}>重置为默认</Button>
                <Button danger data-testid="project-quota-delete" onClick={remove}>删除配额</Button>
              </Space>
            )}
          </>)}
        </div>
      )}
    </AntDrawer>
  );
}

export default function ProjectQuotaTab() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const allowed = isSysAdmin && can(perms, "system:workspace:quota:manage");
  const canManage = allowed;
  // D856：窄档两级收列（同 D855/D854 口径）。真浏览器四档两态实测
  // （web/.tmp/r2ss-d856-final.json）：改前定宽合计 810（工作空间 150 + 生效限额 240 +
  // 并发/时长/VUM 190 + 超限 110 + 操作 120），1280 展开 792 差 18、1024 展开 760 差 50。
  // ≤1439 先收「工作空间」150 ⇒ 660：1280 展开 792 过；≤1200 再收「超限」110 ⇒ 550：
  // 1024 展开 760 过。工作空间在本页已有顶部选择器限定，超限详情在抽屉里，不丢数据。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  // D1031：1201–1275 展开（左栏 208）容器 713→787 < 列宽合计 788（128 地板 + 660），
  // 差 1–75px；1276 起 cw=788 自然装下，所以这一档只到 1275。同一批测量见
  // web/.tmp/system-shell/r4-measure-baseline-gaps.json。
  const tightCols = useNarrowColumns("(max-width: 1275px)");

  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([]);
  const [wsErr, setWsErr] = useState<string | null>(null);
  const [wsId, setWsId] = useState<string>("");
  const [rows, setRows] = useState<ProjectQuotaRow[]>([]);
  const [listErr, setListErr] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [q, setQ] = useState("");
  const [onlyConfigured, setOnlyConfigured] = useState(false);
  const [def, setDef] = useState<ProjectQuotaDefaultOut | null>(null);
  const [defLoading, setDefLoading] = useState(false);
  const [defSaving, setDefSaving] = useState(false);
  const [defLimits, setDefLimits] = useState<LimitMap>(emptyLimits);
  const [defModules, setDefModules] = useState<ModMap>(allModules);
  const [defMaxThreads, setDefMaxThreads] = useState<number | null>(null);
  const [defDuration, setDefDuration] = useState<number | null>(null);
  const [defVumTotal, setDefVumTotal] = useState<number | null>(null);
  const [defPools, setDefPools] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  const loadWorkspaces = useCallback(async () => {
    try {
      const r = await workspaceApi.list("");
      setWorkspaces(r.items);
      setWsErr(null);
      setWsId((cur) => (cur && r.items.some((w) => w.id === cur) ? cur : (r.items[0]?.id ?? "")));
    } catch (e) {
      setWsErr((e as Error).message);
    }
  }, []);

  useEffect(() => { if (allowed) void loadWorkspaces(); }, [allowed, loadWorkspaces]);

  const loadDefault = useCallback(async (id: string) => {
    if (!id) { setDef(null); return; }
    setDefLoading(true);
    try {
      const d = await projectQuotaApi.defaultGet(id);
      setDef(d);
      setDefLimits({ ...emptyLimits(), ...(d.limits ?? {}) });
      setDefModules(fullModules(d.enabled_modules));
      setDefMaxThreads(d.max_threads ?? null);
      setDefDuration(d.duration ?? null);
      setDefVumTotal(d.vum_total ?? null);
      setDefPools(d.resource_pool ?? []);
    } catch (e) {
      setDef(null);
      setListErr((e as Error).message);
    } finally { setDefLoading(false); }
  }, []);

  const loadList = useCallback(async (id: string, kw: string, only: boolean) => {
    if (!id) { setRows([]); return; }
    setListLoading(true);
    try {
      const r = await projectQuotaApi.list({
        workspace_id: id, q: kw.trim() || undefined, only_configured: only || undefined,
      });
      setRows(r.items);
      setListErr(null);
    } catch (e) {
      setRows([]);
      setListErr((e as Error).message);
    } finally { setListLoading(false); }
  }, []);

  useEffect(() => {
    if (!wsId) { setRows([]); setDef(null); return; }
    void loadDefault(wsId);
    void loadList(wsId, q, onlyConfigured);
    // q/onlyConfigured 的变化由下方显式过滤按钮/开关触发，不在这里重拉避免输入即查询
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId]);

  if (!allowed) {
    return (
      <div className="tp-fill" data-testid="project-quota-locked">
        <StateView kind="locked" title="没有项目配额管理权限"
          desc="项目配额只对系统管理员或项目所属工作空间管理员开放；需要开通请联系平台管理员。" />
      </div>
    );
  }

  const saveDefault = async (): Promise<void> => {
    if (!wsId) return;
    setDefSaving(true);
    try {
      const d = await projectQuotaApi.defaultUpdate(wsId, {
        limits: defLimits, enabled_modules: defModules,
        max_threads: defMaxThreads, duration: defDuration,
        vum_total: defVumTotal, resource_pool: defPools,
      });
      setDef(d);
      setDefLimits({ ...emptyLimits(), ...(d.limits ?? {}) });
      setDefModules(fullModules(d.enabled_modules));
      message.success("项目默认配额已保存");
      await loadList(wsId, q, onlyConfigured);
    } catch { /* client 已 toast */ }
    finally { setDefSaving(false); }
  };

  const confirmReset = (r: ProjectQuotaRow): void => {
    Modal.confirm({
      centered: true,
      title: `把项目「${r.project_name}」的配额重置为默认？`,
      content: "将清空自定义限额、模块偏离与扩展项，保留 VUM 已用。",
      okText: "重置", cancelText: "取消",
      onOk: async () => {
        try {
          await projectQuotaApi.reset(r.project_id);
          message.success("已重置为项目默认");
          await loadList(wsId, q, onlyConfigured);
        } catch { /* client 已 toast */ }
      },
    });
  };

  const confirmDelete = (r: ProjectQuotaRow): void => {
    Modal.confirm({
      centered: true,
      title: `删除项目「${r.project_name}」的配额行？`,
      content: "删除后按 MS 语义保留 VUM 已用并回落使用项目默认；项目本身不受影响。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await projectQuotaApi.remove(r.project_id);
          message.success("项目配额已删除");
          await loadList(wsId, q, onlyConfigured);
        } catch { /* client 已 toast */ }
      },
    });
  };

  const cols: ColumnsType<ProjectQuotaRow> = [
    { title: "项目", key: "name", dataIndex: "project_name", render: (v: string, r) => (
      <Space size={6}>
        <Typography.Text strong>{v}</Typography.Text>
        {!r.configured && <Tag data-testid={"project-quota-unset-" + r.project_id}>未配置</Tag>}
        {r.configured && r.use_default && <Tag color="blue" data-testid={"project-quota-default-" + r.project_id}>使用默认</Tag>}
        {r.configured && !r.use_default && <Tag color="purple" data-testid={"project-quota-custom-" + r.project_id}>自定义</Tag>}
      </Space>) },
    { title: "工作空间", key: "ws", dataIndex: "workspace_name", width: 150,
      render: (v: string | null) => v || "—" },
    { title: "生效限额", key: "limits", width: 240, render: (_: unknown, r) => {
      const parts = QUOTA_KEYS.filter((k) => r.limits?.[k] != null)
        .map((k) => `${QUOTA_LABELS[k]}=${r.limits[k]}`);
      return <span className="tp-text-sm">{parts.length ? parts.join("，") : "全部不限"}</span>;
    } },
    { title: "并发 / 时长 / VUM", key: "extra", width: 190, render: (_: unknown, r) => (
      <span className="tp-text-sm">
        {[
          r.max_threads != null ? `并发=${r.max_threads}` : "",
          r.duration != null ? `时长=${r.duration}` : "",
          r.vum_total != null ? `VUM=${r.vum_total}${r.vum_used != null ? `/${r.vum_used}` : ""}` : "",
        ].filter(Boolean).join("，") || "—"}
      </span>) },
    { title: "超限", key: "exceeded", width: 110, render: (_: unknown, r) => (
      r.exceeded.length ? <Tag color="red">{exceededText(r.exceeded)}</Tag>
        : <span className="tp-text-sm">—</span>) },
    { title: "", key: "ops", width: 120, fixed: "right", render: (_: unknown, r) => (
      canManage && (
        <RowActions testId={"project-quota-row-actions-" + r.project_id}
          primary={{ label: "查看 / 设置", testId: "project-quota-edit-" + r.project_id,
            onClick: () => setEditing({ id: r.project_id, name: r.project_name }) }}
          items={[
            ...(r.configured ? [{
              key: "reset", label: "重置为默认", testId: "project-quota-reset-" + r.project_id,
              onClick: () => confirmReset(r),
            }] : []),
            ...(r.configured ? [{
              key: "delete", label: "删除配额", danger: true,
              testId: "project-quota-delete-" + r.project_id, separatorBefore: true,
              onClick: () => confirmDelete(r),
            }] : []),
          ]} />
      )) },
  ];

  // D856：收列在渲染前，宽屏回来列还在原处。用户没有列设置面板，所以只是当前屏让位。
  // D954：D931 把左栏 ≤1200 固定后，1024 展开配额实测容器 536、列宽合计 678（含 128 地板），
  // 仍差 142。≤1200 再收「并发 / 时长 / VUM」190 ⇒ 240+120+128=488≤536（1152 展开 664、
  // 1200 展开 712 同过）。这三项在「查看 / 设置」的配额抽屉里本来就有，不丢数据；
  // 宽档（>1200）的 hiddenByWidth 不含任何新 key，列集原样。
  const hiddenByWidth = new Set<string>();
  if (narrowCols) hiddenByWidth.add("ws");
  // D1031：1201–1275 展开态（左栏 208）容器 713→787，列宽合计 788（工作空间已收，
  // 660 定宽 + 128 地板）仍差 1–75px；≤1275 再收「超限」110 ⇒ 550 + 128 = 678
  // （1201 的 713 也过），1276 起 cw≥788 本来就装得下、不受这一档影响。
  // 超限标签在「查看 / 设置」抽屉里能看到，不丢数据。
  if (narrowLayout || tightCols) hiddenByWidth.add("exceeded");
  if (narrowLayout) hiddenByWidth.add("extra");
  const shownCols = hiddenByWidth.size ? cols.filter((c) => !hiddenByWidth.has(String(c.key))) : cols;
  // D1461：视口断点量的是整屏不是表卡：同一条 1280 下侧栏展开/收起，表卡容器实测 700/788。
  // 视口收列后 788 仍差 88 → 改按表卡容器实测宽从低优先级列继续收（先例 uiElements D1160）。
  // 只对视口已经收过列（hiddenByWidth.size > 0）的窄档生效；宽档 1440 原样（全列 938 ＞ 容器
  // 860 也只是 auto 布局压弹性列，实测 swt=860 不横滚，不能按 938 误判为溢出）。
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
  // .tp-tablecard 有 1px 左右边框（styles.css:1222），wrapper clientWidth 比表体可视宽多 2
  // （实测 1024 展开 wrapper 446 / .ant-table-content 444）；判据必须用扣掉边框的那把尺子。
  const quotaBoxW = tableBoxW == null ? null : tableBoxW - 2;
  let colsForWidth = shownCols;
  if (quotaBoxW != null && hiddenByWidth.size > 0) {
    for (const k of ["exceeded", "extra", "limits"] as const) {
      if (columnsScrollX(colsForWidth, 0, 128) <= quotaBoxW) break;
      colsForWidth = colsForWidth.filter((c) => c.key !== k);
    }
  }
  // D1461：1024 展开 quotaBoxW 442，收完超限 110 / 并发 190 后「生效限额」240 的 488 还差 46；
  // 再收它 ⇒ 剩项目 + 操作 120 = 248，项目名从 128 回到 314 不再一字一行。
  // 生效限额的每一项在「查看 / 设置」抽屉（QuotaFields）里本来就有，不丢数据。
  const widthDroppedMore = colsForWidth.length !== shownCols.length;
  // 保底宽按当前列集现算：宽档的列宽合计 810 恰好触发 AdminTable 的自动保底（≥800）；
  // 窄档 660/550 已不足 800，不显式给保底就会退回 auto layout。给项目名称留 128 的地板：
  // 1280 展开容器 792 − 定宽 660 = 132，取 128 留 4px 亚像素余量（仍 ≤ 792）。
  const tableMinWidth = hiddenByWidth.size || widthDroppedMore
    ? columnsScrollX(colsForWidth, 0, 128)
    : undefined;

  return (
    <div data-testid="tab-project-quota" className="tp-fill-tab">
      {wsErr && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="project-quota-ws-error"
          message={"工作空间列表没取到：" + wsErr}
          action={<Button size="small" onClick={() => void loadWorkspaces()}>重试</Button>} />
      )}
      {!wsErr && workspaces.length === 0 && (
        <EmptyState variant="first" testId="project-quota-empty"
          title="还没有可管理的工作空间"
          desc="项目配额按工作空间挂载；请先在「工作空间」页建一个工作空间。" />
      )}
      {workspaces.length > 0 && (
        <Space style={{ marginBottom: 12 }} wrap>
          <span>工作空间</span>
          <Select style={{ width: 240 }} data-testid="project-quota-workspace" value={wsId || undefined}
            onChange={(v) => { setWsId(v); setListErr(null); }}
            options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />
        </Space>
      )}
      {wsId && (
        <>
          <Card size="small" title="项目默认配额（本工作空间）" style={{ marginBottom: 16 }}
            data-testid="project-quota-default-card" loading={defLoading && !def}>
            {listErr && !def && (
              <Alert type="error" showIcon data-testid="project-quota-default-error" message={listErr} />
            )}
            {def && (<>
              <Typography.Paragraph type="secondary" className="tp-text-sm">
                新建或「使用默认」的项目都按这份默认配额生效；项目里自定义的偏离值以项目为准。
              </Typography.Paragraph>
              <QuotaFields idPrefix="project-default" limits={defLimits} modules={defModules}
                maxThreads={defMaxThreads} duration={defDuration} vumTotal={defVumTotal}
                pools={defPools} useDefault={false}
                onLimits={setDefLimits} onModules={setDefModules} onMaxThreads={setDefMaxThreads}
                onDuration={setDefDuration} onVumTotal={setDefVumTotal} onPools={setDefPools} />
              <Button type="primary" style={{ marginTop: 12 }} loading={defSaving}
                data-testid="project-quota-default-save" onClick={() => void saveDefault()}>
                保存项目默认配额
              </Button>
            </>)}
          </Card>
          <Card size="small" title="项目配额列表" data-testid="project-quota-list-card">
            <Space style={{ marginBottom: 12 }} wrap>
              <Input.Search allowClear placeholder="按项目名称搜索" style={{ width: 220 }}
                data-testid="project-quota-search" onSearch={(v) => { setQ(v); void loadList(wsId, v, onlyConfigured); }} />
              <Space size={6}>
                <Switch size="small" data-testid="project-quota-only-configured"
                  checked={onlyConfigured}
                  onChange={(v) => { setOnlyConfigured(v); void loadList(wsId, q, v); }} />
                <span>只看已配置项目</span>
              </Space>
              <Button loading={listLoading} data-testid="project-quota-refresh"
                onClick={() => void loadList(wsId, q, onlyConfigured)}>刷新</Button>
            </Space>
            {listErr && (
              <Alert type="warning" showIcon style={{ marginBottom: 12 }} data-testid="project-quota-error"
                message={"项目配额列表没取到：" + listErr}
                action={<Button size="small" onClick={() => void loadList(wsId, q, onlyConfigured)}>重试</Button>} />
            )}
            {/* D1461：表卡容器实测宽（ResizeObserver）——给 .tp-tablecard 的 flex 链补一环，
                与 uiElements.tsx:1196 的包裹同形；inline 是为了让这层本身参与满高链。 */}
            <div ref={setTableBoxEl}
              style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" }}>
            <AdminTable<ProjectQuotaRow> rowKey="project_id" loading={listLoading}
              dataSource={rows} columns={colsForWidth} tableMinWidth={tableMinWidth}
              onRow={(r) => ({ "data-testid": "project-quota-row-" + r.project_id } as React.HTMLAttributes<HTMLTableRowElement>)}
              locale={{ emptyText: listErr
                ? <EmptyState compact variant="error" title="项目配额列表没取到，以上方的加载失败提示为准" />
                : q || onlyConfigured
                  ? <EmptyState compact variant="filtered" title="当前筛选条件下没有匹配的项目"
                      primary={<Button size="small" onClick={() => {
                        setQ(""); setOnlyConfigured(false); void loadList(wsId, "", false);
                      }}>清除筛选</Button>} />
                  : <EmptyState compact variant="first" title="这个工作空间下还没有项目" /> }} />
            </div>
          </Card>
        </>
      )}
      <ProjectQuotaDrawer target={editing} canManage={canManage}
        onClose={() => setEditing(null)}
        onChanged={() => { void loadList(wsId, q, onlyConfigured); void loadDefault(wsId); }} />
    </div>
  );
}
