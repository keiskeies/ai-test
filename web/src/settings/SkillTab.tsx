// Skills（§11.4.25）：目录同步 + 列表 + 启停 + 查看全文（Markdown）。
// 治理位 skill:manage 仅系统管理员。文件是真相源，页面上的「同步」才把差异搬进库；
// 解析失败逐文件报告，且绝不动库里同名行（报错≠删除）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, Input, Modal, Space, Tag, Tooltip, Typography, message,
} from "antd";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import DrawerShell from "../ui/DrawerShell";
import RowActions from "../ui/RowActions";
import ReactMarkdown from "react-markdown";
import { ImportOutlined, ReloadOutlined } from "../ui/icons";
import { get, post } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import ListPanel from "../ui/ListPanel";
import type { ColumnsType } from "antd/es/table";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { columnsScrollX } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";

interface Skill {
  id: string;
  name: string;
  description: string;
  source: string;
  allowed_tools: string[];
  enabled: boolean;
  synced_at: string | null;
}

interface SkillDetail extends Skill {
  body: string;
}

interface SyncReport {
  added: string[];
  updated: string[];
  removed: string[];
  unchanged: number;
  errors: { file: string; error: string }[];
  scanned_dir: string;
}

export default function SkillTab({ canManage }: { canManage: boolean }) {
  const [items, setItems] = useState<Skill[]>([]);
  // 本地过滤：目录同步本来就是全量返回，几十条量级，不必打服务端。
  const [kw, setKw] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  // D856：≤1439 收「最近同步」（170）。真浏览器四档两态实测（web/.tmp/r2ss-d856-final.json）：
  // 改前 1024 展开容器 830、表 900 差 70（勾选 72 + 名称 212 + allowed-tools 260 + 状态 90
  // + 最近同步 170 + 操作 96 = 900）。最近同步只是状态快照，窄屏让位后保底 730 =
  // 900 − 170，最窄 830 也过；宽屏回来列还在原处。
  const narrowCols = useNarrowColumns();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const out = await get<{ items: Skill[] }>("/skills");
      setItems(out.items);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function sync(): Promise<void> {
    setBusy("sync");
    try {
      const out = await post<SyncReport>("/skills/sync", {});
      setReport(out);
      const parts = [`新增 ${out.added.length}`, `变更 ${out.updated.length}`, `移除 ${out.removed.length}`];
      if (out.errors.length) message.warning("同步完成，但有 " + out.errors.length + " 个文件解析失败");
      else message.success("同步完成：" + parts.join(" · "));
      await load();
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  async function toggle(s: Skill, enabled: boolean): Promise<void> {
    setBusy("tg:" + s.id);
    try {
      await post("/skills/" + s.id + "/toggle", { enabled });
      await load();
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  async function open(s: Skill): Promise<void> {
    setBusy("get:" + s.id);
    try {
      setDetail(await get<SkillDetail>("/skills/" + s.id));
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  const columns: ColumnsType<Skill> = [
    {
      title: "名称", dataIndex: "name", key: "name",
      render: (v: string, s: Skill) => (
        <div>
          <Space size={6}>
            <Typography.Text strong>{v}</Typography.Text>
            <Tag>{s.source === "builtin" ? "目录" : s.source}</Tag>
          </Space>
          <div className="tp-text-sm" style={{ color: "var(--tp-color-text-secondary, #8c8c8c)", maxWidth: 560 }}>
            {s.description}
          </div>
        </div>
      ),
    },
    {
      title: "allowed-tools", dataIndex: "allowed_tools", key: "tools", width: 260,
      render: (v: string[]) => v.length
        ? <Space size={4} wrap>{v.map((t) => <Tag key={t} data-testid="skill-tool">{t}</Tag>)}</Space>
        : <Typography.Text type="secondary">不限</Typography.Text>,
    },
    {
      title: "状态", dataIndex: "enabled", key: "enabled", width: 90,
      render: (v: boolean) => <Badge data-testid="skill-state" data-state={v ? "on" : "off"}
        status={v ? "success" : "default"} text={v ? "启用" : "停用"} />,
    },
    {
      title: "最近同步", dataIndex: "synced_at", key: "synced", width: 170,
      render: (v: string | null) => <span className="tp-text-sm">{fmtTime(v) ?? "—"}</span>,
    },
    {
      title: "", key: "ops", width: 96, fixed: "right" as const,
      render: (_: unknown, s: Skill) => (
        <RowActions testId="skill-row-actions"
          primary={{ label: "查看", testId: "skill-view-" + s.id, disabled: busy === "get:" + s.id,
            onClick: () => void open(s) }}
          items={[{
            key: "toggle", label: s.enabled ? "停用" : "启用", testId: "skill-toggle-" + s.id,
            danger: s.enabled, disabled: !canManage,
            // 确认文案逐字沿用原 Popconfirm（含「Agent 也读不到」这句后果说明）：
            // 菜单项里塞不进 Popconfirm，但「停用要先确认」这条承诺不能跟着丢。
            onClick: () => Modal.confirm({
              centered: true,
              title: s.enabled ? "停用后不再进入系统提示，Agent 也读不到；确定？" : "重新启用这个 Skill？",
              okText: "确定", cancelText: "取消", okButtonProps: { danger: s.enabled },
              onOk: () => void toggle(s, !s.enabled),
            }),
          }]} />
      ),
    },
  ];

  // D856：收列在列设置之后、渲染之前；宽屏回来列还在原处。
  const shownColumns = narrowCols ? columns.filter((c) => c.key !== "synced") : columns;
  // 名称列地板 212 沿用原 900 的推导（900 − 勾选 72 − 其余定宽 616）；按当前列集现算，
  // 收掉「最近同步」后 72 + 616−170 + 212 = 730，不再写死一个不随列集缩的 900。
  const tableMinWidth = columnsScrollX(shownColumns, SELECT_COL_WIDTH, 212);

  const needle = kw.trim().toLowerCase();
  const shown = needle
    ? items.filter((x) => (x.name + " " + x.description).toLowerCase().includes(needle))
    : items;

  // 勾选列全站统一（2026-12-11）：关键词一变就清空勾选——被过滤掉的行不该留在批量条里。
  const sel = useRowSelect<Skill>({
    rows: shown, getId: (s) => s.id, testIdPrefix: "skill", resetKey: kw,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 批量启停：逐条走与行内同一个 /skills/{id}/toggle。
   *  没有「删除」这个批量口——Skill 行由目录同步产生，删文件后靠「同步」移除；
   *  也没有批量接口，所以串行发并逐条记账（同 shared/batchRun 的口径）。 */
  function batchToggle(enabled: boolean): void {
    const targets = shown.filter((s) => sel.selected.includes(s.id) && s.enabled !== enabled);
    if (!targets.length) {
      message.warning("所选里没有需要" + (enabled ? "启用" : "停用") + "的 Skill");
      return;
    }
    const doRun = async (): Promise<void> => {
      setBatchBusy(true);
      try {
        const res = await runEach(targets,
          (s) => post("/skills/" + s.id + "/toggle", { enabled }).then(() => undefined),
          (s) => s.id, (s) => s.name);
        announceBatch(res, enabled ? "已启用" : "已停用");
        sel.clear();
        await load();
      } finally { setBatchBusy(false); }
    };
    if (!enabled) {
      Modal.confirm({
        centered: true,
        title: "停用选中的 " + targets.length + " 个 Skill？",
        content: "停用后不再进入系统提示，Agent 也读不到。",
        okText: "停用", cancelText: "取消", okButtonProps: { danger: true },
        onOk: doRun,
      });
      return;
    }
    void doRun();
  }

  return (
    <>
      {/* 与「接口管理」同一套版式：工具栏（左筛选 / 右动作）+ 表 + 卡底脚注。 */}
      <ListPanel toolbar={
        <div className="tp-filterbar">
          <div className="tp-filterbar-main">
            <Input.Search allowClear data-testid="skill-filter" placeholder="按名称 / 描述过滤"
              style={{ width: 300 }} value={kw} onChange={(e) => setKw(e.target.value)} />
          </div>
          <div className="tp-filterbar-actions">
            <Tooltip title="刷新">
              <Button icon={<ReloadOutlined />} aria-label="刷新" data-testid="skill-reload"
                onClick={() => void load()} />
            </Tooltip>
            <Button type="primary" icon={<ImportOutlined />} data-testid="skill-sync" loading={busy === "sync"}
              disabled={!canManage} onClick={() => void sync()}>同步 skills 目录</Button>
          </div>
        </div>
      }>
      {report ? (
        <Alert type={report.errors.length ? "warning" : "success"} showIcon data-testid="skill-sync-report"
          closable onClose={() => setReport(null)}
          message={`同步报告：新增 ${report.added.length} · 变更 ${report.updated.length} · 移除 ${report.removed.length} · 未变 ${report.unchanged}`}
          description={(
            <div className="tp-text-sm">
              <div data-testid="skill-sync-dir">目录：{report.scanned_dir}</div>
              {report.added.length ? <div>新增：{report.added.join("、")}</div> : null}
              {report.updated.length ? <div>变更：{report.updated.join("、")}</div> : null}
              {report.removed.length ? <div>移除：{report.removed.join("、")}</div> : null}
              {report.errors.map((e) => (
                <div key={e.file} data-testid="skill-sync-error" style={{ color: "var(--tp-color-error, #cf1322)" }}>
                  {e.file}：{e.error}
                </div>
              ))}
            </div>
          )} />
      ) : null}
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没管理位时勾选列照常出现，动作退化为
          真能用的「导出所选」（行内启停对无管理位也是置灰，所以这里不摆一个点了就 403 的钮）。 */}
      {failed ? (
        <div style={{ padding: 12 }}>
          <Alert type="error" showIcon data-testid="skill-load-failed"
            message="没取到 Skills 列表" description="可能是网络/服务故障，稍后重试；本页仅系统管理员可读。" />
        </div>
      ) : (
        <AdminTable<Skill> rowKey="id" loading={loading} testId="skill-table"
          tableMinWidth={tableMinWidth} rowSelection={sel.rowSelection} columns={shownColumns} dataSource={shown}
          batchMenu={rowSelBatch(sel.bulk, canManage
            ? [
              { key: "enable", label: "批量启用", testId: "skill-batch-enable", onClick: () => batchToggle(true) },
              { key: "disable", label: "批量停用", danger: true, testId: "skill-batch-disable", onClick: () => batchToggle(false) },
            ]
            : [{
              key: "export", label: "导出所选", testId: "skill-batch-export",
              onClick: () => exportRowsCsv(shown.filter((s) => sel.selected.includes(s.id)), columns, "Skills"),
            }], "skill-batch-bar", batchBusy)}
          cardFooter={(
            <div className="tp-cardfoot">
              <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
                共 {shown.length} 个 Skill · 系统提示只带清单，正文由 Agent 按需 read_skill 读取
              </Typography.Text>
            </div>
          )}
          locale={{ emptyText: kw
            ? "没有匹配的 Skill（清空关键词看全部）"
            : "还没有 Skill。把 SKILL.md 放进 backend/skills/<name>/ 后点「同步 skills 目录」。" }} />
      )}
      </ListPanel>

      <DrawerShell open={detail !== null} title={"Skill · " + (detail?.name ?? "")}
        data-testid="skill-drawer" onClose={() => setDetail(null)} destroyOnHidden>
        {detail ? (
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <Typography.Text type="secondary">{detail.description}</Typography.Text>
            <Space size={6} wrap>
              <Typography.Text className="tp-text-sm">allowed-tools：</Typography.Text>
              {detail.allowed_tools.length
                ? detail.allowed_tools.map((t) => <Tag key={t}>{t}</Tag>)
                : <Tag>不限</Tag>}
            </Space>
            <div data-testid="skill-body" className="tp-skill-md">
              <ReactMarkdown>{detail.body}</ReactMarkdown>
            </div>
          </Space>
        ) : null}
      </DrawerShell>
    </>
  );
}
