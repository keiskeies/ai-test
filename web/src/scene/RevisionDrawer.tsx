// 场景变更历史抽屉（D262）：打开时按需拉一页，最新在前，「加载更多」按 cursor 续取。
// 后端只回摘要（variables 键名 / step_graph 步骤数），所以这里也绝不拼出原文——
// 历史是追责面，不是敏感值的第二份拷贝。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Empty, List, Select, Space, Spin, Tag, Typography } from "antd";
import DrawerShell from "../ui/DrawerShell";
import EmptyState from "../ui/EmptyState";
import { sceneApi, type ScenarioRevisionDiffOut, type ScenarioRevisionRow } from "../api/scene";
import { fmtTime } from "../shared/timefmt";

/** 后端 changed[].field 的展示名；未知字段原样露 key（不吞事实，也不假装认识它）。 */
const FIELD_LABELS: Record<string, string> = {
  name: "名称",
  priority: "优先级",
  module_id: "模块",
  fail_fast: "失败即停",
  max_runtime_ms: "执行超时",
  env_id: "环境",
  project_public: "公开范围",
  step_graph: "步骤",
  variables: "变量",
  common_assertions: "公共断言",
};

function fmtValue(field: string, v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (field === "step_graph" && typeof v === "object") {
    return String((v as { step_count?: number }).step_count ?? 0) + " 步";
  }
  if (field === "variables" && typeof v === "object") {
    const keys = (v as { keys?: string[] }).keys ?? [];
    return keys.length ? keys.join("、") : "（无）";
  }
  if (field === "common_assertions" && typeof v === "object") {
    return String((v as { count?: number }).count ?? 0) + " 条";
  }
  if (typeof v === "boolean") return v ? "是" : "否";
  return String(v);
}

export interface RevisionDrawerProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  scenarioId: string;
}

