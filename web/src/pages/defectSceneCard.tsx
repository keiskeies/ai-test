// 缺陷详情的「执行现场」卡（S-1 / D682）。
//
// 为什么单独一个文件：defectDetail.tsx 已经六百多行（**刻意不写死行数** —— 这种数字每次
// 有人动详情页就过期一次，而过期注释比没注释更误导），而这张卡有**五种状态**各自的文案与
// 四种内容形状（失败原因 / 断言表 / 请求响应摘要 / 截图），塞进去会把详情页的读体淹掉；
// 独立成文件也才有它自己的单测（五种状态逐条钉，见 defectSceneCard.test.tsx）。
//
// 读体之前先记住一件事：`step.detail` 有**两种形状**，只看一种会把另一种画成假空。
// HTTP/场景步 = `{request, response, assertions}`；UI/ADB 用例的汇总节点 =
// `{commands[], artifacts[], vars, error}`，那里 assertions 恒空、断言住在各条命令里、
// 制品（含 reason）住在摘要里。本轮真浏览器走查量到的四个缺陷全部长在「只按第一种写」上
// （断言表空、截图腿空、制品名切错、失败原因没人说），所以改这张卡时**两种都要量**。
//
// 这张卡回答的是「**这一次**、**这一步**、期望什么、实际什么」——
// 缺陷本身说的是「这个用例有问题」，而人点开缺陷时真正想追回的是前者。
import { useEffect, useState } from "react";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Space, Table, Tag, Tooltip, Typography } from "antd";
import { STATUSES, vocabMeta } from "../shared/runVocab";
import { assertTypeLabel } from "../api/req";
import { defectApi, type DefectScene, type DefectSceneArtifact } from "../api/defect";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import { fetchArtifactBlob } from "../shared/artifactSrc";
// 断言行与制品 ref 的换算只有一份（ui/debugRows.ts，报告页与调试面板共用）：
// 现场卡自己另写一遍「怎么从 commands 里收集断言」「怎么把 ref 切成制品名」，
// 就是给「报告页有、现场卡没有」这类分叉留第二把尺子（本次实测到的两个缺陷都长在这上面）。
import { artifactName, assertionRows, cmdLabel } from "../ui/debugRows";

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

/** detail 里本页用得上的四样。取未知形状一律「先判是不是对象/数组」，不假设后端一定带 ——
 *  `detail` 是 JSON 列，缺键是常态不是异常（断言步才有 assertions，纯 HTTP 步只有 request/response）。 */
function detailOf(scene: DefectScene): {
  assertions: SceneAssert[]; request: Record<string, unknown> | null; response: Record<string, unknown> | null;
  /** 用例类汇总节点（ui_case / adb_case）这一步的失败原因：命令级 message 里的那句话。
   *  空数组 = 这一步没有「失败却带原因」的命令行，不画这一栏（不编一句原因）。 */
  stepErrors: string[];
} {
  const d = scene.step?.detail;
  if (!d || typeof d !== "object") {
    return { assertions: [], request: null, response: null, stepErrors: [] };
  }
  const a = d["assertions"];
  const req = d["request"];
  const res = d["response"];
  const cmds = Array.isArray(d["commands"]) ? (d["commands"] as Record<string, unknown>[]) : [];
  // UI/ADB 用例的汇总节点：assertions 那一键恒为空，断言住在 detail.commands 各条里
  // （实测：一条 4 命令的 UI 用例，节点 detail.assertions 是 []，s2/s3 两条各带 1 行断言）。
  // 判据与取法都**照报告页抄**：那边给同一个节点画断言表用的就是 `assertionRows(detail.commands)`
  // （reportDetail.tsx 的 uiAssertRows），提缺陷草稿取断言也走同一个函数（:671）。
  // 现场卡读另一套判据的结果就是本次实测到的那种假空：报告页有断言表、现场卡一张空表。
  const isCaseSummary = scene.step?.kind === "ui_case" || scene.step?.kind === "adb_case";
  const assertions = isCaseSummary
    ? (assertionRows(cmds) as SceneAssert[])
    : (Array.isArray(a) ? (a as SceneAssert[]) : []);
  // 失败原因：命令行的 message（引擎把 `RuntimeError: 定位器…没找到，超时 10s` 这类原文写在这里）。
  // 不取「最后一条」而是取**全部失败行**，再交给 render 侧收口：一次跑挂两条命令时只说一条
  // 就是拿半句冒充全貌，而这两句往往讲的是不同的事（一条超时、一条断言不符）。
  const stepErrors = isCaseSummary
    ? cmds.filter((c) => c && (c.status === "error" || c.status === "fail")
        && typeof c.message === "string" && (c.message as string) !== "")
      .map((c) => String(c.message))
    : [];
  return {
    assertions,
    request: req && typeof req === "object" ? (req as Record<string, unknown>) : null,
    response: res && typeof res === "object" ? (res as Record<string, unknown>) : null,
    stepErrors,
  };
}

/** 单行截断（全站没有这一条的共享 class，各页各写一份 inline，见 styles.css 里那批同类）。
 *  这里抽成一个常量只因为「项」那一列要用在**两个** div 上（类型一行、path 一行），
 *  同一份三行样式抄两遍就是给「改了上面忘了下面」留口子。 */
