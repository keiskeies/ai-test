// 项目统计（0129/0131，对位 MS report-stat projectstatistics 的 ReportCard + 历史报表侧栏）。
//
// 结构：左侧两张报表卡（用例统计 / 用例分析）+ 历史报表列表（全部/我的、重命名、删除、点击打开）；
// 右侧按选中报表渲染对应工作台。保存/另存为/更新/导出 PNG/JPG 都在工作台里；历史报表的
// 保存数据（data_option）是保存时刻的展示快照，动态时间的用例统计报表在读取时由后端重算。
// 诚实条款：候选筛选项来自 /project-statistics/init；历史列表加载失败画「不是没有」；
// 重命名/删除仅创建人或系统管理员（后端把关，前端 is_mine 只少画按钮，失败由 client toast）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Card, Col, Input, Modal, Row, Segmented, Space, Spin, Tag, Typography, message,
} from "antd";
import { DeleteOutlined, EditOutlined, ReloadOutlined } from "../../ui/icons";
import EmptyState from "../../ui/EmptyState";
import { SkeletonTable } from "../../ui/Skeleton";
import { useAuth } from "../../auth/store";
import { can, patternsForProject } from "../../auth/perms";
import { fmtTime } from "../../shared/timefmt";
import {
  analysisApi, type ProjectStatInitOut, type StatisticsHistoryItem, type StatisticsHistoryOut,
  type StatisticsReportType,
} from "../../api/analysis";
import CaseCountWorkspace, { type HistorySaveRequest } from "./CaseCountWorkspace";
import CaseAnalysisWorkspace from "./CaseAnalysisWorkspace";
import { useResizableSide } from "../../ui/useResizableSide";
import { useNarrowLayout } from "../../ui/useNarrowLayout";
import "../../ui/sideDrag.css";

type StatKind = "case-count" | "case-analysis";
const REPORT_TYPE_OF: Record<StatKind, StatisticsReportType> = {
  "case-count": "TEST_CASE_COUNT",
  "case-analysis": "TEST_CASE_ANALYSIS",
};

