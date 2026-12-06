// Pilot 悬浮宿主：一颗全局悬浮球 + 一扇可拖动的自由小窗（2026-12-04）。
//
// 挂在 App 里、RouterProvider 之外——它不属于任何路由，所以切页面不会打断它。
//
// 三条不可协商的行为（业主点名）：
//  ① **只有标题栏的关闭键能关**：没有遮罩层，点窗外不关，Esc 不关，底下页面照常操作；
//  ② **关闭 = 隐藏，不是销毁**：窗口常驻 DOM（display:none），会话、在跑的 run、SSE、
//     输入到一半的草稿全都继续——回来看到的是它跑完的样子；
//  ③ 关着的时候球上必须说得出发生了什么：运行中转圈、等待审批亮橙、有新事件到达计未读。
//
// 标题栏里放着「开始新会话 / 重新开始」（testid bench-start）与状态那一格
// （testid bench-status-tag / bench-status）：它们原先在页面参数条上，现在只是搬进窗口，
// testid 与文案一字未动，惰性建会话（R23）也仍然是「点一下不建会话」。
import { useEffect } from "react";
import { Button, Tag } from "antd";
import { CloseOutlined, RobotOutlined } from "../../ui/icons";
import { useAuth } from "../../auth/store";
import { usePilot } from "../store";
import { ballState, isRunning } from "../store";
import { STATUS_TAG_COLOR, statusWord } from "../PilotPanel";
import PilotPanel from "../PilotPanel";
import PilotMark from "./PilotMark";
import { useDragBall } from "./useDragBall";
import { useDragWindow } from "./useDragWindow";
import type { ResizeDir } from "./useDragWindow";

const RESIZE_DIRS: ResizeDir[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
/** 把手的无障碍名称：只说「往哪个方向拉」，不说“resize”这种界面上没出现过的词。 */
const EDGE_LABEL: Record<ResizeDir, string> = {
  n: "上边", s: "下边", e: "右边", w: "左边",
  ne: "右上角", nw: "左上角", se: "右下角", sw: "左下角",
};

export default function PilotDock() {
  const authProject = useAuth((s) => s.project);
  const user = useAuth((s) => s.user);
  const open = usePilot((s) => s.open);
  const armed = usePilot((s) => s.armed);
  const status = usePilot((s) => s.status);
  const replaying = usePilot((s) => s.replaying);
  const unread = usePilot((s) => s.unread);
  const projectId = usePilot((s) => s.projectId);
  const toggleWindow = usePilot((s) => s.toggleWindow);
  const openWindow = usePilot((s) => s.openWindow);
  const closeWindow = usePilot((s) => s.closeWindow);
  const start = usePilot((s) => s.start);
  const { geo, onDragStart, onResizeStart } = useDragWindow();
  const ball = useDragBall();

  // 首屏数据（项目列表 / 模型）与「项目跟随登录快照」都归宿主管：面板自己不再碰路由。
  useEffect(() => { usePilot.getState().bootstrap(); }, []);
  useEffect(() => { usePilot.getState().syncAuthProject(authProject?.id ?? null); }, [authProject?.id]);
  // 登出是 SSE 的第二个出口（第一个是「重新开始」）：不退流就是拿着废 token 每秒重连。
  useEffect(() => { if (!user) usePilot.getState().logoutReset(); }, [user]);

  const state = ballState({ status, open, unread });
  const running = isRunning({ status });

  // 没登录就不画球也不画窗（登录页上飘一个 agent 入口是假的——它按下去必然 401）。
  // 早退放在所有 hook 之后：上面那几个 effect 仍会跑，其中「user 变空 → logoutReset」
  // 正是关流的那条出口，不能因为组件先返回 null 就跳过。
  if (!user) return null;

  return (
    <>
      {/* 窗口常驻 DOM：open=false 只是把它藏起来。卸载它 = 把会话与在跑的 run 一起丢掉，
          正是这次改版要消灭的行为。 */}
      <section
        className="tpf-win" data-testid="pilot-window" data-open={open ? "1" : "0"}
        role="dialog" aria-modal="false" aria-label="Pilot 会话"
        style={{ left: geo.x, top: geo.y, width: geo.w, height: geo.h }}
      >
        <header className="tpf-bar" onPointerDown={onDragStart}>
          <span className="tpf-bar-mark"><RobotOutlined /></span>
          <span className="tpf-bar-name">Pilot</span>
          <span className="tpf-bar-project" title={"当前项目：" + (authProject?.name ?? "未选")}>
            {authProject?.name ?? "未选项目"}
          </span>
          <span className="tpf-bar-spacer" />
          <span data-testid="bench-status-tag" onPointerDown={(e) => e.stopPropagation()}>
            <Tag color={STATUS_TAG_COLOR(status)}>
              状态：<span data-testid="bench-status">{statusWord(replaying, status)}</span>
            </Tag>
          </span>
          <Button size="small" type="primary" data-testid="bench-start"
            disabled={!projectId || running} onPointerDown={(e) => e.stopPropagation()}
            onClick={() => start(authProject?.id)}>
            {armed ? "重新开始" : "开始新会话"}
          </Button>
          <button type="button" className="tpf-bar-close" data-testid="pilot-close"
            aria-label="关闭 Pilot（会话继续运行）" title="关闭 Pilot（会话继续运行）"
            onPointerDown={(e) => e.stopPropagation()} onClick={closeWindow}>
            <CloseOutlined />
          </button>
        </header>

        <div className="tpf-body">
          <PilotPanel />
        </div>

        {/* 八向把手：四条边 + 四个角。把手只有 6px（角 14px），压在内容之上但不吃掉点击——
            再宽就会让贴边的正文行、贴底的发送钮点不动。 */}
        {RESIZE_DIRS.map((dir) => (
          <div key={dir} className={"tpf-edge tpf-edge--" + dir}
            data-testid={"pilot-resize-" + dir}
            aria-label={"调整 Pilot 窗口大小（" + EDGE_LABEL[dir] + "）"}
            onPointerDown={onResizeStart(dir)} />
        ))}
      </section>

      {/* 悬浮球：可拖动、松手吸附到最近的竖边；窗开着时让位（CSS 收掉，不卸载——
          卸载会让未读计数从 0 重新开始）。拖完松手那次 click 由 consumeClick 吞掉，
          否则「拖到左边」会被当成「点了球」而弹窗。 */}
      <button type="button" className="tpf-ball" data-testid="pilot-ball" data-state={state}
        data-dragging={ball.dragging ? "1" : "0"}
        style={{ left: ball.pos.x, top: ball.pos.y }}
        aria-label={open ? "收起 Pilot 窗口" : "打开 Pilot 窗口"} aria-expanded={open}
        onPointerDown={ball.onPointerDown}
        onClick={(e) => {
          if (ball.consumeClick()) { e.preventDefault(); return; }
          if (open) toggleWindow(); else openWindow();
        }}>
        <PilotMark />
        {state === "running" && <span className="tpf-ball-ring" aria-hidden="true" />}
        {state === "approval" && <span className="tpf-ball-dot" aria-label="等待审批" />}
        {state === "unread" && (
          <span className="tpf-ball-badge" data-testid="pilot-ball-badge" aria-label={"新事件 " + unread + " 条"}>
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
    </>
  );
}
