// G09 历史快照页签（计划 5.3）：快照是**算好的账本**，读取端永不再算（快照 payload 自包含：
// 定义副本 + 渲染数据 + 口径版本）。这里只做三件事：列表（带口径版本/定义存活性诚实标注）、
// 回放（payload.data 直接喂 ReportChartTable，零取数）、对比（后端 diff + notes 原样上屏）。
//
// 诚实条款：
// · caliber_version ≠ 当前目录口径 → 标「旧口径」；definition_alive=false → 标「定义已删」
//   （列表字段后端就下发，不用前端猜）；
// · 对比 diff 里率值 null = 任一侧未采集，「没测过 ≠ 测出 0」，差值画「—」不算数；
// · 生成/删除是 analysis:update，且后端限「生成人本人或管理员」——列表没有该标记，前端
//   不装知道，按钮照画，403 由 client.ts 如实 toast。
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Button, Select, Space, Spin, Table, Tag, Typography, message } from "antd";
import EmptyState from "../../ui/EmptyState";
import RowActions from "../../ui/RowActions";
import { SkeletonTable } from "../../ui/Skeleton";
import { DeleteOutlined, ReloadOutlined } from "../../ui/icons";
import { fmtTime } from "../../shared/timefmt";
import { analysisApi, type SnapshotCompareOut, type SnapshotItem, type SnapshotOut } from "../../api/analysis";
import type { CatalogMeasure, ReportChartType, ReportDataOut } from "../../api/analysis";

const ReportChartTable = lazy(() => import("./ReportChartTable"));

/** payload → ReportDataOut 形状（回放零取数：账本里存什么就画什么）。 */
function replayData(snap: SnapshotOut): ReportDataOut | null {
  const d = snap.payload.data;
  if (!d) return null;
  return {
    project_id: snap.project_id ?? "", definition_id: snap.definition_id, dataset: "",
    x_field: d.x_field ?? "", x_granularity: d.x_granularity ?? null,
    measures: (d.measures ?? []) as CatalogMeasure[], rows: d.rows ?? [],
    scanned: d.scanned ?? 0, days: snap.payload.definition?.days ?? null,
    caliber_version: snap.payload.caliber_version ?? snap.caliber_version,
    note: "", // 快照没有"当场降级"一说；账本缺 data 段走上方诚实条，不编 note
  };
}