export default function ProjectStatistics({
  projectId, projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canSave = can(perms, "analysis:update");
  const canReadFunc = can(perms, "functional:case:read");
  const [kind, setKind] = useState<StatKind>("case-count");
  const [init, setInit] = useState<ProjectStatInitOut | null>(null);
  const [initFailed, setInitFailed] = useState(false);
  const [tab, setTab] = useState<"all" | "mine">("all");
  const [items, setItems] = useState<StatisticsHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [loaded, setLoaded] = useState<StatisticsHistoryOut | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<StatisticsHistoryItem | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renaming, setRenaming] = useState(false);
  // D1740：左栏原为 calc(25% - 12px) 的百分比列（1440 实测 326.5、1024 实测 222.5），不能拖。
  // 同一把 useResizableSide 尺子：默认 326 取 1440 实测 326.5 的整数（差 0.5px）；
  // 下限 220 来自真浏览器实测：w=200 时「历史报表」卡标题被 Segmented 挤成「历史...」，220 起完整；
  // 上限 480 是原语 SIDE_MAX_WIDTH——1440 下 w=480 时两套工作台表内容 scrollWidth==clientWidth
  // （用例统计 480/480、用例分析 832/832）且 document 横向溢出为 0。窄档 ≤1200 保持原百分比列、不渲染把手。
  const narrow = useNarrowLayout();
  const histResize = useResizableSide({
    storageKey: "analysis.project-stat.left.width",
    defaultWidth: 326, minWidth: 220, maxWidth: 480,
    projectId, label: "调整项目统计左栏宽度", enabled: !narrow,
  });

  // 筛选候选项（创建人/维护人来自项目成员；失败降级为「候选项未加载」，不编假名单）。
  useEffect(() => {
    let dead = false;
    setInitFailed(false);
    analysisApi.projectStatInit(projectId).then((o) => {
      if (!dead) setInit(o);
    }).catch(() => {
      if (!dead) { setInit(null); setInitFailed(true); }
    });
    return () => { dead = true; };
  }, [projectId]);

  const loadHistory = useCallback(async () => {
    setHistoryFailed(false);
    setHistoryLoading(true);
    try {
      const out = await analysisApi.statisticsHistoryList(projectId, {
        report_type: REPORT_TYPE_OF[kind], tab,
      });
      setItems(out.items ?? []);
    } catch {
      setItems([]); setHistoryFailed(true);
    } finally {
      setHistoryLoading(false);
    }
  }, [projectId, kind, tab]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  async function openHistory(item: StatisticsHistoryItem) {
    if (openingId) return;
    setOpeningId(item.id);
    try {
      const out = await analysisApi.statisticsHistoryGet(projectId, item.id);
      setLoaded(out);
    } catch {
      // client.ts 已 toast（404/403），不清空当前打开项
    } finally {
      setOpeningId(null);
    }
  }

  async function doRename() {
    if (!renameTarget || renaming) return;
    const name = renameName.trim();
    if (!name) return;
    setRenaming(true);
    try {
      const out = await analysisApi.statisticsHistoryUpdate(projectId, renameTarget.id, { name });
      setItems((xs) => xs.map((x) => (x.id === out.id ? { ...x, name: out.name } : x)));
      setLoaded((cur) => (cur && cur.id === out.id ? { ...cur, name: out.name } : cur));
      setRenameTarget(null);
      message.success("已重命名为「" + out.name + "」");
    } catch {
      // client.ts 已 toast（403/404）；弹窗保留让用户改
    } finally {
      setRenaming(false);
    }
  }

  function confirmDelete(item: StatisticsHistoryItem) {
    Modal.confirm({
      centered: true,
      title: "删除历史报表「" + item.name + "」？",
      content: "只删这份保存的查询与展示数据，不删它查询的用例数据。",
      okText: "确认删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await analysisApi.statisticsHistoryDelete(projectId, item.id);
        setItems((xs) => xs.filter((x) => x.id !== item.id));
        setLoaded((cur) => (cur?.id === item.id ? null : cur));
        message.success("历史报表已删除");
      },
    });
  }

  async function onSaveHistory(req: HistorySaveRequest) {
    try {
      let out: StatisticsHistoryOut;
      if (req.mode === "update") {
        if (!loaded) { message.warning("请先打开一份自己的历史报表再更新"); return; }
        out = await analysisApi.statisticsHistoryUpdate(projectId, loaded.id, {
          report_type: req.report_type, name: req.name,
          select_option: req.select_option, data_option: req.data_option,
        });
        message.success("历史报表已更新");
      } else {
        out = await analysisApi.statisticsHistoryCreate({
          project_id: projectId, report_type: req.report_type,
          name: req.name ?? null, select_option: req.select_option,
          data_option: req.data_option,
        });
        message.success("已保存历史报表「" + out.name + "」");
      }
      setLoaded(out);
      await loadHistory();
    } catch {
      // client.ts 已 toast；保留当前页面状态，不假装保存成功
    }
  }

  const matchingLoaded = loaded && loaded.report_type === REPORT_TYPE_OF[kind] ? loaded : null;
  const canUpdateLoaded = !!matchingLoaded && (matchingLoaded.is_mine || !!user?.is_system_admin);

  return (
    <div data-testid="an-ps">
      {initFailed ? (
        <Alert type="warning" showIcon data-testid="an-ps-init-failed" style={{ marginBottom: 12 }}
          message="筛选候选项未加载（本次请求失败）：创建人/维护人/优先级下拉为空，不影响已有报表查看。" />
      ) : null}
      {/* D1172：本行是 6/18 两栏，横向 gutter 的 -8px 负边距同样把整行撑宽（1440 折叠 tp-pane
          1354>1362）。改成 gutter 横向 0 + gap token，不再有负边距；列宽改成 calc 抵掉列距，
          两块卡可见宽与改前逐像素一致（1440 折叠：左 326.5 / 间隙 16 / 右 1011.5），
          小于 lg 仍按 xs=24 满宽堆叠（竖向行距 16 不变）。 */}
      <Row gutter={[0, 16]} style={{ gap: "var(--tp-metric-col-gap)", position: "relative" }}>
        <Col xs={24} lg={{ flex: "0 0 calc(25% - 12px)" }} data-testid="an-ps-left"
          style={narrow ? { minWidth: 0 } : { minWidth: 0, flex: `0 0 ${histResize.width}px`, maxWidth: "none" }}>
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <Card size="small" title="项目统计报表" data-testid="an-ps-cards">
              <Space direction="vertical" size={8} style={{ width: "100%" }}>
                {([
                  ["case-count", "用例统计", "四类用例按创建人/维护人/类型/状态/等级统计"],
                  ["case-analysis", "用例分析", "功能用例逐日新增/修改趋势与维护人树表"],
                ] as Array<[StatKind, string, string]>).map(([k, label, desc]) => (
                  <Card key={k} size="small" hoverable data-testid={"an-ps-card-" + k}
                    onClick={() => {
                      setKind(k); setLoaded(null);
                    }}
                    style={kind === k ? { borderColor: "var(--tp-primary-500)" } : undefined}>
                    <Space direction="vertical" size={2}>
                      <Space size={6}>
                        <Typography.Text strong>{label}</Typography.Text>
                        {kind === k ? <Tag color="blue" data-testid="an-ps-card-active">当前</Tag> : null}
                      </Space>
                      <Typography.Text type="secondary" className="tp-text-sm">{desc}</Typography.Text>
                    </Space>
                  </Card>
                ))}
              </Space>
            </Card>

            <Card size="small" title="历史报表" data-testid="an-ps-history"
              extra={(
                <Space>
                  <Segmented size="small" data-testid="an-ps-history-tab" value={tab}
                    onChange={(v) => { setTab(v as "all" | "mine"); }}
                    options={[{ value: "all", label: "全部" }, { value: "mine", label: "我的" }]} />
                  <Button size="small" icon={<ReloadOutlined />} data-testid="an-ps-history-reload"
                    onClick={() => void loadHistory()} />
                </Space>
              )}>
              {historyFailed ? (
                <EmptyState variant="error" testId="an-ps-history-failed"
                  title="历史报表未加载（本次请求失败）— 列表为空不是没有"
                  primary={<Button icon={<ReloadOutlined />} onClick={() => void loadHistory()}>重试</Button>} />
              ) : historyLoading ? (
                <SkeletonTable testId="an-ps-history-skeleton" rows={3} />
              ) : items.length === 0 ? (
                <EmptyState testId="an-ps-history-empty" variant={tab === "mine" ? "filtered" : "first"}
                  title={tab === "mine" ? "你还没有保存过这类报表" : "这个项目还没有保存过这类报表"}
                  desc="查询完成后，结果区上方的「保存」按钮可把当前报表留档。" />
              ) : (
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  {items.map((it) => {
                    const active = matchingLoaded?.id === it.id;
                    const canManage = it.is_mine || !!user?.is_system_admin;
                    return (
                      <div key={it.id} data-testid={"an-ps-history-item-" + it.id}
                        style={{ padding: "6px 8px", borderRadius: "var(--tp-radius-lg)", cursor: "pointer",
                          background: active ? "var(--tp-bg-selected)" : undefined }}>
                        <Space style={{ width: "100%", justifyContent: "space-between" }} align="start">
                          <div onClick={() => void openHistory(it)} data-testid={"an-ps-history-open-" + it.id}
                            style={{ flex: 1, minWidth: 0 }}>
                            <Space size={4} wrap>
                              <Typography.Text strong ellipsis style={{ maxWidth: 140 }}>
                                {it.name}
                              </Typography.Text>
                              {active ? <Tag color="blue">已打开</Tag> : null}
                              {openingId === it.id ? <Spin size="small" /> : null}
                            </Space>
                            <div>
                              <Typography.Text type="secondary" className="tp-text-sm">
                                {fmtTime(it.created_at, { seconds: false }) ?? "—"}
                              </Typography.Text>
                            </div>
                          </div>
                          {canManage ? (
                            <Space size={2}>
                              <Button size="small" type="text" icon={<EditOutlined />}
                                aria-label="重命名" data-testid={"an-ps-history-rename-" + it.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRenameTarget(it); setRenameName(it.name);
                                }} />
                              <Button size="small" type="text" danger icon={<DeleteOutlined />}
                                aria-label="删除" data-testid={"an-ps-history-del-" + it.id}
                                onClick={(e) => { e.stopPropagation(); confirmDelete(it); }} />
                            </Space>
                          ) : null}
                        </Space>
                      </div>
                    );
                  })}
                </Space>
              )}
            </Card>
          </Space>
        </Col>
        {/* D1740：把手压在左栏与右列之间 16px 列距的中点（16 / 2 = 8，同 D1674）。 */}
        {!narrow && (
          <div data-testid="an-ps-left-drag" className="tp-side-drag"
            style={{ left: `calc(${histResize.width}px + 8px)` }}
            {...histResize.handleProps} />
        )}

        {/* D1172：右栏原来靠 lg=18 的 75% 含 8px 内边距凑出来（75%×(W+16)−16=0.75W−4）；
            现在列距由 Row 的 gap 给，右栏 flex 吃掉剩余（0.75W−4），minWidth:0 防止内部宽表把栏撑破。 */}
        <Col xs={24} lg={{ flex: "1 1 0" }} style={{ minWidth: 0 }}>
          {matchingLoaded ? (
            <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="an-ps-opened"
              message={"正在查看历史报表「" + matchingLoaded.name + "」"
                + (matchingLoaded.recomputed ? "（动态时间已按当前时间重算）" : "")}
              action={(
                <Button size="small" data-testid="an-ps-opened-close"
                  onClick={() => setLoaded(null)}>关闭</Button>
              )} />
          ) : null}
          {kind === "case-count" ? (
            <CaseCountWorkspace projectId={projectId} init={init} canSave={canSave}
              loaded={matchingLoaded} canUpdateLoaded={canUpdateLoaded}
              onSaveHistory={onSaveHistory} />
          ) : (
            <CaseAnalysisWorkspace projectId={projectId} projectName={projectName} init={init}
              canSave={canSave} canRead={canReadFunc} loaded={matchingLoaded}
              canUpdateLoaded={canUpdateLoaded} onSaveHistory={onSaveHistory} />
          )}
        </Col>
      </Row>

      <Modal open={renameTarget != null} title="重命名历史报表" okText="保存" cancelText="取消"
        okButtonProps={{ disabled: !renameName.trim(), loading: renaming }}
        onCancel={() => setRenameTarget(null)} onOk={() => void doRename()}>
        <Input data-testid="an-ps-rename-input" maxLength={200} value={renameName}
          onChange={(e) => setRenameName(e.target.value)} />
      </Modal>
    </div>
  );
}
