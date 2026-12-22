// D702：MS 一级模块「报表统计」——项目报表（两张卡：测试用例统计 / 测试用例趋势）。
//
// 对位 MS「报表统计 → 项目报表」（#/report/project-statistics）：正文是「报表」+ 报表类型下拉
// （当前只有「测试跟踪」一档），下面两张卡点开进全屏抽屉，抽屉里复用 /analysis 已有的
// CaseCountWorkspace（测试用例统计）与 CaseAnalysisWorkspace（测试用例趋势）两个工作台。
//
// 历史报表：保存/更新走 /analysis/statistics-history（与项目统计同一套存档），本页只持有一份
//「当前打开的存档」，查询、保存、导出的细节都留在工作台里。权限门取 analysis:read（后端
// project_stat_init 的 ctx.require 位），缺位时早返回 locked，一个请求都不发（没权限 ≠ 加载失败）。
import { Suspense, lazy, useEffect, useState } from "react";
import { Alert, Card, Select, Spin, Typography, message } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import EmptyState from "../ui/EmptyState";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import {
  analysisApi,
  type ProjectStatInitOut,
  type StatisticsHistoryOut,
} from "../api/analysis";
import type { HistorySaveRequest } from "./analysis/CaseCountWorkspace";

// 两个工作台都带 ECharts（按需注册），走 lazy 保住首屏 main chunk（同 analysis.tsx 的拆法）。
const CaseCountWorkspace = lazy(() => import("./analysis/CaseCountWorkspace"));
const CaseAnalysisWorkspace = lazy(() => import("./analysis/CaseAnalysisWorkspace"));

type ReportKind = "count" | "trend";

const REPORT_TYPE_OF: Record<ReportKind, "TEST_CASE_COUNT" | "TEST_CASE_ANALYSIS"> = {
  count: "TEST_CASE_COUNT",
  trend: "TEST_CASE_ANALYSIS",
};

const CARD_META: Array<{ kind: ReportKind; title: string; desc: string }> = [
  { kind: "count", title: "测试用例统计", desc: "测试用例统计情况" },
  { kind: "trend", title: "测试用例趋势", desc: "测试用例活动情况" },
];

function ReportProjectBody() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "analysis:read");
  const canSave = can(perms, "analysis:update");
  const canReadCase = can(perms, "functional:case:read");
  const [init, setInit] = useState<ProjectStatInitOut | null>(null);
  const [initFailed, setInitFailed] = useState(false);
  const [active, setActive] = useState<ReportKind | null>(null);
  const [saved, setSaved] = useState<StatisticsHistoryOut | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let dead = false;
    setInitFailed(false);
    analysisApi.projectStatInit(pid).then((out) => {
      if (!dead) setInit(out);
    }).catch(() => {
      if (!dead) { setInit(null); setInitFailed(true); }
    });
    return () => { dead = true; };
  }, [pid, canRead]);

  if (!canRead) {
    return (
      <EmptyState variant="locked" testId="report-project-no-gate"
        title="缺少查看报表的权限"
        desc="当前项目角色没有查看报表的权限。" />
    );
  }

  function open(kind: ReportKind) {
    setSaved(null);
    setActive(kind);
  }
  function close() {
    setActive(null);
    setSaved(null);
  }

  async function onSaveHistory(req: HistorySaveRequest) {
    try {
      let out: StatisticsHistoryOut;
      if (req.mode === "update") {
        if (!saved) { message.warning("请先打开一份自己的历史报表再更新"); return; }
        out = await analysisApi.statisticsHistoryUpdate(pid, saved.id, {
          report_type: req.report_type, name: req.name,
          select_option: req.select_option, data_option: req.data_option,
        });
        message.success("历史报表已更新");
      } else {
        out = await analysisApi.statisticsHistoryCreate({
          project_id: pid, report_type: req.report_type,
          name: req.name ?? null, select_option: req.select_option,
          data_option: req.data_option,
        });
        message.success("已保存历史报表「" + out.name + "」");
      }
      setSaved(out);
    } catch {
      // client.ts 已 toast；保留当前页面状态，不假装保存成功
    }
  }

  const matching = saved && active && saved.report_type === REPORT_TYPE_OF[active] ? saved : null;
  const canUpdateLoaded = !!matching && (matching.is_mine || !!user?.is_system_admin);
  const title = active === "count" ? "测试用例统计" : "测试用例趋势";
  const desc = active === "count" ? "测试用例统计情况" : "测试用例活动情况";

  return (
    <div data-testid="report-project">
      {initFailed ? (
        <Alert type="warning" showIcon data-testid="report-project-init-failed" style={{ marginBottom: 12 }}
          message="筛选候选项未加载（本次请求失败）：创建人/维护人/优先级下拉为空，不影响已有报表查看。" />
      ) : null}

      <Card size="small" style={{ marginBottom: 12 }}>
        <Typography.Text strong style={{ marginRight: 8 }}>报表</Typography.Text>
        <Select data-testid="report-project-type" value="track" style={{ width: 160 }}
          options={[{ value: "track", label: "测试跟踪" }]} onChange={() => undefined} />
      </Card>

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {CARD_META.map((c) => (
          <Card key={c.kind} hoverable data-testid={"report-project-card-" + c.kind}
            onClick={() => open(c.kind)}
            style={{ flex: "1 1 280px", minWidth: 240 }}>
            <Typography.Text strong>{c.title}</Typography.Text>
            <div style={{ marginTop: 4 }}>
              <Typography.Text type="secondary" className="tp-text-sm">{c.desc}</Typography.Text>
            </div>
          </Card>
        ))}
      </div>

      <DrawerShell open={active != null} onClose={close} title={title} desc={desc}
        destroyOnHidden data-testid="report-project-drawer">
        {active === "count" ? (
          <Suspense fallback={<Spin />}>
            <CaseCountWorkspace
              projectId={pid} init={init} canSave={canSave}
              loaded={saved && saved.report_type === "TEST_CASE_COUNT" ? saved : null}
              canUpdateLoaded={canUpdateLoaded} onSaveHistory={onSaveHistory} />
          </Suspense>
        ) : active === "trend" ? (
          <Suspense fallback={<Spin />}>
            <CaseAnalysisWorkspace
              projectId={pid} projectName={project!.name} init={init} canSave={canSave}
              canRead={canReadCase}
              loaded={saved && saved.report_type === "TEST_CASE_ANALYSIS" ? saved : null}
              canUpdateLoaded={canUpdateLoaded} onSaveHistory={onSaveHistory} />
          </Suspense>
        ) : null}
      </DrawerShell>
    </div>
  );
}

export default function ReportProjectPage() {
  return (
    <div data-testid="page-report-project" className="tp-fill-stack">
      <PageHead title="项目报表" desc="按测试跟踪查看测试用例统计与测试用例趋势两类报表。" />
      <ProjectGate>
        <ReportProjectBody />
      </ProjectGate>
    </div>
  );
}
