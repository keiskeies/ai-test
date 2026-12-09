// 版本下拉候选的唯一一份（D295/D296）。
//
// 为什么要有这一份而不是各页各 GET 一次 /project-version-options：
// 消费点分两类——**拉取**（顶栏 + 四个列表的筛选 + 场景编辑器）与**只读**（各建/编表单、
// 常驻挂载的弹窗组件）。各拉各的会让「启用版本管理」关掉之后分成两半：版本管理页说自己关了，
// 顶栏和已经在屏上的表单还挂着下拉。与 shared/globalVersion、shared/projectApps 同一条纪律：
// 一件事一个真相。消费点清单以 `grep -rn "useVersionOptions" src` 为准，不在注释里数数。
//
// 与 projectApps 的区别：**不做跨挂载缓存**，只在途去重。
// 版本候选是会被人改的（新建版本、关开关），把第一次的答案留到整轮会话就是拿旧答案
// 回答新问题；而顶栏与页面在同一次进入时必然各拉一次，所以只合并同一刻的并发请求。
// 「关掉后下拉消失」靠的是开关保存后那一次 refetch，不是缓存失效。
import { useEffect } from "react";
import { create } from "zustand";
import { versionApi, type VersionOption } from "../api/version";

type State = {
  projectId: string | null;
  opts: VersionOption[];
  setOpts: (projectId: string, opts: VersionOption[]) => void;
};

export const useVersionOptionsStore = create<State>((set, get) => ({
  projectId: null,
  opts: [],
  // 只写当前项目：上一项目的候选留着，就是拿旧项目的版本名回答新项目的问题。
  setOpts: (projectId, opts) => {
    if (get().projectId !== projectId) return;
    set({ opts });
  },
}));

let inflight: { projectId: string; promise: Promise<void> } | null = null;
let latestSeq = 0;

/**
 * 拉一次候选并写进这一份。同项目同一刻的并发调用复用同一次请求（顶栏与页面同时进会各拉一次）。
 * `force` 给改动方（版本管理页存完/关开关后）：它要的是**改完之后**的答案，
 * 复用一条改之前发出的在途请求就是把旧答案当新答案。失败一律 = 没有候选。
 */
export function refreshVersionOptions(projectId: string | null, force = false): Promise<void> {
  // 没项目 = 无候选可读，但**不是**「把当前项目的候选清掉」：登录中的瞬时空 pid、URL 抖一下
  // 都会走到这里，跟着清空就把已经到货的候选丢了（下拉闪一下消失比多留一会儿更糟）。
  if (!projectId) return Promise.resolve();
  if (useVersionOptionsStore.getState().projectId !== projectId) {
    useVersionOptionsStore.setState({ projectId, opts: [] });
  }
  if (force) inflight = null;
  if (inflight && inflight.projectId === projectId) return inflight.promise;
  // 号是给**写**用的：强制刷新会让一条改之前发出的请求仍在途，它后到就会把新答案盖回旧候选
  // （setOpts 只认项目、认不出"同一项目的两次请求谁更新"）。号对不上就当没发生。
  const seq = ++latestSeq;
  const promise = versionApi.options(projectId)
    .then((opts) => { if (seq === latestSeq) useVersionOptionsStore.getState().setOpts(projectId, opts); })
    .catch(() => { if (seq === latestSeq) useVersionOptionsStore.getState().setOpts(projectId, []); })
    .finally(() => { if (inflight?.projectId === projectId) inflight = null; });
  inflight = { projectId, promise };
  return promise;
}

/** 只读这一份，不触发请求（给「只在打开时才该取候选」的消费点，配合 refreshVersionOptions 用）。 */
export function useVersionOptions(projectId: string | null | undefined): VersionOption[] {
  return useVersionOptionsStore((s) => (projectId && s.projectId === projectId ? s.opts : EMPTY_OPTS));
}

/**
 * 消费点的形状：进项目拉一次 + 读这一份。
 * 不抽这一层的话，每个消费点各写一份 `useState` + `try/catch`，
 * 「启用版本管理」关掉之后就会分成两半——版本管理页说自己关了，
 * 已经在屏上的顶栏与表单还挂着下拉（与 shared/projectApps 的 primeProjectApp 同一条纪律）。
 * 候选本身变了（新建版本、关开关）由改动方调 refreshVersionOptions 推平，不靠这里轮询。
 */
export function useVersionOptionsFetch(projectId: string | null | undefined): VersionOption[] {
  useEffect(() => { void refreshVersionOptions(projectId ?? null); }, [projectId]);
  return useVersionOptionsStore((s) => (projectId && s.projectId === projectId ? s.opts : EMPTY_OPTS));
}

/** 稳定空数组：选择器每次返回新数组会让订阅者反复重渲染。 */
const EMPTY_OPTS: VersionOption[] = [];

/** 测试用：复位 store 与在途请求（zustand 与模块级 promise 跨用例不自动清）。 */
export function resetVersionOptions(): void {
  inflight = null;
  useVersionOptionsStore.setState({ projectId: null, opts: [] });
}
