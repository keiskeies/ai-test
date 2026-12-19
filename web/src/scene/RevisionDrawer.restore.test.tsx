// 0140 场景版本恢复（检出/回滚）：按 has_snapshot 决定「可恢复」还是诚实说没有快照；
// 抽屉内二次确认（dirty 警告 + 新版本号），调 version-checkout 带 current_version 乐观锁，
// 成功后回调 onRestored 并重拉历史；失败把 Error.message 摊开且不谎报成功。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import RevisionDrawer from "./RevisionDrawer";
import type { ScenarioRevisionRow } from "../api/scene";

const mm = (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {},
  removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false });
Object.defineProperty(window, "matchMedia", { writable: true, value: mm });

const h = vi.hoisted(() => ({
  revisions: vi.fn(), revisionDiff: vi.fn(), versionCheckout: vi.fn(),
}));
vi.mock("../api/scene", async (orig) => {
  const mod = await orig<typeof import("../api/scene")>();
  return { ...mod, sceneApi: { ...mod.sceneApi, revisions: h.revisions,
    revisionDiff: h.revisionDiff, versionCheckout: h.versionCheckout } };
});

const rows: ScenarioRevisionRow[] = [
  { id: "r3", scenario_id: "s1", version: 3, actor_id: "u1", actor_name: "张三",
    changed: [], created_at: "2026-12-18T03:04:05+00:00", has_snapshot: true },
  { id: "r2", scenario_id: "s1", version: 2, actor_id: "u1", actor_name: "张三",
    changed: [], created_at: "2026-12-17T03:04:05+00:00", has_snapshot: true },
  { id: "r1", scenario_id: "s1", version: 1, actor_id: "u1", actor_name: "张三",
    changed: [], created_at: "2026-12-16T03:04:05+00:00", has_snapshot: false },
];

type Props = {
  currentVersion?: number;
  canRestore?: boolean;
  dirty?: boolean;
  onRestored?: () => void;
};

function mount(p: Props = {}) {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RevisionDrawer open onClose={() => undefined} projectId="p1" scenarioId="s1"
        currentVersion={p.currentVersion ?? 3}
        canRestore={p.canRestore ?? true}
        dirty={p.dirty}
        onRestored={p.onRestored} />
    </ConfigProvider>,
  );
}

beforeEach(() => {
  h.revisions.mockReset();
  h.revisionDiff.mockReset();
  h.versionCheckout.mockReset();
  h.revisions.mockResolvedValue({ items: rows, next_cursor: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("RevisionDrawer 0140 版本恢复", () => {
  it("当前版本打标；有快照的旧版本给恢复入口，无快照的诚实说不能恢复", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("scene-revision-current")).toBeTruthy());
    expect(screen.getByTestId("scene-revision-current").textContent).toContain("当前版本");
    expect(screen.getByTestId("scene-revision-restore-2")).toBeTruthy();
    expect(screen.getByTestId("scene-revision-nosnap-1").textContent).toContain("没有完整内容快照");
    // 当前版本本身不给「恢复为当前」入口
    expect(screen.queryByTestId("scene-revision-restore-3")).toBeNull();
  });

  it("确认条带 dirty 警告与新版本号；确认后按 current_version 调 version-checkout，成功后回调并刷新", async () => {
    h.versionCheckout.mockResolvedValue({ id: "s1", version: 4 });
    const onRestored = vi.fn();
    mount({ dirty: true, onRestored });
    await waitFor(() => expect(screen.getByTestId("scene-revision-restore-2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("scene-revision-restore-2"));
    const confirm = screen.getByTestId("scene-revision-restore-confirm");
    expect(confirm.textContent).toContain("未保存修改");
    expect(confirm.textContent).toContain("v4");
    fireEvent.click(screen.getByTestId("scene-revision-restore-ok"));
    await waitFor(() => expect(h.versionCheckout).toHaveBeenCalledTimes(1));
    expect(h.versionCheckout).toHaveBeenCalledWith("s1", {
      project_id: "p1", scenario_id: "s1", version: 2, current_version: 3,
    });
    await waitFor(() => expect(screen.getByTestId("scene-revision-restore-msg")).toBeTruthy());
    expect(screen.getByTestId("scene-revision-restore-msg").textContent).toContain("v4");
    expect(onRestored).toHaveBeenCalledTimes(1);
    // 成功后重拉历史（首屏 1 次 + 恢复后 1 次）
    await waitFor(() => expect(h.revisions).toHaveBeenCalledTimes(2));
  });

  it("取消二次确认：不调接口，确认条消失", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("scene-revision-restore-2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("scene-revision-restore-2"));
    fireEvent.click(screen.getByTestId("scene-revision-restore-cancel"));
    expect(screen.queryByTestId("scene-revision-restore-confirm")).toBeNull();
    expect(h.versionCheckout).not.toHaveBeenCalled();
  });

  it("恢复失败：摊开 Error.message，不画成功提示、不回调", async () => {
    h.versionCheckout.mockRejectedValue(new Error("版本已变化（当前 v5），请刷新后重试"));
    const onRestored = vi.fn();
    mount({ onRestored });
    await waitFor(() => expect(screen.getByTestId("scene-revision-restore-2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("scene-revision-restore-2"));
    fireEvent.click(screen.getByTestId("scene-revision-restore-ok"));
    await waitFor(() => expect(screen.getByTestId("scene-revision-restore-error")).toBeTruthy());
    expect(screen.getByTestId("scene-revision-restore-error").textContent)
      .toContain("版本已变化（当前 v5）");
    expect(screen.queryByTestId("scene-revision-restore-msg")).toBeNull();
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("无恢复权限（canRestore=false）：不渲染恢复入口，也不画「无快照」说明", async () => {
    mount({ canRestore: false });
    await waitFor(() => expect(screen.getByTestId("scene-revision-current")).toBeTruthy());
    expect(screen.queryByTestId("scene-revision-restore-2")).toBeNull();
    expect(screen.queryByTestId("scene-revision-nosnap-1")).toBeNull();
  });

  it("未传 currentVersion：不画当前版本标记与恢复入口（老调用方兼容）", async () => {
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <RevisionDrawer open onClose={() => undefined} projectId="p1" scenarioId="s1"
          canRestore />
      </ConfigProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("scene-revisions-list")).toBeTruthy());
    expect(screen.queryByTestId("scene-revision-current")).toBeNull();
    expect(screen.queryByTestId("scene-revision-restore-2")).toBeNull();
    expect(screen.queryByTestId("scene-revision-nosnap-1")).toBeNull();
  });
});
