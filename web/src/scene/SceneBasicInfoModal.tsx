// 场景基础信息编辑弹窗（0133，对齐 MS EditApiScenario 左侧基础信息表单）。
// 与画布/设置同一份 store 草稿：这里只改 store，落库仍靠顶栏「保存」（Ctrl+S）。
// 字段：名称 / 优先级 / 标签 / 描述（本仓无自定义字段/负责人单条写入口，不造假字段）。
import { Button, Input, Select, Typography } from "antd";
import { useSceneStore } from "./store";
import ModalShell from "../ui/ModalShell";

const PRIO_OPTIONS = [
  { value: "P0", label: "P0" },
  { value: "P1", label: "P1" },
  { value: "P2", label: "P2" },
  { value: "P3", label: "P3" },
];

export default function SceneBasicInfoModal({ open, onClose }: {
  open: boolean;
  onClose: () => void;
}) {
  const readOnly = useSceneStore((s) => s.readOnly);
  const name = useSceneStore((s) => s.name || s.scenario?.name || "");
  const setName = useSceneStore((s) => s.setName);
  const priority = useSceneStore((s) => s.priority || s.scenario?.priority || "P2");
  const setPriority = useSceneStore((s) => s.setPriority);
  const tags = useSceneStore((s) => s.tags);
  const setTags = useSceneStore((s) => s.setTags);
  const description = useSceneStore((s) => s.description ?? s.scenario?.description ?? null);
  const setDescription = useSceneStore((s) => s.setDescription);

  return (
    <ModalShell centered open={open} title="基础信息" size="md" data-testid="scene-basic-modal"
      onCancel={onClose}
      footer={<Button data-testid="scene-basic-close" onClick={onClose}>关闭</Button>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <label className="tp-text-sm">
          名称
          <Input data-testid="scene-basic-name" value={name} disabled={readOnly} maxLength={200}
            style={{ marginTop: 4 }} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="tp-text-sm">
          优先级
          <Select data-testid="scene-basic-priority" value={priority} disabled={readOnly}
            style={{ width: 120, marginTop: 4, display: "block" }}
            options={PRIO_OPTIONS} onChange={(v) => setPriority(String(v))} />
        </label>
        <label className="tp-text-sm">
          标签
          <Select data-testid="scene-basic-tags" mode="tags" value={tags} disabled={readOnly}
            style={{ width: "100%", marginTop: 4 }} placeholder="输入标签后回车"
            onChange={(v) => setTags((v as string[]).map((x) => x.trim()).filter((x) => x !== ""))} />
        </label>
        <label className="tp-text-sm">
          描述
          <Input.TextArea data-testid="scene-basic-description" value={description ?? ""}
            disabled={readOnly} maxLength={1000} autoSize={{ minRows: 2, maxRows: 5 }}
            style={{ marginTop: 4 }} placeholder="可选：写清这个场景验证什么"
            onChange={(e) => setDescription(e.target.value === "" ? null : e.target.value)} />
        </label>
      </div>
      <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: "12px 0 0" }}>
        这些是场景基础信息：改完点顶栏「保存」才落库（与画布同一份草稿，脏点会亮）。
      </Typography.Paragraph>
    </ModalShell>
  );
}
