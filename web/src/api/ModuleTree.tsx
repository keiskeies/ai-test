// 接口模块树（§11.4.2 左栏 208）：树 + 计数 + 悬停菜单 + 回收站切换。
// 数据由父组件加载（列表要共用同一棵树做子树过滤）；这里只管展示与变更动作。
import { useState } from "react";
import type { ReactNode } from "react";
import { Button, Dropdown, Empty, Input, Modal, Space, Tag, Tree, Typography, message } from "antd";
import { DeleteOutlined, MoreOutlined, PlusOutlined, RestOutlined, UndoOutlined } from "@ant-design/icons";
import { patch, post } from "../api/client";

export interface ModNode {
  id: string; parent_id: string | null; name: string; sort: number;
  status: string; count: number; children: ModNode[];
}

interface Props {
  projectId: string;
  tree: ModNode[];
  recycled: ModNode[];
  inRecycled: boolean;
  onToggleRecycled: (v: boolean) => void;
  selected: string | null;       // null = 全部
  onSelect: (id: string | null) => void;
  onChanged: () => void;         // 变更后父组件重拉树 + 列表
  canManage: boolean;            // api:def:delete 同位（MEMBER 无 *:delete 天然禁）
  canCreate: boolean;
}

type Prompt = { kind: "root" | "child" | "rename"; parent: string | null; name: string; id?: string };

interface TreeNode { key: string; title: ReactNode; children?: TreeNode[] }

export default function ModuleTree(p: Props) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  async function submitPrompt() {
    if (!prompt || saving) return;
    const v = name.trim();
    if (!v) { message.warning("名称不能为空"); return; }
    setSaving(true);
    try {
      if (prompt.kind === "rename" && prompt.id) {
        await patch("/api-modules/" + prompt.id, { project_id: p.projectId, name: v });
        message.success("已重命名");
      } else {
        await post("/api-modules", { project_id: p.projectId, parent_id: prompt.parent, name: v });
        message.success("模块已创建");
      }
      setPrompt(null); setName(""); p.onChanged();
    } catch { /* toast 已由 client 弹出 */ } finally { setSaving(false); }
  }

  function remove(id: string, label: string) {
    Modal.confirm({
      title: "模块进回收站？",
      content: "「" + label + "」连子孙一起进回收站；接口不会被删，恢复后原样回归。",
      okText: "放入回收站", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          await post("/api-modules/" + id + "/delete", { project_id: p.projectId });
          message.success("已放入回收站");
          if (p.selected === id) p.onSelect(null);
          p.onChanged();
        } catch { /* toast */ }
      },
    });
  }

  async function restore(id: string) {
    try {
      await post("/api-modules/" + id + "/restore", { project_id: p.projectId });
      message.success("已恢复");
      p.onChanged();
    } catch { /* toast */ }
  }

  const nodes = p.inRecycled ? p.recycled : p.tree;
  const toNode = (m: ModNode): TreeNode => ({
    key: m.id,
    title: (
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
        {!p.inRecycled && <Tag style={{ marginInlineEnd: 0 }}>{m.count}</Tag>}
        {!p.inRecycled && (p.canCreate || p.canManage) && (
          <Dropdown
            trigger={["hover"]}
            menu={{
              items: [
                ...(p.canCreate ? [{ key: "child", icon: <PlusOutlined />, label: "新建子模块" }] : []),
                ...(p.canManage ? [{ key: "rename", label: "重命名" },
                  { key: "del", icon: <DeleteOutlined />, label: "放入回收站", danger: true }] : []),
              ],
              onClick: ({ key, domEvent }) => {
                domEvent.stopPropagation();
                if (key === "child") { setPrompt({ kind: "child", parent: m.id, name: "" }); setName(""); }
                if (key === "rename") { setPrompt({ kind: "rename", parent: m.parent_id, name: m.name, id: m.id }); setName(m.name); }
                if (key === "del") remove(m.id, m.name);
              },
            }}
          >
            <Button size="small" type="text" icon={<MoreOutlined />} aria-label={"模块菜单-" + m.name}
              onClick={(e) => e.stopPropagation()} />
          </Dropdown>
        )}
        {p.inRecycled && p.canManage && (
          <Button size="small" type="text" icon={<UndoOutlined />} aria-label={"恢复-" + m.name}
            onClick={(e) => { e.stopPropagation(); void restore(m.id); }} />
        )}
      </span>
    ),
    children: m.children.length ? m.children.map(toNode) : undefined,
  });

  return (
    <div data-testid="module-tree" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <Typography.Text strong>{p.inRecycled ? "回收站" : "模块"}</Typography.Text>
        {p.canCreate && !p.inRecycled && (
          <Button size="small" type="text" icon={<PlusOutlined />} data-testid="module-create"
            onClick={() => { setPrompt({ kind: "root", parent: null, name: "" }); setName(""); }}>
            新建
          </Button>
        )}
      </Space>
      {p.canManage && (
        <Button size="small" type="text" icon={p.inRecycled ? <UndoOutlined /> : <RestOutlined />}
          data-testid="module-recycled-toggle"
          onClick={() => { p.onToggleRecycled(!p.inRecycled); p.onSelect(null); }}>
          {p.inRecycled ? "退出回收站" : "回收站"}
        </Button>
      )}
      {nodes.length === 0 && p.inRecycled ? (
        <Empty description="回收站是空的" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      ) : (
        <Tree
          blockNode
          key={p.inRecycled ? "recycled" : "normal"}
          selectedKeys={p.selected ? [p.selected] : []}
          defaultExpandAll
          treeData={[
            ...(p.inRecycled ? [] : [{ key: "__all", title: <span data-testid="module-all">全部接口</span> }]),
            ...nodes.map(toNode),
          ]}
          onSelect={(keys) => {
            const k = keys[0] as string | undefined;
            p.onSelect(!k || k === "__all" ? null : k);
          }}
        />
      )}
      <Modal open={prompt !== null} title={
        prompt?.kind === "rename" ? "重命名模块" : prompt?.kind === "child" ? "新建子模块" : "新建模块"
      } okText="保存" cancelText="取消" confirmLoading={saving}
      onOk={() => void submitPrompt()} onCancel={() => { setPrompt(null); setName(""); }}>
        <Input data-testid="module-name" value={name} autoFocus maxLength={200}
          placeholder="模块名" onChange={(e) => setName(e.target.value)}
          onPressEnter={() => void submitPrompt()} />
      </Modal>
    </div>
  );
}
