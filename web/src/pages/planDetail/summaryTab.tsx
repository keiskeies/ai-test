// 计划详情·报告统计预览页签（G03，Phase 1.2 的页签壳）。
//
// 消费 GET /plans/{id}/report-preview（perm testplan:report:read，与报告列表同一读位）。
// 回包三块数据、**两种时间语义**，界面按形状分开、不许互相冒充（schemas 文件头口径）：
// ① report = 最近一份已生成报告的头（冻结快照）。null 是「还没生成过」，不是 0——
//    这一支明说「还没生成过报告」，绝不在空头上画一排 0（验收句要杀的假 0 形状）。
// ② types/bug_count/blocked/skipped/env_ids = 实时现算（与 /status 同一个后端折叠）。
//    分类型六桶**含 adb_case**：这一屏是事实面不是 MS 页签面，仓里挂着什么就照实分什么。
// ③ pool_state/pool_note = 资源池的诚实占位（本仓执行面不落执行器绑定，note 逐字上屏，
//    不翻译、不改写、不从平台登记表抄一个池名冒充）。
//
// 数字纪律（口径 ① 的同一条）：率只从回包直读直画——外层 span 挂 data-rate（后端原值），
// 百分数只由共享 ratePct 从同一个值换算（展示形状，不是页面第二算式）。
// env_ids 空列表 = 「全部沿用对象默认」（ENV_INHERIT 语义），不是「无环境」。
import { useCallback, useEffect, useState } from "react";
import { Alert, Descriptions, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate } from "react-router-dom";
import { can } from "../../auth/perms";
import { ApiErr, get } from "../../api/client";
import { planApi, type PlanReportPreviewOut, type PlanPreviewTypeStat } from "../../api/plan";
import type { EnvRow, Page } from "../../api/api";
import { fmtTime } from "../../shared/timefmt";
import { ratePct } from "../../shared/passRate";
import { PLAN_SUBJECT_TYPES } from "../../shared/runVocab";
import SectionCard from "../../ui/SectionCard";
import { planDisplayMeta } from "../plans";
import { ENV_INHERIT, EchoBlock, shortId } from "./cells";