export default function RevisionDrawer({ open, onClose, projectId, scenarioId }: RevisionDrawerProps) {
  const [rows, setRows] = useState<ScenarioRevisionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  // D694（缺口 B3）：版本对比——选两个版本，合并区间流水的字段级 before/after。
  const [leftV, setLeftV] = useState<number | null>(null);
  const [rightV, setRightV] = useState<number | null>(null);
  const [diff, setDiff] = useState<ScenarioRevisionDiffOut | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffErr, setDiffErr] = useState<string | null>(null);

  const load = useCallback(async (next?: string) => {
    setLoading(true);
    setError(null);
    try {
      const page = await sceneApi.revisions(projectId, scenarioId,
        next ? { cursor: next } : undefined);
      // 翻页是追加，首屏是替换：重开抽屉不能把上一次场景的历史残留进来。
      setRows((prev) => (next ? [...prev, ...page.items] : page.items));
      setCursor(page.next_cursor ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "变更历史没取到");
    } finally {
      setLoading(false);
    }
  }, [projectId, scenarioId]);

  useEffect(() => {
    if (!open) return;
    setRows([]);
    setCursor(null);
    setLeftV(null); setRightV(null); setDiff(null); setDiffErr(null);
    void load();
  }, [open, load]);

  // D694（缺口 B3）：对比两个版本。版本选项来自已加载的历史行（最新在前）。
  async function doDiff() {
    if (leftV == null || rightV == null || diffBusy) return;
    setDiffBusy(true); setDiffErr(null); setDiff(null);
    try {
      const out = await sceneApi.revisionDiff(projectId, scenarioId, leftV, rightV);
      setDiff(out);
    } catch (e) {
      setDiffErr(e instanceof Error ? e.message : "版本对比失败");
    } finally {
      setDiffBusy(false);
    }
  }

  const versionOptions = rows.map((r) => ({ value: r.version, label: "v" + r.version }));

  return (
    <DrawerShell data-testid="scene-revisions-drawer" title="变更历史"
      open={open} onClose={onClose} destroyOnHidden>
      {error ? (
        <Alert type="error" showIcon data-testid="scene-revisions-failed"
          message="变更历史没取到" description={error}
          action={<Button size="small" data-testid="scene-revisions-retry"
            onClick={() => void load(cursor ?? undefined)}>重试</Button>} />
      ) : loading && rows.length === 0 ? (
        <Spin data-testid="scene-revisions-loading" style={{ display: "block", margin: "20vh auto" }} />
      ) : rows.length === 0 ? (
        <EmptyState compact testId="scene-revisions-empty" title="还没有变更记录——场景创建后没有保存过修改" />
      ) : (
        <>
          {/* D694（缺口 B3）：版本对比——选两个版本看区间内字段级变化。 */}
          <div data-testid="scene-revision-diff" style={{ marginBottom: 12 }}>
            <Space size={8} wrap>
              <Select size="small" style={{ width: 110 }} placeholder="左版本" value={leftV}
                options={versionOptions} data-testid="scene-revision-diff-left"
                onChange={(v) => setLeftV(v ?? null)} />
              <Typography.Text type="secondary">→</Typography.Text>
              <Select size="small" style={{ width: 110 }} placeholder="右版本" value={rightV}
                options={versionOptions} data-testid="scene-revision-diff-right"
                onChange={(v) => setRightV(v ?? null)} />
              <Button size="small" type="primary" loading={diffBusy}
                disabled={leftV == null || rightV == null}
                data-testid="scene-revision-diff-go" onClick={() => void doDiff()}>对比</Button>
            </Space>
            {diffErr ? (
              <Alert type="error" showIcon data-testid="scene-revision-diff-error"
                message={diffErr} style={{ marginTop: 8 }} />
            ) : diff ? (
              diff.fields.length === 0 ? (
                <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block", marginTop: 8 }}
                  data-testid="scene-revision-diff-empty">
                  这两个版本之间没有字段变化
                </Typography.Text>
              ) : (
                <div style={{ marginTop: 8 }} data-testid="scene-revision-diff-fields">
                  {diff.fields.map((f) => (
                    <div key={f.field} className="tp-text-sm">
                      <Typography.Text strong>{FIELD_LABELS[f.field] ?? f.field}</Typography.Text>
                      {": "}
                      <Typography.Text delete>{fmtValue(f.field, f.before)}</Typography.Text>
                      {" → "}
                      <Typography.Text>{fmtValue(f.field, f.after)}</Typography.Text>
                    </div>
                  ))}
                </div>
              )
            ) : null}
          </div>
          <List data-testid="scene-revisions-list" size="small" split
            dataSource={rows}
            renderItem={(r) => (
              <List.Item data-testid="scene-revision-row" key={r.id}>
                <Space direction="vertical" size={4} style={{ width: "100%" }}>
                  <Space size={8} wrap>
                    <Tag color="blue">v{r.version}</Tag>
                    <Typography.Text strong>{r.actor_name ?? "未知用户"}</Typography.Text>
                    <Typography.Text type="secondary" className="tp-text-sm">
                      {fmtTime(r.created_at) ?? "—"}
                    </Typography.Text>
                  </Space>
                  {r.changed.length === 0 ? (
                    <Typography.Text type="secondary" className="tp-text-sm">
                      本次保存只推进了版本，没有字段变化
                    </Typography.Text>
                  ) : (
                    <div>
                      {r.changed.map((c) => (
                        <div key={c.field} className="tp-text-sm">
                          <Typography.Text strong>{FIELD_LABELS[c.field] ?? c.field}</Typography.Text>
                          {": "}
                          <Typography.Text delete>{fmtValue(c.field, c.before)}</Typography.Text>
                          {" → "}
                          <Typography.Text>{fmtValue(c.field, c.after)}</Typography.Text>
                        </div>
                      ))}
                    </div>
                  )}
                </Space>
              </List.Item>
            )} />
          {cursor && (
            <Button block type="link" data-testid="scene-revisions-more" disabled={loading}
              style={{ marginTop: 8 }} onClick={() => void load(cursor)}>
              {loading ? "加载中…" : "加载更早的记录"}
            </Button>
          )}
        </>
      )}
    </DrawerShell>
  );
}
