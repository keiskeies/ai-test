// 工作台（S0）：项目管理为主——列表/新建/点击即设为当前项目。
import { useEffect, useState } from "react";
import { Button, Card, Empty, Form, Input, Modal, Space, Spin, Tag, Typography, message } from "antd";
import { PlusOutlined, RobotOutlined } from "@ant-design/icons";
import { get, post } from "../api/client";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";

const ROLE_NAMES: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员", PROJECT_ADMIN: "项目管理员", MEMBER: "测试工程师", READONLY: "只读",
};

export default function Workbench() {
  const { project, setProject } = useAuth();
  const [items, setItems] = useState<ProjectOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();

  async function load() {
    setLoading(true);
    try {
      const r = await get<{ items: ProjectOut[] }>("/projects?size=200");
      setItems(r.items);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  async function create(v: { name: string; description?: string }) {
    if (submitting) return; // Enter+OK 双触发的防抖
    setSubmitting(true);
    try {
      const pr = await post<ProjectOut>("/projects", v);
      message.success("项目已创建");
      setOpen(false);
      form.resetFields();
      setProject(pr);
      void load();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div data-testid="workbench">
      <div className="tp-page-head">
        <span className="tp-page-title">工作台 · 项目</span>
        <Space>
          {/* 批次标注要写对：Pilot **生成**场景是 1F 的活（本计划「不做清单」明写 scenario_draft
              与 Pilot 生成留二期/1F），1A 交付的只是只读试验台。原文案「1A 起开放」把没做的
              说成早做完了——比标错批次严重（ledger R69）。口径与 scenes.tsx 的新建菜单一致。 */}
          <Button icon={<RobotOutlined />} disabled title="让 Pilot 生成场景由 1F 开放；现在可先用场景页的「从用例生成」">让 Pilot 生成</Button>
          <Button type="primary" icon={<PlusOutlined />} data-testid="project-create" onClick={() => setOpen(true)}>
            新建项目
          </Button>
        </Space>
      </div>
      <Spin spinning={loading}>
        {items.length === 0 && !loading ? (
          <Card style={{ marginTop: 8 }}>
            <Empty description="还没有项目" image={Empty.PRESENTED_IMAGE_SIMPLE}>
              <Button type="primary" onClick={() => setOpen(true)}>新建项目</Button>
            </Empty>
          </Card>
        ) : (
          <div data-testid="project-list" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 16, marginTop: 8 }}>
            {items.map((it) => {
              const active = project?.id === it.id;
              return (
                <Card
                  key={it.id}
                  hoverable
                  onClick={() => { setProject(it); message.success("已切换到「" + it.name + "」"); }}
                  style={{
                    borderLeft: active ? "3px solid #1D7257" : "3px solid transparent",
                    background: active ? "#EAF6F1" : "#fff",
                    boxShadow: "0 1px 2px rgba(16,24,40,.05)",
                  }}>
                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                    <Space>
                      <Typography.Text strong style={{ fontSize: 16 }}>{it.name}</Typography.Text>
                      {active && <Tag color="green">当前</Tag>}
                    </Space>
                    <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                      {it.description || "（暂无描述）"}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {"我的角色：" + String(ROLE_NAMES[it.my_role] ?? it.my_role)}
                    </Typography.Text>
                  </Space>
                </Card>
              );
            })}
          </div>
        )}
      </Spin>
      <Modal title="新建项目" open={open} onCancel={() => setOpen(false)} onOk={() => form.submit()} okText="创建" confirmLoading={submitting} cancelText="取消">
        <Form form={form} layout="vertical" onFinish={create}>
          <Form.Item name="name" label="项目名称" rules={[{ required: true, message: "请输入项目名称" }]} style={{ marginBottom: 16 }}>
            <Input data-testid="project-name" placeholder="如：履约回归" autoFocus />
          </Form.Item>
          <Form.Item name="description" label="描述（可选）">
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
