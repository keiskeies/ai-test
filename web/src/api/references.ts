// 「查看引用」读面（F-10）。手写类型，**不走 gen:api / schema.d.ts**（agent-rules：
// schema.d.ts 冻结、gen:api 禁跑），响应形状逐字照计划 F-10 的请求契约钉：
//   GET /references?object_type=&object_id=
//     → { groups: [{ kind, total, readable, items: [{id,name,status,project_name,last_run}] }] }
// 端点目前只存在于计划（testplan/services.py 的 plan_case_refs 还是 http=None），
// 后端接线是别的车道的事；前端按这份契约先行，字段对不上时红的是这里的测试。
import { get } from "./client";

/** 页签五类（计划 F-10「页签 = 计划 / 场景 / 自动化用例 / 评审 / 缺陷」）。
 *  kind 的取值是前后端契约的一部分：后端新 kind 前端不认识时**照序画但用原始 code
 *  当页签名**（宁可生码，不可撒谎），不会崩。 */
export type ReferenceKind = "plan" | "scenario" | "auto_case" | "review" | "defect";

/** 被引对象最近一次执行；没跑过 = null（画「—」）。 */
export interface ReferenceLastRun {
  status: string;
  /** ISO 时刻（UTC 存储口径，展示层换算归 shared/timefmt）。 */
  at: string | null;
}

/** 一条引用它的对象。readable=false 的组不会带 items（后端只回 total），
 *  所以这里每个字段都按"读得到才存在"处理。 */
export interface ReferenceItem {
  id: string;
  name: string;
  status: string;
  project_name: string | null;
  last_run: ReferenceLastRun | null;
}

/** 一个页签的分组。readable=false → items 缺省（**没有读权限就不该见到名字**，
 *  后端契约如此，前端也不许猜空数组当"读到了但为空"）。 */
export interface ReferenceGroup {
  kind: ReferenceKind | string;
  total: number;
  readable: boolean;
  items?: ReferenceItem[];
}

export interface ReferencesOut {
  groups: ReferenceGroup[];
}

/**
 * 拉某对象的引用。silent：失败不弹全局 toast——抽屉里有自己的错误态（EmptyState
 * variant=error + 重试），toast 会把「哪里失败了」说成两条互相打架的话。
 */
export function fetchReferences(objectType: string, objectId: string): Promise<ReferencesOut> {
  const q = new URLSearchParams({ object_type: objectType, object_id: objectId });
  return get<ReferencesOut>("/references?" + q.toString(), { silent: true });
}
