// 页面级元数据（面包屑尾段 + 说明）：页面自己声明，顶栏读取。
//
// 为什么走 store 而不是「每页渲染一个大标题」：2026-11-26 业主裁定去掉每页的标题块，
// 标题与说明改由顶栏面包屑承载——正文第一行直接是内容，不再被 40~86px 的页头吃掉。
// 页面的标题仍写在页面文件里（`<PageHead title=… desc=… />`），因为它是这一页的
// 事实，不该被集中到一张全局表里与代码分离；顶栏只是它的一个呈现面。
//
// `path` 用来防串味：路由切走的同一帧里，顶栏不能还挂着上一页的尾巴。
import { create } from "zustand";
import type { ReactNode } from "react";

export type PageMeta = {
  /** 声明者的路由（不含 search/hash）：与当前 pathname 不等就视为过期 */
  path: string;
  title: string;
  desc?: ReactNode;
};

type PageMetaState = {
  meta: PageMeta | null;
  setMeta: (meta: PageMeta | null) => void;
};

export const usePageMeta = create<PageMetaState>((set) => ({
  meta: null,
  // 同值就不发新对象：页面每次重渲染都会重新声明一次，无脑 set 会把顶栏也拖着重渲染。
  setMeta: (meta) => set((s) => {
    if (!meta) return s.meta === null ? s : { meta: null };
    const old = s.meta;
    if (old && old.path === meta.path && old.title === meta.title && old.desc === meta.desc) return s;
    return { meta };
  }),
}));

/** 测试用：清空（zustand 跨用例不自动复位）。 */
export function resetPageMeta(): void {
  usePageMeta.setState({ meta: null });
}
