// 元素库页（T14，§11.4.11 / §11.5.4）：左 ui_module 树 + 右列表 + 新建弹窗 + 回收站三件套。
// 契约（nav.spec.mjs 钉死）：根节点 data-testid="page-ui-elements" + PageHead 标题「元素库」
// （每页恰好一个 .tp-page-title）。
// 两条本模块特有的判断：
// ① 删除不是 Modal.confirm 一把梭——后端对「被未回收 UI 用例引用」回硬 409
//   （R106），details.cases 就是用例清单，必须原样列出来（含 details_hidden 的诚实分支）；
// ② 按钮按权限**隐藏不是禁用**（settings.spec 钉的手感：写入口一个都不渲染）。
// 树徽标读 count（元素+用例合计，ModuleTree 的徽标语义）；本页面自己不碰 count，
// 元素相关的一切（列表、过滤、计数）都以列表行为准——UiModuleNode 注释点名过读错的后果。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Alert, Button, Card, Col, Empty, Input, Modal, Row, Select, Space, Table, Tag, Tooltip,
  Typography, message,
} from "antd";
import { DeleteOutlined, PlusOutlined, ReloadOutlined, UndoOutlined } from "@ant-design/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import ModuleTree from "../api/ModuleTree";
import type { ModNode } from "../api/ModuleTree";
import { flatten, ownModuleIds } from "../shared/moduleTree";
import { uiApi, type ElementRefDetails } from "../api/ui";
import { fmtTime } from "../shared/timefmt";
import type { components } from "../api/schema";

type Row = components["schemas"]["UiElementOut"];

// 定位方式词表 = 后端 ELEMENT_TYPES 全集（id/css/xpath/text/name，R100：§4.4 表 5 个，
// 第 6 种待业主点名 D2）。这里逐一对色，**不留词表外的键**——多一个 `test_id` 之类
// 的键就是给界面挂一个后端给不出的类型，读代码的人会以为它存在。
const LOCATOR_COLOR: Record<string, string> = {
  id: "green", css: "blue", xpath: "purple", text: "cyan", name: "orange",
};
const LOCATOR_OPTIONS = Object.keys(LOCATOR_COLOR).map((t) => ({ value: t, label: t }));

/** 生成物里 UiModuleNode 的可选字段比 ModNode 宽（?: string|null），归一一下。 */
function toMod(n: components["schemas"]["UiModuleNode"]): ModNode {
  return {
    id: n.id, parent_id: n.parent_id ?? null, name: n.name, sort: n.sort,
    status: n.status, count: n.count, children: n.children.map(toMod),
  };
}

function ElementsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:element:create");
  const canUpdate = can(perms, "ui:element:update");
  const canDelete = can(perms, "ui:element:delete");
  const canModCreate = can(perms, "ui:module:create");
  const canModDelete = can(perms, "ui:module:delete");

  const [rows, setRows] = useState<Row[]>([]);
  const [tree, setTree] = useState<ModNode[]>([]);
  const [recycledTree, setRecycledTree] = useState<ModNode[]>([]);
  const [inRecycled, setInRecycled] = useState(false);
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);

  // Ctrl+K 直达落点（T12 的 ?q=<元素id>，R121）：那一行标出来。
  // 以前落点只是「打开元素库」——URL 带着 id，页面一个字不读，paletteNav.ts 的注释
  // 与 palette.spec 的用例名却都写着「高亮定位 / 并高亮」：文案比代码多说了一句。
  // 记「上一个认过的 id」而不是一次性 latch：hash 直访是同文档导航，组件不重建，
  // 一次性 latch 会让第二次 Ctrl+K 落点继续高亮上一条元素（反被自己的钉测出来）。
  // 同一串 q 只认一次，所以用户关掉横幅之后不会被查询串「复活」（api.tsx 的 ?def= 同顾虑）。
  const [sp] = useSearchParams();
  const [hitId, setHitId] = useState<string | null>(null);
  const seenQ = useRef<string | null>(null);
  useEffect(() => {
    const target = sp.get("q");
    if (!target || seenQ.current === target || rows.length === 0) return;
    seenQ.current = target;
    setHitId(rows.some((r) => r.id === target) ? target : null);
  }, [sp, rows]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, l] = await Promise.all([
        uiApi.moduleTree(pid, true),
        uiApi.listElements({ project_id: pid, size: 200, ...(inRecycled ? { recycled: true } : {}) }),
      ]);
      setTree(t.tree.map(toMod)); setRecycledTree(t.recycled.map(toMod)); setRows(l.items);
    } catch { /* toast 已在 client 里弹 */ } finally { setLoading(false); }
  }, [pid, inRecycled]);
  useEffect(() => { void load(); }, [load]);

  const visible = useMemo(() => {
    const sub = moduleId ? ownModuleIds(inRecycled ? recycledTree : tree, moduleId) : null;
    const kw = q.trim().toLowerCase();
    return rows.filter((r) => (!sub || sub.has(r.module_id ?? "__none")))
      .filter((r) => !kw || r.name.toLowerCase().includes(kw));
  }, [rows, tree, recycledTree, moduleId, q, inRecycled]);

  // 落点那条的名字（横幅用）；行本身可能翻在第二页、或被模块筛选挡在列表外，
  // 所以横幅要分两种话说（「已标出」vs「不在当前列表里」），不能一律说已标出。
  const hitRow = useMemo(() => rows.find((r) => r.id === hitId) ?? null, [rows, hitId]);
  const hitVisible = hitRow !== null && visible.some((r) => r.id === hitId);

  // —— 新建（快速弹窗：名称 / 类型▾ / 表达式 / 备注） ——
  const [creating, setCreating] = useState(false);
  const [cName, setCName] = useState("");
  const [cType, setCType] = useState("css");
  const [cLocator, CLocator] = useState("");
  const [cComment, setCComment] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitCreate(): Promise<void> {
    const v = cName.trim();
    if (!v) { message.warning("元素名必填"); return; }
    if (!cLocator.trim()) { message.warning("定位表达式必填"); return; }
    setBusy(true);
    try {
      await uiApi.createElement({
        project_id: pid, name: v, locator_type: cType, locator: cLocator.trim(),
        module_id: moduleId, comment: cComment.trim() || null,
        project_public: true, // 元素库是项目资产（后端默认同值；UI 暂不开放私有元素开关）
      });
      message.success("元素已创建");
      setCreating(false); setCName(""); CLocator(""); setCComment(""); setCType("css");
      await load();
    } catch { /* toast；重名 409 等留在弹窗里改 */ } finally { setBusy(false); }
  }

  // —— 回收：被引用时后端 409，引用清单必须说清楚（R106） ——
  const [refs, setRefs] = useState<{ name: string; details: ElementRefDetails } | null>(null);

  function removeOne(r: Row) {
    Modal.confirm({
      title: "元素放入回收站？",
      content: "「" + r.name + "」进入回收站，可随时恢复；被未回收用例引用时会拒绝并列出是哪几条。",
      okText: "放入回收站", okButtonProps: { danger: true, "data-testid": "ui-element-del-ok" },
      cancelText: "取消",
      onOk: async () => {
        try {
          await uiApi.removeElement(pid, r.id);
          message.success("已放入回收站");
          await load();
        } catch (e) {
          // 硬拦不是失败是保护：409 的 details 直接开清单弹窗，别让它只化成一句 toast
          if (e instanceof ApiErr && e.code === "referenced_by_case") {
            setRefs({ name: r.name, details: e.details as ElementRefDetails });
          } // 其余错误 client 已 toast
        }
      },
    });
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await uiApi.restoreElement(pid, r.id);
      message.success("已恢复");
      await load();
    } catch { /* toast；同名被占 409 要说人话，不静默改名 */ }
  }

  // —— 彻底删除（回收站出口）：逐字输名，服务端同样硬校验 + 引用硬拦（R53/R106） ——
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await uiApi.purgeElement(pid, purge.id, purgeName);
      message.success("已彻底删除，元素名可以重新使用");
      setPurge(null); setPurgeName("");
      await load();
    } catch (e) {
      if (e instanceof ApiErr && e.code === "referenced_by_case") {
        setRefs({ name: purge.name, details: e.details as ElementRefDetails });
        setPurge(null); setPurgeName("");
      } // 其余错误（name_mismatch 等）保持弹窗打开，改名重试或取消
    } finally { setPurging(false); }
  }

  return (
    <Row gutter={16}>
      <Col flex="208px">
        <Card size="small">
          <ModuleTree
            projectId={pid} tree={tree} recycled={recycledTree}
            inRecycled={inRecycled} onToggleRecycled={setInRecycled}
            selected={moduleId} onSelect={setModuleId}
            onChanged={() => void load()}
            canManage={canModDelete} canCreate={canModCreate}
            apiBase="/ui-modules" allLabel="全部元素" noun="元素"
            countTip={"这个数字是这个模块下的未回收元素 + UI 用例合计（直属，不含子模块）。"
              + "下面的列表只有元素，所以用例存在时徽标会比行数大。"}
          />
        </Card>
      </Col>
      <Col flex="auto" style={{ minWidth: 0 }}>
        <Space style={{ marginBottom: 12 }} wrap>
          <Input.Search data-testid="ui-element-search" allowClear style={{ width: 240 }}
            placeholder="搜索元素名" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button icon={<ReloadOutlined />} data-testid="ui-element-reload" onClick={() => void load()}>刷新</Button>
          {canCreate && !inRecycled && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="ui-element-new"
              onClick={() => { setCreating(true); setCName(""); CLocator(""); setCComment(""); setCType("css"); }}>
              新建元素
            </Button>
          )}
        </Space>
        {hitRow && (
          <Alert type="info" showIcon closable data-testid="ui-element-hit" style={{ marginBottom: 12 }}
            message={"快捷搜索定位到「" + hitRow.name + "」"
              + (hitVisible ? "——已在下表标出这一行。"
                // 行可能在第二页、或被模块筛选/回收站视图挡住：那时说「已标出」就是假话，
                // 老实说它没在当前列表里，并给出出口（搜名字）。
                : "——但它不在当前列表里（可能被模块筛选或分页挡住），可在上方搜索框搜它的名字。")}
            description="这条是 Ctrl+K 直达带过来的：URL 里带着元素 id，页面把它认出来并高亮那一行。"
            onClose={() => setHitId(null)} />
        )}
        <Table<Row>
          size="middle" rowKey="id" loading={loading} dataSource={visible}
          rowClassName={(r) => (r.id === hitId ? "tp-row-hit" : "")}
          locale={{ emptyText: (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={inRecycled ? "回收站是空的"
                : rows.length ? "没有匹配的元素，换个关键词或模块试试"
                  : moduleId ? "该模块下还没有元素" : "还没有元素，点右上角新建元素"} />
          ) }}
          columns={[
            { title: "名称", dataIndex: "name", render: (v: string) => (
              <span data-testid="ui-element-row-name">{v}</span>) },
            { title: "定位方式", dataIndex: "locator_type", width: 110, render: (v: string) => (
              <Tag data-testid={"ui-element-tag-" + v} color={LOCATOR_COLOR[v] ?? "default"}>{v}</Tag>) },
            { title: "表达式", dataIndex: "locator", ellipsis: true, render: (v: string) => (
              // 省略 + hover 复制：定位表达式经常长到读不完，复制是刚需不是装饰
              <Typography.Text style={{ maxWidth: "100%" }} copyable={{ text: v }}
                ellipsis={{ tooltip: v }}>{v}</Typography.Text>) },
            { title: "关联用例数", dataIndex: "used_by", width: 110, render: (v: number) => (
              <span data-testid="ui-element-used-by">{v}</span>) },
            { title: "更新时间", key: "upd", width: 150, render: (_, r) => (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
              </Typography.Text>) },
            { title: "", key: "ops", width: 180, render: (_, r) => (
              inRecycled
                ? (
                  <Space size={4}>
                    {canUpdate && (
                      <Button size="small" icon={<UndoOutlined />} data-testid="ui-element-restore"
                        onClick={() => void restoreOne(r)}>恢复</Button>
                    )}
                    {canDelete && (
                      <Button size="small" danger data-testid="ui-element-purge"
                        onClick={() => { setPurge({ id: r.id, name: r.name }); setPurgeName(""); }}>
                        彻底删除
                      </Button>
                    )}
                  </Space>
                )
                : (
                  canDelete && (
                    <Tooltip title="放入回收站">
                      <Button size="small" danger type="text" icon={<DeleteOutlined />}
                        data-testid="ui-element-delete" aria-label={"回收-" + r.name}
                        onClick={() => removeOne(r)} />
                    </Tooltip>
                  )
                )
            ) },
          ]}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {/* 「选中模块」不写「含子模块」：按模块筛选只看这个模块自己的行，与树徽标
              「count=直属未回收元素+用例」同口径（后端 module_services.py:100）。
              三页同一个词，文案不许比代码多说（R120）。 */}
          共 {visible.length} 条{moduleId ? "（选中模块）" : ""}{inRecycled ? " · 回收站视图" : ""}
        </Typography.Text>
      </Col>

      {/* 新建元素：快速弹窗（§11.4.11） */}
      <Modal open={creating} title="新建元素" okText="创建" cancelText="取消"
        confirmLoading={busy} data-testid="ui-element-new-modal"
        okButtonProps={{ "data-testid": "ui-element-new-ok" }}
        onOk={() => void submitCreate()} onCancel={() => setCreating(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="ui-element-name" maxLength={200} value={cName} autoFocus
            placeholder="元素名，如「登录按钮」（项目内唯一）" onChange={(e) => setCName(e.target.value)} />
          <Select data-testid="ui-element-type" style={{ width: "100%" }} value={cType}
            options={LOCATOR_OPTIONS} onChange={setCType} />
          <Input data-testid="ui-element-new-locator" maxLength={500} value={cLocator}
            placeholder="定位表达式，如 #submit-btn 或 //button[@type='submit']"
            onChange={(e) => CLocator(e.target.value)}
            onPressEnter={() => void submitCreate()} />
          <Input.TextArea data-testid="ui-element-new-comment" maxLength={500} rows={2} value={cComment}
            placeholder="备注（可选）" onChange={(e) => setCComment(e.target.value)} />
          {moduleId && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              将创建在当前选中的模块下。
            </Typography.Text>
          )}
        </Space>
      </Modal>

      {/* 回收/彻底删除被引用硬拦（R106）：details.cases 原样列出来，一个都不藏——
          除非调用方没有 ui:case:read（details_hidden），那也得说清「数量照报、名字不说」 */}
      <Modal open={refs !== null} title="删除被拦截：还有 UI 用例在用这个元素"
        okText="知道了" cancelButtonProps={{ style: { display: "none" } }} width={560}
        okButtonProps={{ "data-testid": "ui-element-refs-ok" }}
        onOk={() => setRefs(null)} onCancel={() => setRefs(null)}>
        <div data-testid="ui-element-refs">
          <Typography.Paragraph>
            「{refs?.name}」被 <Typography.Text strong>{refs?.details.referenced_by}</Typography.Text>
            {" "}条未回收的 UI 用例引用，先解引用再来（回收或彻底删除都一样会被拒绝）。
          </Typography.Paragraph>
          {refs?.details.details_hidden ? (
            <Typography.Paragraph type="secondary">
              你没有 UI 用例的读取权限，看不到具体是哪几条——数量照报、明细隐瞒是刻意的，
              请让有用例权限的同事解引用。
            </Typography.Paragraph>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {(refs?.details.cases ?? []).map((c) => (
                <li key={c.id} data-testid="ui-element-ref-case">
                  {c.name}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {" "}（第 {c.step_indexes.map((i) => i + 1).join("、")} 步）
                  </Typography.Text>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>

      {/* 彻底删除：不可逆，输名确认（与 1A/1B 回收站手感一致；服务端同样硬校验） */}
      <Modal
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden width={520}
        title="彻底删除元素？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "ui-element-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}
      >
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          被未回收用例引用的元素即使在回收站里也删不掉（彻底删除同样硬拦）——
          物理删除会让引用它的用例永久指不到定位目标。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入元素名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="ui-element-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </Modal>
    </Row>
  );
}

export default function UiElementsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-elements">
      <PageHead title="元素库" />
      <ProjectGate>{project ? <ElementsWorkbench /> : null}</ProjectGate>
    </div>
  );
}
