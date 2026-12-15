// 缺陷详情的「执行现场」卡（S-1 / D682）。
//
// 为什么单独一个文件：defectDetail.tsx 已经 613 行，而这张卡有**五种状态**各自的文案与
// 三种内容形状（断言表 / 请求响应摘要 / 截图），塞进去会把详情页的读体淹掉；
// 独立成文件也才有它自己的单测（五种状态逐条钉，见 defectSceneCard.test.tsx）。
//
// 这张卡回答的是「**这一次**、**这一步**、期望什么、实际什么」——
// 缺陷本身说的是「这个用例有问题」，而人点开缺陷时真正想追回的是前者。
import { useEffect, useState } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Space, Table, Tag, Tooltip, Typography } from "antd";
import { STATUSES, vocabMeta } from "../shared/runVocab";
import { assertTypeLabel } from "../api/req";
import { defectApi, type DefectScene, type DefectSceneArtifact } from "../api/defect";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import { fetchArtifactBlob } from "../shared/artifactSrc";

/** 断言行。后端 `run_step_result.detail["assertions"]` 的元素形状，唯一真相源是
 *  `backend/app/shared/assertions.py:92` 的 `_row()`：
 *  `{type, passed, expected, actual, error}` + 可选 `path` / `scope`；
 *  UI/ADB 侧（`execution/ui_core.py:232`、`adb_core.py:93`）同形但**没有 scope**，
 *  提取证据行（`shared/extract._row`）连 `passed` 都没有 —— 所以除 type 外全部可缺，
 *  判定时按假值处理，与后端「缺 passed 键不参与全绿判定」同一条口径。
 *  本形状与报告页 `AssertRow`（reportDetail.tsx:49）同源但**不 import 它**：
 *  那份是页面内的私有 interface，且带 scope 之外的报告页字段，跨页 import 一个
 *  非导出的类型只会把两个页面的改绑在一起。 */
type SceneAssert = {
  type?: unknown; path?: unknown; expected?: unknown; actual?: unknown;
  passed?: unknown; error?: unknown; scope?: unknown;
};

/** detail 里本页用得上的三样。取未知形状一律「先判是不是对象/数组」，不假设后端一定带 ——
 *  `detail` 是 JSON 列，缺键是常态不是异常（断言步才有 assertions，纯 HTTP 步只有 request/response）。 */
function detailOf(scene: DefectScene): {
  assertions: SceneAssert[]; request: Record<string, unknown> | null; response: Record<string, unknown> | null;
} {
  const d = scene.step?.detail;
  if (!d || typeof d !== "object") return { assertions: [], request: null, response: null };
  const a = d["assertions"];
  const req = d["request"];
  const res = d["response"];
  return {
    assertions: Array.isArray(a) ? (a as SceneAssert[]) : [],
    request: req && typeof req === "object" ? (req as Record<string, unknown>) : null,
    response: res && typeof res === "object" ? (res as Record<string, unknown>) : null,
  };
}

/** JSON 值 → 一行可读文本。断言的 expected/actual 后端是任意 JSON：字符串要能直接读出来
 *  （不带引号），对象要看得出形状。与报告页同款走 JSON.stringify，但字符串特判一次，
 *  否则「期望 0」会显示成 `0` 的引号版本，人读起来像少了一层。 */
function fmtVal(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

/** 截图：制品字节必须走带 Authorization 的 fetch（裸 <img src> 必 401，
 *  理由见 shared/artifactSrc.ts 文件头），所以这里是 effect + revoke，不是纯渲染。
 *  失败只让**这一张图**变一句话，不把整张卡换成错误态 —— 断言差异比截图重要，
 *  一张图取不到不该把人本来能看的现场一起藏了。 */
function SceneShot({ runId, projectId, art }: {
  runId: string; projectId: string; art: DefectSceneArtifact;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let obj: string | null = null;
    setUrl(null); setErr(null);
    void (async () => {
      try {
        const u = await fetchArtifactBlob(runId, art.ref, { projectId, silent: true });
        obj = u;
        if (alive) setUrl(u);
      } catch (e) {
        if (alive) setErr(e instanceof ApiErr ? e.message : "截图取不到");
      }
    })();
    // revoke 在这里、不在 setUrl 之后：卸载/换图时那份 Blob 必须走，漏一次就常驻内存。
    return () => { alive = false; if (obj) URL.revokeObjectURL(obj); };
  }, [runId, projectId, art.ref]);
  if (err !== null) {
    return <Typography.Text type="secondary" className="tp-text-sm">{art.ref}：{err}</Typography.Text>;
  }
  if (url === null) return <Typography.Text type="secondary" className="tp-text-sm">截图加载中…</Typography.Text>;
  return (
    <img src={url} alt={art.ref} data-testid="defect-scene-shot"
      style={{ maxWidth: "100%", maxHeight: 200, borderRadius: "var(--tp-radius-md)",
        border: "1px solid var(--tp-split)" }} />
  );
}

