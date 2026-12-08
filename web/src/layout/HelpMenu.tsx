// 顶栏「帮助 / API 文档」下拉（G34 / 计划 7.5）：条目全部来自 helpDocs.ts 的真相表，
// 这里只画。挂载见给 leader 的 shell.tsx 补丁（用 <HelpMenu key="help" /> 替掉
// 原 <HelpEntry key="help" />，见文件尾注释与交付报告）。
//
// 口径：
//  - API 接口文档 / OpenAPI 描述：后端 main.py 实测配置的路径（见 helpDocs.ts 头注），
//    相对路径同源可达，永远可点。
//  - 帮助文档：只在系统参数 help_url 配置后才是链接（沿用原 HelpEntry 的 anchor 规格：
//    href/target="_blank"/rel/data-testid="shell-help" 一字不动，e2e 与验收锚点不漂）；
//    未配置就置灰并写清原因，不放占位链接（业主硬规矩）。
//  - help_url 的拉取仍归 shell.tsx 的 bootstrapSiteUrl()（本组件只订阅 store，不重复拉）。
import { Dropdown, Tooltip } from "antd";
import { QuestionCircleOutlined } from "../ui/icons";
import { useSiteUrl } from "../api/systemParams";
import { helpDocs, type HelpDoc } from "./helpDocs";

function itemLabel(d: HelpDoc) {
  if (d.href) {
    // 帮助项沿用原 HelpEntry 的 anchor 规格（data-testid="shell-help" 是冻结锚点）。
    const testid = d.key === "help" ? "shell-help" : "help-menu-" + d.key;
    return (
      <a href={d.href} target="_blank" rel="noopener noreferrer" data-testid={testid}
        style={{ display: "block", color: "inherit" }}>
        {d.title}
      </a>
    );
  }
  return (
    <span style={{ display: "block" }}>
      {d.title}
      <span style={{ display: "block", color: "var(--tp-text-4)", fontSize: "var(--tp-fs-xs)" }}>
        {d.missingReason}
      </span>
    </span>
  );
}

export default function HelpMenu() {
  const helpUrl = useSiteUrl((s) => s.helpUrl);
  const items = helpDocs(helpUrl).map((d) => ({
    key: d.key,
    disabled: d.href === null,
    label: itemLabel(d),
  }));
  // 嵌套形状按 antd 官方 Combo 示例：Tooltip 包 Dropdown 包触发件（ref 链最稳的朝向）。
  return (
    <Tooltip title="帮助与 API 文档">
      <Dropdown menu={{ items }} trigger={["click"]}>
        <button type="button" className="tp-iconbtn" data-testid="help-menu" aria-label="帮助与 API 文档"
          style={{ display: "inline-flex", alignItems: "center", border: "none", background: "transparent",
            cursor: "pointer", color: "inherit" }}>
          <QuestionCircleOutlined size={17} />
        </button>
      </Dropdown>
    </Tooltip>
  );
}
