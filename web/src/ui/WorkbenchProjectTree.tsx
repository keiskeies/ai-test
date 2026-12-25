// 工作台「我的待办 / 我创建的」左侧项目树（D848，对齐 MeterSphere workstation 的 .ms-aside-node-tree）：
//   · 顶部一个关键字过滤框（placeholder 与 MS 逐字一致），下方「全部项目」根行 + 项目子项；
//   · 根行只负责展开/收起，**不是**一个可选的筛选项（MS 的根行是 aria-disabled 的展开节点）；
//   · 树上不画计数——MS 的工作台项目树本来就没有数字，别拿列表 total 冒充树节点的数。
//   · 「全部项目」没有跨项目聚合端点，选择语义留在页面（本组件只回调被点的项目）。
// 组件故意不自己取数：页面已经有用同一把 /workbench-projects 取回的 projects（todo 页），
// creation 页也要用同一份——两页共用一份数据与一份树。
import { useState } from "react";
import { Input } from "antd";
import type { WorkbenchProjectItem } from "../api/workbench";

export interface WorkbenchProjectTreeProps {
  projects: WorkbenchProjectItem[];
  /** 当前选中的项目 id；不传（例如「全部项目」态）就没有高亮项。 */
  currentId?: string;
  /** 点了一个项目行。已选中的那一行也会回调——页面要负责把「全部项目」态收回来。 */
  onPick: (p: WorkbenchProjectItem) => void;
}

export default function WorkbenchProjectTree({ projects, currentId, onPick }: WorkbenchProjectTreeProps) {
  const [keyword, setKeyword] = useState("");
  const [expanded, setExpanded] = useState(true);
  const kw = keyword.trim().toLowerCase();
  const shown = kw ? projects.filter((p) => p.name.toLowerCase().includes(kw)) : projects;
  return (
    <div className="tp-wbptree" data-testid="wb-project-tree">
      <Input
        className="tp-wbptree-search" data-testid="wb-project-search" allowClear
        placeholder="请输入关键字进行过滤" value={keyword}
        onChange={(e) => { setKeyword(e.target.value); if (e.target.value.trim()) setExpanded(true); }}
      />
      <div className="tp-wbptree-scroll" role="tree" aria-label="项目列表">
        {/* 与 MS 的 el-tree 同构：外层 treeitem 带 aria-disabled（「全部项目」不是可选项），
            里层的行才接点击——点它只折叠/展开，绝不触发 onPick。aria-disabled 挂在外层，
            所以行本身仍能被鼠标点、被键盘按 Enter/空格。 */}
        <div role="treeitem" tabIndex={-1} aria-expanded={expanded} aria-disabled="true"
          className="tp-wbptree-node" data-testid="wb-project-tree-root">
          <div
            className="tp-wbptree-root" data-testid="wb-project-tree-root-content"
            onClick={() => setExpanded((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setExpanded((v) => !v); }
            }}
          >
            <span className={"tp-modtree-caret" + (expanded ? "" : " tp-modtree-caret--closed")} aria-hidden="true" />
            <span className="tp-wbptree-rootlabel">全部项目</span>
          </div>
        </div>
        {/* 子项组放在 aria-disabled 的根 treeitem **之外**：ARIA 的 aria-disabled 会传染给
            后代，放里面会让整棵树被读屏/自动化当成不可点（实测 Playwright 拒点）。 */}
        {expanded && (
          <div role="group" className="tp-wbptree-children">
              {shown.map((p) => {
                const active = currentId === p.id;
                return (
                  // 子项与 MS 的 el-tree 同构：role=treeitem 的 div（不是 button）。
                  // 用 <button> 会被祖先 aria-disabled 的 treeitem 影响，辅助技术与
                  // Playwright 都会把它当作不可用——实际能点，但语义说谎。
                  <div
                    key={p.id} role="treeitem" tabIndex={-1}
                    aria-current={active ? "true" : undefined} aria-selected={active}
                    className={"tp-wbptree-item" + (active ? " tp-wbptree-item--active" : "")}
                    data-testid={"wb-project-tree-item-" + p.id} title={p.name}
                    onClick={() => onPick(p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(p); }
                    }}
                  >
                    <span className="tp-wbptree-name">{p.name}</span>
                    {p.archived && <span className="tp-wbptree-archived">已归档</span>}
                  </div>
                );
              })}
            </div>
        )}
        {expanded && kw !== "" && shown.length === 0 && (
          <div className="tp-wbptree-empty" data-testid="wb-project-tree-empty">没有匹配的项目</div>
        )}
      </div>
    </div>
  );
}
