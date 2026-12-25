// 全局版本上下文（D296）：顶栏那个版本下拉选中的值，是全项目列表的「当前版本」。
//
// 为什么不是每个列表页各记一份：那样顶栏说 v2、列表按 v1 筛，两处只有一处是真的。
// 这里只留一个真相——顶栏与页面内的版本控件读写同一个 store，改哪儿都是改这里。
//
// 为什么按 projectId 隔离：版本 id 是项目内的 uuid，换项目后留着旧 id 就只会筛出空列表
// （而且看起来像「这个项目的用例都没了」）。`bind` 在进入项目时重置一次。
import { create } from "zustand";

type GlobalVersionState = {
  projectId: string | null;
  /** null = 全部版本（用户主动清空时保留这个选择） */
  versionId: string | null;
  /** 已经替哪个项目落过默认值：一个项目只落一次，之后用户的任何选择都不再被默认值覆盖 */
  defaultAppliedFor: string | null;
  /** 当前 versionId 是不是顶栏自动落的「最新版」默认值（不是用户选的）。
   *  列表的「高级搜索 · N」角标不该把系统默认算成用户拉了 N 个筛选——
   *  真浏览器实测：一进场景列表就挂着「高级搜索 · 1」，与 MS 线上无角标不符。 */
  autoApplied: boolean;
  /** 进项目时调用：项目变了就清空版本并允许落默认值，同一项目不变（保留用户的选择） */
  bind: (projectId: string) => void;
  /** 顶栏在候选到货后调用：把「最新版」作为默认值落一次（业主 2026-12-11）。 */
  applyDefault: (projectId: string, versionId: string) => void;
  setVersion: (versionId: string | null) => void;
};

export const useGlobalVersion = create<GlobalVersionState>((set) => ({
  projectId: null,
  versionId: null,
  defaultAppliedFor: null,
  autoApplied: false,
  bind: (projectId) => set((s) => (s.projectId === projectId ? s : { projectId, versionId: null, defaultAppliedFor: null, autoApplied: false })),
  applyDefault: (projectId, versionId) => set((s) => {
    // 项目换了、或这个项目已经做过默认决策（用户可能主动选了「全部版本」）——都不动。
    if (s.projectId !== projectId || s.defaultAppliedFor === projectId) return s;
    return { versionId, defaultAppliedFor: projectId, autoApplied: true };
  }),
  // 用户/页面主动设值即视为「默认决策已完成」：否则候选晚一步到货会把用户刚选的版本顶掉。
  setVersion: (versionId) => set((s) => ({ versionId, defaultAppliedFor: s.projectId, autoApplied: false })),
}));

/** 当前生效的版本筛选（跨项目自动回落 null）。页面与顶栏都读这个。 */
export function useCurrentVersion(projectId: string | null | undefined): string | null {
  return useGlobalVersion((s) => (projectId && s.projectId === projectId ? s.versionId : null));
}

/** 测试用：把全局版本复位（zustand store 跨用例不自动清）。 */
export function resetGlobalVersion(): void {
  useGlobalVersion.setState({ projectId: null, versionId: null, defaultAppliedFor: null, autoApplied: false });
}