export default function HistoryTab({
  projectId, currentCaliber, testId,
}: {
  projectId: string;
  /** /report-catalog 的 caliber_version，用来标「旧口径」；没取到时为空串（不标不装）。 */
  currentCaliber: string;
  testId: string;
}) {
  const [items, setItems] = useState<SnapshotItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [replay, setReplay] = useState<SnapshotOut | null>(null);
  const [replayFailed, setReplayFailed] = useState(false);
  const [compare, setCompare] = useState<SnapshotCompareOut | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const out = await analysisApi.snapshotList(projectId);
      setItems(out.items ?? []);
    } catch {
      setItems([]); setFailed(true); // client.ts 已 toast；这里只画「没取到 ≠ 没有」
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  async function openReplay(id: string) {
    setReplayFailed(false);
    try {
      setReplay(await analysisApi.snapshotGet(projectId, id));
      setCompare(null);
    } catch {
      setReplay(null); setReplayFailed(true);
    }
  }

  async function doCompare() {
    if (picked.length !== 2) return;
    try {
      setCompare(await analysisApi.snapshotCompare(projectId, picked[0], picked[1]));
      setReplay(null);
    } catch {
      setCompare(null); // toast 已报，选中的两条留着让用户换一对
    }
  }

  async function del(id: string) {
    await analysisApi.snapshotDelete(projectId, id);
    setItems((xs) => xs.filter((x) => x.id !== id));
    if (replay?.id === id) setReplay(null);
    message.success("快照已删除（只删这一份账，不碰定义）");
  }

  const measureLabel = (key: string): string => {
    const ms = (replay?.payload.data?.measures ?? compare?.left.payload.data?.measures
      ?? compare?.right.payload.data?.measures ?? []) as CatalogMeasure[];
    return ms.find((m) => m.key === key)?.label ?? key;
  };

  const replayChartType: ReportChartType = replay?.payload.definition?.chart_type ?? "table";

  return (
    <div data-testid={testId}>
      <Space wrap style={{ marginBottom: "var(--tp-gap-sm)" }}>
        <Button icon={<ReloadOutlined />} onClick={() => void load()} data-testid={testId + "-reload"}>刷新</Button>
        <Select
          mode="multiple" allowClear style={{ minWidth: 260 }} placeholder="勾两份对比"
          data-testid={testId + "-pick"} value={picked}
          maxTagCount={2}
          options={items.map((s) => ({ value: s.id, label: s.name + " · " + (fmtTime(s.created_at, { seconds: false }) ?? "—") }))}
          onChange={(v: string[]) => setPicked(v.slice(-2))} />
        <Button onClick={() => void doCompare()} disabled={picked.length !== 2} data-testid={testId + "-compare"}>
          对比
        </Button>
      </Space>

      {failed ? (
        <div className="tp-cardfoot-strip" data-testid={testId + "-failed"}>
          <Typography.Text type="secondary" className="tp-text-sm">
            快照列表未加载（本次请求失败）——下表为空不是「没有快照」
          </Typography.Text>
        </div>
      ) : loading ? (
        <SkeletonTable testId={testId + "-skeleton"} rows={4} />
      ) : items.length === 0 ? (
        <EmptyState testId={testId + "-empty"}
          variant="first" title="还没有历史快照"
          desc="快照存的是那一刻算好的值，之后数据怎么变它都不变。生成入口在报表列表的行操作里。"
          primary={<Button onClick={() => void load()} data-testid={testId + "-empty-reload"}>刷新</Button>} />
      ) : (
        <Table<SnapshotItem> size="small" rowKey="id" data-testid={testId + "-table"}
          pagination={false} dataSource={items}
          columns={[
            { title: "名称", dataIndex: "name", key: "name" },
            { title: "生成时间", key: "ca", width: 170,
              render: (_, r) => fmtTime(r.created_at, { seconds: false }) ?? "—" },
            { title: "口径", key: "cal", width: 130, render: (_, r) => (
              currentCaliber !== "" && r.caliber_version !== currentCaliber ? (
                <Tag color="gold" data-testid={testId + "-stale-" + r.id}>旧口径 {r.caliber_version}</Tag>
              ) : <Tag data-testid={testId + "-cal-" + r.id}>{r.caliber_version}</Tag>) },
            { title: "定义", key: "alive", width: 100, render: (_, r) => (
              r.definition_alive ? <Tag>在</Tag>
                : <Tag color="volcano" data-testid={testId + "-gone-" + r.id}>定义已删</Tag>) },
            { key: "ops", title: "操作", width: 120, render: (_, r) => (
              <RowActions testId={testId + "-ops-" + r.id}
                primary={{ label: "回放", onClick: () => void openReplay(r.id), testId: testId + "-replay-" + r.id }}
                items={[{ key: "del", label: "删除", danger: true, separatorBefore: true,
                  onClick: () => void del(r.id) }]} />) },
          ]} />
      )}

      {picked.length === 2 ? (
        <div style={{ marginTop: "var(--tp-gap-sm)" }}>
          {compare ? (
            <div data-testid={testId + "-diff"}>
              <Typography.Text strong>
                对比：{compare.left.name}（{fmtTime(compare.left.created_at, { seconds: false }) ?? "—"}）
                vs {compare.right.name}（{fmtTime(compare.right.created_at, { seconds: false }) ?? "—"}）
              </Typography.Text>
              {compare.notes.map((n, i) => (
                <div key={i}>
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-diff-note-" + i}>{n}</Typography.Text>
                </div>
              ))}
              <Table size="small" rowKey="row" data-testid={testId + "-diff-table"} pagination={false}
                dataSource={Object.entries(compare.diff).map(([row, cols]) => ({ row, ...cols }))}
                columns={[
                  { title: "行", dataIndex: "row", key: "row" },
                  ...Object.keys(compare.diff[Object.keys(compare.diff)[0]] ?? {}).map((mk) => ({
                    title: "Δ " + measureLabel(mk), key: mk,
                    // null 差值 = 任一侧未采集（后端同款条款），画「—」不做减法。
                    render: (_: unknown, rec: Record<string, unknown>) => (
                      <span data-testid={testId + "-diff-" + String(rec.row) + "-" + mk}>
                        {rec[mk] == null ? "—" : (Number(rec[mk]) > 0 ? "+" : "") + String(rec[mk])}
                      </span>),
                  })),
                ]} />
            </div>
          ) : (
            <Typography.Text type="secondary" className="tp-text-sm">已勾两份，点「对比」看逐行差值</Typography.Text>
          )}
        </div>
      ) : null}

      {replayFailed ? (
        <div className="tp-cardfoot-strip" data-testid={testId + "-replay-failed"}>
          <Typography.Text type="secondary" className="tp-text-sm">
            快照详情未加载（本次请求失败）——不是这份快照没有数据
          </Typography.Text>
        </div>
      ) : replay ? (
        <div style={{ marginTop: "var(--tp-gap-sm)" }} data-testid={testId + "-replay-" + replay.id + "-body"}>
          <Space wrap style={{ marginBottom: "var(--tp-gap-xs)" }}>
            <Typography.Text strong>{replay.name}</Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm">
              账本存于 {fmtTime(replay.created_at, { seconds: false }) ?? "—"} ·
              口径 {replay.caliber_version} · 扫描 {replay.payload.data?.scanned ?? "—"} 行（回放不再查库）
            </Typography.Text>
            <Button size="small" onClick={() => setReplay(null)} data-testid={testId + "-replay-close"}>收起</Button>
          </Space>
          {(() => {
            const data = replayData(replay);
            if (!data) {
              return (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-replay-nodata"}>
                  这份快照的账本里没有数据段（旧版本存的账），回放不出图——不是数据为 0
                </Typography.Text>
              );
            }
            return (
              <Suspense fallback={<Spin style={{ display: "block", margin: "16px auto" }} />}>
                <ReportChartTable data={data} chartType={replayChartType} testId={testId + "-replay-view"}
                  emptyPrimary={
                    <Button onClick={() => setReplay(null)}>收起这份回放</Button>
                  } />
              </Suspense>
            );
          })()}
        </div>
      ) : null}

    </div>
  );
}
