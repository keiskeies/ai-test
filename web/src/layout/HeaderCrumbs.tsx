// 顶栏面包屑：全站的「我在哪」只由它回答。
//
// 2026-11-26 业主裁定：每页顶部那块「大标题 + ⓘ」整块去掉，正文第一行直接是内容；
// 位置感交给顶栏——品牌区右侧一条 `分组 / 页面` 的面包屑，详情页再多一段尾节点。
//
// 三条口径：
//   ① 层级来自侧栏菜单（navMenu 的 MENU），**不是**页面自己编的字符串：菜单改名，
//      面包屑跟着改，不会出现「侧栏叫 X、页头叫 Y」的两套说法；
//   ② 尾节点用页面声明的标题（PageHead），只在「当前路由不是菜单叶子」时追加——
//      菜单叶子再加一段就是 `接口管理 / 接口管理`；
//   ③ 页面的说明（原来标题下面那行字）收进尾节点的悬停，一个字不减。
import { Breadcrumb, Tooltip } from "antd";
import { Link, useLocation } from "react-router-dom";
import { InfoCircleOutlined, RightOutlined } from "../ui/icons";
import { usePageMeta } from "./pageMeta";

export type Crumb = { label: string; to?: string };

export default function HeaderCrumbs({ trail }: { trail: Crumb[] }) {
  const loc = useLocation();
  const meta = usePageMeta((s) => s.meta);
  // 只认当前路由的声明：切页的那一帧不能还挂着上一页的尾巴。
  const live = meta && meta.path === loc.pathname ? meta : null;
  const onLeaf = trail.length > 0 && trail[trail.length - 1].to === loc.pathname;

  const items: Crumb[] = [...trail];
  // 尾节点只在「当前路由不是菜单叶子」时追加；且不许与任一级同名（否则会出现
  // 「系统设置 / 项目与成员 / 系统设置」这种同一行里说两遍的链）。
  const dup = items.some((c) => c.label === live?.title);
  if (!onLeaf && live?.title && !dup) {
    items.push({ label: live.title });
  }
  if (items.length === 0) return null;

  return (
    <nav className="tp-crumbbar" data-testid="header-crumbs" aria-label="当前位置">
      <Breadcrumb
        separator={<RightOutlined size={12} className="tp-crumb-sep" />}
        items={items.map((c, i) => {
          const last = i === items.length - 1;
          if (last) {
            return {
              title: (
                <span className="tp-crumb-current" data-testid="crumb-current">
                  <span className="tp-crumb-label">{c.label}</span>
                  {live?.desc ? (
                    <Tooltip title={live.desc}>
                      <InfoCircleOutlined className="tp-crumb-info" data-testid="crumb-desc" />
                    </Tooltip>
                  ) : null}
                </span>
              ),
            };
          }
          // 上一级可回跳（详情页 → 所属列表）；没有落点的分组只是层级标签。
          return {
            title: c.to ? <Link to={c.to}>{c.label}</Link> : <span className="tp-crumb-plain">{c.label}</span>,
          };
        })}
      />
    </nav>
  );
}
