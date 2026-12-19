// 场景批量引用导入弹窗（0140，对齐 MS ImportApiScenario 的「导入引用/多选列表」语义）。
//
// 【它在做什么】把「场景 / 接口用例」作为引用步骤（kind=scenario / api_case，带 ref 指针）
// 追加到**多个**目标场景，逐目标回报新增/跳过/冲突（后端 scenario_ref_import）。
// 与场景列表的 JSON 导入（scenario_import）不是同一件事：那是回灌本平台导出快照建新场景，
// 这里是往已有场景的画布里加引用步骤（沿用场景编辑器/资产树的同一套引用模型）。
//
// 诚实口径：
// · 三种取数状态分开说：加载中 / 没取到（EmptyState error + 重试）/ 取到但为空（说明怎么创建）；
// · 重复引用由后端跳过并在 conflicts 里逐条说明，弹窗原样上屏，不把跳过说成新增；
// · 只发当前选中的来源；无权限（403）由 client 弹原话，这里同时把错误原话留在弹窗里。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Checkbox, Space, Spin, Tag, Typography } from "antd";
import { sceneApi, type ScenarioRefImportOut, type ScenarioRefImportSource } from "../api/scene";
import { apiCaseViewApi } from "../api/apiCase";
import EmptyState from "../ui/EmptyState";
import ModalShell from "../ui/ModalShell";
import ScrollArea from "../ui/ScrollArea";

export interface SceneRefImportTarget {
  id: string;
  name: string;
}

interface SourceRow {
  key: string;            // `${kind}:${id}`（勾选集合的主键）
  kind: ScenarioRefImportSource["kind"];
  id: string;
  name: string;
}

// 来源类型展示名：两值闭合联合（后端 ScenarioRefSourceIn.kind 的 Literal），不是可扩展枚举。
const SOURCE_KIND_LABEL: Record<ScenarioRefImportSource["kind"], string> = {
  scenario: "场景",
  api_case: "接口用例",
};

export interface SceneRefImportModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** 目标场景清单（由调用方从列表勾选/单行带进来）；为空时禁用提交并明说。 */
  targets: SceneRefImportTarget[];
  /** 成功回执（调用方据此刷新目标场景列表）。 */
  onImported?: (out: ScenarioRefImportOut) => void;
}

