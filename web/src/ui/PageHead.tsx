// 页面声明：标题/说明喂给顶栏面包屑，动作按钮留在正文顶部。
//
// 2026-11-26 业主裁定：「每个页面都去掉这种标题，头部放置面包屑」。于是这一页不再画
// 大标题 + ⓘ + 描述行（满高实测它吃掉 40~86px 正文高度），改为两句声明：
//   · title / desc → 登记给顶栏面包屑（HeaderCrumbs 取尾节点与悬停说明）；
//   · extra        → 页级动作（如工作台的「新建项目」），仅在有按钮时才画一行右对齐的
//                    操作条；没有动作的页面**零高度**，正文第一行就是内容。
//
// 页面文件继续写 `<PageHead title=… desc=… />`：标题与说明是这一页的事实，留在页面
// 自己的代码里，而不是集中到某张全局表——那样改文案要跨半个仓库找。
import { useLayoutEffect, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { usePageMeta } from "../layout/pageMeta";

export interface PageHeadProps {
  /** 页面名（面包屑尾节点）。文案与侧栏菜单项一致时不会重复出现。 */
  title: string;
  /** 一句话说明这一页干什么/数据口径——收在面包屑尾节点的悬停里，一个字不减。 */
  desc?: ReactNode;
  /** 右侧动作区：页级主操作（同屏最多一个 primary）。 */
  extra?: ReactNode;
}

export default function PageHead({ title, desc, extra }: PageHeadProps) {
  const { pathname } = useLocation();
  const setMeta = usePageMeta((s) => s.setMeta);

  // useLayoutEffect：与提交同一拍落地，顶栏不会先画出「没有尾节点」的一帧。
  useLayoutEffect(() => {
    setMeta({ path: pathname, title, desc });
  }, [pathname, title, desc, setMeta]);
  // 浏览器标签：`页面名 · TestPilot`（每个页面各自声明，不靠集中表）。
  useLayoutEffect(() => {
    document.title = title ? `${title} · TestPilot` : "TestPilot";
  }, [title]);

  if (!extra) return null;
  return <div className="tp-page-actions">{extra}</div>;
}
