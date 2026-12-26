/**
 * 接口依赖关系（D505）：对齐 MS「其他信息 → 依赖关系」的前置/后置接口两个清单。
 *
 * 语义边界（组件文案里也要说清楚）：这是**关联/导航**，不是执行编排。MS 的执行路径
 * 不读这些边，我方也不读——把「配了前置接口」说成「执行时会自动先跑它」是假门。
 * 页面上的提示句因此写「只是标注依赖，不会自动执行」。
 */
import { useCallback, useEffect, useState } from "react";
import { Alert, AutoComplete, Button, Space, Tag, Typography, message } from "antd";
import { ApiErr, del, get, post } from "./client";
import type { ApiDef } from "./api";
import { METHOD_TAG } from "../theme";
import EmptyState from "../ui/EmptyState";

interface RelationRow { id: string; name: string; method: string; path: string }

const REL_API = {
  relations: (id: string) => "/api-definitions/" + id + "/relations",
  count: (id: string) => "/api-definitions/" + id + "/relations/count",
};

export default function ApiRelationsTab({ def, canEdit }: { def: ApiDef; canEdit: boolean }) {
  const [pre, setPre] = useState<RelationRow[] | null>(null);
  const [postRows, setPostRows] = useState<RelationRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState<string>("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const q = "?project_id=" + encodeURIComponent(def.project_id);
      const [a, b] = await Promise.all([
        get<{ items: RelationRow[] }>(REL_API.relations(def.id) + q + "&direction=PRE"),
        get<{ items: RelationRow[] }>(REL_API.relations(def.id) + q + "&direction=POST"),
      ]);
      setPre(a.items);
      setPostRows(b.items);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : String(e));
    }
  }, [def.id, def.project_id]);

  useEffect(() => { void load(); }, [load]);

  async function add(): Promise<void> {
    const targetId = pick.trim();
    if (!targetId) return;
    setSaving(true);
    try {
      await post("/api-definitions/relations", {
        project_id: def.project_id, source_id: def.id, target_id: targetId });
      setAdding(false); setPick("");
      message.success("已标记为前置接口");
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : String(e));
    } finally { setSaving(false); }
  }

  async function remove(r: RelationRow): Promise<void> {
    try {
      await del(REL_API.relations(def.id) + "/" + r.id, {
        project_id: def.project_id, definition_id: def.id, target_id: r.id });
      message.success("已取消依赖");
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : String(e));
    }
  }

  const loading = <Typography.Text type="secondary">加载中…</Typography.Text>;

  /** 只画行。**两个方向的空态不住在这里**，各站在自己那一侧画 —— 因为两句话不同，
   *  而且只有一侧有把手可给。画进共用件会变成「条件 primary」：契约门
   *  `emptyStateActions` 读源码文本判把手，`primary={cond ? <Button/> : undefined}`
   *  这种形状它算「有把手」，于是后置那一站的真债会被**结构性地看不见**
   *  （门自己的注释把这类做法叫「纯化妆改动」）。宁可两站各写十行，也不给尺子造盲区。 */
  const rowsBlock = (rows: RelationRow[], testId: string) => (
    <div data-testid={testId} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {rows.map((r) => (
        <Space key={r.id} size={8} data-testid={testId + "-row"}>
          <Tag className="tp-method-tag" color={METHOD_TAG[r.method] ?? "default"}>{r.method}</Tag>
          <a href={"#/api?def=" + encodeURIComponent(r.id)}>{r.name}</a>
          <Typography.Text type="secondary" className="tp-mono tp-text-sm">{r.path}</Typography.Text>
          {canEdit && <Button size="small" type="link" danger
            data-testid={"api-relation-remove-" + r.id}
            onClick={() => void remove(r)}>取消依赖</Button>}
        </Space>))}
    </div>
  );

  return (
    <div data-testid="detail-relations">
      <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="api-relation-hint"
        message="依赖关系只是标注：告诉大家这个接口依赖谁，不会在调试/运行时自动先跑前置接口。"
        description="要在执行时按序跑，请用「场景编排」把两个接口串成两步——那里有看得见的执行顺序与结果。" />
      {err != null && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} message={"依赖清单没拉到：" + err}
          action={<Button size="small" onClick={() => void load()}>重试</Button>} />
      )}
      <div style={{ marginBottom: 16 }}>
        <Space style={{ justifyContent: "space-between", width: "100%", marginBottom: 8 }}>
          <Typography.Text strong>前置接口（我先依赖它们）</Typography.Text>
          {canEdit && (
            <Button size="small" data-testid="api-relation-add"
              onClick={() => setAdding(true)}>添加</Button>
          )}
        </Space>
        {adding && (
          <Space style={{ marginBottom: 8 }} data-testid="api-relation-add-form">
            <AutoComplete style={{ width: 360 }} value={pick} onChange={setPick}
              placeholder="输入目标接口的 id（可从接口详情 URL 的 def= 取）" />
            <Button size="small" type="primary" loading={saving}
              data-testid="api-relation-add-ok" onClick={() => void add()}>确定</Button>
            <Button size="small" onClick={() => { setAdding(false); setPick(""); }}>取消</Button>
          </Space>
        )}
        {/* 前置：这一侧**有**动作，所以空态自带把手（D417 的正解，不是把文案改短）。
            此前这里只有一句「还没有前置接口」，添加钮在标题行最右边，用户读完那句要自己
            抬头去找 —— 而本页签本来就带着那张添加表单，不接进空态是浪费一笔已付的成本。
            `adding` 时不画钮：表单已开着，同一屏两枚入口做同一件事（表单上还挂着「取消」，
            并存会让人不确定哪一枚才算数）。只读时也不画：给只读用户一枚必吃 403 的钮是
            假门（口径：无权限的入口不渲染，不是置灰）。 */}
        {pre == null ? loading : pre.length === 0 ? (
          <EmptyState compact title="还没有前置接口"
            desc="依赖只是标注：告诉别人这个接口要先跑谁，执行时不会自动带跑。"
            primary={canEdit && !adding
              ? <Button size="small" data-testid="api-relation-empty-add"
                  onClick={() => setAdding(true)}>添加前置接口</Button>
              : undefined} />
        ) : rowsBlock(pre, "api-relation-pre")}
      </div>
      <div>
        <Typography.Text strong>后置接口（依赖我的接口）</Typography.Text>
        <div style={{ marginTop: 8 }}>
          {/* 后置：这一侧**没有**动作可给，所以这一格是**明知故犯的不带把手**，理由写在
              这里并进门的账（`emptyStateActions` 基线；基线只准由人往下改）。
              零行的意思是「没有别的接口把我当前置」—— 这是**反查出来的结论**，与本 tab
              上方那一侧「还没装数据的空容器」不是一回事：能改变这件事的动作住在
              **另一个接口**的依赖页签里（去把它的 PRE 加上），在这一侧画钮的三种写法都是
              错的：点了什么也不发生（假门）、把用户支去改别人的关系，或写一句带「」的
              具名控件指路（D417 判的正是这个形状）。
              也不用换成 Alert 来过门：那才是门自己的注释点名的「纯化妆改动」——债还在盘上，
              只是扫描器看不见了。壳跟着语义走：数据为空 = EmptyState（`first`），
              能力边界（连请求都没发过）才是 Alert，判例见 ui/ReferencesDrawer.tsx:196。
              这一站此前一直藏在 `list()` 共用渲染器里（一个 `<EmptyState` 服务两个方向），
              拆开写不是新增的债，是把**本来就存在但尺子看不见**的那一半摊开。 */}
          {postRows == null ? loading : postRows.length === 0 ? (
            <EmptyState compact testId="api-relation-post-empty" title="还没有接口把我当前置"
              desc="别的接口把它标成依赖时，会出现在这里。" />
          ) : rowsBlock(postRows, "api-relation-post")}
        </div>
      </div>
    </div>
  );
}