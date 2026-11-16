// Ctrl+K 全局快捷查找（T22，§11.4.19/R51；1C T12/R109 扩五路）：居中浮层 640，
// 五路分组（定义/用例/场景/元素/UI 用例），↑↓ 移动焦点、Enter 直达详情、Esc 关闭。
// 数据源是后端 search_assets——前端不装假结果：每组空了说「无匹配」，五路全空一块「没有匹配」。
// 键盘导航自绘（不用 antd Select 的 a11y 隐藏副本，e2e 测过它会骗人）。
// Enter 落点映射在 ../ui/paletteNav（纯函数，vitest 钉着「每个 kind 都有落点」）。
import { useEffect, useMemo, useRef, useState } from "react";
import { Empty, Input, Spin, Tag, Typography, type InputRef } from "antd";
import { useNavigate } from "react-router-dom";
import { searchApi, type SearchAssetItem } from "../api/search";
import { useAuth } from "../auth/store";
import { gotoPalette, type Kind } from "../ui/paletteNav";

interface Flat { kind: Kind; item: SearchAssetItem }

const GROUPS: Array<{ kind: Kind; label: string }> = [
  { kind: "definition", label: "接口定义" },
  { kind: "case", label: "用例" },
  { kind: "scenario", label: "场景" },
  { kind: "ui_element", label: "元素" },
  { kind: "ui_case", label: "UI 用例" },
];

