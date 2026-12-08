// 1.5 脑图工作视图的 API 面（B2）。
// 后端契约：`functional/mind_services.py::functional_mind_workbench_tree`
// （GET /functional-mind/tree，perm functional:case:read，只读）。
// 不塞进 `functional.ts`（业主禁改共享件）；qs/enc 是各 API 文件自带的小工具，这里同法一份。
import { get } from "./client";
import type { CaseStep, MinderCase, MinderNode } from "./functional";

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

/** 用例叶 = 脑图四列 + 步骤骨架（后端 `_load_steps` 口径：NULL/坏 JSON = 空列表）。 */
export type MindCase = MinderCase & { steps: CaseStep[]; step_count: number };

/** 与 `MinderNode` 形状兼容（cases 多带步骤字段，结构化类型直接喂 CaseMindmap）。 */
export type MindNode = Omit<MinderNode, "cases" | "children"> & {
  cases: MindCase[];
  children: MindNode[];
};

export type MindWorkbenchTree = {
  project_id?: string;
  module_id?: string | null;
  nodes: MindNode[];
  unfiled_cases: MindCase[];
  /** 计数是服务端算好的单一真相：前端不再对 nodes 聚合第二遍。 */
  module_count: number;
  total_cases: number;
  total_nodes: number;
};

export const functionalMindApi = {
  workbenchTree: (projectId: string, moduleId?: string | null) =>
    get<MindWorkbenchTree>("/functional-mind/tree"
      + qs({ project_id: projectId, module_id: moduleId ?? undefined })),
};
