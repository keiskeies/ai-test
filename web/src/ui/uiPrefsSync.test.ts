// @vitest-environment jsdom
// ↑ 本仓默认环境是 node（见 vitest.config）；这一层要真的 localStorage 与 window 事件。
//
// 钉的四件事都是「静默出错就没人发现」的那类：
//   ① 远端有值 → 覆盖本地并广播（否则换了设备看不到上次布局）；
//   ② 本地独有 → 补推（否则老版本纯本地偏好第一次上线就丢）；
//   ③ 连写多次 → 只发一个 PATCH，且 body 是完整 map（PATCH 是整体替换 prefs.ui，
//      漏键等于删键）；
//   ④ 拉取失败 → 本地照常可用、不弹错、标记复位以便下次重试。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, get } from "../api/client";
import { hydrateUiPrefs, resetUiPrefsSync, scheduleUiPrefsPush, UI_PREFS_EVENT } from "./uiPrefsSync";

vi.mock("../api/client", () => ({ get: vi.fn(), api: vi.fn() }));

const KEY_A = "tp.ui.proj1.scene.panelSizes";
const KEY_B = "tp.ui.proj1.scene.issuesOpen";

function boxOf(key: string): { v?: number; value?: unknown } | null {
  const raw = localStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

describe("uiPrefsSync", () => {
  beforeEach(() => {
    localStorage.clear();
    resetUiPrefsSync();
    vi.mocked(get).mockReset();
    vi.mocked(api).mockReset();
    vi.mocked(api).mockResolvedValue({});
    vi.useRealTimers();
  });

  it("远端有值：覆盖本地并广播一次", async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 1, value: [10, 40, 50] }));
    vi.mocked(get).mockResolvedValue({
      prefs: { ui: { [KEY_A]: { v: 1, value: [20, 50, 30] } } },
    } as never);
    const onSynced = vi.fn();
    window.addEventListener(UI_PREFS_EVENT, onSynced);

    await hydrateUiPrefs("u1");

    expect(boxOf(KEY_A)).toEqual({ v: 1, value: [20, 50, 30] });
    expect(onSynced).toHaveBeenCalledTimes(1);
    window.removeEventListener(UI_PREFS_EVENT, onSynced);
  });

  it("本地独有：补推一次，body 带上该键", async () => {
    localStorage.setItem(KEY_B, JSON.stringify({ v: 1, value: false }));
    vi.mocked(get).mockResolvedValue({ prefs: { ui: {} } } as never);

    await hydrateUiPrefs("u2");
    await vi.waitFor(() => expect(api).toHaveBeenCalled());

    const body = JSON.parse((vi.mocked(api).mock.calls[0][1] as RequestInit).body as string);
    expect(body.prefs.ui[KEY_B]).toEqual({ v: 1, value: false });
  });

  it("连写多次只发一个 PATCH，且保留远端其它键", async () => {
    vi.useFakeTimers();
    // 先 hydrate 建立「远端全集」：KEY_A 已在云端，KEY_B 是本次新写的
    localStorage.setItem(KEY_A, JSON.stringify({ v: 1, value: [20, 50, 30] }));
    vi.mocked(get).mockResolvedValue({ prefs: { ui: { [KEY_A]: { v: 1, value: [20, 50, 30] } } } } as never);
    await hydrateUiPrefs("u3");
    vi.mocked(api).mockClear();

    scheduleUiPrefsPush(KEY_B, { v: 1, value: true });
    scheduleUiPrefsPush(KEY_B, { v: 1, value: false });
    expect(api).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(800);
    expect(api).toHaveBeenCalledTimes(1);
    const body = JSON.parse((vi.mocked(api).mock.calls[0][1] as RequestInit).body as string);
    expect(body.prefs.ui[KEY_B]).toEqual({ v: 1, value: false });
    expect(body.prefs.ui[KEY_A]).toEqual({ v: 1, value: [20, 50, 30] });
  });

  it("hydrate 之前写盘只攒不推（否则整体替换会删掉别的设备存的键）", async () => {
    vi.useFakeTimers();
    vi.mocked(get).mockResolvedValue({ prefs: { ui: { [KEY_A]: { v: 1, value: 1 } } } } as never);

    scheduleUiPrefsPush(KEY_B, { v: 1, value: true });
    await vi.advanceTimersByTimeAsync(900);
    expect(api).not.toHaveBeenCalled();

    await hydrateUiPrefs("u5");
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const body = JSON.parse((vi.mocked(api).mock.calls[0][1] as RequestInit).body as string);
    expect(body.prefs.ui[KEY_A]).toEqual({ v: 1, value: 1 });   // 远端的键一个不少
    expect(body.prefs.ui[KEY_B]).toEqual({ v: 1, value: true }); // 本地这次写的也在
  });

  it("拉取失败：不抛、不弹错，本地值原样保留", async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 1, value: [10, 40, 50] }));
    vi.mocked(get).mockRejectedValue(new Error("network"));

    await expect(hydrateUiPrefs("u4")).resolves.toBeUndefined();
    expect(boxOf(KEY_A)).toEqual({ v: 1, value: [10, 40, 50] });
    // 失败后标记复位：同一用户再调会重新拉（由下一次进入页面触发）
    vi.mocked(get).mockResolvedValue({ prefs: { ui: {} } } as never);
    await hydrateUiPrefs("u4");
    expect(get).toHaveBeenCalledTimes(2);
  });
});
