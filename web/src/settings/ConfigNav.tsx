// 配置分区导航（2026-12-10 业主）：「项目管理和系统设置，应该不需要这个吧？环境管理和
// 版本管理可以将项目选项单独到配置内部选择」。
//
// 口径：配置类页面**不占顶栏页签**。侧栏只剩一个「系统设置 → 配置」，配置页里用这张
// 两栏索引把它们列出来——跟 platformHub 同一套卡片形状，深链不变、路由不变。
//
// 为什么两栏：左边是**跟当前项目走**的东西（环境、版本、文件、项目本体），右边是
// **平台级治理**（组织、空间、用户组、用户）。两组混在一列里读起来没有层次。
import { Link } from "react-router-dom";
import {
  Bookmark, FileText, FolderTree, Globe2, Network, Server, UserCog, Users,
} from "lucide-react";
import { useAuth } from "../auth/store";

type Entry = { to: string; title: string; desc: string; icon: typeof Server };

/** 与当前项目绑定：换项目就换一套。 */
const PROJECT_ENTRIES: Entry[] = [
  { to: "/environments", title: "环境管理", desc: "各环境的地址、鉴权与全局变量", icon: Globe2 },
  { to: "/project-versions", title: "版本管理", desc: "新建资产的默认版本与启用开关", icon: Bookmark },
  { to: "/files", title: "文件管理", desc: "项目内的上传与附件", icon: FileText },
  { to: "/projects", title: "项目列表", desc: "切换 / 新建 / 归档项目", icon: FolderTree },
];

/** 平台级治理：不依赖当前项目。 */
const PLATFORM_ENTRIES: Entry[] = [
  { to: "/orgs", title: "组织", desc: "平台的分组层", icon: Network },
  { to: "/workspaces", title: "工作空间", desc: "空间与配额", icon: Server },
  { to: "/user-groups", title: "用户组", desc: "按组织的管理位授权", icon: Users },
];

/** 仅平台管理员：平台账号。与侧栏 PLATFORM_ONLY 同一份口径（user-groups/workspaces 不在这
 *  —— 它们的读门是空间角色 / 组织管理位，非平台管理员也要能进，D270 的老病）。 */
const ADMIN_ENTRIES: Entry[] = [
  { to: "/system/users", title: "用户管理", desc: "平台账号与状态", icon: UserCog },
];

function Group({ title, entries }: { title: string; entries: Entry[] }) {
  return (
    <section className="tp-config-nav-group">
      <h3 className="tp-config-nav-title">{title}</h3>
      <div className="tp-platform-hub-grid">
        {entries.map((e) => {
          const Icon = e.icon;
          return (
            <Link key={e.to} to={e.to} className="tp-platform-hub-card" data-testid={`config-link-${e.to}`}>
              <Icon size={18} strokeWidth={1.6} aria-hidden className="tp-platform-hub-icon" />
              <span className="tp-platform-hub-text">
                <span className="tp-platform-hub-title">{e.title}</span>
                <span className="tp-platform-hub-sub">{e.desc}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

export default function ConfigNav() {
  const isAdmin = useAuth((s) => Boolean(s.user?.is_system_admin));
  return (
    <div className="tp-config-nav" data-testid="config-nav">
      <Group title="项目配置" entries={PROJECT_ENTRIES} />
      {/* 组织 / 工作空间 / 用户组对**所有角色**都画：读门是空间角色与组织管理位，
          不是平台管理员位——收进「仅管理员」等于把空间管理员挡在门外（D270 老病）。
          只有「用户管理」是平台管理员专属（恒 403 的页摆出来就是假入口）。 */}
      <Group title="平台治理" entries={isAdmin ? [...PLATFORM_ENTRIES, ...ADMIN_ENTRIES] : PLATFORM_ENTRIES} />
    </div>
  );
}