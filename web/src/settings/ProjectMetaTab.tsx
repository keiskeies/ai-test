// 项目设置 · 模板与字段（D192）。
//
// 两个面板：模板（每个场景可有多套，系统默认模板不可删/改名）与自定义字段（值表归缺陷/用例）。
// 权限口径：读位 `project:template:read` 决定 Tab 是否出现；建/改/删按钮按位隐藏（不是禁用）。
// 删除护栏在后端（系统/默认/被引用 → 409），前端只把 409 原话弹出来，不自己重编判据。
//
// 0132 对齐 MS TemplateSetting：
// - 场景 Tab 之外多一个「问题模板」Tab：第三方平台（Local/Jira/Zentao/Tapd/AzureDevops）
//   的问题模板 CRUD + 复制（追加/覆盖）。
// - 模板编辑补基础字段配置（启用/必填）与步骤模型（STEP/TEXT）、自定义字段顺序与默认值。
// - 自定义字段可复制（字段名/键自动加 _copy，由后端定名）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Checkbox, Input, InputNumber, Modal, Radio, Select, Space, Table, Tabs, Tag, Tooltip, Typography, message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import {
  BASE_FIELD_DEFS, FIELD_TYPES, ISSUE_PLATFORMS, OPTION_TYPES, SCENES, STEP_MODELS, projectMetaApi,
  type BaseField, type CustomFieldItem, type FieldOption, type FieldType, type IssueTemplateField,
  type IssueTemplateItem, type Scene, type StepModel, type TemplateDetail, type TemplateFieldInput,
  type TemplateItem,
} from "../api/projectMeta";
import { ApiErr, get } from "../api/client";
import { can } from "../auth/perms";
import { fmtTime } from "../shared/timefmt";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import type { ColumnsType } from "antd/es/table";
import ModalShell from "../ui/ModalShell";
import RowActions from "../ui/RowActions";

// D247：两张表各一枚 view_type（后端 project_meta/services.py 的白名单同源）。
// 列设置只列可隐藏的数据列，操作钮列不可隐藏。
const TEMPLATE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "field_count", label: "字段数" },
  { key: "at", label: "更新时间" },
];
const FIELD_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "field_key", label: "field_key" },
  { key: "type", label: "类型" },
  { key: "opts", label: "选项" },
  { key: "template_count", label: "模板引用" },
];

const BOOL_INTERNAL: Option[] = [
  { value: true, label: "系统内置" },
  { value: false, label: "自建" },
];
// 字段类型词表就是建字段弹窗那一份（FIELD_TYPES），value 为后端存储值。
const TYPE_OPTIONS: Option[] = FIELD_TYPES.map((t) => ({ value: t.value, label: t.label }));

const ISSUES_TAB = "__issues__";
const ISSUE_DEFAULT_FIELDS: BaseField[] = BASE_FIELD_DEFS.map((f) => ({
  key: f.key, label: f.label, required: false, enabled: true,
}));

type FieldDraft = { value: string; label: string };

type PickedField = { required: boolean; defaultValue: string };

