// 当前页动作注册表（2026-12-03 交互规范 §10）：命令面板除了跳转，还能执行当前页的动作。
//
// 为什么用模块级 store 而不是 props：命令面板挂在壳层，页面在 Outlet 里，两者没有共同的
// 父组件能穿 props。页面注册、面板读取，离开页面时清空——动作永远属于「现在这一页」。
import { create } from "zustand";

export interface CommandAction {
  id: string;
  label: string;
  /** 右侧提示：快捷键或一句口径。 */
  hint?: string;
  run: () => void;
}

type State = {
  actions: CommandAction[];
  setActions: (actions: CommandAction[]) => void;
  clear: () => void;
};

export const useCommandActions = create<State>((set) => ({
  actions: [],
  setActions: (actions) => set({ actions }),
  clear: () => set({ actions: [] }),
}));

export function registerCommandActions(actions: CommandAction[]): () => void {
  useCommandActions.getState().setActions(actions);
  return () => useCommandActions.getState().clear();
}