export default function SummaryTab({ planId, projectId, perms, refreshToken }: {
  planId: string;
  projectId: string;
  perms: string[];
  refreshToken: number;
}) {
  const nav = useNavigate();
  const canRead = can(perms, "testplan:report:read");
  const canEnvRead = can(perms, "env:config:read");

  const [preview, setPreview] = useState<PlanReportPreviewOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 环境名称清单：只在真的拿到非空 env_ids 且持 env 读位时拉（缺位/空列表不发请求）。
  const [envs, setEnvs] = useState<EnvRow[]>([]);

  const load = useCallback(async (): Promise<void> => {
    if (!canRead) return;
    try {
      const p = await planApi.reportPreview(projectId, planId);
      setPreview(p); setError(null);
    } catch (e: unknown) {
      // 失败不留谎：整屏数据一起清，不在陈旧快照上挂一条「最新」的错误信息
      setPreview(null);
      setError(e instanceof ApiErr ? e.message : "报告预览没取到");
    }
  }, [canRead, projectId, planId]);
  useEffect(() => { void load(); }, [load, refreshToken]);

  useEffect(() => {
    if (!canRead || !canEnvRead || !preview || preview.env_ids.length === 0) return;
    void (async () => {
      try {
        const r = await get<Page<EnvRow>>(
          "/envs?project_id=" + encodeURIComponent(projectId) + "&size=200", { silent: true });
        setEnvs(r.items);
      } catch { setEnvs([]); } // 拉不到名字退化为短 id（生码），不编名字
    })();
  }, [canRead, canEnvRead, projectId, preview]);

  const typeCols: ColumnsType<PlanPreviewTypeStat> = [
    { title: "类型", key: "type", width: 110,
      render: (_: unknown, r) => (
        <span data-testid={"plan-summary-type-" + r.subject_type}>
          {PLAN_SUBJECT_TYPES[r.subject_type]?.label ?? r.subject_type}
        </span>) },
    { title: "总数", dataIndex: "total", key: "total", width: 70, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    { title: "通过", dataIndex: "passed", key: "passed", width: 70, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    { title: "失败", dataIndex: "failed", key: "failed", width: 70, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    { title: "误报", dataIndex: "fake_error", key: "fake_error", width: 70, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    { title: "已执行", dataIndex: "executed", key: "executed", width: 80, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    { title: "执行中", dataIndex: "executing", key: "executing", width: 80, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    { title: "未执行", dataIndex: "not_executed", key: "not_executed", width: 80, align: "right",
      render: (v: number) => <Typography.Text className="tp-num">{v}</Typography.Text> },
    // data-rate 挂后端原值、百分数只由 ratePct 从同一个值换算（口径 ①：页面零除法）。
    { title: "通过率", key: "pass_rate", width: 90, align: "right",
      render: (_: unknown, r) => (
        <span data-testid={"plan-summary-pass-" + r.subject_type}
          data-rate={String(r.pass_rate)}>{ratePct(r.pass_rate)}</span>) },
    { title: "执行率", key: "execute_rate", width: 90, align: "right",
      render: (_: unknown, r) => (
        <span data-testid={"plan-summary-execute-" + r.subject_type}
          data-rate={String(r.execute_rate)}>{ratePct(r.execute_rate)}</span>) },
  ];

  if (!canRead) {
    return (
      <Alert type="warning" showIcon data-testid="plan-detail-summary-noread"
        message="当前项目没有 testplan:report:read 权限"
        description="报告统计预览需要报告读权限，缺位时这一节整块不演空屏。" />
    );
  }

  const report = preview?.report ?? null;

  return (
    <SectionCard title="报告统计预览" testId="plan-detail-summary"
      desc="上半屏是最近一份报告的快照，下半屏是实时现算的分类型统计——两种时间语义，不互相冒充。">
      {error && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }}
          data-testid="plan-detail-summary-error"
          message="报告预览加载失败" description={<EchoBlock text={error} />} />
      )}

      {/* ① 快照头：null 与「有报告」是两句话，各说各的 */}
      {preview && (report ? (
        <div data-testid="plan-summary-report" style={{ marginBottom: 12 }}>
          <Space wrap size={8}>
            <a data-testid="plan-summary-report-name"
              onClick={() => nav("/plan-reports/" + report.id)}>{report.name}</a>
            <Tag>{planDisplayMeta(report.status).label}</Tag>
            <Typography.Text className="tp-text-sm" type="secondary">
              生成于 {fmtTime(report.created_at) ?? "—"}（数字是生成时刻的定格快照）
            </Typography.Text>
          </Space>
          <Descriptions size="small" column={4} style={{ marginTop: 8 }}
            items={[
              { key: "total", label: "总数", children: report.total },
              { key: "passed", label: "通过", children: report.passed },
              { key: "failed", label: "失败", children: report.failed },
              { key: "fake", label: "误报", children: report.fake_error },
              { key: "executed", label: "已执行", children: report.executed },
              { key: "notexec", label: "未执行", children: report.not_executed },
              // 外壳只挂 data-rate（后端原值），百分数是 ratePct 的展示换算，不是页面算式。
              { key: "pr", label: "通过率", children: (
                <span data-testid="plan-summary-report-pass"
                  data-rate={String(report.pass_rate)}>{ratePct(report.pass_rate)}</span>) },
              { key: "er", label: "执行率", children: (
                <span data-testid="plan-summary-report-execute"
                  data-rate={String(report.execute_rate)}>{ratePct(report.execute_rate)}</span>) },
            ]} />
        </div>
      ) : (
        <Typography.Text data-testid="plan-summary-report-none" type="secondary"
          style={{ display: "block", marginBottom: 12 }}>
          这个计划还没生成过报告——下面这屏是**实时**统计，不是报告快照，也不是 0。
        </Typography.Text>
      ))}

      {/* ② 实时：缺陷 / 阻塞 / 跳过（阻塞/跳过只对功能用例存在，原始结论直数） */}
      {preview && (
        <div data-testid="plan-summary-facts" style={{ marginBottom: 12 }}>
          <Descriptions size="small" column={3}
            items={[
              { key: "bugs", label: "关联缺陷",
                children: <span data-testid="plan-summary-bugs">{preview.bug_count}</span> },
              { key: "blocked", label: "阻塞（功能）",
                children: <span data-testid="plan-summary-blocked">{preview.blocked}</span> },
              { key: "skipped", label: "跳过（功能）",
                children: <span data-testid="plan-summary-skipped">{preview.skipped}</span> },
            ]} />
        </div>
      )}

      {/* 分类型六桶（含 adb_case——事实面）：行序与桶内容整份照抄回包，不重排不合并 */}
      <Table<PlanPreviewTypeStat> size="small" rowKey="subject_type"
        dataSource={preview?.types ?? []} columns={typeCols} pagination={false}
        loading={preview === null && !error} />

      {preview && (
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
          <Typography.Text className="tp-text-sm" data-testid="plan-summary-envs">
            在用环境：{preview.env_ids.length === 0
              // 空列表 = 所有关联行都没覆盖环境（执行时各自沿用对象默认），不是「无环境」。
              ? ENV_INHERIT
              : preview.env_ids.map((id) =>
                canEnvRead ? (envs.find((e) => e.id === id)?.name ?? shortId(id)) : shortId(id)
              ).join("、")}
          </Typography.Text>
          {/* ③ 资源池：诚实占位，note 是后端原话，逐字上屏（原话是证据，不许翻译） */}
          <Typography.Text className="tp-text-sm" type="secondary"
            data-testid="plan-summary-pool-note">
            {preview.pool_note}
          </Typography.Text>
        </div>
      )}
      {preview && (
        <Typography.Text className="tp-text-sm tp-cardfoot-note" type="secondary">
          分类型是实时折叠（与 /status 同源）；「失败」率把功能用例的阻塞/跳过折进来
          （与报告口径同一份折算）。ADB 用例没有类型页签，但这一屏是事实面，照实分一行。
        </Typography.Text>
      )}
    </SectionCard>
  );
}
