// 项目应用开关（D318）：侧栏与分享/脑图入口读的是这一份，设置页改的就是这一份。
//
// 为什么要单独一个 store 而不是各页各拉一次 GET /project-applications：
// 开关在侧栏（哪些模块存在）、分享按钮、脑图页签三处都要读。三处各拉各的，
// 就会出现「设置页说已关、菜单还留着」——同一条 D296 全局版本的纪律（一处一个真相）。
//
// 取不到就**全开**，绝不按后端代码默认渲染（api.test=true，但 mock/share/minder 默认关）：
// 「开关没读到」与「管理员把它关了」是两件事，网络抖一下不能把模块从别人手里拿走。
// 门关上的那一帧是刷新后的一次往返，不是永久的。
import { useCallback } from "react";
import { create } from "zustand";
import { projectSettingsApi } from "../api/projectSettings";

/** 跨项目/未绑定时的稳定空对象：选择器每次返回新对象会让订阅者反复重渲染。 */
const EMPTY: Partial<Record<AppFlagKey, boolean>> = {};

export type AppFlagKey =
  | "functional.re_review" | "api.test" | "ui.test"
  | "testplan.enable" | "mock.enable" | "share.enable" | "minder.enable";

/** 类型的值集，给契约测试对表用（layout/applicationFlags.contract.test.ts）。 */
export const APP_FLAG_KEYS: readonly AppFlagKey[] = [
  "functional.re_review", "api.test", "ui.test",
  "testplan.enable", "mock.enable", "share.enable", "minder.enable",
];

type AppState = {
  projectId: string | null;
  flags: Partial<Record<AppFlagKey, boolean>>;
  /** 当前项目的一次读取已落定（成功或失败都算——失败也按全开，见文件头） */
  loaded: boolean;
  /** 切项目时由 bootstrapProjectApps 内部调用；同一项目重复绑定不清空（避免菜单闪一下） */
  bind: (projectId: string | null) => void;
  setFlags: (projectId: string, flags: Partial<Record<AppFlagKey, boolean>>) => void;
  setLoaded: (projectId: string) => void;
};

export const useProjectApps = create<AppState>((set, get) => ({
  projectId: null,
  flags: {},
  loaded: false,
  bind: (projectId) => set((s) => (s.projectId === projectId ? s
    : { projectId, flags: {}, loaded: false })),
  setFlags: (projectId, flags) => {
    if (get().projectId !== projectId) return;
    set((s) => ({ flags: { ...s.flags, ...flags }, loaded: true }));
  },
  setLoaded: (projectId) => {
    if (get().projectId !== projectId) return;
    set({ loaded: true });
  },
}));

let inflight: { projectId: string; promise: Promise<void> } | null = null;

/** 进项目时拉一次全开关；同项目重复调用复用同一次请求。失败静默（读取方按全开回落）。 */
export function bootstrapProjectApps(projectId: string | null): Promise<void> {
  useProjectApps.getState().bind(projectId);
  if (!projectId) return Promise.resolve();
  if (inflight && inflight.projectId === projectId) return inflight.promise;
  const promise = projectSettingsApi.applications(projectId, { silent: true })
    .then((out) => {
      const flags: Partial<Record<AppFlagKey, boolean>> = {};
      for (const a of out.items) flags[a.key as AppFlagKey] = a.enabled;
      useProjectApps.getState().setFlags(projectId, flags);
    })
    .catch(() => { useProjectApps.getState().setLoaded(projectId); });
  inflight = { projectId, promise };
  return promise;
}

/**
 * 生效值：未加载/取不到 = true（全开）。
 * 与 bootstrapProjectApps 一起用：壳挂载时拉一次，读取方只认这一条规则。
 */
export function useAppEnabled(projectId: string | null | undefined, key: AppFlagKey): boolean {
  return useProjectApps((s) => (projectId && s.projectId === projectId
    ? s.flags[key] !== false : true));
}

/**
 * 同一件事的谓词形状，给「一次要判 7 个叶子」的侧栏用（menuRoutes 收一个函数筛子）。
 * 规则必须只有这一处：各页自己写 `flags[k] ?? true`，就会有人写成 `!!flags[k]`——
 * 那等于把「没读到」当成「已关闭」，菜单会在网络抖一下之后少一半。
 */
export function useAppEnabledFn(projectId: string | null | undefined): (key: AppFlagKey) => boolean {
  const flags = useProjectApps((s) => (projectId && s.projectId === projectId ? s.flags : EMPTY));
  return useCallback((k: AppFlagKey) => flags[k] !== false, [flags]);
}

/**
 * 设置页保存后同步缓存，别让人刷新页面才看见菜单变过来。
 * 只写当前项目——上一项目的开关留着就是拿旧项目的答案回答新项目。
 */
export function primeProjectApp(key: AppFlagKey, enabled: boolean): void {
  const s = useProjectApps.getState();
  if (!s.projectId) return;
  useProjectApps.setState({ flags: { ...s.flags, [key]: enabled }, loaded: true });
}

/** 测试用：复位 store 与在途请求（zustand 与模块级 promise 跨用例都不自动清）。 */
export function resetProjectApps(): void {
  inflight = null;
  useProjectApps.setState({ projectId: null, flags: {}, loaded: false });
}
