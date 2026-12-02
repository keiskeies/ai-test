// 列表面板：**工具栏 + 表 + 卡底脚注住在同一张卡里**（接口管理页的口径，2026-11-26 统一）。
//
// 为什么要这个壳：此前 17 个列表页各抄一份骨架，长出了三种版式——
//   ① 工具栏浮在页面底色上，表另起一张卡（运行记录/文件管理/公共用例库）；
//   ② 工具栏里套一条自己的第二行筛选（运行记录/文件管理），"刷新"这种动作为了挤进去
//      被排到了左边；
//   ③ 表卡里再套一张表卡（ProTable 自带的工具条又冒出刷新/密度/设置三枚图标）。
// 于是同一件「筛什么 / 做什么」在每页位置都不同，用户每进一页都要重新找一遍。
//
// 统一后的规矩（唯一一处实现，页面只用传 slot）：
//   · 一张卡 = 一条工具栏（`.tp-panel-toolbar`）+ 表（`.tp-tablecard`，面板里不再画第二层框）
//     + 卡底脚注（AdminTable 的 cardFooter）；左树是另一张等高的卡（.tp-fill-side）。
//   · 工具栏内：**左 = 筛选**（视图 / 已存视图 / 高级搜索 / 列设置 / 页面自己的筛选框），
//     **右 = 动作**（刷新 / 导入 / 导出 / 回收站 / 主按钮），`margin-left:auto` 推开。
//   · 满高链：卡吃满列高，卡体是 flex 列，表吃剩余高度、表头钉住（styles.css 的满高段）。
import { Card } from "antd";
import type { ReactNode } from "react";

export interface ListPanelProps {
  /** 工具栏内容：一般是一枚 `<ListToolbar …/>`；批量条 / 取数失败提示也放这里（同一条 12px 内边距）。 */
  toolbar?: ReactNode;
  /** 表本体（AdminTable / Table / 卡片墙）。 */
  children: ReactNode;
  /** 追加类名：目前只有一个用途——`tp-listpanel--services` 这类「不抢剩余高度」的面板
   *  （API Mock 的服务列表在上半屏，按内容高，最多 320 再内部滚）。 */
  className?: string;
}

export default function ListPanel({ toolbar, children, className }: ListPanelProps) {
  return (
    <Card size="small" className={"tp-listpanel" + (className ? " " + className : "")}
      styles={{ body: { padding: 0 } }}>
      {toolbar ? <div className="tp-panel-toolbar">{toolbar}</div> : null}
      {children}
    </Card>
  );
}
