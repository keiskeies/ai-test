// 场景编辑器（T19，§11.4.9/§11.7.3 三栏工作台）：
// 顶栏（返回/名称/模式/环境/撤销/保存⌘S/调试/执行/取消）+ 左资产树 240 + 画布 flex +
// 右属性面板 360 + 底部问题面板 + 底部运行抽屉。zustand store 是 graph 的单一真相。
// 诚实条款：调试跑未保存草稿（scenario_debug）；执行跑库里已保存的图——有未保存
// 修改先保存，保存不成就停下（不拿草稿演执行，T21）。列表模式（T20）与画布共用同一 store。
import { useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
import {
  Alert, Button, Dropdown, Modal, Select, Space, Spin, Splitter, Tooltip, Typography, message,
} from "antd";
import type { MenuProps } from "antd";
import {
  ArrowLeftOutlined, BugOutlined, MoreOutlined, PanelLeftCloseOutlined, PanelLeftOpenOutlined,
  PanelRightCloseOutlined, PanelRightOpenOutlined, RedoOutlined, SaveOutlined, StopOutlined,
  UndoOutlined,
} from "../ui/icons";
import ProjectGate from "../layout/ProjectGate";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import AssetTree from "./AssetTree";
import Canvas from "./Canvas";
import ConflictModal from "./ConflictModal";
import DebugDrawer, { startRun } from "./DebugDrawer";
import SceneDebugHistoryDrawer from "./SceneDebugHistoryDrawer";
import { sceneApi } from "../api/scene";
// D296：项目版本（只列 open 版本；与 env 同款「改了进草稿，保存才落库」）
import { useVersionOptionsFetch } from "../shared/versionOptions";
import IssuePanel from "./IssuePanel";
import ListMode from "./ListMode";
import PropsPanel from "./PropsPanel";
import RevisionDrawer from "./RevisionDrawer";
import SettingsModal from "./SettingsModal";
import { canRedo, canUndo } from "./graphOps";
import {
  defaultSceneStore, SceneStoreProvider, selectDirty, useSceneApi, useSceneStore,
  type ListFailure, type SceneStoreApi,
} from "./store";
import { usePersistedUiState } from "../ui/usePersistedUiState";

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.closest) return false;
  return !!el.closest("input, textarea, select, .monaco-editor, [contenteditable='true']");
}

/** 环境下拉的空占位分三种真事：缺权限（稳定结论）、没取到（故障）、项目真没有（事实）。
 *  合成一句「还没有环境」会把前两种说成第三种——让人去环境页新建一个本来就有的环境。 */
function envPlaceholder(failed: ListFailure, count: number): string {
  if (failed === "denied") return "无权限看环境";
  if (failed === "error") return "环境没取到";
  return count ? "环境" : "还没有环境";
}

/** D823：三栏默认比例（对齐 MS 线上三栏工作台：资产树 18 / 画布 60 / 属性 22）。
 *  数组同一份给 usePersistedUiState 初值、拖拽百分比与「双击复位」用，别再手抄第二份。 */
const SCENE_PANE_DEFAULT: number[] = [18, 60, 22];
/** D823：键盘调分隔条的一个步长，单位百分点。16px 在 1440 展开时实测 1050 宽的容器里 ≈1.5 点，
 *  取整 2 点（≈21px）——按一次看得见、又不至于推过头。 */
const SCENE_PANE_KEY_STEP = 2;

