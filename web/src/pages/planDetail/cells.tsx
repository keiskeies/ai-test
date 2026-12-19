// 计划详情·结论单元（从 planDetail.tsx 拆出，D398 之后的第一刀）。
//
// 这里只放「把后端原话画成格子」的纯展示件：不取数、不管分页、不持状态。
// 拆出来的理由不是行数，而是这三格的口径最容易改错（join 不上 ≠ 未执行、
// blocked 不能画成「未通过」、词表外值照原样画），单独一个文件才能让
// 改这三格的人一眼看到全部约束，而不是在 1700 行里翻。
import { Tag, Tooltip, Typography } from "antd";
import type { components } from "../../api/schema";
import type { PlanFunctionalCaseRow, PlanFunctionalResult } from "../../api/plan";
import { LINK_RESULTS, vocabMeta } from "../../shared/runVocab";
import { tpv } from "../../theme";

export type PlanLinkStatusOut = components["schemas"]["PlanLinkStatusOut"];

/** 名单外的 id 截断显示（宁可生码，不留白、不编名——schedules.tsx:296 同款）。 */
export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) + "…" : id;
}

/** 后端/网络原话直出块（plans.tsx EchoBlock 同款：原话是证据，不许翻译）。 */
export function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: tpv.bg.layout, padding: 12, borderRadius: "var(--tp-radius-lg)", margin: 0 }}>{text}</pre>
  );
}

/** 「沿用对象默认」的人话：env_id 为空 ≠「无环境」——执行时回落到 subject 自己的环境
 *  （后端建关联时抄 subject_env，services.py:386-389）。把空说成「无环境」是说错。 */
export const ENV_INHERIT = "沿用对象默认";

/** D300：关联用例类型过滤的**展示序**（MS 计划详情的页签序：功能 → 接口 → 场景 → UI → 性能）。
 *  词表本身归后端（schemas.PLAN_LINK_SUBJECT_TYPES），这里只管排班；集合相等的门在
 *  `web/src/shared/subjectVocab.contract.test.ts`（A 簇腿，两边源码现抠）。
 *  `planDetail.test.tsx:1152` 只数它自写的六个 testid、不读本数组 ⇒ 后端加一类不会红。 */
export const LINK_TYPE_ORDER = ["functional_case", "api_case", "scenario", "ui_case", "ui_scenario", "adb_case", "perf_case"] as const;

// ── 关联结论单元（口径 ②③ 的渲染落点） ──────────────────────────────────────

export function LinkResultCell({ st, rowId }: { st: PlanLinkStatusOut | undefined; rowId: string }) {
  if (!st) {
    // join 不上 ≠ 未执行：status 覆盖全部关联、列表只画一页，跨页行本来就不在 links 里。
    // 这里只有一支笔可下：「—」+ 一句为什么。
    return (
      <Tooltip title="GET /status 本轮没报这条关联的结论（status 覆盖全部关联，本页只画其中一页，跨页时这很正常）。后端没答过，就不编一个结论上来。">
        <Typography.Text type="secondary" data-testid={"plan-link-result-" + rowId}
          data-result="unknown">—</Typography.Text>
      </Tooltip>
    );
  }
  const res = vocabMeta(LINK_RESULTS, st.result);
  return (
    // 外层用原生 span：data-* 要落在测试能押的节点上，antd 组件不保证转发未知 prop
    // （PassRing 的同款教训，reports.tsx:34）。
    <span data-testid={"plan-link-result-" + rowId}
      data-result={st.result} data-executing={String(st.executing)}
      style={{ display: "inline-flex", gap: 4 }}>
      {st.executing && <Tag color="processing" data-testid="plan-link-executing">执行中</Tag>}
      {/* executing 时结论 Tag 不独自代表「跑没跑过」；executed=false 且正在跑时 none 那条
          谎（「未执行」）根本不画——口径 ③。 */}
      {(!st.executing || st.executed) && <Tag color={res.color}>{res.label}</Tag>}
    </span>
  );
}

// ── D204：功能用例的人工结论（四值；与后端 models.PLAN_FUNCTIONAL_RESULTS 对齐） ──

export const FUNC_RESULTS: Record<PlanFunctionalResult, { label: string; color: string }> = {
  pass: { label: "通过", color: "success" },
  fail: { label: "失败", color: "error" },
  blocked: { label: "阻塞", color: "warning" },
  skip: { label: "跳过", color: "default" },
};

/** 功能用例行画**精确**结论（none 画「未执行」）。
 *  为什么不复用 LinkResultCell：/status 只有 passed/failed 两轴（通过率口径），
 *  把 blocked 画成「未通过」会让界面看不出是阻塞；这一格读的是 functional-cases 的
 *  原值 result，status 那格照旧只答「通过率口径下算不算过」。 */
export function FuncResultCell({ row, linkId }: { row: PlanFunctionalCaseRow | undefined; linkId: string }) {
  if (!row) {
    return (
      <Tooltip title="这条功能用例的结论没取到（GET /functional-cases 失败，或它不在本轮前 200 条里）。后端没答过，不编一个结论。">
        <Typography.Text type="secondary" data-testid={"plan-func-result-" + linkId}
          data-result="unknown">—</Typography.Text>
      </Tooltip>
    );
  }
  if (!row.executed) {
    return <Tag data-testid={"plan-func-result-" + linkId} data-result="none">未执行</Tag>;
  }
  const m = FUNC_RESULTS[row.result as PlanFunctionalResult];
  return (
    <Tag color={m?.color ?? "default"} data-testid={"plan-func-result-" + linkId}
      data-result={row.result} title={row.comment ?? undefined}>
      {m?.label ?? row.result}
    </Tag>
  );
}
