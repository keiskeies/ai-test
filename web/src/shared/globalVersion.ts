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
  /** null = 全部版本（默认，不参与筛选） */
  versionId: string | null;
  /** 进项目时调用：项目变了就清空版本，同一项目不变（保留用户的选择） */
  bind: (projectId: string) => void;
  setVersion: (versionId: string | null) => void;
};

export const useGlobalVersion = create<GlobalVersionState>((set) => ({
  projectId: null,
  versionId: null,
  bind: (projectId) => set((s) => (s.projectId === projectId ? s : { projectId, versionId: null })),
  setVersion: (versionId) => set({ versionId }),
}));

/** 当前生效的版本筛选（跨项目自动回落 null）。页面与顶栏都读这个。 */
export function useCurrentVersion(projectId: string | null | undefined): string | null {
  return useGlobalVersion((s) => (projectId && s.projectId === projectId ? s.versionId : null));
}

/** 测试用：把全局版本复位（zustand store 跨用例不自动清）。 */
export function resetGlobalVersion(): void {
  useGlobalVersion.setState({ projectId: null, versionId: null });
}
