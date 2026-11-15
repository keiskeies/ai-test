// 左资产树（§11.4.9）：API 用例 + UI 用例（搜索 + 拖入/点击加入）+ 逻辑控件清单 + ADB 诚实 disabled。
// 拖拽载荷走 dataTransfer（Canvas 的 readDrop 消费）；点击 = 追加到选中节点之后（无选中则顶层）。
// R111（1C）：UI 用例解禁 = 可拖入（拖进去插一个 kind:"ui_case"、ref=case_id 的节点）；
// adb_case 与 ui_case 在 R111 的四张表里是邻居，这里只放开 UI 一侧，ADB 仍 disabled + 1D 标注。
import { useMemo, useState } from "react";
import { Button, Input, Tag, Tooltip, Typography } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { DND_KIND, DND_NAME, DND_REF } from "./Canvas";
import { labelOf, type Kind } from "./stepTypes";
import { useSceneStore } from "./store";

const LOGIC_KINDS: Kind[] = ["loop", "if", "foreach", "sleep", "script", "extract", "assert", "set_var", "group", "break", "continue", "http_direct"];

export default function AssetTree() {
  const cases = useSceneStore((s) => s.cases);
  const uiCases = useSceneStore((s) => s.uiCases);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const addStep = useSceneStore((s) => s.addStep);
  const [q, setQ] = useState("");

  const visible = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return cases.filter((c) => !kw || c.name.toLowerCase().includes(kw));
  }, [cases, q]);

  const visibleUi = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return uiCases.filter((c) => !kw || c.name.toLowerCase().includes(kw));
  }, [uiCases, q]);

  return (
    <div data-testid="scene-asset-tree" style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%", overflow: "auto", padding: 8 }}>
      <Input data-testid="asset-search" allowClear prefix={<SearchOutlined />}
        placeholder="搜索用例（API / UI）" value={q} onChange={(e) => setQ(e.target.value)} />
      <div>
        <Typography.Text strong style={{ fontSize: 12 }}>API 用例</Typography.Text>
        {visible.length === 0 && (
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "4px 0" }}>
            项目里还没有可用的接口用例
          </Typography.Paragraph>
        )}
        {visible.map((c) => (
          <div key={c.id}
            data-testid="asset-case"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DND_KIND, "api_case");
              e.dataTransfer.setData(DND_REF, c.id);
              e.dataTransfer.setData(DND_NAME, c.name);
              e.dataTransfer.effectAllowed = "copy";
            }}
            onClick={() => addStep("api_case", selectedKey, { ref: c.id, name: c.name })}
            style={{
              padding: "4px 8px", borderRadius: 6, cursor: "grab", fontSize: 13,
              border: "1px solid transparent",
            }}
            onMouseEnter={(e) => { (e.target as HTMLElement).style.background = "#F2F6F4"; }}
            onMouseLeave={(e) => { (e.target as HTMLElement).style.background = "transparent"; }}
          >
            {c.name} <Tag style={{ fontSize: 10 }}>{c.priority}</Tag>
          </div>
        ))}
      </div>
      <div>
        <Typography.Text strong style={{ fontSize: 12 }}>逻辑控件</Typography.Text>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
          {LOGIC_KINDS.map((k) => (
            <Tooltip key={k} title="点击加到选中节点之后；或拖到画布节点上">
              <Button size="small" data-testid={"logic-add-" + k}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(DND_KIND, k);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => addStep(k, selectedKey)}>
                + {labelOf(k)}
              </Button>
            </Tooltip>
          ))}
        </div>
      </div>
      <div>
        <Typography.Text strong style={{ fontSize: 12 }}>UI 用例</Typography.Text>
        {/* R111（1C 解禁）：与 API 用例同一交互——可拖入 / 点击加入，拖进去 =
            插一个 kind:"ui_case"、ref=case_id 的节点。断言长在用例命令里，不在这拖一步就完事。 */}
        {visibleUi.length === 0 && (
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "4px 0" }}>
            项目里还没有可用的 UI 用例
          </Typography.Paragraph>
        )}
        {visibleUi.map((c) => (
          <div key={c.id}
            data-testid="asset-ui-case"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DND_KIND, "ui_case");
              e.dataTransfer.setData(DND_REF, c.id);
              e.dataTransfer.setData(DND_NAME, c.name);
              e.dataTransfer.effectAllowed = "copy";
            }}
            onClick={() => addStep("ui_case", selectedKey, { ref: c.id, name: c.name })}
            style={{
              padding: "4px 8px", borderRadius: 6, cursor: "grab", fontSize: 13,
              border: "1px solid transparent",
            }}
            onMouseEnter={(e) => { (e.target as HTMLElement).style.background = "#F2F6F4"; }}
            onMouseLeave={(e) => { (e.target as HTMLElement).style.background = "transparent"; }}
          >
            {c.name} <Tag style={{ fontSize: 10 }}>{c.priority}</Tag>
          </div>
        ))}
      </div>
      <div>
        <Typography.Text strong style={{ fontSize: 12 }}>ADB 用例</Typography.Text>
        {/* 诚实原则（R48/R111）：1D 才开放——disabled + 批次标注，保存也会真被后端拒。
            ui_case 已随 1C 移到上面可拖入区；这一条不许跟着一起放开（R111 邻居键）。 */}
        <div data-testid="asset-blocked" style={{ padding: "4px 8px", fontSize: 13, color: "#B4BBC2" }}>
          ADB 用例 <Tag>1D 开放</Tag>
        </div>
      </div>
    </div>
  );
}