function parseDefaultValue(type: FieldType, raw: string): unknown {
  const text = raw.trim();
  if (!text) return undefined;
  if (FIELD_TYPES.some((t) => t.value === type && (type === "int" || type === "float"))) {
    const n = Number(text);
    if (Number.isFinite(n)) return n;
    return text;
  }
  if (type === "multiple_input" || type.startsWith("multiple_") || type === "checkbox") {
    try {
      const parsed = JSON.parse(text);
      return parsed;
    } catch {
      return text.split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean") return parsed;
    return parsed;
  } catch {
    return text;
  }
}

function defaultValueToInput(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

function platformLabel(value: string): string {
  return ISSUE_PLATFORMS.find((p) => p.value === value)?.label ?? value;
}

function TemplateModal({ open, projectId, scene, editing, allFields, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  scene: Scene;
  editing: TemplateDetail | null;
  allFields: CustomFieldItem[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState<Record<string, PickedField>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [stepModel, setStepModel] = useState<StepModel>("STEP");
  const [baseFields, setBaseFields] = useState<BaseField[]>(ISSUE_DEFAULT_FIELDS);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setDescription(editing?.description ?? "");
    setName(editing?.name ?? "");
    setStepModel(editing?.step_model ?? "STEP");
    if (!editing) {
      setDetail(null);
      setPicked({});
      setOrder([]);
      setBaseFields(ISSUE_DEFAULT_FIELDS);
      return;
    }
    void (async () => {
      try {
        const d = await projectMetaApi.template(projectId, editing.id);
        setDetail(d);
        setName(d.name);
        setDescription(d.description ?? "");
        setStepModel(d.step_model ?? "STEP");
        if (d.base_fields && d.base_fields.length > 0) setBaseFields(d.base_fields);
        else setBaseFields(ISSUE_DEFAULT_FIELDS);
        const map: Record<string, PickedField> = {};
        const ord: string[] = [];
        for (const f of [...d.fields].sort((a, b) => a.sort - b.sort)) {
          map[f.field_id] = { required: f.required, defaultValue: defaultValueToInput(f.default_value) };
          ord.push(f.field_id);
        }
        setOrder(ord);
        setPicked(map);
      } catch (e) {
        setErr(e instanceof ApiErr ? e.message : "模板详情加载失败");
      }
    })();
  }, [open, editing, projectId]);

  function move(fieldId: string, delta: number): void {
    setOrder((prev) => {
      const i = prev.indexOf(fieldId);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  function toggleBase(key: string, patch: Partial<BaseField>): void {
    setBaseFields((prev) => prev.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  }

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("模板名称必填"); return; }
    setBusy(true);
    setErr(null);
    const byId = new Map(allFields.map((f) => [f.id, f]));
    const fields: TemplateFieldInput[] = order
      .filter((id) => picked[id] && byId.has(id))
      .map((id, i) => {
        const def = parseDefaultValue(byId.get(id)!.type, picked[id].defaultValue);
        return {
          field_id: id, required: picked[id].required, sort: i,
          ...(def === undefined ? {} : { default_value: def }),
        };
      });
    const basePayload = baseFields.map((b) => ({
      key: b.key, required: b.required, enabled: b.enabled,
    }));
    try {
      if (editing) {
        await projectMetaApi.updateTemplate(projectId, editing.id, {
          project_id: projectId,
          ...(detail?.internal ? {} : { name: name.trim() }),
          description, fields, step_model: stepModel, base_fields: basePayload,
        });
      } else {
        await projectMetaApi.createTemplate({
          project_id: projectId, scene, name: name.trim(), description, fields,
          step_model: stepModel, base_fields: basePayload,
        });
      }
      message.success(editing ? "模板已保存" : "模板已创建");
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  // 已选字段按 order 排前（拖动排序），未选按 allFields 原序排后 —— 表格始终一张表，
  // 复选框顺序保持「加入模板」在第 0 列、「必填」在第 1 列（既有测试按 DOM 顺序勾选）。
  const sortedFields = [
    ...order.filter((id) => allFields.some((f) => f.id === id))
      .map((id) => allFields.find((f) => f.id === id)!),
    ...allFields.filter((f) => !order.includes(f.id)),
  ];

  return (
    <ModalShell open={open} onCancel={onClose} size="lg" centered destroyOnHidden
      title={editing ? "编辑模板：" + editing.name : "新建模板"}
      okText="保存" cancelText="取消" okButtonProps={{ loading: busy, "data-testid": "pm-template-save" }}
      onOk={() => void submit()}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid="pm-template-name" maxLength={120} value={name}
            disabled={Boolean(detail?.internal)} onChange={(e) => setName(e.target.value)} />
          {detail?.internal && (
            <Typography.Text type="secondary" className="tp-text-sm">
              系统默认模板不可改名
            </Typography.Text>
          )}
        </div>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>步骤模型</Typography.Text>
            <div>
              <Select data-testid="pm-template-step-model" value={stepModel} style={{ width: 160 }}
                onChange={(v) => setStepModel(v as StepModel)} options={STEP_MODELS} />
            </div>
          </div>
          <div>
            <Typography.Text strong>描述</Typography.Text>
            <Input.TextArea rows={1} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>基础字段</Typography.Text>
          <Table size="small" pagination={false} rowKey="key" dataSource={baseFields}
            data-testid="pm-template-base-fields"
            columns={[
              { title: "字段", dataIndex: "label", width: 140 },
              { title: "启用", width: 80, render: (_: unknown, b: BaseField) => (
                <Checkbox data-testid={"pm-base-enabled-" + b.key} checked={b.enabled}
                  onChange={(e) => toggleBase(b.key, { enabled: e.target.checked })} />
              ) },
              { title: "必填", width: 80, render: (_: unknown, b: BaseField) => (
                <Checkbox data-testid={"pm-base-required-" + b.key}
                  disabled={!b.enabled} checked={b.required}
                  onChange={(e) => toggleBase(b.key, { required: e.target.checked })} />
              ) },
            ]} />
        </div>
        <div>
          <Typography.Text strong>自定义字段</Typography.Text>
          <Table size="small" pagination={false} rowKey="id" dataSource={sortedFields}
            locale={{ emptyText: "该场景还没有自定义字段，先在右侧新建" }}
            columns={[
              { title: "字段", dataIndex: "name" },
              { title: "类型", dataIndex: "type", width: 100, render: (v: FieldType) =>
                FIELD_TYPES.find((x) => x.value === v)?.label ?? v },
              { title: "加入模板", width: 88, render: (_: unknown, f: CustomFieldItem) => (
                <Checkbox checked={Boolean(picked[f.id])}
                  onChange={(e) => setPicked((prev) => {
                    const next = { ...prev };
                    if (e.target.checked) {
                      next[f.id] = { required: false, defaultValue: "" };
                      setOrder((o) => [...o.filter((x) => x !== f.id), f.id]);
                    } else {
                      delete next[f.id];
                      setOrder((o) => o.filter((x) => x !== f.id));
                    }
                    return next;
                  })} />
              ) },
              { title: "必填", width: 64, render: (_: unknown, f: CustomFieldItem) => (
                <Checkbox disabled={!picked[f.id]} checked={Boolean(picked[f.id]?.required)}
                  onChange={(e) => setPicked((prev) => ({
                    ...prev, [f.id]: { ...prev[f.id], required: e.target.checked } }))} />
              ) },
              { title: "默认值", width: 160, render: (_: unknown, f: CustomFieldItem) => (
                <Input size="small" data-testid={"pm-tpl-default-" + f.id}
                  disabled={!picked[f.id]} placeholder="可选"
                  value={picked[f.id]?.defaultValue ?? ""}
                  onChange={(e) => setPicked((prev) => ({
                    ...prev, [f.id]: { ...prev[f.id], defaultValue: e.target.value } }))} />
              ) },
              { title: "顺序", width: 88, render: (_: unknown, f: CustomFieldItem) => (
                picked[f.id] ? (
                  <Space size={2}>
                    <Button size="small" data-testid={"pm-tpl-up-" + f.id}
                      disabled={order.indexOf(f.id) <= 0}
                      onClick={() => move(f.id, -1)}>↑</Button>
                    <Button size="small" data-testid={"pm-tpl-down-" + f.id}
                      disabled={order.indexOf(f.id) === order.length - 1}
                      onClick={() => move(f.id, 1)}>↓</Button>
                  </Space>
                ) : null) },
            ]} />
        </div>
        {err && <Alert type="error" showIcon data-testid="pm-template-error" message={err} />}
      </Space>
    </ModalShell>
  );
}

function FieldModal({ open, projectId, scene, editing, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  scene: Scene;
  editing: CustomFieldItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [type, setType] = useState<FieldType>("input");
  const [description, setDescription] = useState("");
  const [options, setOptions] = useState<FieldDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setName(editing?.name ?? "");
    setKey(editing?.field_key ?? "");
    setType(editing?.type ?? "input");
    setDescription(editing?.description ?? "");
    setOptions((editing?.options ?? []).map((o) => ({ value: o.value, label: o.label })));
  }, [open, editing]);

  const showOptions = OPTION_TYPES.has(type);
  async function submit(): Promise<void> {
    if (!name.trim() || !key.trim()) { message.warning("名称与 field_key 必填"); return; }
    if (name.includes(".")) { message.warning("名称不能包含英文句点 ."); return; }
    if (showOptions && options.length === 0) { message.warning("选项型字段至少一个选项"); return; }
    setBusy(true);
    setErr(null);
    const opts: FieldOption[] = showOptions
      ? options.filter((o) => o.value.trim() && o.label.trim())
        .map((o, i) => ({ value: o.value.trim(), label: o.label.trim(), sort: i }))
      : [];
    try {
      if (editing) {
        await projectMetaApi.updateField(projectId, editing.id, {
          project_id: projectId, name: name.trim(), description, options: opts,
        });
      } else {
        await projectMetaApi.createField({
          project_id: projectId, scene, name: name.trim(), field_key: key.trim(),
          type, description, options: opts,
        });
      }
      message.success(editing ? "字段已保存" : "字段已创建");
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} size="md" centered destroyOnHidden
      title={editing ? "编辑字段：" + editing.name : "新建自定义字段"}
      okText="保存" cancelText="取消" okButtonProps={{ loading: busy, "data-testid": "pm-field-save" }}
      onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input data-testid="pm-field-name" maxLength={120} value={name}
            onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>field_key（项目内唯一，创建后不可改）</Typography.Text>
          <Input data-testid="pm-field-key" maxLength={64} value={key} disabled={Boolean(editing)}
            placeholder="如 severity" onChange={(e) => setKey(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>类型（创建后不可改）</Typography.Text>
          <Select data-testid="pm-field-type" style={{ width: "100%" }} value={type}
            disabled={Boolean(editing)} onChange={(v) => setType(v as FieldType)}
            options={FIELD_TYPES} />
        </div>
        <div>
          <Typography.Text strong>描述</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {showOptions && (
          <div>
            <Typography.Text strong>选项</Typography.Text>
            <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 6 }}>
              {options.map((o, i) => (
                <Space key={i} style={{ width: "100%" }}>
                  <Input placeholder="value" value={o.value} style={{ width: 160 }}
                    onChange={(e) => setOptions((prev) => prev.map((x, j) =>
                      j === i ? { ...x, value: e.target.value } : x))} />
                  <Input placeholder="显示文案" value={o.label} style={{ width: 220 }}
                    onChange={(e) => setOptions((prev) => prev.map((x, j) =>
                      j === i ? { ...x, label: e.target.value } : x))} />
                  <Button danger size="small" onClick={() => setOptions((prev) => prev.filter((_, j) => j !== i))}>
                    删除
                  </Button>
                </Space>
              ))}
              <Button size="small" icon={<PlusOutlined />} data-testid="pm-field-add-option"
                onClick={() => setOptions((prev) => [...prev, { value: "", label: "" }])}>
                加选项
              </Button>
            </Space>
          </div>
        )}
        {err && <Alert type="error" showIcon data-testid="pm-field-error" message={err} />}
      </Space>
    </ModalShell>
  );
}

function IssueTemplateModal({ open, projectId, editing, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  editing: IssueTemplateItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [platform, setPlatform] = useState("Local");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [fields, setFields] = useState<IssueTemplateField[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setPlatform(editing?.platform ?? "Local");
    setName(editing?.name ?? "");
    setDescription(editing?.description ?? "");
    setTitle(editing?.title ?? "");
    setContent(editing?.content ?? "");
    setFields(editing?.fields ?? []);
  }, [open, editing]);

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("模板名称必填"); return; }
    if (name.includes(".")) { message.warning("名称不能包含英文句点 ."); return; }
    setBusy(true); setErr(null);
    try {
      const body = {
        description: description || null, title: title || null, content: content || null,
        fields,
      };
      if (editing) {
        await projectMetaApi.updateIssueTemplate(projectId, editing.id, {
          project_id: projectId, platform, name: name.trim(), ...body,
        });
      } else {
        await projectMetaApi.createIssueTemplate({
          project_id: projectId, platform, name: name.trim(), ...body,
        });
      }
      message.success(editing ? "问题模板已保存" : "问题模板已创建");
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} size="lg" centered destroyOnHidden
      title={editing ? "编辑问题模板：" + editing.name : "新建问题模板"}
      okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "pm-issue-save" }}
      onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>平台</Typography.Text>
            <div>
              <Select data-testid="pm-issue-platform" value={platform} style={{ width: 160 }}
                onChange={setPlatform} options={ISSUE_PLATFORMS} />
            </div>
          </div>
          <div>
            <Typography.Text strong>名称（不含英文句点 .）</Typography.Text>
            <Input data-testid="pm-issue-name" maxLength={120} style={{ width: 260 }}
              value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </Space>
        <div>
          <Typography.Text strong>描述</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>标题模板</Typography.Text>
          <Input data-testid="pm-issue-title" maxLength={200} value={title}
            onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>正文</Typography.Text>
          <Input.TextArea rows={4} data-testid="pm-issue-content" value={content}
            onChange={(e) => setContent(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>平台扩展字段</Typography.Text>
          <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 6 }}>
            {fields.map((f, i) => (
              <Space key={i}>
                <Input placeholder="key" value={f.key} style={{ width: 140 }}
                  onChange={(e) => setFields((prev) => prev.map((x, j) =>
                    j === i ? { ...x, key: e.target.value } : x))} />
                <Input placeholder="显示名" value={f.label} style={{ width: 160 }}
                  onChange={(e) => setFields((prev) => prev.map((x, j) =>
                    j === i ? { ...x, label: e.target.value } : x))} />
                <Input placeholder="类型" value={f.type} style={{ width: 100 }}
                  onChange={(e) => setFields((prev) => prev.map((x, j) =>
                    j === i ? { ...x, type: e.target.value } : x))} />
                <Button danger size="small"
                  onClick={() => setFields((prev) => prev.filter((_, j) => j !== i))}>删除</Button>
              </Space>
            ))}
            <Button size="small" icon={<PlusOutlined />} data-testid="pm-issue-add-field"
              onClick={() => setFields((prev) => [...prev, { key: "", label: "", type: "input" }])}>
              加字段
            </Button>
          </Space>
        </div>
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

export default function ProjectMetaTab({ projectId, canCreate, canUpdate, canDelete,
  canSaveView, canDeleteView }: {
  projectId: string;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  /** D247：视图写入位（search:view:create/delete）——READONLY 不摆保存/删除视图按钮。 */
  canSaveView: boolean;
  canDeleteView: boolean;
}) {
  const [scene, setScene] = useState<Scene>("bug");
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [fields, setFields] = useState<CustomFieldItem[]>([]);
  const [loading, setLoading] = useState(false);
  // D310：模板作用域（/template-enable-config）。纯说明面：只读标签，不当开关用。
  const [tplScope, setTplScope] = useState<string | null>(null);
  // D640 P1：编号配置弹窗（按当前 scene）。null = 关着。
  const [numModal, setNumModal] = useState(false);
  const [numPrefix, setNumPrefix] = useState("");
  const [numStart, setNumStart] = useState(100001);
  const [numStep, setNumStep] = useState(1);
  const [numBusy, setNumBusy] = useState(false);
  const [numErr, setNumErr] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tplModal, setTplModal] = useState<{ editing: TemplateDetail | null } | null>(null);
  const [fieldModal, setFieldModal] = useState<{ editing: CustomFieldItem | null } | null>(null);
  // D346：跨项目复制模板。项目列表**开窗时才取**（同 scenes.tsx D261 口径），目标需有该项目
  // 的 template:create 权限；真正的门禁在后端（源项目 template:read ＋ 目标 template:create）。
  const [copyTo, setCopyTo] = useState<TemplateItem | null>(null);
  const [copyToProjects, setCopyToProjects] = useState<{ id: string; name: string; my_perms?: string[] }[]>([]);
  const [copyToTarget, setCopyToTarget] = useState<string | null>(null);
  const [copyToLoading, setCopyToLoading] = useState(false);
  const [copyToErr, setCopyToErr] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  // 0132：问题模板面板状态（只在切到问题模板 Tab 时拉取，不拖累默认场景页）。
  const [issueItems, setIssueItems] = useState<IssueTemplateItem[]>([]);
  const [issueLoading, setIssueLoading] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [issueModal, setIssueModal] = useState<{ editing: IssueTemplateItem | null } | null>(null);
  const [issueCopy, setIssueCopy] = useState<IssueTemplateItem | null>(null);
  const [issueCopyTargets, setIssueCopyTargets] = useState<string[]>([]);
  const [issueCopyModel, setIssueCopyModel] = useState<"append" | "cover">("append");
  const [issueCopyProjects, setIssueCopyProjects] = useState<{ id: string; name: string }[]>([]);
  const [issueCopyBusy, setIssueCopyBusy] = useState(false);
  // 高级搜索条件组 + 列设置偏好：两表各一套（view_type 不同，视图也分属两页）。
  const [tplFilter, setTplFilter] = useState<FilterDoc>(emptyFilter());
  const [fieldFilter, setFieldFilter] = useState<FilterDoc>(emptyFilter());
  const [tplColPref, setTplColPref] = useColumnPrefs(
    "template", TEMPLATE_COL_CHOICES.map((c) => c.key));
  const [fieldColPref, setFieldColPref] = useColumnPrefs(
    "custom_field", FIELD_COL_CHOICES.map((c) => c.key));
  const showingIssues = scene === (ISSUES_TAB as unknown as Scene);

  const load = useCallback(async () => {
    if (showingIssues) return;
    setLoading(true);
    setLoadError(null);
    try {
      // 空条件不拼 filter 参数（URL 里不出现骗人的 filter=），非空才交给后端编 WHERE。
      const [t, f, cfg] = await Promise.all([
        projectMetaApi.templates(projectId, scene,
          isFilterEmpty(tplFilter) ? undefined : JSON.stringify(tplFilter)),
        projectMetaApi.fields(projectId, scene,
          isFilterEmpty(fieldFilter) ? undefined : JSON.stringify(fieldFilter)),
        // 作用域取不到只是少一枚标签——不许它把模板/字段两张表一起拖成错误页
        projectMetaApi.enableConfig(projectId).catch(() => null),
      ]);
      setTemplates(t.items);
      setFields(f.items);
      setTplScope(cfg?.scenes?.[scene] ?? null);
    } catch (e) {
      setTemplates([]);
      setFields([]);
      setLoadError(e instanceof ApiErr ? e.message : "模板/字段加载失败");
    } finally { setLoading(false); }
  }, [projectId, scene, tplFilter, fieldFilter, showingIssues]);
  useEffect(() => { void load(); }, [load]);

  const loadIssues = useCallback(async () => {
    setIssueLoading(true);
    setIssueError(null);
    try {
      setIssueItems((await projectMetaApi.issueTemplates(projectId)).items);
    } catch (e) {
      setIssueItems([]);
      setIssueError(e instanceof ApiErr ? e.message : "问题模板加载失败");
    } finally { setIssueLoading(false); }
  }, [projectId]);
  useEffect(() => { if (showingIssues) void loadIssues(); }, [showingIssues, loadIssues]);

  // D640 P1：打开编号配置弹窗——先拉当前 scene 的配置（无配置行后端回默认值）。
  async function openNumConfig(): Promise<void> {
    setNumErr(null);
    try {
      const c = await projectMetaApi.numConfig(projectId, scene);
      setNumPrefix(c.prefix ?? ""); setNumStart(c.start_num); setNumStep(c.step);
      setNumModal(true);
    } catch (e) { setNumErr(e instanceof ApiErr ? e.message : "编号配置加载失败"); }
  }

  async function submitNumConfig(): Promise<void> {
    setNumBusy(true); setNumErr(null);
    try {
      await projectMetaApi.setNumConfig({
        project_id: projectId, scene, prefix: numPrefix.trim() || null,
        start_num: numStart, step: numStep,
      });
      setNumModal(false);
    } catch (e) { setNumErr(e instanceof ApiErr ? e.message : "编号配置保存失败"); }
    finally { setNumBusy(false); }
  }

  async function editTemplate(t: TemplateItem): Promise<void> {
    try {
      const d = await projectMetaApi.template(projectId, t.id);
      setTplModal({ editing: d });
    } catch { /* client 已 toast */ }
  }

  async function setDefault(t: TemplateItem): Promise<void> {
    try {
      await projectMetaApi.setDefaultTemplate(projectId, t.id);
      message.success("已设为默认");
      await load();
    } catch { /* client 已 toast */ }
  }

  // 0132：项目内复制（副本名后端定 _copy，撞名追加数字）。
  async function duplicateTemplate(t: TemplateItem): Promise<void> {
    try {
      const out = await projectMetaApi.duplicateTemplate(projectId, t.id);
      message.success("已复制为「" + out.name + "」");
      await load();
    } catch { /* client 已 toast */ }
  }

  async function copyField(f: CustomFieldItem): Promise<void> {
    try {
      const out = await projectMetaApi.copyField(projectId, f.id);
      message.success("已复制为「" + out.name + "」");
      await load();
    } catch { /* client 已 toast */ }
  }

  // D346：跨项目复制。项目列表开窗才取（同 scenes.tsx D261），字段按 field_key 复用/克隆、
  // 默认值按目标字段选项重校验、模板名撞加后缀——口径全在后端，这里只把回执摊开给用户看。
  async function openCopyTo(t: TemplateItem): Promise<void> {
    setCopyTo(t);
    setCopyToTarget(null);
    setCopyToErr(false);
    setCopyToLoading(true);
    try {
      const r = await get<{ items: { id: string; name: string; my_perms?: string[] }[] }>(
        "/projects?size=200", { silent: true });
      setCopyToProjects(r.items.filter((p) => p.id !== projectId));
    } catch {
      setCopyToProjects([]);
      setCopyToErr(true);
    } finally { setCopyToLoading(false); }
  }

  function canCreateTplIn(p: { id: string; name: string; my_perms?: string[] }): boolean {
    // my_perms 缺席时不猜——放行由后端裁决，比「一律禁用」少一次骗人（scenes.tsx 同法）。
    return !p.my_perms || p.my_perms.length === 0 || can(p.my_perms, "project:template:create");
  }

  async function submitCopyTo(): Promise<void> {
    if (!copyTo || !copyToTarget) return;
    setCopyBusy(true);
    try {
      const out = await projectMetaApi.copyTemplate({
        source_project_id: projectId, source_template_id: copyTo.id,
        target_project_id: copyToTarget,
      });
      const name = copyToProjects.find((p) => p.id === copyToTarget)?.name ?? copyToTarget;
      message.success("已把「" + copyTo.name + "」复制到「" + name +
        "」（" + out.reused_fields + " 个字段复用、" + out.cloned_fields + " 个字段克隆，模板名「" + out.name + "」）");
      setCopyTo(null);
      await load();
    } catch { /* 422（字段名撞/坏默认）/404/403 由 client 弹；选择保留可换目标 */ }
    finally { setCopyBusy(false); }
  }

  function removeTemplate(t: TemplateItem): void {
    Modal.confirm({
      centered: true, title: "删除模板「" + t.name + "」？",
      content: "系统/默认/被缺陷引用的模板会被后端拒绝（409），前端不预判。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await projectMetaApi.deleteTemplate(projectId, t.id);
        message.success("已删除");
        await load();
      },
    });
  }

  function removeField(f: CustomFieldItem): void {
    Modal.confirm({
      centered: true, title: "删除字段「" + f.name + "」？",
      content: "被模板引用或已有值行会被后端拒绝（409）。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await projectMetaApi.deleteField(projectId, f.id);
        message.success("已删除");
        await load();
      },
    });
  }

  async function openIssueCopy(row: IssueTemplateItem): Promise<void> {
    setIssueCopy(row);
    setIssueCopyTargets([]);
    setIssueCopyModel("append");
    try {
      const r = await get<{ items: { id: string; name: string }[] }>("/projects?size=200",
        { silent: true });
      setIssueCopyProjects(r.items);
    } catch { setIssueCopyProjects([]); }
  }

  async function submitIssueCopy(): Promise<void> {
    if (!issueCopy || issueCopyTargets.length === 0) return;
    setIssueCopyBusy(true);
    try {
      const out = await projectMetaApi.copyIssueTemplate(projectId, issueCopy.id, {
        copy_model: issueCopyModel, target_project_ids: issueCopyTargets,
      });
      message.success("已复制到 " + out.results.length + " 个项目（"
        + out.results.map((r) => r.name).join("、") + "）");
      setIssueCopy(null);
      await loadIssues();
    } catch { /* client 已 toast */ }
    finally { setIssueCopyBusy(false); }
  }

  // key 与 *_COL_CHOICES 逐字一致——applyColumnPrefs 只按 key 过滤。
  const templateCols: ColumnsType<TemplateItem> = applyColumnPrefs([
    { title: "名称", key: "name", render: (_: unknown, t: TemplateItem) => (
      <Space size={6} wrap>
        <span data-testid="pm-template-name-cell">{t.name}</span>
        {t.internal && <Tag>系统</Tag>}
        {t.is_default && <Tag color="blue">默认</Tag>}
      </Space>
    ) },
    { title: "字段数", key: "field_count", dataIndex: "field_count", width: 80 },
    { title: "更新时间", key: "at", width: 140, render: (_: unknown, t: TemplateItem) => (
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(t.updated_at, { seconds: false }) ?? "—"}
      </Typography.Text>
    ) },
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, t: TemplateItem) => (
      <RowActions testId="pm-template-row-actions"
        primary={canUpdate ? { label: "编辑", onClick: () => void editTemplate(t) } : undefined}
        items={[
          ...(canUpdate && !t.is_default ? [{ key: "default", label: "设默认", onClick: () => void setDefault(t) }] : []),
          ...(canCreate ? [{ key: "dup", label: "复制", testId: "pm-template-duplicate",
            onClick: () => void duplicateTemplate(t) }] : []),
          // D346：跨项目复制（§146/A11）。写腿要目标项目 template:create，与「新建」同一个写权位门控。
          ...(canCreate ? [{ key: "copy-to", label: "复制到项目", testId: "pm-template-copy-to",
            onClick: () => void openCopyTo(t) }] : []),
          // 系统/默认模板删不掉（后端 409）；摆一个必然被拒的钮就是假门。
          ...(canDelete && !t.internal && !t.is_default ? [{ key: "del", label: "删除", danger: true,
            separatorBefore: true, onClick: () => removeTemplate(t) }] : []),
        ]} />
    ) },
  ], tplColPref);

  const fieldCols: ColumnsType<CustomFieldItem> = applyColumnPrefs([
    { title: "名称", key: "name", dataIndex: "name" },
    { title: "field_key", key: "field_key", dataIndex: "field_key", width: 130 },
    { title: "类型", key: "type", dataIndex: "type", width: 110,
      render: (v: FieldType) => FIELD_TYPES.find((x) => x.value === v)?.label ?? v },
    { title: "选项", key: "opts", width: 70,
      render: (_: unknown, f: CustomFieldItem) => f.options.length || "—" },
    { title: "模板引用", key: "template_count", dataIndex: "template_count", width: 90 },
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, f: CustomFieldItem) => (
      <RowActions testId="pm-field-row-actions"
        primary={canUpdate ? { label: "编辑", onClick: () => setFieldModal({ editing: f }) } : undefined}
        items={[
          ...(canCreate ? [{ key: "copy", label: "复制", testId: "pm-field-copy",
            onClick: () => void copyField(f) }] : []),
          ...(canDelete ? [{ key: "del", label: "删除", danger: true,
            separatorBefore: canCreate,
            onClick: () => removeField(f) }] : []),
        ]} />
    ) },
  ], fieldColPref);

  const issueCols: ColumnsType<IssueTemplateItem> = [
    { title: "名称", dataIndex: "name", render: (v: string, r) => (
      <Space size={6}>
        <span data-testid="pm-issue-name-cell">{v}</span>
        {r.internal && <Tag>系统</Tag>}
      </Space>) },
    { title: "平台", dataIndex: "platform", width: 120,
      render: (v: string) => <Tag>{platformLabel(v)}</Tag> },
    { title: "描述", dataIndex: "description", ellipsis: true,
      render: (v: string | null) => v || "—" },
    { title: "更新时间", dataIndex: "updated_at", width: 140,
      render: (v: string | null) => fmtTime(v, { seconds: false }) ?? "—" },
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r) => (
      <RowActions testId="pm-issue-row-actions"
        primary={canUpdate ? { label: "编辑", testId: "pm-issue-edit",
          onClick: () => setIssueModal({ editing: r }) } : undefined}
        items={[
          ...(canCreate ? [{ key: "copy", label: "复制", testId: "pm-issue-copy",
            onClick: () => void openIssueCopy(r) }] : []),
          ...(canDelete && !r.internal ? [{ key: "del", label: "删除", danger: true,
            testId: "pm-issue-del", separatorBefore: canCreate,
            onClick: () => {
              Modal.confirm({
                centered: true, title: "删除问题模板「" + r.name + "」？",
                okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
                onOk: async () => {
                  await projectMetaApi.deleteIssueTemplate(projectId, r.id);
                  message.success("已删除");
                  await loadIssues();
                },
              });
            } }] : []),
        ]} />
    ) },
  ];

  return (
    <div data-testid="project-meta-tab">
      <Tabs
        size="small"
        activeKey={scene}
        onChange={(k) => setScene(k as Scene)}
        items={[
          ...SCENES.map((s) => ({ key: s.value, label: s.label })),
          { key: ISSUES_TAB, label: "问题模板" },
        ]}
        style={{ marginBottom: 8 }}
      />
      {showingIssues ? (
        <div data-testid="pm-issue-panel">
          <Space style={{ marginBottom: 8 }}>
            <Typography.Title level={5} style={{ margin: 0 }}>问题模板</Typography.Title>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="pm-issue-new"
                onClick={() => setIssueModal({ editing: null })}>新建问题模板</Button>
            )}
            <Tooltip title="刷新">
              <Button size="small" icon={<ReloadOutlined />} aria-label="刷新"
                onClick={() => void loadIssues()} />
            </Tooltip>
          </Space>
          {issueError && <Alert type="error" showIcon data-testid="pm-issue-error"
            message={issueError} style={{ marginBottom: 8 }} />}
          <Table size="small" rowKey="id" loading={issueLoading} pagination={false}
            dataSource={issueItems} data-testid="pm-issue-table"
            locale={{ emptyText: "还没有问题模板" }} columns={issueCols} />
        </div>
      ) : (
      <>
      {loadError && <Alert type="error" showIcon data-testid="pm-load-error" message={loadError} />}
      {/* D640 P1：编号规则入口（按当前场景配置前缀/起始/步长）。 */}
      <Space style={{ marginBottom: 8 }}>
        <Button size="small" data-testid="pm-num-config"
          onClick={() => void openNumConfig()}>
          编号规则
        </Button>
        <Typography.Text type="secondary" className="tp-text-sm">
          当前场景「{SCENES.find((s) => s.value === scene)?.label}」的人读编号规则
        </Typography.Text>
      </Space>
      <Space align="start" size={16} style={{ width: "100%" }} wrap>
        <div style={{ flex: "1 1 420px", minWidth: 360 }}>
          <Space style={{ marginBottom: 8 }}>
            <Typography.Title level={5} style={{ margin: 0 }}>模板</Typography.Title>
            {/* D310：作用域一直是「后端说了、界面没提」的一项（template-enable-config 零调用） */}
            {tplScope && (
              <Tag data-testid="pm-template-scope" color="default"
                title="模板作用域：项目级（组织级随三级组织模型开放）">项目级</Tag>
            )}
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="pm-template-new"
                onClick={() => setTplModal({ editing: null })}>
                新建模板
              </Button>
            )}
            <Tooltip title="刷新">
              <Button size="small" icon={<ReloadOutlined />} aria-label="刷新" onClick={() => void load()} />
            </Tooltip>
          </Space>
          <ListToolbar projectId={projectId} viewType="template" filter={tplFilter}
            onFilterChange={setTplFilter} allColumns={TEMPLATE_COL_CHOICES}
            quickSearch
            columnPref={tplColPref} onColumnPrefChange={setTplColPref}
            canSaveView={canSaveView} canDeleteView={canDeleteView}
            valueOptions={{ internal: BOOL_INTERNAL,
              is_default: [{ value: true, label: "默认" }, { value: false, label: "非默认" }] }} />
          <Table size="small" rowKey="id" loading={loading} pagination={false} dataSource={templates}
            locale={{ emptyText: "还没有模板" }} columns={templateCols} />
        </div>
        <div style={{ flex: "1 1 420px", minWidth: 360 }}>
          <Space style={{ marginBottom: 8 }}>
            <Typography.Title level={5} style={{ margin: 0 }}>自定义字段</Typography.Title>
            {canCreate && (
              <Button size="small" icon={<PlusOutlined />} data-testid="pm-field-new"
                onClick={() => setFieldModal({ editing: null })}>
                新建字段
              </Button>
            )}
          </Space>
          <ListToolbar projectId={projectId} viewType="custom_field" filter={fieldFilter}
            onFilterChange={setFieldFilter} allColumns={FIELD_COL_CHOICES}
            quickSearch
            columnPref={fieldColPref} onColumnPrefChange={setFieldColPref}
            canSaveView={canSaveView} canDeleteView={canDeleteView}
            valueOptions={{ type: TYPE_OPTIONS, internal: BOOL_INTERNAL }} />
          <Table size="small" rowKey="id" loading={loading} pagination={false} dataSource={fields}
            locale={{ emptyText: "还没有自定义字段" }} columns={fieldCols} />
        </div>
      </Space>
      </>
      )}

      <TemplateModal open={tplModal !== null} projectId={projectId} scene={scene}
        editing={tplModal?.editing ?? null} allFields={fields}
        onClose={() => setTplModal(null)} onSaved={() => void load()} />
      <FieldModal open={fieldModal !== null} projectId={projectId} scene={scene}
        editing={fieldModal?.editing ?? null}
        onClose={() => setFieldModal(null)} onSaved={() => void load()} />
      <IssueTemplateModal open={issueModal !== null} projectId={projectId}
        editing={issueModal?.editing ?? null}
        onClose={() => setIssueModal(null)} onSaved={() => void loadIssues()} />

      {/* D346：跨项目复制（§146/A11）。字段按 field_key 复用/克隆、模板名撞加后缀、
          默认值按目标字段选项重校验——口径全在后端；这里只选目标项目并摊开回执。 */}
      <Modal centered open={copyTo !== null}
        title={"把模板「" + (copyTo?.name ?? "") + "」复制到项目"} okText="复制" cancelText="取消"
        confirmLoading={copyBusy} data-testid="pm-template-copy-modal"
        okButtonProps={{ "data-testid": "pm-template-copy-ok", disabled: copyToTarget === null }}
        onOk={() => void submitCopyTo()} onCancel={() => setCopyTo(null)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Select data-testid="pm-template-copy-project" style={{ width: "100%" }}
            loading={copyToLoading} value={copyToTarget ?? undefined}
            onChange={(v) => setCopyToTarget(v ?? null)}
            placeholder="选目标项目（需要该项目的模板新建权限）"
            options={copyToProjects.map((p) => ({
              value: p.id,
              label: p.name + (canCreateTplIn(p) ? "" : "（无模板新建权限）"),
              disabled: !canCreateTplIn(p),
            }))} />
          {copyToErr && (
            <Typography.Text type="danger" data-testid="pm-template-copy-failed">
              项目列表没取到——这不等于「没有其他项目」；关掉本窗再点一次[复制到项目]会重新拉。
            </Typography.Text>
          )}
          {!copyToErr && !copyToLoading && copyToProjects.length === 0 && (
            <Typography.Text type="secondary" data-testid="pm-template-copy-empty">
              没有其他可复制的项目（或都缺模板新建权限）
            </Typography.Text>
          )}
          <Typography.Text className="tp-text-sm" type="secondary">
            字段按 field_key 复用、没有才克隆（连选项一起）；模板名撞自动加后缀；
            克隆体不带上默认/系统标记；字段的默认值按目标项目该字段的选项重校验，
            不合法会在复制当场报字段名。源模板不受影响。
          </Typography.Text>
        </Space>
      </Modal>

      {/* 0132：问题模板复制（追加/覆盖），多选目标项目。 */}
      <ModalShell centered open={issueCopy !== null} size="sm"
        title={"复制问题模板「" + (issueCopy?.name ?? "") + "」"}
        okText="复制" cancelText="取消"
        okButtonProps={{ loading: issueCopyBusy, disabled: issueCopyTargets.length === 0,
          "data-testid": "pm-issue-copy-ok" }}
        onOk={() => void submitIssueCopy()} onCancel={() => setIssueCopy(null)}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Radio.Group value={issueCopyModel} onChange={(e) => setIssueCopyModel(e.target.value)}
            data-testid="pm-issue-copy-model">
            <Radio value="append">追加（同名撞自动加 _copy）</Radio>
            <Radio value="cover">覆盖（同名同平台模板被更新）</Radio>
          </Radio.Group>
          <Select mode="multiple" data-testid="pm-issue-copy-targets" style={{ width: "100%" }}
            placeholder="选择目标项目" value={issueCopyTargets}
            onChange={(v) => setIssueCopyTargets(v as string[])}
            optionFilterProp="label"
            options={issueCopyProjects.map((p) => ({ value: p.id, label: p.name }))} />
          <Typography.Text type="secondary" className="tp-text-sm">
            源项目需要模板读权限，每个目标项目需要模板新建权限；目标项目的系统模板不可被覆盖。
          </Typography.Text>
        </Space>
      </ModalShell>

      {/* D640 P1：编号配置弹窗（前缀/起始/步长，按当前场景）。 */}
      <ModalShell centered open={numModal} size="sm"
        title={"编号规则 · " + (SCENES.find((s) => s.value === scene)?.label ?? scene)}
        okText="保存" cancelText="取消"
        okButtonProps={{ loading: numBusy, "data-testid": "pm-num-config-ok" }}
        onOk={() => void submitNumConfig()}
        onCancel={() => { setNumModal(false); setNumErr(null); }}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: 0 }}>
            人读编号 = 前缀 + 序号。起始号与步长决定序号怎么增长；前缀留空 = 纯数字。
          </Typography.Paragraph>
          {numErr && <Alert type="error" showIcon message={numErr} data-testid="pm-num-config-err" />}
          <Input data-testid="pm-num-prefix" allowClear maxLength={32}
            placeholder="前缀（如 QC-，留空 = 纯数字）"
            value={numPrefix} onChange={(e) => setNumPrefix(e.target.value)} />
          <Space>
            <span>起始号</span>
            <InputNumber data-testid="pm-num-start" min={1} style={{ width: 140 }}
              value={numStart} onChange={(v) => setNumStart(v ?? 100001)} />
            <span>步长</span>
            <InputNumber data-testid="pm-num-step" min={1} style={{ width: 100 }}
              value={numStep} onChange={(v) => setNumStep(v ?? 1)} />
          </Space>
        </Space>
      </ModalShell>
    </div>
  );
}