export default function SceneRefImportModal({
  open, onClose, projectId, targets, onImported,
}: SceneRefImportModalProps) {
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [loadState, setLoadState] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ScenarioRefImportOut | null>(null);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const loadSources = useCallback(async () => {
    setLoadState("loading");
    try {
      const [scenarios, cases] = await Promise.all([
        sceneApi.list({ project_id: projectId, current: 1, size: 200, recycled: false }),
        apiCaseViewApi.list({ project_id: projectId, current: 1, size: 200 }),
      ]);
      const rows: SourceRow[] = [
        ...scenarios.items
          .filter((s) => s.status === "normal")
          .map((s) => ({ key: "scenario:" + s.id, kind: "scenario" as const,
            id: s.id, name: s.name })),
        ...cases.items.map((c) => ({ key: "api_case:" + c.id, kind: "api_case" as const,
          id: c.id, name: c.name })),
      ];
      setSources(rows);
      setLoadState("ok");
    } catch {
      setSources([]);
      setLoadState("error");
    }
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    setSelected([]);
    setResult(null);
    setSubmitErr(null);
    setBusy(false);
    void loadSources();
  }, [open, loadSources]);

  const toggle = (key: string, checked: boolean) => {
    setSelected((prev) => (checked ? [...new Set([...prev, key])] : prev.filter((k) => k !== key)));
  };

  async function submit(): Promise<void> {
    if (busy || selected.length === 0 || targets.length === 0) return;
    setBusy(true); setSubmitErr(null);
    try {
      const byKey = new Map(sources.map((s) => [s.key, s]));
      const picked: ScenarioRefImportSource[] = selected
        .map((k) => byKey.get(k))
        .filter((s): s is SourceRow => !!s)
        .map((s) => ({ kind: s.kind, id: s.id }));
      const out = await sceneApi.refImport({
        project_id: projectId,
        target_ids: targets.map((t) => t.id),
        sources: picked,
      });
      setResult(out);
      onImported?.(out);
    } catch (e) {
      setSubmitErr(e instanceof Error ? e.message : "导入请求没有送达");
    } finally {
      setBusy(false);
    }
  }

  const submitDisabled = busy || selected.length === 0 || targets.length === 0;

  return (
    <ModalShell
      open={open} onCancel={onClose} size="lg" title="批量引用导入"
      desc="把场景 / 接口用例作为引用步骤追加到目标场景（重复引用会跳过并逐条说明）"
      data-testid="scene-ref-import-modal"
      footer={(
        <Space>
          <Button data-testid="scene-ref-import-cancel" disabled={busy} onClick={onClose}>关闭</Button>
          <Button type="primary" data-testid="scene-ref-import-submit" loading={busy}
            disabled={submitDisabled} onClick={() => void submit()}>导入引用</Button>
        </Space>
      )}
    >
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {targets.length === 0 ? (
          <Alert type="warning" showIcon data-testid="scene-ref-import-no-targets"
            message="还没有选择目标场景：请先在场景列表勾选要导入的目标场景" />
        ) : (
          <div data-testid="scene-ref-import-targets">
            <Typography.Text strong>目标场景（{targets.length}）</Typography.Text>
            <div style={{ marginTop: 4 }}>
              <Space size={4} wrap>
                {targets.map((t) => (
                  <Tag key={t.id} data-testid={"scene-ref-import-target-" + t.id}>{t.name}</Tag>
                ))}
              </Space>
            </div>
          </div>
        )}

        <div>
          <Space size={8} style={{ marginBottom: 4 }}>
            <Typography.Text strong>引用来源</Typography.Text>
            {loadState === "ok" && sources.length > 0 && (
              <>
                <Typography.Text type="secondary" className="tp-text-sm">
                  已选 {selected.length} / 共 {sources.length}
                </Typography.Text>
                <Button size="small" type="link" data-testid="scene-ref-import-select-all"
                  onClick={() => setSelected(sources.map((s) => s.key))}>全选</Button>
                <Button size="small" type="link" data-testid="scene-ref-import-clear"
                  onClick={() => setSelected([])}>清空</Button>
              </>
            )}
          </Space>
          {loadState === "loading" || loadState === "idle" ? (
            <Spin data-testid="scene-ref-import-loading" />
          ) : loadState === "error" ? (
            <EmptyState variant="error" compact testId="scene-ref-import-load-failed"
              title="引用来源没取到"
              desc="场景与接口用例清单本次请求失败，不代表项目里没有"
              primary={(
                <Button size="small" data-testid="scene-ref-import-retry"
                  onClick={() => void loadSources()}>重试</Button>
              )} />
          ) : sources.length === 0 ? (
            <EmptyState variant="first" compact testId="scene-ref-import-empty"
              title="项目里还没有可引用的场景或接口用例"
              desc="先在场景列表或接口管理里创建场景/用例，再回来导入引用" />
          ) : (
            <ScrollArea maxHeight={260} label="可引用的场景与接口用例" testId="scene-ref-import-sources">
              {sources.map((s) => (
                <div key={s.key} style={{ padding: "4px 0" }}>
                  <Checkbox data-testid={"scene-ref-src-" + s.kind + "-" + s.id}
                    checked={selected.includes(s.key)}
                    onChange={(e) => toggle(s.key, e.target.checked)}>
                    <Tag>{SOURCE_KIND_LABEL[s.kind]}</Tag>
                    <span>{s.name}</span>
                    <Typography.Text type="secondary" className="tp-text-xs" style={{ marginLeft: 8 }}>
                      {s.id}
                    </Typography.Text>
                  </Checkbox>
                </div>
              ))}
            </ScrollArea>
          )}
        </div>

        {submitErr && (
          <Alert type="error" showIcon data-testid="scene-ref-import-error"
            message="导入没有完成" description={submitErr} />
        )}

        {result && (
          <div data-testid="scene-ref-import-result">
            {result.source_errors.length > 0 && (
              <Alert type="warning" showIcon data-testid="scene-ref-import-source-errors"
                message="部分来源无法导入"
                description={(
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {result.source_errors.map((m, i) => <li key={i}>{m}</li>)}
                  </ul>
                )} style={{ marginBottom: 8 }} />
            )}
            <Typography.Text type="secondary" className="tp-text-sm">
              本次共新增 {result.added_total} 条引用，跳过 {result.skipped_total} 条（逐目标明细见下）
            </Typography.Text>
            <div style={{ marginTop: 6 }}>
              {result.results.map((r) => (
                <div key={r.target_id} data-testid={"scene-ref-import-result-" + r.target_id}
                  style={{ padding: "6px 0", borderBottom: "1px solid var(--tp-border)" }}>
                  <Space size={8} wrap>
                    <Tag color={r.ok ? "green" : "red"}>{r.ok ? "成功" : "未导入"}</Tag>
                    <Typography.Text strong>{r.target_name ?? r.target_id}</Typography.Text>
                    {r.version != null && <span>新版本 v{r.version}</span>}
                    <span>新增 {r.added} · 跳过 {r.skipped}</span>
                  </Space>
                  {r.message && (
                    <div><Typography.Text type="danger" className="tp-text-sm">{r.message}</Typography.Text></div>
                  )}
                  {r.conflicts.length > 0 && (
                    <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                      {r.conflicts.map((m, i) => (
                        <li key={i}><Typography.Text className="tp-text-sm">{m}</Typography.Text></li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Space>
    </ModalShell>
  );
}