export default function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const { project } = useAuth();
  const [q, setQ] = useState("");
  const [out, setOut] = useState<{ definitions: SearchAssetItem[]; cases: SearchAssetItem[]; scenarios: SearchAssetItem[]; ui_elements: SearchAssetItem[]; ui_cases: SearchAssetItem[] } | null>(null);
  const [loading, setLoading] = useState(false);
  // 搜索失败 ≠ 没有匹配：把「取不到」演成「无结果」会让业主对着明明存在的资产说"搜不到"。
  const [errored, setErrored] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<InputRef>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // 每次打开重置：上次的关键词与结果留在浮层里会误导「这就是当前项目的数据」
  useEffect(() => {
    if (open) { setQ(""); setOut(null); setLoading(false); setErrored(false); setActive(0); }
  }, [open]);

  // 300ms 防抖：Ctrl+K 边打字边搜，不打后端每键一枪
  useEffect(() => {
    if (!open || !project) return;
    const kw = q.trim();
    if (!kw) { setOut(null); setErrored(false); return; }
    let dead = false;
    setLoading(true);
    const t = setTimeout(() => {
      searchApi.assets(project.id, kw)
        .then((r) => {
          if (!dead) {
            setOut({
              definitions: r.definitions, cases: r.cases, scenarios: r.scenarios,
              ui_elements: r.ui_elements, ui_cases: r.ui_cases,
            });
            setErrored(false);
            setActive(0);
          }
        })
        // 失败态如实报「暂时搜不到」，不伪装成空结果
        .catch(() => { if (!dead) { setOut(null); setErrored(true); } })
        .finally(() => { if (!dead) setLoading(false); });
    }, 300);
    return () => { dead = true; clearTimeout(t); };
  }, [q, open, project]);

  const flat: Flat[] = useMemo(() => {
    if (!out) return [];
    return [
      ...out.definitions.map((item) => ({ kind: "definition" as const, item })),
      ...out.cases.map((item) => ({ kind: "case" as const, item })),
      ...out.scenarios.map((item) => ({ kind: "scenario" as const, item })),
      ...out.ui_elements.map((item) => ({ kind: "ui_element" as const, item })),
      ...out.ui_cases.map((item) => ({ kind: "ui_case" as const, item })),
    ];
  }, [out]);

  useEffect(() => {
    if (!open) return;
    // 焦点进输入框：打开就能打字，不用再点一次
    setTimeout(() => inputRef.current?.input?.focus(), 0);
    // Esc 关窗挂在 window 上：关窗不该押在「焦点恰好还在输入框」上——
    // 点击结果项导航后焦点会掉到 body，再开浮层时若不点输入框，Esc 会静默失灵。
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const pick = (f: Flat) => {
    const to = gotoPalette(f.kind, f.item);
    if (to) { onClose(); nav(to.replace(/^#/, "")); }
  };

  const byKind = (kind: Kind) => flat.filter((f) => f.kind === kind);

  return (
    <div data-testid="palette-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: "fixed", inset: 0, zIndex: 1000, background: "rgba(16,24,40,.45)",
        display: "flex", justifyContent: "center", alignItems: "flex-start", paddingTop: "12vh",
      }}>
      <div style={{ width: 640, maxWidth: "92vw", background: "#fff", borderRadius: 10,
        boxShadow: "0 12px 48px rgba(16,24,40,.18)", overflow: "hidden" }}>
        <div style={{ padding: 8, borderBottom: "1px solid #EBEEF0" }}>
          <Input ref={inputRef} data-testid="palette-input" variant="borderless"
            placeholder="搜接口定义 / 用例 / 场景 / 元素 / UI 用例（↑↓ 选择，Enter 打开，Esc 关闭）"
            value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); onClose(); }
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                if (flat.length) setActive((a) => (a + 1) % flat.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (flat.length) setActive((a) => (a - 1 + flat.length) % flat.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (flat[active]) pick(flat[active]);
              }
            }} />
        </div>
        <div ref={listRef} style={{ maxHeight: "52vh", overflow: "auto", padding: "6px 0" }}>
          {loading && <div style={{ padding: 24, textAlign: "center" }}><Spin size="small" /></div>}
          {!loading && errored && (
            // 「没搜到」和「搜不了」必须是两句话：空态模板在这里是撒谎
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} data-testid="palette-error"
              description={"暂时搜不到「" + q.trim() + "」——搜索服务没回应，稍后再试"}
              style={{ padding: "18px 0" }} />
          )}
          {!loading && out && flat.length === 0 && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} data-testid="palette-empty"
              description={"没有匹配「" + q.trim() + "」的接口定义 / 用例 / 场景 / 元素 / UI 用例"}
              style={{ padding: "18px 0" }} />
          )}
          {!loading && out && GROUPS.map((g) => {
            const rows = byKind(g.kind);
            return (
              <div key={g.kind} data-testid="palette-group" data-kind={g.kind}>
                <div style={{ padding: "4px 16px", fontSize: 11, color: "#8A949E", letterSpacing: 1 }}>
                  {g.label}
                  {rows.length === 0 && <span style={{ marginLeft: 8 }}>无匹配</span>}
                </div>
                {rows.map((f) => {
                  const idx = flat.indexOf(f);
                  return (
                    <div key={g.kind + ":" + f.item.id} data-testid="palette-item" data-kind={g.kind}
                      data-active={idx === active ? "true" : "false"}
                      onMouseEnter={() => setActive(idx)}
                      onClick={() => pick(f)}
                      style={{
                        display: "flex", gap: 8, alignItems: "center", padding: "6px 16px", cursor: "pointer",
                        background: idx === active ? "#EAF6F1" : undefined,
                      }}>
                      <Typography.Text style={{ fontSize: 13, flex: 1, minWidth: 0 }}
                        ellipsis={{ tooltip: f.item.name }}>{f.item.name}</Typography.Text>
                      {f.kind === "definition" && (
                        <Typography.Text type="secondary" className="tp-mono" style={{ fontSize: 12 }}>
                          {f.item.method} {f.item.path}
                        </Typography.Text>
                      )}
                      {f.kind === "case" && (
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          属于 {f.item.definition_name ?? "（定义已删）"}
                        </Typography.Text>
                      )}
                      {f.kind === "scenario" && <Tag style={{ marginInlineEnd: 0 }}>{f.item.priority}</Tag>}
                      {f.kind === "ui_case" && <Tag style={{ marginInlineEnd: 0 }}>{f.item.priority}</Tag>}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {!loading && !out && (
            <div style={{ padding: "18px 16px", color: "#8A949E", fontSize: 12 }}>
              输入关键词开始搜索——项目内的接口定义、用例、场景、元素、UI 用例一路直达。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
