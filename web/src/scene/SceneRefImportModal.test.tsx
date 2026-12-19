// 0140 场景批量引用导入弹窗：三种取数状态分开（加载/失败可重试/真空集）、
// 只列可引用来源（归档场景不出现）、提交只发勾选来源、逐目标结果/冲突/source_errors
// 原样上屏、无目标/无选择时提交禁用。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import SceneRefImportModal from "./SceneRefImportModal";

const mm = (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {},
  removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false });
Object.defineProperty(window, "matchMedia", { writable: true, value: mm });

const h = vi.hoisted(() => ({
  sceneList: vi.fn(), caseList: vi.fn(), refImport: vi.fn(),
}));
vi.mock("../api/scene", async (orig) => {
  const mod = await orig<typeof import("../api/scene")>();
  return { ...mod, sceneApi: { ...mod.sceneApi, list: h.sceneList, refImport: h.refImport } };
});
vi.mock("../api/apiCase", async (orig) => {
  const mod = await orig<typeof import("../api/apiCase")>();
  return { ...mod, apiCaseViewApi: { ...mod.apiCaseViewApi, list: h.caseList } };
});

const TARGETS = [{ id: "t1", name: "下单主流程" }, { id: "t2", name: "退款流程" }];

function mount(opts: { targets?: typeof TARGETS; onImported?: (o: unknown) => void } = {}) {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <SceneRefImportModal open onClose={() => undefined} projectId="p1"
        targets={opts.targets ?? TARGETS} onImported={opts.onImported} />
    </ConfigProvider>,
  );
}

beforeEach(() => {
  h.sceneList.mockReset();
  h.caseList.mockReset();
  h.refImport.mockReset();
  h.sceneList.mockResolvedValue({
    items: [
      { id: "s1", name: "登录场景", status: "normal" },
      { id: "s2", name: "已归档场景", status: "archived" },
    ],
    total: 2,
  });
  h.caseList.mockResolvedValue({
    items: [{ id: "c1", name: "查询订单" }], total: 1,
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function check(testId: string): void {
  const el = screen.getByTestId(testId);
  const input = el.tagName === "INPUT" ? el : el.querySelector("input");
  fireEvent.click(input ?? el);
}

describe("SceneRefImportModal 0140", () => {
  it("来源加载成功：目标场景上屏，只列 normal 场景与接口用例，未勾选时提交禁用", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("scene-ref-src-scenario-s1")).toBeTruthy());
    expect(screen.getByTestId("scene-ref-src-api_case-c1")).toBeTruthy();
    expect(screen.queryByTestId("scene-ref-src-scenario-s2")).toBeNull();
    expect(screen.getByTestId("scene-ref-import-target-t1").textContent).toContain("下单主流程");
    expect(screen.getByTestId("scene-ref-import-target-t2").textContent).toContain("退款流程");
    expect((screen.getByTestId("scene-ref-import-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(h.sceneList).toHaveBeenCalledWith({ project_id: "p1", current: 1, size: 200, recycled: false });
  });

  it("来源真空集：画「项目里还没有可引用的场景或接口用例」空态（不是错误态）", async () => {
    h.sceneList.mockResolvedValue({ items: [], total: 0 });
    h.caseList.mockResolvedValue({ items: [], total: 0 });
    mount();
    await waitFor(() => expect(screen.getByTestId("scene-ref-import-empty")).toBeTruthy());
    expect(screen.getByTestId("scene-ref-import-empty").textContent).toContain("可引用的场景或接口用例");
    expect(screen.queryByTestId("scene-ref-import-load-failed")).toBeNull();
  });

  it("来源请求失败：画错误态并说明不代表没有；重试后换成来源列表", async () => {
    h.sceneList.mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ items: [{ id: "s1", name: "登录场景", status: "normal" }], total: 1 });
    mount();
    await waitFor(() => expect(screen.getByTestId("scene-ref-import-load-failed")).toBeTruthy());
    expect(screen.getByTestId("scene-ref-import-load-failed").textContent).toContain("不代表项目里没有");
    fireEvent.click(screen.getByTestId("scene-ref-import-retry"));
    await waitFor(() => expect(screen.getByTestId("scene-ref-src-scenario-s1")).toBeTruthy());
  });

  it("勾选来源提交：只发勾选项，逐目标结果/版本/冲突/source_errors 原样上屏，并回调 onImported", async () => {
    h.refImport.mockResolvedValue({
      ok: false,
      added_total: 1, skipped_total: 1,
      source_errors: ["来源 api_case:x 不存在或不可见"],
      results: [
        { target_id: "t1", target_name: "下单主流程", ok: true, version: 5,
          added: 1, skipped: 0, conflicts: [], message: "" },
        { target_id: "t2", target_name: "退款流程", ok: false, version: null,
          added: 0, skipped: 1, conflicts: ["场景「登录场景」已在该场景中引用，已跳过"],
          message: "引用校验失败：步骤引用了不存在的场景" },
      ],
    });
    const onImported = vi.fn();
    mount({ onImported });
    await waitFor(() => expect(screen.getByTestId("scene-ref-src-scenario-s1")).toBeTruthy());
    check("scene-ref-src-scenario-s1");
    await waitFor(() => expect((screen.getByTestId("scene-ref-import-submit") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("scene-ref-import-submit"));
    await waitFor(() => expect(h.refImport).toHaveBeenCalledTimes(1));
    expect(h.refImport).toHaveBeenCalledWith({
      project_id: "p1",
      target_ids: ["t1", "t2"],
      sources: [{ kind: "scenario", id: "s1" }],
    });
    await waitFor(() => expect(screen.getByTestId("scene-ref-import-result")).toBeTruthy());
    expect(screen.getByTestId("scene-ref-import-source-errors").textContent).toContain("api_case:x");
    expect(screen.getByTestId("scene-ref-import-result-t1").textContent).toContain("新版本 v5");
    expect(screen.getByTestId("scene-ref-import-result-t1").textContent).toContain("新增 1");
    const fail = screen.getByTestId("scene-ref-import-result-t2");
    expect(fail.textContent).toContain("未导入");
    expect(fail.textContent).toContain("已在该场景中引用，已跳过");
    expect(fail.textContent).toContain("步骤引用了不存在的场景");
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it("导入请求失败：把 Error.message 摊开，不画成功结果", async () => {
    h.refImport.mockRejectedValue(new Error("缺 scenario:update 权限"));
    mount();
    await waitFor(() => expect(screen.getByTestId("scene-ref-src-scenario-s1")).toBeTruthy());
    check("scene-ref-src-scenario-s1");
    fireEvent.click(screen.getByTestId("scene-ref-import-submit"));
    await waitFor(() => expect(screen.getByTestId("scene-ref-import-error")).toBeTruthy());
    expect(screen.getByTestId("scene-ref-import-error").textContent).toContain("缺 scenario:update 权限");
    expect(screen.queryByTestId("scene-ref-import-result")).toBeNull();
  });

  it("没有目标场景：明说请先勾选，且提交保持禁用", async () => {
    mount({ targets: [] });
    await waitFor(() => expect(screen.getByTestId("scene-ref-import-no-targets")).toBeTruthy());
    expect(screen.getByTestId("scene-ref-import-no-targets").textContent).toContain("请先在场景列表勾选");
    await waitFor(() => expect(screen.getByTestId("scene-ref-src-scenario-s1")).toBeTruthy());
    check("scene-ref-src-scenario-s1");
    expect((screen.getByTestId("scene-ref-import-submit") as HTMLButtonElement).disabled).toBe(true);
  });
});