function Editor(props: { sceneId?: string; embedded?: boolean; onClose?: () => void }) {
  // D299：标签页里同一个编辑器组件可能同时存在多份——id 从 props 来（路由式单画布没有 props
  // 时才回落到 useParams），状态全部走 Provider 注入的那份 store。
  const routeParams = useParams();
  const id = props.sceneId ?? routeParams.id;
  const api = useSceneApi();
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  // D146（§11.5.1 隐藏派，镜像 uiCaseDetail 的 canUpdate 手法）：READONLY 持 scenario:read
  // 能进编辑器（D47），所以入口不藏——进来后由 store.readOnly 关死写把手。
  const canUpdate = can(patternsForProject(project, user?.is_system_admin), "scenario:update");
  const readOnly = useSceneStore((s) => s.readOnly);
  const graphRejected = useSceneStore((s) => s.graphRejected);
  const loading = useSceneStore((s) => s.loading);
  const scenario = useSceneStore((s) => s.scenario);
  const loadFailure = useSceneStore((s) => s.loadFailure);
  const load = useSceneStore((s) => s.load);
  const dirty = useSceneStore(selectDirty);
  const undo = useSceneStore((s) => s.undo);
  const mode = useSceneStore((s) => s.mode);
  const setMode = useSceneStore((s) => s.setMode);
  const envs = useSceneStore((s) => s.envs);
  const envsFailed = useSceneStore((s) => s.assetsFailed.envs);
  // D152：环境清单也可能 >200 条——下拉底部给「加载更多」，游标空（取全了）钮消失。
  const envHasMore = useSceneStore((s) => s.assetsHasMore.envs);
  const envLoadingMore = useSceneStore((s) => s.assetsLoadingMore.envs);
  const loadMoreAssets = useSceneStore((s) => s.loadMoreAssets);
  const envId = useSceneStore((s) => s.envId);
  const setEnvId = useSceneStore((s) => s.setEnvId);
  // 0133：环境组选择（对齐 MS 场景编辑器环境组）——候选单独静默拉，失败按三态说清。
  const envGroupId = useSceneStore((s) => s.envGroupId);
  const setEnvGroupId = useSceneStore((s) => s.setEnvGroupId);
  const envGroups = useSceneStore((s) => s.envGroups);
  const envGroupsFailed = useSceneStore((s) => s.envGroupsFailed);
  const setEnvGroups = useSceneStore((s) => s.setEnvGroups);
  const [fullscreen, setFullscreen] = useState(false);
  const [debugHistOpen, setDebugHistOpen] = useState(false);
  const canRunRead = can(patternsForProject(project, user?.is_system_admin), "api:run:read");
  const versionId = useSceneStore((s) => s.versionId);
  const setVersionId = useSceneStore((s) => s.setVersionId);
  const doUndo = useSceneStore((s) => s.doUndo);
  const doRedo = useSceneStore((s) => s.doRedo);
  const runPhase = useSceneStore((s) => s.run.phase);
  const cancelRequested = useSceneStore((s) => s.run.cancelRequested);
  const toggleRunPanel = useSceneStore((s) => s.toggleRunPanel);
  const [leaveOpen, setLeaveOpen] = useState(false);
  // 版本候选（一份共用，见 shared/versionOptions）：取不到就空（下拉不出现），不影响画布与保存
  const versionOpts = useVersionOptionsFetch(pid);
  // D262：变更历史是只读面（scenario:read 即可），所以入口留在只读组之外。
  const [historyOpen, setHistoryOpen] = useState(false);
  // D309：场景级设置（失败即停 / 超时 / 可见性）。只读也能打开看现状，控件由 readOnly 关。
  const [settingsOpen, setSettingsOpen] = useState(false);
  // W2/W3：三栏尺寸与折叠偏好。尺寸存百分比（视口无关），折叠单独存；
  // 折叠时 size=0，展开回上一次的非零百分比，刷新后同一套布局。
  const [panelSizes, setPanelSizes] = usePersistedUiState<number[]>(
    "scene.panelSizes", SCENE_PANE_DEFAULT, { projectId: pid },
  );
  const [liveSizes, setLiveSizes] = useState<number[]>(panelSizes);
  const [leftCollapsed, setLeftCollapsed] = usePersistedUiState<boolean>(
    "scene.leftCollapsed", false, { projectId: pid },
  );
  const [rightCollapsed, setRightCollapsed] = usePersistedUiState<boolean>(
    "scene.rightCollapsed", false, { projectId: pid },
  );
  const splitRef = useRef<HTMLDivElement>(null);
  // D823：容器宽度变了（视口缩放/折叠）antd 会按新宽度重渲染 bar，用它自己算的 aria 值
  // 覆写我们补的 valuemin/valuemax（实测 1024 视口下变回 65 这类旧口径）。这里量宽进 state，
  // 让补属性的 effect 在宽度变化后重跑一次，边界仍按新容器的 400px/280px 地板折算。
  const [splitWidth, setSplitWidth] = useState(0);
  useEffect(() => {
    const root = splitRef.current;
    if (!root) return;
    setSplitWidth(root.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? root.clientWidth;
      setSplitWidth(Math.round(w));
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, [loading, scenario]);
  /** antd onResize 给 px；转成百分比存，避免换屏后比例失真。容器未量到时保留原值。 */
  const toPercent = (px: number[]): number[] | null => {
    const w = splitRef.current?.clientWidth ?? 0;
    // antd 5.29 的 useResize.getLimitSize 只认「数字 px」或「% 字符串」，遇到 "400px" 这类
    // 字符串会拿 getPtg 当百分比读成 NaN（useSizes 的 postPercentMinSizes 也一样）。所以
    // 下面 Panel 的 px 地板必须是数字；这里再把拖拽回传的 px 挡一道非有限值/非正数，
    // 绝不让 NaN/Infinity 进 liveSizes（否则 flexBasis 变空、aria-valuenow 写 NaN）。
    if (!w || px.length !== 3 || px.some((n) => !Number.isFinite(n) || n <= 0)) return null;
    return px.map((n) => Math.round((n / w) * 1000) / 10);
  };
  const onPanelResize = (px: number[]) => {
    const next = toPercent(px);
    if (next) setLiveSizes(next);
  };
  const onPanelResizeEnd = (px: number[]) => {
    const next = toPercent(px);
    if (next) { setLiveSizes(next); setPanelSizes(next); }
  };

  /** D823：键盘/ARIA 共用的边界值（百分点）——第 i 条分隔条所在分界线在整条 Splitter 里的位置。
   *  夹取用与 Splitter.Panel 同一组数：左 14%–32%、中 ≥400px、右 ≥280px 且 ≤42%；px 下限按
   *  当前容器宽折成百分比（向上取整），容器还没量到时只按百分比夹（jsdom 里 clientWidth=0）。 */
  const boundaryLimits = (i: number, s: number[], w: number): [number, number] => {
    const midMin = w ? Math.ceil((400 / w) * 100) : 0;
    if (i === 0) return [14, Math.min(32, s[0] + s[1] - midMin)];
    const rightMin = w ? Math.ceil((280 / w) * 100) : 0;
    return [Math.max(100 - 42, s[0] + midMin), 100 - rightMin];
  };
  /** D823：把第 i 条分界线挪 ±2 点，只动邻近两栏（总和不破）。上限/下限以当前值为界
   *  （Math.max(hi0, cur) / Math.min(lo0, cur)）——1440 展开时右栏 22% 实测 207px、本就低于
   *  280px 地板：这时向右收窄不动，向左放大放行，一旦放大到合法区就按 280px 封底。 */
  const nudgeBoundary = (i: number, dir: number) => {
    if (i === 0 && leftCollapsed) return;
    if (i === 1 && rightCollapsed) return;
    const cur = i === 0 ? liveSizes[0] : liveSizes[0] + liveSizes[1];
    // 容器未量到（jsdom）时拿 window.innerWidth 当口径，别把 px 地板按 0 算成「可缩到 0%」。
    const [lo0, hi0] = boundaryLimits(i, liveSizes, splitRef.current?.clientWidth || window.innerWidth);
    const lo = Math.min(lo0, cur), hi = Math.max(hi0, cur);
    const next = Math.min(hi, Math.max(lo, cur + dir * SCENE_PANE_KEY_STEP));
    if (next === cur) return;
    const sizes = i === 0
      ? [next, liveSizes[0] + liveSizes[1] - next, liveSizes[2]]
      : [liveSizes[0], next - liveSizes[0], 100 - next];
    setLiveSizes(sizes);
    setPanelSizes(sizes);
  };
  /** D823：antd Splitter 的分隔条（.ant-splitter-bar）自带 role=separator 与 aria-valuenow，
   *  但不可聚焦、没有键盘/双击处理，且百分比 size 下 aria-valuemin/max 实测为 0。antd 只接受
   *  Splitter.Panel 作子元素（useItems 只提取 Panel props），没法塞自己的把手；所以挂载后给
   *  原生两条 bar 补 tabIndex/aria 与事件（拖拽仍走 antd 的 dragger）。liveSizes 变了 React 会
   *  按它自己的 aria-valuenow 重渲染，effect 依赖它再覆写回来——所以属性每次都要重设。
   *  折叠态：两条 bar 一并退出 Tab 序、aria-disabled（antd 此时也已 resizable=false），
   *  展开后恢复；双击复位也只在展开态生效。 */
  useEffect(() => {
    const root = splitRef.current;
    const bars = root ? Array.from(root.querySelectorAll<HTMLElement>(".ant-splitter-bar")) : [];
    if (bars.length !== 2) return;
    const panesOpen = !leftCollapsed && !rightCollapsed;
    const ac = new AbortController();
    const raw = [leftCollapsed ? 0 : liveSizes[0], liveSizes[1], rightCollapsed ? 0 : liveSizes[2]];
    const total = raw[0] + raw[1] + raw[2] || 1;
    const now = [(raw[0] / total) * 100, ((raw[0] + raw[1]) / total) * 100];
    bars.forEach((bar, i) => {
      bar.tabIndex = panesOpen ? 0 : -1;
      bar.setAttribute("aria-orientation", "vertical");
      bar.setAttribute("aria-label", i === 0 ? "调整资产树与画布宽度" : "调整画布与属性面板宽度");
      bar.title = (i === 0 ? "调整资产树与画布宽度" : "调整画布与属性面板宽度") + "：← → 每次 2%（双击复位）";
      if (!panesOpen) {
        bar.setAttribute("aria-disabled", "true");
        bar.setAttribute("aria-valuemin", String(now[i]));
        bar.setAttribute("aria-valuemax", String(now[i]));
        bar.setAttribute("aria-valuenow", String(now[i]));
        return;
      }
      bar.removeAttribute("aria-disabled");
      const [lo0, hi0] = boundaryLimits(i, liveSizes, root?.clientWidth || window.innerWidth);
      const cur = now[i];
      const r1 = (n: number) => String(Math.round(n * 10) / 10);
      bar.setAttribute("aria-valuemin", r1(Math.min(lo0, cur)));
      bar.setAttribute("aria-valuemax", r1(Math.max(hi0, cur)));
      bar.setAttribute("aria-valuenow", r1(cur));
      bar.addEventListener("keydown", (e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          nudgeBoundary(i, e.key === "ArrowRight" ? 1 : -1);
        }
      }, { signal: ac.signal });
      bar.addEventListener("dblclick", () => {
        setLiveSizes([...SCENE_PANE_DEFAULT]);
        setPanelSizes([...SCENE_PANE_DEFAULT]);
      }, { signal: ac.signal });
    });
    return () => ac.abort();
    // loading/scenario 必须进依赖：首屏 loading 或 scenario 未到时上面 early return 的是 Spin，
    // Splitter 还没挂（splitRef.current===null、bars=[]）；只在 liveSizes 变化时重跑的话，
    // 真浏览器里这一跑发生在挂载前，之后再也不会重跑，bar 就留着 antd 的原生属性。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSizes, leftCollapsed, rightCollapsed, setPanelSizes, loading, scenario, splitWidth]);

  // 取消（T21）：run_cancel 在步骤边界生效；409 already_finished（已终态）如实展示。
  const cancelRun = async () => {
    const s = api.getState();
    if (!s.run.runId) return;
    s.markCancelRequested();
    try {
      await sceneApi.cancelRun(s.run.runId, { project_id: s.projectId });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "取消请求没有送达");
    }
  };

  // 这里不再补 toast：client.ts 已经把后端原话弹过一次，再叠一句「可能已被回收或删除」
  // 等于对着 500 也下一次「这条场景没了」的结论（同 adbCaseDetail.tsx:106 的口径）。
  // 页面级真相在下面 loadFailure 分支里说，且 load() 现在自己吞掉 reject，不再外抛。
  useEffect(() => {
    if (id) void load(pid, id, !canUpdate);
  }, [pid, id, load, canUpdate]);

  // 0133：环境组候选（env:group:read 门；403 记 denied，其余记 error，均不弹 toast）。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await get<{ items: { id: string; name: string }[] }>(
          "/env-groups?project_id=" + encodeURIComponent(pid), { silent: true });
        if (alive) setEnvGroups((r.items ?? []).map((g) => ({ id: g.id, name: g.name })), null);
      } catch (e) {
        if (alive) setEnvGroups([], e instanceof ApiErr && e.status === 403 ? "denied" : "error");
      }
    })();
    return () => { alive = false; };
  }, [pid, setEnvGroups]);

  // 未保存离开拦截：data router 的 useBlocker（app.tsx 用 createHashRouter 挂路由）。
  // 早先用「hashchange 拨回去」的做法输给 react-router 自己的 hash 监听（它先注册、
  // 先把页面卸载了），useBlocker 是唯一既拦 <Link>/nav() 也拦浏览器后退的正解。
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => { setLeaveOpen(blocker.state === "blocked"); }, [blocker.state]);

  // 关标签页/刷新：浏览器级确认（内容浏览器自绘，非应用弹窗）
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (selectDirty(api.getState())) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [api]);

  // 快捷键：⌘S 保存 / ⌘Z 撤销 / ⌘⇧Z、⌘Y 重做。输入控件与 Monaco 里的按键不劫持。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl/⌘+J：切底部运行面板（只读也能看进度，所以放在 readOnly 门之前）
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j" && !isTypingTarget(e.target)) {
        e.preventDefault();
        toggleRunPanel();
        return;
      }
      if (readOnly) return; // D146：只读没有保存/撤销/重做，快捷键与钮同一道门
      if (!(e.ctrlKey || e.metaKey) || isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "s") { e.preventDefault(); void api.getState().save(); }
      else if (k === "z" && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); doRedo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doUndo, doRedo, readOnly, api, toggleRunPanel]);

  // 本体没取到：以前这里是 `if (loading || !scenario) return <Spin/>`，而 store 的 load()
  // 在本体 reject 时永远走不到 loading:false —— 404（已回收）与 403（没读权限）都是一句
  // 一闪而过的 toast 加一个永久转圈，没有任何出口。三种原因分开说，口径同 adbCaseDetail。
  if (loadFailure) {
    if (loadFailure.kind === "denied") {
      return (
        <PermEmpty error={loadFailure.err} projectName={project?.name ?? ""}
          context="查看该场景">
          <div style={{ marginTop: 12 }}>
            <Button data-testid="scene-load-back" onClick={() => nav("/scene")}>返回场景列表</Button>
          </div>
        </PermEmpty>
      );
    }
    return (
      <Alert type="warning" showIcon data-testid="scene-load-failed"
        message={loadFailure.kind === "missing" ? "场景加载失败" : "场景没取到"}
        description={loadFailure.kind === "missing"
          ? "这条场景不存在，可能已被删除。"
          : "这条场景没取到（后端没回「不存在」，也还没到没权限那步）——与场景本身无关，重试或看后端日志。"}
        action={
          <Space direction="vertical">
            <Button size="small" data-testid="scene-load-retry"
              onClick={() => { if (id) void load(pid, id, !canUpdate); }}>重试</Button>
            <Button size="small" data-testid="scene-load-back" onClick={() => nav("/scene")}>返回场景列表</Button>
          </Space>
        } />
    );
  }

  if (loading || !scenario) {
    return <Spin style={{ display: "block", margin: "20vh auto" }} data-testid="scene-editor-loading" />;
  }

  // D1211：1440 下实测 18 个控件的工具栏总宽 1541px，容器只有 1248px，主操作「保存/调试/执行」
  // 被挤到第二行（工具栏高 70）。对齐 MS 场景编辑器的一行工具条：把四个只读/低频的
  // 次级动作（变更历史/调试历史/全屏/设置）收进行尾的「更多」菜单，余下控件仍是一级入口。
  // 菜单项里保留原 data-testid（原先挂在 Button 上），e2e 与单测的查询口径不变。
  const sceneMoreItems: MenuProps["items"] = [
    { key: "history", label: <span data-testid="scene-history">变更历史</span> },
    ...(canRunRead ? [{ key: "debug-history", label: <span data-testid="scene-debug-history">调试历史</span> }] : []),
    { key: "fullscreen", label: <span data-testid="scene-fullscreen">{fullscreen ? "退出全屏" : "全屏编辑"}</span> },
    { key: "settings", label: <span data-testid="scene-settings">设置</span> },
  ];
  const onSceneMoreClick: MenuProps["onClick"] = ({ key }) => {
    if (key === "history") setHistoryOpen(true);
    else if (key === "debug-history") setDebugHistOpen(true);
    else if (key === "fullscreen") setFullscreen((v) => !v);
    else if (key === "settings") setSettingsOpen(true);
  };

  return (
    // .tp-fill 的扣减（topbar 56 + pagePad 16×2 = 88px）走 token 体系；
    // min-height 覆写回 560：画布 + 右栏 + 底部面板的最低可用高度比通用 480 更高
    <div data-testid="page-scene-editor" className="tp-fill" style={fullscreen
      ? { position: "fixed", inset: 0, zIndex: "var(--tp-z-fullscreen)", background: "var(--tp-bg-layout)",
        padding: 12, minHeight: 0 }
      : { minHeight: 560 }} data-fullscreen={fullscreen ? "1" : "0"}>
      {readOnly && (
        <Alert type="info" showIcon data-testid="scene-readonly-banner" style={{ marginBottom: 8 }}
          message="当前项目没有 scenario:update 权限，本场景为只读——可查看画布与配置，不能编辑、保存或执行。" />
      )}
      {/* D147：库里被滤掉的畸形步骤必须可观察——画布不是全量，save() 已早退拦下。
          与 D146 只读横幅是两道独立的门，可并存。 */}
      {graphRejected.length > 0 && (
        <Alert type="warning" showIcon data-testid="scene-graph-rejected" style={{ marginBottom: 8 }}
          message={graphRejected.length + " 个步骤形状不合规，未载入画布；保存已被拦下——直接保存会把它们写没，先修复图再保存。"} />
      )}
      <Space className="tp-scene-toolbar" style={{ marginBottom: 8, columnGap: 4 }}>
        <Tooltip title={leftCollapsed ? "展开资产树" : "收起资产树，画布更宽"}>
          <Button data-testid="scene-toggle-assets" size="small" type={leftCollapsed ? "text" : "default"}
            aria-label={leftCollapsed ? "展开资产树" : "收起资产树"}
            icon={leftCollapsed ? <PanelLeftOpenOutlined /> : <PanelLeftCloseOutlined />}
            onClick={() => setLeftCollapsed((v) => !v)} />
        </Tooltip>
        <Button data-testid="scene-back" size="small" icon={<ArrowLeftOutlined />}
          onClick={() => (props.embedded ? props.onClose?.() : nav("/scene"))}>返回</Button>
        <Typography.Text strong className="tp-text-lg">{scenario.name}</Typography.Text>
        <Typography.Text className="tp-text-sm" type="secondary">v{scenario.version}</Typography.Text>
        {dirty && <span data-testid="scene-dirty-dot" title="有未保存修改" style={{
          display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "var(--tp-func-warning)",
        }} />}
        <Space size={0} style={{ border: "1px solid var(--tp-border)", borderRadius: 6, overflow: "hidden" }}>
          <Button data-testid="scene-mode-canvas" size="small"
            autoInsertSpace={false}
            type={mode === "canvas" ? "primary" : "text"}
            onClick={() => setMode("canvas")}>画布</Button>
          <Button data-testid="scene-mode-list" size="small"
            autoInsertSpace={false}
            type={mode === "list" ? "primary" : "text"}
            onClick={() => setMode("list")}>列表</Button>
        </Space>
        <Tooltip title="更多：变更历史 / 调试历史 / 全屏编辑 / 设置">
          <Dropdown menu={{ items: sceneMoreItems, onClick: onSceneMoreClick }} trigger={["click"]} placement="bottomLeft">
            <Button data-testid="scene-more" size="small" aria-label="更多场景操作" icon={<MoreOutlined />} />
          </Dropdown>
        </Tooltip>
        <Tooltip title={rightCollapsed ? "展开属性面板" : "收起属性面板，画布更宽"}>
          <Button data-testid="scene-toggle-props" size="small" type={rightCollapsed ? "text" : "default"}
            aria-label={rightCollapsed ? "展开属性面板" : "收起属性面板"}
            icon={rightCollapsed ? <PanelRightOpenOutlined /> : <PanelRightCloseOutlined />}
            onClick={() => setRightCollapsed((v) => !v)} />
        </Tooltip>
        <Select data-testid="scene-env" size="small" allowClear style={{ minWidth: 100 }} disabled={readOnly}
          placeholder={envPlaceholder(envsFailed, envs.length)}
          value={envId ?? undefined}
          options={envs.map((e) => ({ value: e.id, label: e.name }))}
          dropdownRender={(menu) => (<>
            {menu}
            {/* D152：菜单底部的追加入口；onMouseDown 挡默认行为，点钮不关下拉。
                只读时 Select 本体禁用（D146 既有门），下拉打不开是 antd 的事，不另造。 */}
            {envHasMore && (
              <Button size="small" type="link" data-testid="env-more" disabled={envLoadingMore}
                style={{ width: "100%" }} onMouseDown={(e) => e.preventDefault()}
                onClick={() => void loadMoreAssets("envs")}>加载更多</Button>
            )}
          </>)}
          onChange={(v) => setEnvId(v ?? null)} />
        <Select data-testid="scene-env-group" size="small" allowClear style={{ minWidth: 100 }} disabled={readOnly}
          placeholder={envGroupsFailed === "denied" ? "无权限看环境组"
            : envGroupsFailed === "error" ? "环境组没取到"
            : envGroups.length ? "环境组" : "还没有环境组"}
          value={envGroupId ?? undefined}
          options={envGroups.map((g) => ({ value: g.id, label: g.name }))}
          onChange={(v) => setEnvGroupId(v ?? null)} />
        {versionOpts.length > 0 && (
          <Select data-testid="scene-version" size="small" allowClear style={{ minWidth: 100 }} disabled={readOnly}
            placeholder="版本" value={versionId ?? undefined}
            options={versionOpts.map((v) => ({
              value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
            }))}
            onChange={(v) => setVersionId(v ?? null)} />
        )}
        {/* D146：写钮整组隐藏（§11.5.1 隐藏不是禁用）；取消钮留在外面——它只跟 runPhase 走 */}
        {!readOnly && (<>
        <Tooltip title="撤销（Ctrl+Z）">
          <Button data-testid="scene-undo" size="small" icon={<UndoOutlined />} disabled={!canUndo(undo)}
            onClick={doUndo} />
        </Tooltip>
        <Tooltip title="重做（Ctrl+Shift+Z）">
          <Button data-testid="scene-redo" size="small" icon={<RedoOutlined />} disabled={!canRedo(undo)}
            onClick={doRedo} />
        </Tooltip>
        <Tooltip title="保存（Ctrl+S）">
          <Button type="primary" size="small" data-testid="scene-save" icon={<SaveOutlined />}
            onClick={() => void api.getState().save()}>保存</Button>
        </Tooltip>
        {/* 调试：跑当前未保存草稿（T20，scenario_debug）。例外要说破：公共断言取的是**保存行**
            （后端 405647b 在 enqueue 时快照，`ScenarioDebugIn` 没这个字段），所以改了断言没
            保存就点调试，判的是老断言——界面若只说「跑草稿」就是半句假话。 */}
        <Button data-testid="scene-debug" size="small" icon={<BugOutlined />}
          title="调试当前未保存草稿（不保存也能跑）；公共断言按已保存的判，改了断言要先保存"
          onClick={() => void startRun("debug", api)}>调试</Button>
        {/* 执行：跑库里已保存的场景（T21）；有未保存修改先保存，保存不成不跑草稿 */}
        <Button data-testid="scene-run" size="small"
          title={dirty ? "执行跑已保存的场景：先保存（Ctrl+S）" : "执行已保存的场景（进度见运行抽屉）"}
          disabled={runPhase === "running" || runPhase === "starting"}
          autoInsertSpace={false}
          onClick={() => void startRun("manual", api)}>执行</Button>
        </>)}
        {runPhase === "running" && (
          <Button data-testid="scene-cancel-run" size="small" icon={<StopOutlined />} danger
            title="取消执行（在步骤边界生效，不强杀进行中的请求）"
            disabled={cancelRequested}
            onClick={() => void cancelRun()}>
            {cancelRequested ? "取消中…" : "取消"}
          </Button>
        )}
      </Space>
      {/* W2：三栏由固定 240/360 改为可拖拽 Splitter；折叠经顶栏「资产树 / 属性」按钮，
          尺寸与折叠态按项目持久化（W3）。中列 min 400px，窄屏不会再被压到 184px。 */}
      <div ref={splitRef} data-testid="scene-split-layout" style={{ flex: 1, minHeight: 0 }}>
        <Splitter lazy style={{ height: "100%", gap: 8 }}
          onResize={onPanelResize} onResizeEnd={onPanelResizeEnd}
          onCollapse={(collapsed, sizes) => {
            setLeftCollapsed(collapsed[0]);
            setRightCollapsed(collapsed[2]);
            onPanelResizeEnd(sizes);
          }}>
          <Splitter.Panel size={leftCollapsed ? 0 : `${liveSizes[0]}%`}
            min="14%" max="32%" resizable={!leftCollapsed}
            collapsible={{ showCollapsibleIcon: false }}>
            <div data-testid="scene-assets-pane" style={{ height: "100%", background: "var(--tp-bg-container)", border: "1px solid var(--tp-split)", borderRadius: 8, overflow: "hidden" }}>
              <AssetTree />
            </div>
          </Splitter.Panel>
          <Splitter.Panel size={`${liveSizes[1]}%`} min={400}>
            <div style={{ height: "100%", display: "flex", flexDirection: "column", border: "1px solid var(--tp-split)", borderRadius: 8, overflow: "hidden" }}>
              <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
                {mode === "canvas" ? <Canvas /> : <ListMode />}
              </div>
              <IssuePanel />
            </div>
          </Splitter.Panel>
          <Splitter.Panel size={rightCollapsed ? 0 : `${liveSizes[2]}%`}
            min={280} max="42%" resizable={!rightCollapsed}
            collapsible={{ showCollapsibleIcon: false }}>
            <div data-testid="scene-props-pane" style={{ height: "100%", background: "var(--tp-bg-container)", border: "1px solid var(--tp-split)", borderRadius: 8, overflow: "hidden" }}>
              <PropsPanel />
            </div>
          </Splitter.Panel>
        </Splitter>
      </div>
      <DebugDrawer />
      <ConflictModal />
      <RevisionDrawer open={historyOpen} onClose={() => setHistoryOpen(false)}
        projectId={pid} scenarioId={scenario.id}
        currentVersion={scenario.version} canRestore={!readOnly} dirty={dirty}
        onRestored={() => { void load(pid, scenario.id, !canUpdate); }} />
      <SceneDebugHistoryDrawer open={debugHistOpen} onClose={() => setDebugHistOpen(false)}
        projectId={pid} scenarioId={scenario.id} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <Modal centered open={leaveOpen} data-testid="leave-guard-modal" title="有未保存的修改"
        okText="放弃修改并离开" okButtonProps={{ danger: true, "data-testid": "leave-go" }}
        cancelText="留下继续编辑" cancelButtonProps={{ "data-testid": "leave-stay" }}
        onOk={() => blocker.state === "blocked" && blocker.proceed()}
        onCancel={() => blocker.state === "blocked" && blocker.reset()}>
        <Alert type="warning" showIcon message="现在离开会丢掉未保存的画布改动（Ctrl+S 可保存）。" />
      </Modal>
    </div>
  );
}

/** 列表模式只读预览已由 T20 的 ListMode（可拖拽/勾选/剪贴板）替换，见 ListMode.tsx。 */
export default function SceneEditorPage(props: {
  /** 不传则取路由参数（/scene/:id）。标签页把场景 id 显式传进来。 */
  sceneId?: string;
  /** 不传则用默认实例（路由式单画布 + 全部单测）。标签页每个实例各传一份。 */
  store?: SceneStoreApi;
  /** 嵌进场景页的标签页时为 true：顶栏「返回」改成关标签页，而不是跳 /scene。 */
  embedded?: boolean;
  onClose?: () => void;
} = {}) {
  const { project } = useAuth();
  return (
    <SceneStoreProvider value={props.store ?? defaultSceneStore}>
      <div>
        <ProjectGate>
          {project
            ? <Editor sceneId={props.sceneId} embedded={props.embedded} onClose={props.onClose} />
            : null}
        </ProjectGate>
      </div>
    </SceneStoreProvider>
  );
}
