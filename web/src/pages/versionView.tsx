// 版本视图（D296）：选一个版本，一屏看清「这个版本里有什么」。
//
// 与「版本管理」页的分工：管理页管版本本身的增删改（latest / 开关 / 删除拦截）；
// 本页是只读的横切视图——把五类资产在该版本下的规模摊在一起，并从卡片直接跳到
// 对应列表（带 ?version_id=，落地即已筛好）。
//
// 两个计数口径分开说，不是一个数字糊过去：
// - 在库（live_count）：这个版本里**当前可用**的资产数，卡片的正文数字；
// - 含回收站（count）：与「删除版本」的拦截同一口径——回收站里的行恢复后仍需这个版本
//   存在，所以删除判定不能用在库数。两者差值就是「回收站里还有 N 条」。
//
// 接口用例没有独立列表页（挂在接口定义详情里），后端 route 给 null，这里就不画
// 「去查看」——画一个跳到不存在的列表，等于把「没做」演成「做好了」。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Descriptions, Select, Space, Spin, Tag, Tooltip, Typography } from "antd";
import { ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import { useNavigate } from "react-router-dom";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { versionApi, type ProjectVersion, type VersionOverview } from "../api/version";
import { fmtTime } from "../shared/timefmt";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import ProjectScopePicker from "../components/ProjectScopePicker";

function fmtRange(start: string | null, end: string | null): string {
  if (!start && !end) return "未设置";
  return (start ? fmtTime(start) : "—") + " ~ " + (end ? fmtTime(end) : "—");
}

function VersionViewWorkbench() {
  const { project } = useAuth();
  const pid = project!.id;
  const nav = useNavigate();

  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [selected, setSelected] = useState<string | undefined>();
  const [overview, setOverview] = useState<VersionOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // D-6（2026-12-12 计划 §13.0）：403 与「没取到」是两句话，不许互演。整页门挡住常态缺位后，
  // 这里只剩一种可达情形：进场后角色被改（前端快照过期）。此时画 locked 句，
  // 而不是拿服务端 403 原文冒充「加载失败」，也不给「重试」这种点了不变的假把手。
  const [denied, setDenied] = useState(false);

  // 版本清单：管理页之外也要能看历史版本，所以用 list（含 closed），不是 options。
  const loadVersions = useCallback(async (): Promise<ProjectVersion[]> => {
    const page = await versionApi.list(pid, { include_closed: true, size: 200 });
    setVersions(page.items);
    return page.items;
  }, [pid]);

  const loadOverview = useCallback(async (versionId: string): Promise<void> => {
    setLoading(true);
    setErr(null);
    try {
      setOverview(await versionApi.overview(versionId, pid));
    } catch (e) {
      setOverview(null);
      if (e instanceof ApiErr && e.status === 403) setDenied(true);
      else setErr(e instanceof ApiErr ? e.message : "版本视图没取到");
    } finally {
      setLoading(false);
    }
  }, [pid]);

  useEffect(() => {
    void (async () => {
      try {
        const items = await loadVersions();
        // 默认落在最新版：这个页面的第一诉求是「现在这条线里有什么」。
        // 没有 latest 标记时退回第一条（后端 _ensure_default 保证至少有一条 v1.0.0）。
        const first = items.find((v) => v.latest) ?? items[0];
        if (first) { setSelected(first.id); await loadOverview(first.id); }
      } catch (e) {
        if (e instanceof ApiErr && e.status === 403) setDenied(true);
        else setErr(e instanceof ApiErr ? e.message : "版本清单没取到");
      }
    })();
  }, [loadVersions, loadOverview]);

  const reloadAll = useCallback(async (): Promise<void> => {
    // vv-reload 与 vv-error 的「重试」共用这条路径：此前工具栏按钮里是裸 await，
    // 清单 500 时异常直接逃逸成 unhandled rejection。这里补齐与首屏同一套
    // 403→locked / 其他→error 的拆句（§13.0），重试才有真语义。
    try {
      await loadVersions();
      if (selected) await loadOverview(selected);
    } catch (e) {
      if (e instanceof ApiErr && e.status === 403) setDenied(true);
      else setErr(e instanceof ApiErr ? e.message : "版本清单没取到");
    }
  }, [loadVersions, loadOverview, selected]);

  function pick(id: string | undefined): void {
    setSelected(id);
    if (id) void loadOverview(id);
    else setOverview(null);
  }

  if (denied) {
    return (
      <div data-testid="vv-denied" className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
        <EmptyState variant="locked" testId="vv-denied-body"
          title="缺少 project:version:read 权限，版本视图不可见"
          desc="多半是角色刚被改动——前端快照过期时也会走到这里，刷新不会改变结论。" />
      </div>
    );
  }

  return (
    /* 版式与接口管理页同一套（2026-11-26 统一）：一张面板卡 = 工具栏（版本下拉 + 刷新）
       + 正文（元信息 / 资产卡）+ 卡底口径说明。此前是「下拉浮在页面底色 + 三张孤立卡
       + 裸文本说明」三种容器并存。 */
    <div data-testid="vv-workbench" className="tp-fill tp-fill-body">
      <ListPanel toolbar={(
        // 一条线口径（同接口页）：唯一的动作只留图标 + Tooltip + aria-label。
        <FilterBar actions={(
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            data-testid="vv-reload"
            onClick={() => { void reloadAll(); }} /></Tooltip>
        )}>
          <Select data-testid="vv-select" style={{ width: 240 }} placeholder="选一个版本"
            value={selected} onChange={pick}
            options={versions.map((v) => ({
              value: v.id,
              label: v.name + (v.latest ? "（最新）" : "") + (v.status === "closed" ? "（已关闭）" : ""),
            }))} />
          {versions.length === 0 && (
            <Typography.Text type="secondary">还没有版本，去「版本管理」新建一个</Typography.Text>
          )}
        </FilterBar>
      )}>
      {err && (
        <Alert type="error" showIcon data-testid="vv-error" className="tp-panel-alert" message={err}
          action={<Button size="small" data-testid="vv-error-retry"
            onClick={() => { void reloadAll(); }}>重试</Button>} />
      )}
      {loading && (
        <div className="tp-empty-fill"><Spin data-testid="vv-loading" /></div>
      )}

      {!loading && overview && (
        <div className="tp-panel-body">
          {/* 元信息不再另套一张 Card（面板就是容器）：用一条分隔线把它和资产卡分开 */}
          <div className="tp-vv-meta" data-testid="vv-meta">
            <Descriptions size="small" column={3} items={[
              { key: "name", label: "版本", children: (
                <Space size={6}>
                  <Typography.Text strong>{overview.version.name}</Typography.Text>
                  {overview.version.latest && <Tag color="blue" data-testid="vv-latest">最新</Tag>}
                  <Tag color={overview.version.status === "open" ? "green" : "default"}
                    data-testid="vv-status">
                    {overview.version.status === "open" ? "未关闭" : "已关闭"}
                  </Tag>
                </Space>
              ) },
              { key: "time", label: "起止", children: fmtRange(overview.version.start_time,
                overview.version.end_time) },
              { key: "publish", label: "发布时间",
                children: overview.version.publish_time ? fmtTime(overview.version.publish_time) : "未发布" },
              { key: "owner", label: "创建人", children: overview.version.create_user_name ?? "—" },
              { key: "desc", label: "描述", children: overview.version.description ?? "—", span: 2 },
            ]} />
          </div>

          <div className="tp-vv-assets" data-testid="vv-assets">
            {/* 2026-12-04 模块分隔审计：这五块原来各是一张 Card，住在面板卡里 = 卡内套卡，
                一屏数出六个框。资产规模是「卡内的一组」，按规矩用底色分组（.tp-inset）。 */}
            {overview.assets.map((a) => (
              <div key={a.key} className="tp-inset tp-vv-asset"
                data-testid={"vv-asset-" + a.key}>
                <Typography.Text type="secondary" className="tp-text-sm">{a.label}</Typography.Text>
                <div className="tp-vv-count" data-testid={"vv-asset-count-" + a.key}>{a.live_count}</div>
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid={"vv-asset-total-" + a.key}>
                  {a.count > a.live_count
                    ? `另在回收站 ${a.count - a.live_count} 条`
                    : `共 ${a.count} 条`}
                </Typography.Text>
                <div style={{ marginTop: 6 }}>
                  {a.route ? (
                    <Button size="small" type="link" style={{ padding: 0 }}
                      data-testid={"vv-goto-" + a.key}
                      onClick={() => nav(a.route + "?version_id=" + encodeURIComponent(overview.version.id))}>
                      去查看
                    </Button>
                  ) : (
                    <Typography.Text type="secondary" className="tp-text-sm">在接口定义详情里看</Typography.Text>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!loading && !overview && !err && (
        <div className="tp-empty-fill">
          <EmptyState testId="vv-empty" variant={selected ? "first" : "filtered"}
            title={selected ? "这个版本下还没有数据" : "先在上方选一个版本，看它下面五类资产的规模"} />
        </div>
      )}

      {!loading && overview && (
        <div className="tp-panel-foot">
          <Typography.Text type="secondary" className="tp-text-sm">
            卡片上的数字是「在库」数量（回收站里的不算这个版本的内容）；
            删除版本时的拦截用的是含回收站的计数——回收站的东西恢复后仍然需要这个版本。
          </Typography.Text>
        </div>
      )}
      </ListPanel>
    </div>
  );
}

function GatedVersionView() {
  // D-6 整页权限门（计划 2026-12-12）：version_list / version_overview 都是
  // perm="project:version:read" + ctx.require 同一枚位（versioning/services.py:128/:157），
  // 缺位时工作台一挂载就打的两条请求必然 403——整页先说不，一请求不发（apiHome 同法）。
  // 判定走 patternsForProject（服务端 my_perms 优先，系统管理员 "*" 直过），不读 my_role。
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "project:version:read")) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="vv-no-gate">
        <EmptyState variant="locked" testId="vv-no-gate-body"
          title="缺少 project:version:read 权限，版本视图不可见"
          desc="版本清单与该版本下的资产计数都读这一枚位，没有旁路；刷新不会改变结论。" />
      </div>
    );
  }
  return <VersionViewWorkbench />;
}

export default function VersionViewPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-version-view" className="tp-fill-stack">
      <PageHead title="版本视图"
        desc="选一个版本，看它下面五类资产的规模；卡片可直接跳到对应列表（落地即按该版本筛好）。" />
      {/* 项目选择框：版本视图挂在「平台治理」下，顶栏那颗被隐藏（配置页惯例），
          这里自己带一颗，口径与版本管理 / 环境管理一致。 */}
      <div className="tp-scope-bar"><ProjectScopePicker /></div>
      <ProjectGate>{project ? <GatedVersionView /> : null}</ProjectGate>
    </div>
  );
}
