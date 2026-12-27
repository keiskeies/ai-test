// 运行记录（§11.4.26 子集 + §13「1A：列表可看，详情后补」）。
// 详情抽屉复用 DebugPanel：调试页看到的断言卡与响应体，在记录里必须是同一套渲染，
// 否则「现场」与「档案」给出两种结论，用户不知道该信谁。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Modal, Select, Space, Tag, Tooltip, Typography, message } from "antd";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import EmptyState from "../ui/EmptyState";
import { ReloadOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import { useNavigate, useSearchParams } from "react-router-dom";
import { registerCommandActions } from "../shared/commandActions";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import RowActions from "../ui/RowActions";
import DebugPanel from "../api/DebugPanel";
import type { DebugResult } from "../api/DebugPanel";
import { statusColor } from "../api/req";
import { ApiErr, get, post } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { SELECTABLE_TRIGGERS, STATUSES, SUBJECT_TYPES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import type { Page, RunRow } from "../api/api";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, appliedFilterCount, columnsScrollX, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import { sceneApi } from "../api/scene";
import type { components } from "../api/schema";

// = OkOut（backend/app/core/errors.py 的 OkOut：删成一条就回 ok=true）。取生成物而不是
// 手抄一份：这个形状全站只有一个定义，抄第二份就是埋分叉（同 adb.ts:96 的处置）。
type OkOut = components["schemas"]["OkOut"];
import { siteOrigin } from "../api/systemParams";
import { writeClipboard } from "../shared/clipboard";
import { FailureKindCell } from "../shared/failureKindCell";
import { FAILURE_KIND_LABELS, WRITTEN_STATUSES } from "../shared/failureVocab";
import { askPilotAboutRun } from "../agent/runPilotContext";
import { usePilot } from "../agent/store";
import ScrollArea from "../ui/ScrollArea";
import { cmdTableFor } from "../ui/debugRows";

// D242：列设置面板要露的列（key 与下方 columns 的 key 逐字一致；ops 是操作钮，不可隐藏）。
const RUN_COL_CHOICES: ColumnChoice[] = [
  { key: "time", label: "时间" },
  { key: "subject", label: "对象" },
  { key: "trigger", label: "触发" },
  { key: "status", label: "状态" },
  // D422.8.1：失败归因默认收起。三条理由，缺一不成立——
  // ① 首屏可见列上限 8（视觉规范 §5.5 的硬门），本页默认已占 7（narrow 档 6）；
  // ② 词表落地前**全部存量行的列值是 NULL**，默认铺满整屏「未分类」是把未知当结论卖；
  // ③ 这列的默认受众只有排障的人，而排障的人已经在点「详情」——列设置里勾一下即可。
  // 它**不进筛选快捷轴**但**能进高级搜索**：后端 RUN_LIST_FILTER 早注册了 failure_kind
  // 的 FieldDecl(enum, nullable)，工具条字段目录是服务端下发的，前端零改动（详见下方注释）。
  { key: "failure_kind", label: "失败类型", defaultHidden: true },
  { key: "code", label: "响应码", defaultHidden: true },
  { key: "elapsed", label: "耗时" },
  { key: "env", label: "环境", defaultHidden: true },
  { key: "operator", label: "执行人" },
];

// 触发来源与状态的展示词表在 shared/runVocab（与后端 Field(pattern=...) 同源，
// 由 runVocab.test.ts 钉死）：原先这两张表写死在本文件里，漂到过「筛选项里有 case、
// 后端 422 拒绝」和「T9 的 queued/running/cancelled 画成生码」两种实际故障。

interface RunDetail extends RunRow {
  request_snapshot: Record<string, unknown> | null;
  // D368：这一格「是什么」由出生点当场盖章（后端 run_record.request_snapshot_grade）。
  // null = 不知道（含全部老行，刻意不回填）⇒ 这张卡不渲染：宁可不给，也不给一个猜的标题。
  request_snapshot_grade: string | null;
  response_snapshot: Record<string, unknown> | null;
  assertions: Array<Record<string, unknown>> | null;
}

// 等级 → 卡头。三档都不是「请求」的对侧：HALF 确实是请求但变量没填（拿它复现会得到
// 另一个 URL），BLUEPRINT 是步骤图，METADATA 只有一个 schedule_task_id。
// 键集与后端 .tmp/gate_d368.py 的词表同源（half/blueprint/metadata），由 D368 门钉住。
const SNAPSHOT_GRADES: Record<string, string> = {
  half: "请求（半成品：变量未渲染）",
  blueprint: "执行蓝本（入队时的图）",
  metadata: "投递元数据",
};

// 快照 → DebugResult：与调试页共用渲染，字段缺失就照实缺失（不编造响应）。
function toResult(d: RunDetail): DebugResult {
  const snap = (d.response_snapshot ?? {}) as Record<string, unknown>;
  return {
    run_id: d.id,
    ok: d.status !== "error",
    passed: d.status === "passed",
    status: d.status_code,
    headers: (snap.headers ?? {}) as Record<string, string>,
    body_text: (snap.body_text as string | undefined) ?? null,
    truncated: Boolean(snap.truncated),
    body_size: Number(snap.body_size ?? 0),
    elapsed_ms: d.elapsed_ms ?? Number(snap.elapsed_ms ?? 0),
    error: d.error,
    assertions: d.assertions ?? [],
    env_name: d.env_name,
  };
}

// 只有接口调试路径（execution/services.py 的 save_run）会写 run_record.assertions，
// 且只写 api_definition/api_case/inline 三种对象；场景与 UI/ADB 运行走 new_run 出生、
// runner 终态收尾，逐条断言按设计只落在 run_step_result.detail 里（runner.py:513 注释
// 是这么写的，全仓 grep `\.assertions =` 也没有别处写这列）。其余对象的记录即使
// 零行也只说明「档案没带行」，不许被面板解读成「没执行任何断言」。
const API_DEBUG_SUBJECTS = new Set(["api_definition", "api_case", "inline"]);

/**
 * ?run=<id> 直达认行的纯判断半边（schedules.tsx:88 / notifyChannels.tsx:141 同形状）：
 * id 在**已加载行**里才认（返回该 id 用于高亮），不在就返回 null——行真的不在加载集里
 * 就老实什么都不标，绝不编一行出来。target 为空同样返回 null。抽成纯函数：这段
 * 「哪条是用户带来的那条」的判断是落点体验的命门，纯测试能钉住它，不必赌组件渲染。
 */
export function pickDeepLinkHit<T extends { id: string }>(rows: T[], target: string | null): string | null {
  if (!target || rows.length === 0) return null;
  return rows.some((r) => r.id === target) ? target : null;
}

/**
 * D424③ 「重跑失败步骤」的行级门（纯函数，runs.test.tsx 直接钉真值表）：
 * 三个合取项，逐项有出处——
 * ① scenario:run 权限位：写端点 runs/{id}/rerun-failed 的 require 就是这一位，
 *    没位的人按了必 403 = 假门（reportDetail 的 canRerun 门同源）；
 * ② subject_type === "scenario"：后端对非场景报告直接 422 rerun_unsupported
 *    （scene.ts:350 注释；api/ui/adb 的整跑家是任务中心），入口就不该出现；
 * ③ status 不在 queued/running：还没跑完就不知道有没有失败步，请求必被
 *    nothing_to_rerun / 状态守卫挡回。
 * reportDetail 额外要 failedTopKeys.length > 0 是它另拉了步骤行；列表行没有步骤
 * 事实，前端不猜「有没有失败步」——没失败步时后端 409 nothing_to_rerun 的诚实
 * toast 就是兜底，列表侧不编一个「看起来有失败」的假判据。
 */
export function canRerunFailedRow(r: RunRow, allowed: boolean): boolean {
  return allowed && r.subject_type === "scenario" && r.status !== "queued" && r.status !== "running";
}

/**
 * D424③ 深链的纯拼装（测试钉字面量）：路由是 createHashRouter（app.tsx:104），
 * `/#/` 段是必须的——少一个 # 对端打开的是服务端路由 /runs，404 或空白，
 * 链接发出去必坏，这不是样式而是正确性。origin 走 siteOrigin()（配了 site_url
 * 用配置值——反向代理/容器内 origin 与外部访问地址不一致，现 window.location.origin
 * 复制出来的链接对端打不开）。
 */
export function runDeepLink(origin: string, runId: string): string {
  return origin + "/#/runs?run=" + runId;
}

function RunsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  // D417：首次为空的空态自带主行动「去接口管理调试」，跳的是 App.tsx 路由表的 api 段。
  const nav = useNavigate();
  // D47-b：页码分页（current/size/total）替换「加载更多」游标追加。一页只许有一个
  // 「我在第几页」的真相——按钮和页码并存就是两把尺子，后端拿 400 禁的正是这个。
  // 默认档位 10：ListPager 档位表（5/10/20/50，D1790 对齐 MS 实测）里的真值，MS 列表默认也是 10。
  const [current, setCurrent] = useState(1);
const [pageSize, setPageSize] = useState(10);
  // 三个筛选合一份状态（reports.tsx 同款）：为的是「回第 1 页」能收在唯一写入口 patch 上，
  // 三个 setState 各写各的时，漏接一个 reset 没人拦得住（reports 转换时被测试逼出来的形状）。
  const [f, setF] = useState<{ trigger?: string; status?: string; subjectType?: string }>({});
  // 任一筛选变化必回第 1 页：停在第 7 页改筛选，落的是新条件下无关的切片甚至空页，
  // 和换档位是同一个 hazard（listPagination.tsx 注释③）。三个筛选只有 patch 这一个写入口，
  // 回页就钉在这唯一入口处，测试从第 3 页改筛选钉它。
  const patch = (p: Partial<typeof f>): void => { setF((old) => ({ ...old, ...p })); setCurrent(1); };
  // 三个快捷轴（对象类型/触发/状态）各 130–140px，与三件套同一行时 1024–1280 视口必折行。
  const quickActive = [!!f.subjectType, !!f.trigger, !!f.status].filter(Boolean).length;
  const resetQuick = (): void => { setF({}); setCurrent(1); };
  // D242：高级搜索条件组 + 列设置偏好。筛选只有 patch 与 setAdvFilter 两个写入口，
  // 两处都回第 1 页（同下方快捷轴的口径）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  // D417（裁定 A）：全页唯一的「被筛了吗」谓词，读的就是 load() 真编进 WHERE 的那几把
  // 尺子——三条快捷轴（f 已提交值，页面上没有草稿轴）+ 高级搜索条件组。它同时驱动
  // 空态的 variant、口径句、primary 三样；两处各写一遍三元早晚分叉。
  const isFiltered = quickActive > 0 || !isFilterEmpty(advFilter);
  // D424② 脚注「当前筛选 M 项」的 M：数法只此一份（appliedFilterCount 是恒等式的宿主，
  // 见 shared/listFilters.mirror.test.ts），isFiltered 恒等于 filterCount > 0——两处各数一遍早晚分叉。
  const filterCount = appliedFilterCount(advFilter, quickActive);
  // 裁定 D：「清除筛选」必须清掉 isFiltered 读过的一切轴（快捷三件 + 条件组），
  // 留一条就是按钮说假话。colPref 是列显隐不是 WHERE 轴，不在清除范围。
  function clearAllFilters(): void { resetQuick(); setAdvFilter(emptyFilter()); }
  // D417：空态主行动「去接口管理调试」的权限门——与后端调试写端点同一条权限位
  // （api_test/services.py 的 perm="api:debug:run"），也是接口管理页调试钮自己的门
  // （api.tsx canDebug）。没这条权限的人到 /api 也按不动调试钮，空态不该给假门。
  const canDebug = can(perms, "api:debug:run");
  // D672 删除的执行记录用的权限位：testplan:report:delete —— 与「删一份报告」同一位。
  //
  // 为什么不另立 testplan:run:delete：删执行记录与删报告都是「销毁执行事实」这一类
  // 破坏权，后端 run_record_delete 也挂的就是这一位。前端另立一位会立刻对不上 ——
  // 有 testplan:run:delete 的人后端照样 403，那是把权限模型撕成两半。
  const canDeleteRun = can(perms, "testplan:report:delete");
  const [colPref, setColPref] = useColumnPrefs("run", RUN_COL_CHOICES.map((c) => c.key));
  const narrowCols = useNarrowColumns();
  useEffect(() => registerCommandActions([
    { id: "runs-refresh", label: "刷新运行记录", run: () => void reload() },
  ]), []);
  const [detail, setDetail] = useState<RunDetail | null>(null);

  // D123 的另一半：adbCaseDetail「执行」投完队列跳 /runs?run=<id>，此前没有任何代码读
  // 这个参数（useSearchParams 全页 0 引用）——参数被静默吞掉，用户落到列表还得自己找。
  // 现在做诚实消费者：?run= 只认**已加载行**里的那条（pickDeepLinkHit，schedules/
  // notifyChannels 同款纯函数）；第一页没回来前挂「正在查找」横幅，加载完没找到就明说
  // 「不在这页里」——不装没看见，也不假高亮。用户关掉横幅后不再被查询串「复活」
  // （dismissed 记的是被关掉的那串 id，换新 run= 仍会重新认——同 schedules seenQ 的顾虑）。
  // 每次 items 变化都重认（不是一次性 latch）：按 miss 横幅翻到别的页码后行真出现时，
  // 横幅必须翻成「已标出」，不能停在假话上。
  const [sp] = useSearchParams();
  const runTarget = sp.get("run");
  const [hitId, setHitId] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  // D127 的教训换了形态仍然成立：load 读 current/pageSize 并把它们放进依赖，但 load
  // 自己绝不写 current/pageSize（只有 pager 回调和 patch 写），也不把 items 放进依赖
  // （load 自己 setItems——写者进自己的依赖就是「响应→新 items→load 换身份→effect 重跑」
  // 的无限回路，reports.tsx 步3b 刚为这个付过学费），所以取数落地不会重建 load、
  // 不会重跑下面的 effect——点一次页码恰好一条请求。
  /* D242/D47-b：列表条件的唯一组装点（页码模式：请求永不带 cursor）。 */
  type RunQuery = {
    pid: string; trigger: string | undefined; status: string | undefined;
    subjectType: string | undefined; filter: FilterDoc; current: number; pageSize: number;
  };
  const query = useMemo<RunQuery>(() => ({
    pid, trigger: f.trigger, status: f.status, subjectType: f.subjectType,
    filter: advFilter, current, pageSize,
  }), [pid, f, advFilter, current, pageSize]);

  const fetchPage = useCallback(async (q: RunQuery) => {
    const u = new URLSearchParams({ project_id: q.pid, size: String(q.pageSize), current: String(q.current) });
    if (q.trigger) u.set("trigger", q.trigger);
    if (q.status) u.set("status", q.status);
    if (q.subjectType) u.set("subject_type", q.subjectType);
    if (!isFilterEmpty(q.filter)) u.set("filter", JSON.stringify(q.filter));
    const r = await get<Page<RunRow>>("/runs?" + u.toString(), { silent: true });
    return { items: r.items, total: r.total ?? null };
  }, []);

  const { rows: items, total, loading, error: loadError, reload } = useServerList({
    query,
    load: fetchPage,
    errorText: "运行记录加载失败",
  });
  const failed = loadError !== null;

  // D123 另一半：?run= 只认已加载行（见上方注释）。
  useEffect(() => {
    if (!runTarget || runTarget === dismissed || items.length === 0) return;
    setHitId(pickDeepLinkHit(items, runTarget));
  }, [runTarget, dismissed, items]);

  async function openDetail(id: string): Promise<void> {
    setDetail(null);
    try { setDetail(await get<RunDetail>("/runs/" + id + "?project_id=" + encodeURIComponent(pid))); }
    catch { /* client 已 toast，抽屉不打开 */ }
  }

  // D424③ 「重跑失败步骤」：POST /runs/{id}/rerun-failed（sceneApi.rerunFailed）。
  // 报数口径逐字跟随 reportDetail.tsx 的 rerunAllFailed（同端点、同一份 RerunFailedOut）：
  // 一步一份新报告 ⇒ 没有「跳到新报告」这一步（跳哪条都是撒谎），留在列表报数；
  // run_id 为空的子项是「这一步没出生」（缺快照等），必须单独数出来——只报「重跑了 N 步」
  // 会把 3 步里 1 步没跑成静默说成 3 步全跑。失败（nothing_to_rerun 409 等）由 client toast。
  async function rerunFailed(r: RunRow): Promise<void> {
    try {
      const out = await sceneApi.rerunFailed(r.id, { project_id: pid });
      const deadSteps = out.runs.filter((x) => !x.run_id).map((x) => x.step_key);
      const passed = out.runs.filter((x) => x.run_id && x.status === "passed").length;
      message.success("已重跑 " + out.runs.filter((x) => x.run_id).length + " 个失败步骤"
        + "（其中 " + passed + " 步这次通过），各出一份新报告"
        + (deadSteps.length > 0
            ? "；" + deadSteps.length + " 步缺快照没能重跑：" + deadSteps.slice(0, 3).join("、")
              + (deadSteps.length > 3 ? "…" : "")
            : "")
        + (out.not_rerun_skipped > 0
            ? "；" + out.not_rerun_skipped + " 个未执行步骤不随失败步重跑" : ""));
      void reload(); // 新 run 各是一条记录；不刷列表，用户看不到重跑出来的那几条（读动作，幂等）
    } catch { /* client 已 toast（nothing_to_rerun / rerun_unsupported），历史不动 */ }
  }

  // D672 「删除」：POST /run-records/{id}/delete（perm testplan:report:delete）。
  //
  // 为什么这里才有删除、而计划报告明细页没有：明细行（PlanReportItemOut）**不存 run 指针**
  // ——那是「生成时刻的结论快照」，删它等于改写历史。run_record 才是执行事实本身，
  // 它在这一屏，删除也只能在这一屏。
  //
  // 文案只说后端真答过的事实（services.py 的 run_record_delete 现核）：删一条记录、
  // 执行中的会被拒。不预告「顺带重算了容器计数」那种用户看不见的事。
  //
  // **不给「强制删除」**：正在跑的记录被删，worker 跑完回来写结果时行已没了 ——
  // 用户看到的是「我明明跑了，报告里没有」。把静默消失做成一个按钮不是产品功能。
  function removeRun(r: RunRow): void {
    Modal.confirm({
      title: "删除这条执行记录？",
      content: "物理删除，不可恢复：这条记录及其结论会一并消失，报告里的计数会随之更新。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "run-delete-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await post<OkOut>("/run-records/" + encodeURIComponent(r.id) + "/delete",
            { project_id: pid, run_id: r.id });
          message.success("已删除");
          // 删掉的就这一行 ⇒ 刷新当前页。不回列表首页：用户是在翻到这一页才决定删的，
          // 把人弹回去等于让他重新翻一遍（读动作，幂等）。
          void reload();
        } catch (e: unknown) {
          // 409「正在执行中」由 client toast 摊出原因；这里只补一件它不知道的事 ——
          // 行还在，所以列表不用刷。其余错误同理（client 已 toast）。
          if (e instanceof ApiErr && e.code === "conflict") void reload();
        }
      },
    });
  }

  // D424③ 「复制链接」：把 siteOrigin() + /#/runs?run=<id> 写进剪贴板。失败必须摊出链接本身
  // （writeClipboard 三态里的 rejected/unsupported——内网 HTTP 下 clipboard 是 undefined，
  // 这条不是边角路径），Modal 里放可选中正文，抄得出才是出路；成功只 toast，不常驻多一块 UI。
  function copyRunLink(r: RunRow): void {
    const link = runDeepLink(siteOrigin(), r.id);
    void writeClipboard(link).then((outcome) => {
      if (outcome === "ok") {
        message.success("链接已复制，发给别人可直接打开这条运行");
        return;
      }
      Modal.info({
        title: "链接没法直接复制",
        content: (
          <div>
            <Typography.Text className="tp-text-sm" type="secondary">
              {outcome === "rejected"
                ? "复制失败，链接已在下方，可全选后自行复制"
                : "当前浏览器不支持剪贴板，链接已在下方，可全选后自行复制"}
            </Typography.Text>
            <Typography.Paragraph
              data-testid="runs-copy-fallback"
              className="tp-mono tp-text-sm"
              style={{ marginTop: 8, marginBottom: 0, userSelect: "text" }}
            >
              {link}
            </Typography.Paragraph>
          </div>
        ),
        okText: "知道了",
      });
    });
  }

  // D242：key 与 RUN_COL_CHOICES 逐字一致——applyColumnPrefs 只按 key 过滤，
  // 只写 dataIndex 的列永远藏不掉（列设置会变成「勾了没反应」的假开关）。
  const cols: Array<ColumnsType<RunRow>[number] & { defaultHidden?: boolean }> = [
    { title: "时间", key: "time", dataIndex: "created_at", width: 132, render: (v: string | null) => (
      // UTC 存储 / Asia/Shanghai 展示（§3.4-6）：换算在 shared/timefmt，页面不碰字符串切片。
      // 老写法 slice(0,19) 显示的是 UTC 钟点，比真实时间早 8 小时，而形状正则测不出来（R68）。
      <Typography.Text className="tp-text-sm" data-testid="run-time">
        {fmtTime(v) ?? "—"}
      </Typography.Text>) },
    { title: "对象", key: "subject", dataIndex: "subject_name", width: 300, render: (v: string, r: RunRow) => (
      <Space size={4}>
        {/* D141：旧兜底 `v ?? 「…已删除」` 删了——subject_name 是 NOT NULL 快照列
            （execution/models.py:22，「对象删除后仍可读」），既不可达、语义也是假的：
            名字为空从来不代表对象被删。 */}
        <Typography.Text data-testid="run-subject">{v}</Typography.Text>
        <Tooltip title={"对象类型：" + r.subject_type}>
          {/* R112：词表查不到就渲染原文——老写法 `=== "api_case" ? "用例" : "接口"`
              会把 ui_case 贴成「接口」，那是主动说错。宁可生码，不可撒谎。 */}
          <Tag data-testid="run-subject-type" style={{ marginInlineEnd: 0 }}
            color={vocabMeta(SUBJECT_TYPES, r.subject_type).color}>
            {vocabMeta(SUBJECT_TYPES, r.subject_type).label}
          </Tag>
        </Tooltip>
      </Space>) },
    { title: "触发", key: "trigger", dataIndex: "trigger", width: 80, render: (v: string) => { const m = TRIGGERS[v] ?? { icon: "?", label: v }; return <span data-testid="run-trigger">{m.icon + " " + m.label}</span>; } },
    { title: "状态", key: "status", dataIndex: "status", width: 88, render: (v: string) => {
      const m = vocabMeta(STATUSES, v);
      return <StatusDot testId="run-status" tone={toneOfTagColor(m.color)}>{m.label}</StatusDot>;
    } },
    // D422.8.1 失败归因列。默认收起的三条理由见 RUN_COL_CHOICES 同 key 处注释。
    // width 212 的推导（照 uiElements.tsx:552 的算法：量字宽 + 实测内边距，不是凑整）：
    // · 不可省略的最长值 = 未分类话术 FAILURE_UNKNOWN_LABEL「未分类（存量未判定或信号不足）」
    //   15 个等宽 CJK 字符 ×13px（.tp-tablecard 单元格 --tp-fs-md=13px，styles.css:1021）
    //   = 195。这句话由契约门两端逐字钉死（failureVocab.test.ts ↔ failure_kind.py），
    //   **不许为了塞进列而缩句**——缩句＝改诚实口径（AGENTS.md §6 冻结条款）；
    // · 横向内边距 = antd middle 密度 cellPaddingInlineMD = paddingXS = 8px，左右 16
    //   （table/style/index.js:219；styles.css 只改过本行的纵向 padding 与字号，横向没动）；
    // · 195 + 16 = 211 → 取 4 的步长 → **212**。
    // 表头不是下限：「失败类型」4 字 ×12px（thead --tp-fs-sm）= 48 + 16 = 64 ≤ 212。
    // 十个正式标签最长 8 字（104 + 16 = 120），所以这列的宽度预算实际是**给未判定态买的**——
    // 把「判不出来」演成「列不够宽所以省略」是本卡明确拒绝的取舍（故也不套 ellipsis 盒）。
    { title: "失败类型", key: "failure_kind", dataIndex: "failure_kind", width: 212, defaultHidden: true,
      render: (v: string | null | undefined) => <FailureKindCell value={v} /> },
    { title: "码", key: "code", dataIndex: "status_code", width: 74, align: "right", defaultHidden: true,
      render: (v: number | null) => (
      <Tag data-testid="run-code" color={statusColor(v)}>{v ?? "—"}</Tag>) },
    { title: "耗时", key: "elapsed", dataIndex: "elapsed_ms", width: 88, align: "right",
      render: (v: number | null) => (
      <Typography.Text className="tp-text-sm">{v == null ? "—" : v + " ms"}</Typography.Text>) },
    { title: "环境", key: "env", dataIndex: "env_name", width: 100, defaultHidden: true, render: (v: string | null) => v ?? "—" },
    ...(narrowCols ? [] : [{ title: "执行人", key: "operator", dataIndex: "created_by_name", width: 96, render: (v: string | null) => v ?? "—" }]),
    // 行操作走 RowActions（2026-12-03 §3）：主操作「详情」+ ⋯。
    // D424③ 推翻了旧注释「⋯ 都还没有对应写路径」的一半：重跑（POST rerun-failed，
    // sceneApi.rerunFailed）与复制链接（纯前端拼深链）的写路径是现成的，本轮补上。
    // 另一半裁定仍然成立并原样记录在这里——「导出报告」与「删除」在 D424 裁定表里
    // 明确**不渲染**：后端没有运行记录的导出端点，也没有单条删除的写路径，
    // 摆两个点了必失败的项就是假门（规范 §8 假门禁令），等接口落地再补。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r: RunRow) => (
      <RowActions testId="runs-row-actions"
        primary={{ label: "详情", testId: "run-detail", onClick: () => void openDetail(r.id) }}
        items={[
          ...(canRerunFailedRow(r, can(perms, "scenario:run"))
            ? [{ key: "rerun-failed", label: "重跑失败步骤", testId: "runs-rerun-failed",
                onClick: () => void rerunFailed(r) }]
            : []),
          { key: "copy-link", label: "复制链接", testId: "runs-copy-link", onClick: () => copyRunLink(r) },
          // D425.3 「请解释这次失败」：拼草稿 → 交 seedDraft，纯客户端，**不引新权限位**
          // （新权限位是口径决定，不该由 UX 卡顺手加）。未失败的行照样渲染——把「失败才给
          // 入口」做成条件渲染，反而让人没法问「为什么这次是误报」。
          // 追加裁定（留痕，业主划掉即翻案）：**标签跟着状态走**。D425.3 要求非失败行也渲染，
          // 但对一条 passed 的行写「请解释这次失败」是在菜单里替用户断言一次并不存在的失败；
          // 中性问法在 buildRunPilotDraft 里已经有分支（「请帮我解读这次运行的结果」），
          // 标签没有理由不比草稿更诚实。判据用 WRITTEN_STATUSES（failureVocab，镜像后端
          // 写归因值的三态），与草稿的分支同源——两处各数一遍早晚分叉。
          // flaky 一律传 null（D425.4：列表行不拉 flaky，宁缺不编整段省略）。
          { key: "ask-pilot",
            label: WRITTEN_STATUSES.includes(r.status) ? "请解释这次失败" : "请解读这次运行",
            testId: "runs-ask-pilot",
            onClick: () => askPilotAboutRun(r, null, (t) => usePilot.getState().seedDraft(t)) },
          // D672 删除：危险项，置底（RowActions 契约）。没这条权限的人**不渲染**而不是置灰
          // —— 无权限的按钮不渲染是全站口径（CLAUDE.md 三态那条）。
          ...(canDeleteRun
            ? [{ key: "delete", label: "删除", testId: "runs-delete",
                onClick: () => removeRun(r) }]
            : []),
        ]} />) },
  ];

  // D424① 可见列先算一份、两处共用（columns 与 scroll.x 必须从同一份列集来）：
  // 原先 scroll.x 写死 980，而默认可见列宽合计只有 132+300+80+88+88+96+96=880——
  // 凭空多出 100px 的幻影横向滚动，且藏列后也不会缩（写死的数感知不到列集变化）。
  const shownCols = applyColumnPrefs(cols, colPref);
  // 高级搜索下拉候选：三轴直接用页面同一份词表（runVocab 是唯一真相）。
  // 触发**只给可承诺项**（与上方快捷筛选同口径）：webhook 零写入方，摆进下拉就是假门。
  // created_by 不给候选（本页不拉成员列表）：id 控件仍可手填，不演「没有这一项」。
  const filterValueOptions: Record<string, Option[]> = {
    subject_type: Object.entries(SUBJECT_TYPES).map(([value, v]) => ({ value, label: v.label })),
    trigger: Object.entries(SELECTABLE_TRIGGERS).map(
      ([value, v]) => ({ value, label: v.icon + " " + v.label })),
    status: Object.entries(STATUSES).map(([value, v]) => ({ value, label: v.label })),
    // D422.8.1 失败类型：字段目录与 WHERE 都是现成的（后端 services.py:59 的
    // FieldDecl(RunRecord.failure_kind, "enum", "失败类型")），本行只补「候选值」这一层
    // 便利——不补也能筛，但值控件会退化成自由文本框，逼用户背 assertion_failed 这种键名。
    // 选项直接摊 failureVocab 的十个键（中文标签 = 列里那句话，两处永不分叉），
    // 且**只给这十个**：unknown / 未分类**不是**列值（列上是 NULL），所以不塞进下拉，
    // 「判不出来的那些」由后端给 nullable enum 开的「为空 / 不为空」两个操作符筛——
    // 编一个 unknown 值进去，发出的 WHERE 永远匹配 0 行，是假门。
    failure_kind: Object.entries(FAILURE_KIND_LABELS).map(([value, label]) => ({ value, label })),
  };

  return (
    <div className="tp-fill tp-fill-body" data-testid="runs-body">
      {/* 一条工具栏：左 = 筛选（视图/高级搜索/列设置 + 三条快捷轴），右 = 刷新。
          此前是两行——三个下拉一行、刷新在第二行最左（动作混在筛选里），看起来像两套工具。 */}
      <ListPanel toolbar={(<>
      {/* D242：高级搜索。条件是 WHERE（后端 RUN_LIST_FILTER），与三条快捷轴
          并行 AND；筛选一变回第 1 页。 */}
      <ListToolbar projectId={pid} viewType="run"
        filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
        quickSearch
        allColumns={RUN_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
        valueOptions={filterValueOptions}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")}
        filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
        filters={(
      <Space wrap data-testid="runs-filters">
        <Select allowClear placeholder="对象类型" style={{ width: 140 }} value={f.subjectType}
          onChange={(v) => patch({ subjectType: v })} data-testid="runs-filter-subject-type"
          options={Object.entries(SUBJECT_TYPES).map(([k, v]) => ({ value: k, label: v.label }))} />
        <Select allowClear placeholder="触发方式" style={{ width: 140 }} value={f.trigger}
          onChange={(v) => patch({ trigger: v })} data-testid="runs-filter-trigger"
          // 与 reports.tsx 同口径（D82）：reserved（webhook，零写入方，待业主裁）不进筛选，
          // 点了必是空表 = 假门。徽标仍查 TRIGGERS 全表，见下方列表的触发列（TRIGGERS 全表查）。
          options={Object.entries(SELECTABLE_TRIGGERS).map(([k, v]) => ({ value: k, label: v.icon + " " + v.label }))} />
        <Select allowClear placeholder="状态" style={{ width: 130 }} value={f.status}
          onChange={(v) => patch({ status: v })} data-testid="runs-filter-status"
          options={Object.entries(STATUSES).map(([k, v]) => ({ value: k, label: v.label }))} />
      </Space>
        )}
        extra={(
        /* 刷新重发**当前页**（load 不带重置语义）：停在第 3 页点刷新被弹回第 1 页，
           等于页码控件说了话而不算数。 */
        <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="runs-refresh"
          aria-label="刷新" onClick={() => void reload()} loading={loading} /></Tooltip>
        )} />
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          message="运行记录没取到" description="可能是角色刚被改动或网络不通，点「刷新」重试" />
      )}
      {/* D123 深链横幅：三态各说一句真话——找到了（标行）/ 第一页还在路上 / 加载完没找到。
          closable 是裁决要求的可关闭；关掉后 dismissed 钉住这串 id，横幅与高亮一起没了，
          不会再被查询串复活。 */}
      {runTarget && runTarget !== dismissed && (
        hitId === runTarget ? (
          <Alert type="info" showIcon closable style={{ marginBottom: 12 }}
            data-testid="runs-deeplink"
            message={"跳转带来的运行 " + runTarget.slice(0, 8) + " 就在下表——已标出这一行。"}
            onClose={() => { setHitId(null); setDismissed(runTarget); }} />
        ) : items.length === 0 && loading ? (
          <Alert type="info" showIcon closable style={{ marginBottom: 12 }}
            data-testid="runs-deeplink"
            message={"正在查找运行 " + runTarget.slice(0, 8) + "…"}
            onClose={() => { setHitId(null); setDismissed(runTarget); }} />
        ) : (
          <Alert type="warning" showIcon closable style={{ marginBottom: 12 }}
            data-testid="runs-deeplink"
            message={"运行 " + runTarget.slice(0, 8) + " 不在这页里——点右上「刷新」或减少筛选"}
            description="列表只带回了已加载的这些行，这条不在其中（也可能被当前筛选挡在了请求外）。"
            onClose={() => { setHitId(null); setDismissed(runTarget); }} />
        )
      )}
      </>)}>
      <AdminTable<RunRow>
        rowKey="id"
        loading={loading}
        columns={shownCols}
        dataSource={items}
        pagination={false}
        // D424①：声明宽 = 可见列数字宽合计，藏一列就跟着缩（列集与 columns 同源，见 shownCols）。
        // 两个附加量都是 0，各有一句出处：selectWidth=0 —— 本页没有勾选列（无 rowSelection）；
        // flexibleFloor=0 —— 上面 cols 每一列都带数字 width（含 fixed right 的 ops 96），
        // 没有弹性列就没有「保底地板」（reports.tsx 给 200 是因为它有不定宽的列）。
        scroll={{ x: columnsScrollX(shownCols, 0, 0) }}
        rowClassName={(r: RunRow) => (r.id === hitId ? "tp-row-hit" : "")}
        // D424③：双击行 = 点主操作（业主点名的高频动作）。键盘 Enter 走 AdminTable 的
        // 网格处理器（首目标就是 run-detail），这里不重复接键。
        onRow={(r) => ({ "data-testid": "run-row", "data-run-id": r.id,
          onDoubleClick: () => void openDetail(r.id) } as React.HTMLAttributes<HTMLTableRowElement> & { "data-run-id": string })}
        locale={{ emptyText: (
          // D417（规范 §8）三档归因：故障 ≠ 被筛空 ≠ 真的没有。锚点 runs-empty-hint 与
          // 「暂时取不到记录」是冻结契约（runs.test.tsx 逐字断言），标题只留诚实口径句；
          // 原先标题里那半句「去接口管理点一次『调试』…」是指路文字，按规范换成
          // 空态正中的真按钮（同权限位、跳 /api），不再让用户读完还得自己抬头找入口。
          <EmptyState testId="runs-empty"
            variant={failed ? "error" : isFiltered ? "filtered" : "first"}
            title={<span data-testid="runs-empty-hint">
              {failed ? "暂时取不到记录" : isFiltered ? "当前筛选下没有匹配的运行记录" : "还没有运行记录"}
            </span>}
            primary={failed ? undefined : isFiltered ? (
              // 裁定 C：清除筛选是读动作，不看新建权限；裁定 4：两态不共用同一个 CTA。
              <Button size="small" data-testid="runs-empty-clear" onClick={clearAllFilters}>清除筛选</Button>
            ) : canDebug ? (
              <Button size="small" type="primary" data-testid="runs-empty-debug"
                onClick={() => nav("/api")}>去接口管理调试一次</Button>
            ) : undefined} />
        ) }}
        cardFooter={(total === null ? undefined : (
          // 页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上）。
          // total 缺键时 ListPager 自己不渲染，这里的壳也要跟着撤——否则卡底只剩一条分隔线。
          // D424② 「共 N 条 · 当前筛选 M 项」的后半腿：M 的数法（条件组条数 + 关键词 0/1 +
          // 快捷轴数）收在 shared/listFilters.appliedFilterCount，勿在此处重写；M 画成
          // ListPager 的**兄弟节点**而不是塞进 ListPager——「共 N 条」话术冻结在 20+ 个页面，
          // 动 ListPager = 动所有页的口径。M=0 时 span 整块不渲染：没筛就别喊「当前筛选 0 项」。
          // 居中口径：M=0 时壳里只剩页码一个子节点，三列 grid 会把它甩进左轨（.tp-cardfoot 的
          // :has 两列规则要恰好两个子节点才触发），这一格就自己顶成 flex 居中（等效原
          // tp-cardfoot--center）；M>0 交回 grid 走 :has 两列规则——脚注左、页码右，与 plans/reports 同排法。
          <div className="tp-cardfoot"
            style={filterCount === 0 ? { display: "flex", justifyContent: "center" } : undefined}>
            {filterCount > 0 && (
              <span data-testid="runs-filter-count" className="tp-cardfoot-note tp-text-sm">
                当前筛选 {filterCount} 项
              </span>
            )}
            <ListPager
              current={current}
              pageSize={pageSize}
              total={total}
              onPage={setCurrent}
              onPageSize={setPageSize}
            />
          </div>
        ))}
      />
      </ListPanel>
      <DrawerShell open={detail !== null} onClose={() => setDetail(null)}
        title={detail ? "运行详情 · " + detail.subject_name : "运行详情"}
        data-testid="run-drawer">
        {detail && (
          <>
          <Space wrap size={6} style={{ marginBottom: 12 }}>
            <span>{((TRIGGERS[detail.trigger] ?? { icon: "?", label: detail.trigger }).icon) + " " + ((TRIGGERS[detail.trigger] ?? { icon: "?", label: detail.trigger }).label)}</span>
            <StatusDot tone={toneOfTagColor(vocabMeta(STATUSES, detail.status).color)}>
              {vocabMeta(STATUSES, detail.status).label}</StatusDot>
            <Tag color={statusColor(detail.status_code)}>{detail.status_code ?? "无响应码"}</Tag>
            {detail.env_name && <Tag>{detail.env_name}</Tag>}
            <Typography.Text type="secondary">谁：{detail.created_by_name ?? "未知"}</Typography.Text>
          </Space>
          {/* D368：以前这张卡不分等级一律叫「请求」，于是场景调试的步骤图和定时的
              {'{schedule_task_id}'} 也被叫成请求——名字撒了谎，比缺一格更坏。现在按出生点
              盖的等级换标题；等级为空的（含全部老行）整张卡不渲染：不知道那格是什么，
              就不要给它编一个标题。 */}
          {detail.request_snapshot_grade && (
            <Card size="small" title={SNAPSHOT_GRADES[detail.request_snapshot_grade]
              ?? "快照等级 " + detail.request_snapshot_grade}
              data-testid="run-request" style={{ marginBottom: 12 }}>
              {/* 快照可能几 KB：200 高的滚动区交给 ScrollArea（渐隐 + 阴影 + 阻断链式滚动），
                  裸 pre + overflow 在深色下没有任何"下面还有"的提示。 */}
              <ScrollArea maxHeight={200} label="请求快照">
                <pre className="tp-mono" style={{ margin: 0 }}>
                  {JSON.stringify(detail.request_snapshot, null, 2)}
                </pre>
              </ScrollArea>
            </Card>
          )}
          {/* 运行记录是失败现场最常回看的地方，失败态同样给 Pilot 出口（蓝图 :1426）。
              D141：subject_name 是 NOT NULL 快照列，草稿直接用它——不存在「对象：null」
              那一格，旧句「取回退链」描述的是已删的兜底。
              不给 requestLine：快照形状是 {method,url,...} 的混合体，拼出来的行不能保证
              真是当时发出去的那一行——宁缺不编。 */}
          {/* 现场与档案同一套渲染，但「行从哪来」两边不同：非接口调试对象的运行
              记录不携带断言行，面板就只说「没带」，不说「没执行」（见上 const 注释）。
              assertionTypeLabels 只在 UI/ADB 两域交命令词表：这两域的断言行 type 是命令值
              （ui_core.py:1074 等），拿接口的 ASSERT_TYPES 查会全数落回裸码。
              **其余域（含 scenario）必须不传** —— 交一张空表等于把这些运行将来可能带的
              接口断言类型也降级成裸码，那是倒退。 */}
          <DebugPanel result={toResult(detail)}
            assertionsKnown={API_DEBUG_SUBJECTS.has(detail.subject_type)}
            assertionTypeLabels={detail.subject_type === "ui_case" || detail.subject_type === "adb_case"
              ? cmdTableFor(detail.subject_type) : undefined}
            subject={detail.subject_name} />
          </>
        )}
      </DrawerShell>
    </div>
  );
}

export default function RunsPage() {
  return (
    <div data-testid="page-runs" className="tp-fill-stack">
      <PageHead title="运行记录"
        desc="调试 / 手动 / 定时 / Pilot 四类触发方式的执行存档；点行查看请求、响应与断言现场。" />
      <ProjectGate>
        <RunsWorkbench />
      </ProjectGate>
    </div>
  );
}
