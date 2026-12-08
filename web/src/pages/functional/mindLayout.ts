// 脑图工作视图的降级布局口径（B2）。
//
// 计划卡 1.5 的验收句是「节点 > 500 时降级提示」——500 取自计划文本本身，
// **未实测**：本仓没有任何浏览器渲染性能测量撑着这个数（jsdom 没有排版引擎，
// 量不出 Tree 组件真实卡不卡）。它同时是常量而非配置，因为找不到「按项目调阈值」
// 的需求出处；真要调，改这里一处即可。已知近邻常量：后端 MINDER_NOTE_MAX=500
// （便签总数上限，语义不同，只是量级巧合）、xmind 导出 MAX_NODES=20000（文件规模护栏）。
import type { MindNode, MindWorkbenchTree } from "../../api/functionalMind";

export const MIND_DEGRADE_THRESHOLD = 500;
/** 降级时保留的模块层数（含根层）：计划卡原话「展开约 2 层」。 */
export const MIND_KEEP_LEVELS = 2;

/** 数一遍要画的节点（模块 + 用例叶 + 未归类合成组 + 组内用例叶）。
 *  口径与 CaseMindmap 的 treeData 逐一对应：合成组本身一个节点，组里每条未归类
 *  用例也是叶（CaseMindmap.tsx:306-316），服务端 total_nodes 同此口径。
 *  正常渲染不叫它——`total_nodes` 由服务端给（单一真相）；这条留给测试自证
 *  「服务端计数 = 树里实际节点数」，两处对不上说明有一边在撒谎。 */
export function mindNodeCount(tree: MindWorkbenchTree): number {
  const unfiled = tree.unfiled_cases.length;
  let n = unfiled > 0 ? 1 + unfiled : 0;
  const walk = (nodes: MindNode[]): void => {
    for (const x of nodes) {
      n += 1 + x.cases.length;
      walk(x.children);
    }
  };
  walk(tree.nodes);
  return n;
}

/** 只保留前 `keepLevels` 层模块（含各自的直接用例），更深的整棵收掉。
 *  返回新树，不改入参；被收掉的节点数从 `total_nodes - 新节点数` 可知（横幅里说总数）。 */
export function pruneToLevels(nodes: MindNode[], keepLevels: number): MindNode[] {
  const walk = (list: MindNode[], depth: number): MindNode[] =>
    list.map((n) => ({
      ...n,
      children: depth + 1 < keepLevels ? walk(n.children, depth + 1) : [],
    }));
  return walk(nodes, 0);
}
