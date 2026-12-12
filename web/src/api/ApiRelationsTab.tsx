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

  const list = (rows: RelationRow[] | null, empty: string, testId: string) => (
    rows == null ? <Typography.Text type="secondary">加载中…</Typography.Text>
      : rows.length === 0 ? <EmptyState compact title={empty} />
        : <div data-testid={testId} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {rows.map((r) => (
            <Space key={r.id} size={8} data-testid={testId + "-row"}>
              <Tag color={METHOD_TAG[r.method] ?? "default"}>{r.method}</Tag>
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
        {list(pre, "还没有前置接口", "api-relation-pre")}
      </div>
      <div>
        <Typography.Text strong>后置接口（依赖我的接口）</Typography.Text>
        <div style={{ marginTop: 8 }}>{ list(postRows, "还没有接口把我当前置", "api-relation-post")}</div>
      </div>
    </div>
  );
}