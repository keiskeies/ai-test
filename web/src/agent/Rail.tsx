// 右栏信息卡（2026-12-04 从 bench.tsx 搬出并补齐）。
//
// 口径没有变过：这里每一个数都从事件流或本页的状态里读，拿不到就不画那一行。
// 参考图那种「+13,801 −52,158」「子智能体」「后台进程」本仓库后端一个都不产
// （没有 diff 统计、没有子代理、没有常驻进程表），照抄就是三块假面板，整块不做。
import { Typography } from "antd";
import type { ReactNode } from "react";
import { FolderOutlined, LayersOutlined, SparklesOutlined, ToolOutlined } from "../ui/icons";
import { fmtTime } from "../shared/timefmt";
import { tpv } from "../theme";
import { producedHref, producedLabel } from "./sidepanel";
import type { ProducedRef, TurnStat } from "./sidepanel";

const MODE_TEXT: Record<string, string> = { PLAN: "只读（PLAN）", ASK: "询问（ASK）", FULL: "全自动（FULL）" };
const THINK_TEXT: Record<string, string> = { off: "关闭", low: "低", medium: "中", high: "高" };

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="tpw-rail-row">
      <span className="tpw-rail-k">{k}</span>
      <span className={"tpw-rail-v" + (mono ? " tp-mono" : "")}>{v}</span>
    </div>
  );
}

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="tpw-rail-sec">
      <div className="tpw-rail-title">{icon}<span>{title}</span></div>
      {children}
    </div>
  );
}

export default function Rail({ stat, produced, projectName, mode, thinking, modelLabel, sessionId, modelsFailed, showWriteHint }: {
  stat: TurnStat;
  produced: ProducedRef[];
  projectName: string;
  mode: string;
  thinking: string;
  /** null = 没选具体模型，走平台默认（后端自己定）；这里如实说，不猜一个名字。 */
  modelLabel: string | null;
  sessionId: string | null;
  /** 模型列表**取数失败**（不是 403 无权限）——两种空的原因不同，话也不同。 */
  modelsFailed: boolean;
  showWriteHint: boolean;
}) {
  return (
    <aside className="tpw-rail" data-testid="bench-side">
      <Section icon={<ToolOutlined />} title="执行统计">
        <div data-testid="bench-side-progress" className="tp-rail-body">
          <div>工具调用 <span className="tp-mono">{stat.toolCalls}</span> 次
            {stat.toolFails > 0 && <Typography.Text type="danger"> · 失败 {stat.toolFails}</Typography.Text>}
          </div>
          <div className="tp-mono tp-text-sm" style={{ color: tpv.text[2] }}>
            tokens 入 {stat.inputTokens} / 出 {stat.outputTokens}
          </div>
          {/* 没有带 ts 的信封就画「—」：拿当前时间冒充「最近更新」是编一个没拿到的读数 */}
          <div className="tp-text-sm" style={{ color: tpv.text[3] }}>
            更新于 {fmtTime(stat.lastTs, { seconds: false }) ?? "—"}
          </div>
        </div>
      </Section>

      <Section icon={<LayersOutlined />} title="环境信息">
        <Row k="项目" v={projectName} />
        <Row k="模式" v={MODE_TEXT[mode] ?? mode} />
        <Row k="思考" v={THINK_TEXT[thinking] ?? thinking} />
        <Row k="模型" v={modelLabel ?? "平台默认模型"} />
        <Row k="会话" v={sessionId ? sessionId.slice(0, 8) : "未创建（首条消息时建）"} mono />
      </Section>

      <Section icon={<FolderOutlined />} title="产出">
        {produced.length === 0 ? (
          // 空态说清「为什么空」：只读档确实一个资源都不该动。
          <Typography.Text data-testid="bench-side-produced-empty" type="secondary" className="tp-text-sm">
            这次会话 pilot 还没改动任何资源
          </Typography.Text>
        ) : (
          <div data-testid="bench-side-produced" className="tp-rail-body">
            {produced.map((r) => {
              const href = producedHref(r.kind, r.id);
              const line = `${producedLabel(r.kind)} · ${r.name}`;
              return (
                <div key={r.kind + ":" + r.id} className="tpw-rail-item tp-text-md">
                  {href
                    ? <a href={href}>{line}</a>
                    : <Typography.Text type="secondary">{line}</Typography.Text>}
                </div>
              );
            })}
          </div>
        )}
      </Section>

      {modelsFailed && (
        <Typography.Text type="danger" data-testid="bench-model-unavailable" className="tp-text-sm">
          模型列表没取到（不是没有权限），本次会话用平台默认模型 · 刷新本页可重试
        </Typography.Text>
      )}
      {showWriteHint && (
        <div className="tpw-rail-note" data-testid="bench-rail-note">
          <SparklesOutlined />
          <span>提示：写类操作会真实保存，试验请用演示项目。</span>
        </div>
      )}
    </aside>
  );
}