const ELLIPSIS_LINE: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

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
        // artifactName 不是防御性洁癖：ref 的真实形状是 `{run_id}/{uuid}.png`（实测），而制品端点
        // 认的是 URL 路径里那一段文件名。整根 ref 当 name 传进去等于要 `.../artifacts/{run}/{run}%2F{uuid}.png`
        // ⇒ 404，图永远出不来。报告页取同一批字节时切的就是这一刀（debugRows.artifactName）。
        const u = await fetchArtifactBlob(runId, artifactName(art.ref), { projectId, silent: true });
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
  // reason 是这张图**为什么**被拍（「命令失败自动截图」/「整案终态截图」，ui_core 的制品摘要带的）。
  // 必须标出来：同一次失败常留两三张**内容几乎一样**的 PNG（实测这一步就是两张 270469 字节的
  // 同图不同 ref），不标来源时它们看起来就是同一张图被画了两遍。报告页也是这么标的。
  return (
    <Space direction="vertical" size={2}>
      <img src={url} alt={art.ref} data-testid="defect-scene-shot"
        style={{ maxWidth: "100%", maxHeight: 200, borderRadius: "var(--tp-radius-md)",
          border: "1px solid var(--tp-split)" }} />
      <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-scene-shot-reason">
        {art.reason ?? "截图"}
      </Typography.Text>
    </Space>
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
    const { assertions, request, response, stepErrors } = detailOf(scene);
    const kind = scene.step?.kind;
    // 断言类型的中文按**域**取，判据不在本页另立：UI/ADB 汇总节点的断言行 type 是命令类型
    // （实测 `assert_element`），它只在 ui/commands.ts / adb/commands.ts 那两张表里，
    // 拿接口域的 ASSERT_TYPES 去认会直出裸码 —— 而同一份数据在报告页的断言卡里写的是
    // 「断言元素」（那边交的就是 cmdTableFor，reportDetail.tsx:1037）。
    // cmdLabel 是全仓唯一一处「哪个域用哪张表」，查不到就原样出原码（宁可生码，不可撒谎）。
    const typeLabel = (kind === "ui_case" || kind === "adb_case")
      ? (t: string) => cmdLabel(kind, t)
      : assertTypeLabel;
    const shots = (scene.artifacts ?? []).filter((a) => a.kind === "SCREENSHOT");
    body = (
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {head()}
        {/* 用例类汇总节点的失败原因只住在这里（命令行 message）。不加这一栏，这张卡对
            实测那条缺陷会画成「两步断言都 ✓ + 两张截图」却从头到尾没说为什么失败 ——
            失败的命令（s4）本身 assertions 为空，断言表全绿是它的真实内容，不是 bug，
            但「全绿的表 + 一句都没说」读起来就像系统在装没事。API/场景步没有这一栏
            （stepErrors 只在用例类汇总节点上非空），它们的失败话在断言行的 error 里。 */}
        {stepErrors.length > 0 && (
          <div data-testid="defect-scene-step-error">
            <Typography.Text type="secondary" className="tp-text-sm">失败原因</Typography.Text>
            {stepErrors.map((m, i) => (
              <div key={i}>
                <Typography.Text type="danger" className={"tp-mono tp-text-sm"}>{m}</Typography.Text>
              </div>
            ))}
          </div>
        )}
        {assertions.length > 0 && (
          <Table<SceneAssert> size="small" rowKey={(_, i) => String(i)} pagination={false}
            dataSource={assertions}
            columns={[
              // 「项」= 断言类型 + 它的 path。列宽 110 与列名/列序都逐字抄报告页那张断言表
              // （reportDetail.tsx:1056 的 `{ title: "项", width: 110 }`）—— 同一个含义的列
              // 在两个页面用两个宽度，就是「同一份数据长两样」的开始，所以这里不另起数字。
              // 类型出中文按域取（见上面 typeLabel 的注释），表外值原样回原码。
              { title: "项", dataIndex: "type", width: 110,
                render: (v: unknown, r: SceneAssert) => {
                  const p = typeof r.path === "string" && r.path !== "" ? r.path : null;
                  return (
                    // Tooltip 交的是「类型 + path」整句：类型码可能是表外原码（如 UI 域的
                    // assert_element 在接口词表里没有），path 才是人能读懂的那半句，两处都得能悬停看到。
                    <Tooltip title={typeof v === "string" ? (p ? v + " · " + p : v) : (p ?? undefined)}>
                      <div data-testid="defect-scene-assert-type" className="tp-mono">
                        <div style={ELLIPSIS_LINE}>{typeLabel(String(v ?? "?"))}</div>
                        {/* path 单独一行、各自截断：真浏览器量过，把「类型 · 定位器」连成一句
                            画在同一格，UI 域那种 40 字带引号的定位器（登录页-邮箱输入框[css:input[type="email"]]）
                            会在 110px 的列里折成 7 行、把一行断言顶成 120px 高。
                            分两行后每行各截各的，整格最多两行，全文在 Tooltip 里。 */}
                        {p && <div style={ELLIPSIS_LINE}>{p}</div>}
                      </div>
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
