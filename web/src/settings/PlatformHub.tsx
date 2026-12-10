// 平台治理索引（2026-12-03 建；2026-12-10 换宿主页）。
//
// 为什么不是平铺侧栏：16 个平台级叶子把 900px 视口撑成 1708px，导航要滚两屏才看得全。
// 这里用一张两列索引承接它们——路由不变、深链不变。
//
// 宿主页的变迁（业主 2026-12-10「这些东西还是好好分配一下吧，入口乱七八糟的」）：
// 它原来挂在「项目设置」的 Tab 下，把平台级的东西摆在项目级页面里；现在挂在
// 「系统设置 → 平台治理」这一页（/platform），项目级与平台级各归各的。
import { Link } from "react-router-dom";
import {
  Activity, Bell, Boxes, Cpu, FileClock, GitBranch, Plug, ScrollText, Server, SlidersHorizontal, Sparkles,
} from "lucide-react";

type Entry = { to: string; title: string; desc: string; icon: typeof Cpu };

const ENTRIES: Entry[] = [
  { to: "/models", title: "模型配置", desc: "全站模型网关、默认位与能力位", icon: Cpu },
  { to: "/integrations", title: "服务集成", desc: "第三方服务与凭据", icon: Plug },
  { to: "/resource-pools", title: "资源池", desc: "执行资源与并发配额", icon: Server },
  { to: "/plugins", title: "插件管理", desc: "插件登记与启停", icon: Boxes },
  { to: "/settings/mcp", title: "MCP 服务", desc: "Model Context Protocol 服务", icon: SlidersHorizontal },
  { to: "/settings/skills", title: "Skills", desc: "技能包的登记与治理", icon: Sparkles },
  { to: "/notify/channels", title: "通知渠道", desc: "邮件 / Webhook 等消息通道", icon: Bell },
  { to: "/settings/system-parameters", title: "系统参数", desc: "站点地址、帮助链接等基础配置", icon: FileClock },
  { to: "/system/audit-logs", title: "审计日志", desc: "平台级操作留痕", icon: ScrollText },
  // G3：系统仪表盘与审计日志同类（读位 system:info:read，仅系统管理员的只读读数面）。
  // 工作空间与用户组不在这张表里：它们的读门是空间角色 / 组织管理位，入口常驻侧栏，
  // 收进这张"仅平台管理员"的索引等于把非管理员的使用者挡在门外（D270 的老病）。
  { to: "/system/dashboard", title: "系统仪表盘", desc: "用户 / 项目 / 今日执行的平台级计数", icon: Activity },
  { to: "/version-view", title: "版本视图", desc: "按版本横切查看资产", icon: GitBranch },
];

export default function PlatformHub() {
  return (
    <div className="tp-platform-hub" data-testid="platform-hub">
      <p className="tp-platform-hub-desc">
        平台级配置与治理。模型、集成、资源池、插件、MCP / Skills、通知、系统参数、审计与仪表盘都在这里。
      </p>
      <div className="tp-platform-hub-grid">
        {ENTRIES.map((e) => {
          const Icon = e.icon;
          return (
            <Link key={e.to} to={e.to} className="tp-platform-hub-card" data-testid={`platform-link-${e.to}`}>
              <Icon size={18} strokeWidth={1.6} aria-hidden className="tp-platform-hub-icon" />
              <span className="tp-platform-hub-text">
                <span className="tp-platform-hub-title">{e.title}</span>
                <span className="tp-platform-hub-sub">{e.desc}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
