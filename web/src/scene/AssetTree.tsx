// 左资产树（§11.4.9）：API 用例（搜索 + 拖入/点击加入）+ 逻辑控件清单 + UI/ADB 诚实 disabled。
// 拖拽载荷走 dataTransfer（Canvas 的 readDrop 消费）；点击 = 追加到选中节点之后（无选中则顶层）。
import { useMemo, useState } from "react";
import { Button, Input, Tag, Tooltip, Typography } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { DND_KIND, DND_NAME, DND_REF } from "./Canvas";
import { labelOf, type Kind } from "./stepTypes";
import { useSceneStore } from "./store";

const LOGIC_KINDS: Kind[] = ["loop", "if", "foreach", "sleep", "script", "extract", "assert", "set_var", "group", "break", "continue", "http_direct"];

export default function AssetTree() {
  const cases = useSceneStore((s) => s.cases);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const addStep = useSceneStore((s) => s.addStep);
  const [q, setQ] = useState("");

  const visible = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return cases.filter((c) => !kw || c.name.toLowerCase().includes(kw));
  }, [cases, q]);

  return (
    <div data-testid="scene-asset-tree" style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%", overflow: "auto", padding: 8 }}>
      <Input data-testid="asset-search" allowClear prefix={<SearchOutlined />}
        placeholder="搜索 API 用例" value={q} onChange={(e) => setQ(e.target.value)} />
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
        <Typography.Text strong style={{ fontSize: 12 }}>UI / ADB 用例</Typography.Text>
        {/* 诚实原则（R48）：1B 看得见但用不了——disabled + 批次标注，保存也会真被后端拒 */}
        <div data-testid="asset-blocked" style={{ padding: "4px 8px", fontSize: 13, color: "#B4BBC2" }}>
          UI 用例 <Tag>1C 开放</Tag>
        </div>
        <div data-testid="asset-blocked" style={{ padding: "4px 8px", fontSize: 13, color: "#B4BBC2" }}>
          ADB 用例 <Tag>1D 开放</Tag>
        </div>
      </div>
    </div>
  );
}