export default function DefectSceneCard({ projectId, defectId }: { projectId: string; defectId: string }) {
  const [scene, setScene] = useState<DefectScene | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const nav = useNavigate();

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      setScene(await defectApi.scene(projectId, defectId));
    } catch (e) {
      // 后端恒 200，走到这里只剩「真取不到」：网络断了、服务挂了。
      // 这时说「现场取不到 + 重试」，绝不说成「没有现场」—— 那是把三态里最坏的一种
      // 画成第二种（口径纪律：没取到 / 取到为空 / 没权限 是三句话）。
      setScene(null);
      setErr(e instanceof ApiErr ? e.message : "执行现场取不到");
    } finally { setLoading(false); }
  };
  // 只跟 projectId/defectId：load 每渲染新建，列进依赖就是「每次渲染重发一次请求」。
  useEffect(() => { void load(); }, [projectId, defectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 无权限：整张卡**不渲染**。口径是「无权限的内容不渲染，不是置灰、不是空态」——
  // 画一张「你没权限看这个」等于把缺位这件事摆在一个人本来就有权看的页面正中间。
  // 后端在这里回 no_perm 而不是 403，正是为了让缺陷本身继续可见。
  if (!loading && scene?.scene_status === "no_perm") return null;

  const runId = scene?.run?.id ?? "";
  const goRun = () => nav("/reports/" + encodeURIComponent(runId));

  // ok / archived 两态共用的头部：哪一次执行（可点）+ 那次运行的终态 + 时间 + 哪一步。
  // 运行终态用 STATUSES（run_record.status 的七态，shared/runVocab.ts:59）——
  // **不是** STEP_STATUSES：那是步骤词表（引擎给 run 写 passed/failed、给 step 发
  // pass/fail，同文件 :69 的注释点着这条别混用）。拿错表的结果是 failed 显示成原码。
  const head = (extra: ReactNode = null) => (
    <Space wrap size={6} data-testid="defect-scene-run">
      {scene?.run ? (
        <Typography.Link onClick={goRun} data-testid="defect-scene-run-link">
          {scene.run.subject_name}
        </Typography.Link>
      ) : <Typography.Text strong>—</Typography.Text>}
      {scene?.run && (() => {
        const m = vocabMeta(STATUSES, scene.run?.status ?? "");
        return <Tag color={m.color}>{m.label}</Tag>;
      })()}
      {scene?.run?.started_at && (
        <Typography.Text type="secondary" className="tp-text-sm">
          {fmtTime(scene.run.started_at) ?? "—"}
        </Typography.Text>
      )}
      {scene?.step?.subject_name && (
        <Typography.Text className="tp-text-sm">步骤：{scene.step.subject_name}</Typography.Text>
      )}
      {/* 数据集展开出来的那一步（row_no > 0）要标行号，否则人会以为缺陷指的是整个节点，
          而它其实只是第 7 行那条数据 —— 同一步名下的两个不同事实。row_no=0 是
          「非数据集行」（0106 的列义），不标。 */}
      {(scene?.step?.row_no ?? 0) > 0 && (
        <Typography.Text type="secondary" className="tp-text-sm">第 {scene?.step?.row_no} 行</Typography.Text>
      )}
      {extra}
    </Space>
  );

  let body: ReactNode;
  if (loading) {
    body = <Typography.Text type="secondary" className="tp-text-sm">执行现场加载中…</Typography.Text>;
  } else if (err !== null) {
    body = (
      <Alert type="error" showIcon data-testid="defect-scene-error" message="执行现场取不到"
        description={err}
        action={<Button size="small" data-testid="defect-scene-retry" onClick={() => void load()}>重试</Button>} />
    );
  } else if (!scene) {
    // 请求成功但 body 空 —— 后端不会这么回，真出现就是契约破了。
    // 如实说「取回来的东西不对」，不许悄悄画成「没有现场」。
    body = <Alert type="error" showIcon data-testid="defect-scene-error" message="执行现场取不到"
      description="服务返回的内容不完整，请刷新或重试。" />;
  } else if (scene.scene_status === "none") {
    // 没有现场是**正常状态**（手工建的缺陷本来就没有），所以既不画成错误态、也不给按钮。
    // 为什么不用 EmptyState：这一格是「这个字段没有值」，不是一个可以补的空列表 ——
    // EmptyState 的 first/filtered 变体按 D417 那把尺子要求配主行动，而世界上不存在
    // 「给这条缺陷补一个现场」这个按钮（画它就是假门）；把它加进无把手基线又是在记假账。
    // 一行说明文字是这个形状唯一诚实的画法（同页「模板字段没取到」同形）。
    body = (
      <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-scene-none">
        这条缺陷没有执行现场 —— 手工登记的缺陷本来就没有；从执行报告里提的缺陷会自动带上那一次的那一步。
      </Typography.Text>
    );
  } else if (scene.scene_status === "missing") {
    // 指针还在、run 已被删。必须把 run id 说出来：人要知道「当时指向哪一次」，
    // 那是唯一剩下的证据。说「没有现场」是拿现在的事实抹掉发生过的事实。
    body = (
      <Alert type="warning" showIcon data-testid="defect-scene-missing" message="执行记录已被删除"
        description={"这条缺陷指向的执行记录（" + (scene.source_run_id ?? "—")
          + "）已经不在了，现场随它一起没了。缺陷保留这个指向，是为了如实记录当时挂在哪。"} />
    );
  } else if (scene.scene_status === "archived") {
    // 已过保留期：引用面（步骤名/状态/耗时）冷表里还有，继续显示；只有明细 body 没了。
    // 与 missing 是两句不同的话 —— 归档是真实发生过、被有意按保留期清理。
    body = (
      <Space direction="vertical" size={8} style={{ width: "100%" }}>
        {head(<Tag>现场已过保留期</Tag>)}
        <Alert type="info" showIcon data-testid="defect-scene-archived" message="明细已过保留期"
          description="这一步的请求 / 响应 / 断言已按项目的报告保留期清理，上面留下的是步骤本身的记录。" />
      </Space>
    );
  } else {
    const { assertions, request, response } = detailOf(scene);
    const shots = (scene.artifacts ?? []).filter((a) => a.kind === "SCREENSHOT");
    body = (
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {head()}
        {assertions.length > 0 && (
          <Table<SceneAssert> size="small" rowKey={(_, i) => String(i)} pagination={false}
            dataSource={assertions}
            columns={[
              // 「项」= 断言类型 + 它的 path（列名与列序抄报告页 :987，两处读同一份数据
              // 就该长得一样）。类型出中文走 assertTypeLabel：表外值原样回原码，
              // 兜底纪律与 runVocab 的 vocabMeta 同一条（宁可生码，不可撒谎）。
              { title: "项", dataIndex: "type", width: 100,
                render: (v: unknown, r: SceneAssert) => {
                  const p = typeof r.path === "string" && r.path !== "" ? r.path : null;
                  return (
                    <Tooltip title={typeof v === "string" ? v : undefined}>
                      <span className="tp-mono" data-testid="defect-scene-assert-type">
                        {assertTypeLabel(String(v ?? "?"))}
                        {p ? " · " + p : ""}
                      </span>
                    </Tooltip>);
                } },
              { title: "预期", dataIndex: "expected", ellipsis: true,
                render: (v: unknown) => <span className="tp-mono">{fmtVal(v)}</span> },
              { title: "实际", dataIndex: "actual", ellipsis: true,
                render: (v: unknown, r: SceneAssert) => (
                  // 取不到实际值时后端把原因放在 error 里（`_row` 的第四参），
                  // 这一栏只画 actual 就会把「响应不是合法 JSON」这类结论说成「—」，
                  // 等于把唯一那句解释吞了。与报告页同款：两个来源并排读。
                  <span className="tp-mono">{fmtVal(v)}
                    {typeof r.error === "string" && r.error !== ""
                      ? <Typography.Text type="danger"> {r.error}</Typography.Text> : ""}
                  </span>) },
              { title: "", dataIndex: "passed", width: 36,
                render: (v: unknown) => (
                  <Typography.Text data-testid="defect-scene-assert-mark"
                    type={v ? "success" : "danger"}>{v ? "✓" : "✗"}</Typography.Text>) },
            ]}
            components={{ body: { row: (p: HTMLAttributes<HTMLTableRowElement>) => (
              <tr {...p} data-testid="defect-scene-assert-row" />) } }} />
        )}
        {(request !== null || response !== null) && (
          // 只给「哪一次请求 + 状态码」这一行摘要，不给 JSON 编辑器：完整报文的家在报告页
          // （那边有请求/响应两个编辑器与日志），这张卡是入口不是副本。
          // 键名照发射器抄：`detail.response` 是 handlers.py:183 `_response_view` 的那份
          // `{status, headers, elapsed_ms, body_size, truncated, body}` —— **是 status，
          // 不是 status_code**（status_code 是 RunResult 上的字段名，另一层）。
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-scene-http">
            {typeof request?.method === "string" ? request.method + " " : ""}
            {typeof request?.url === "string" ? request.url : "请求"}
            {typeof response?.status === "number" ? " → " + response.status : ""}
          </Typography.Text>
        )}
        {shots.length > 0 && (
          <Space size={8} wrap data-testid="defect-scene-shots">
            {shots.map((a) => (
              <SceneShot key={a.ref} runId={runId} projectId={projectId} art={a} />
            ))}
          </Space>
        )}
        <Button size="small" data-testid="defect-scene-open-run" onClick={goRun}>
          打开这份报告
        </Button>
      </Space>
    );
  }

  return (
    <div className="tp-card" style={{ padding: 16, marginBottom: 12 }} data-testid="defect-scene-card">
      <Typography.Title level={5} style={{ marginTop: 0 }} data-testid="defect-scene-title">
        执行现场
      </Typography.Title>
      {body}
    </div>
  );
}
