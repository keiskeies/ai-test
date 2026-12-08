// 帮助 / API 文档入口的**唯一真相表**（G34 / 计划 7.5）。
// HelpMenu.tsx 只渲染这里声明的条目；以后加条目改这个文件，不在组件里硬编码。
//
// 目标地址的口径（全部有出处，不许编）：
//  - FastAPI 的文档页与 OpenAPI 描述：从 backend/app/main.py 的 create_app 实测读到
//      docs_url="/api/docs"、openapi_url="/api/v1/openapi.json"（main.py L217-218）。
//    注意这是 FastAPI 的**配置值**，不是默认值——FastAPI 默认是 /docs，本项目改过，
//    所以入口必须跟配置走，不能想当然写 /docs。
//  - 地址一律用**相对路径**、不写协议和端口：api/client.ts 就靠相对 `/api/v1` 走
//    vite dev/preview 的 `/api` 代理（vite.config.ts）与同域部署，同源相对路径跟着
//    当前窗口走，5173/8000 换任何一个都不影响（业主口径：端口不许写死在代码里）。
//  - 「帮助文档」没有真实文档站：走系统参数 help_url（api/systemParams.ts 的
//    useSiteUrl，与 shell.tsx 现有 HelpEntry 同一数据源）。未配置时诚实置灰，
//    **不放占位链接**（业主硬规矩：不许放 example.com 之类的假链接、不为演示造字符）。
//
// 实测状态：路径来自源码读数（main.py L214-220），**未对运行中的后端发过真实请求**
// （本 Agent 不许起 8000 服务）；HTTP 层验证留给 Wave 3 的 e2e。

import { useSiteUrl } from "../api/systemParams";

/** 一条帮助/文档入口。external = 新窗口打开（站外或独立文档页）。 */
export type HelpDoc = {
  /** 稳定标识，也是 React key */
  key: string;
  /** 菜单文案 */
  title: string;
  /** 相对路径（同源）或绝对 URL（站外）；未配置的条目为 null */
  href: string | null;
  /** 是否新窗口打开 */
  external: boolean;
  /** href 为 null 时给用户的诚实原因（置灰项的说明） */
  missingReason?: string;
};

/** 后端自带的 API 文档（与在线接口描述），不依赖任何配置，永远可用。 */
export const API_DOCS: HelpDoc[] = [
  {
    key: "api-docs",
    title: "API 接口文档",
    // backend/app/main.py: docs_url="/api/docs"（Swagger UI）
    href: "/api/docs",
    external: true,
  },
  {
    key: "openapi-json",
    title: "OpenAPI 描述 (JSON)",
    // backend/app/main.py: openapi_url="/api/v1/openapi.json"
    href: "/api/v1/openapi.json",
    external: true,
  },
];

/** 「帮助文档」条目：真相源是系统参数 help_url（管理员在系统参数页配置）。 */
export function helpDocEntry(helpUrl: string | null): HelpDoc {
  return {
    key: "help",
    title: "帮助文档",
    href: helpUrl && helpUrl.trim() ? helpUrl.trim() : null,
    external: true,
    missingReason: "管理员未配置帮助文档地址（系统参数 help_url）",
  };
}

/** 组一份完整条目列表（API 文档永远在；帮助文档看 helpUrl 脸色）。 */
export function helpDocs(helpUrl: string | null): HelpDoc[] {
  return [...API_DOCS, helpDocEntry(helpUrl)];
}

/** 组件侧的现取版本：读 useSiteUrl 快照（store 是 zustand，值随系统参数加载更新）。 */
export function helpDocsNow(): HelpDoc[] {
  return helpDocs(useSiteUrl.getState().helpUrl);
}
