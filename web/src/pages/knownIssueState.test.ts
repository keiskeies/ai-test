// D682 ⑤「标记为已知问题」的口径纯函数测试（node 环境：本文件是 .test.ts，
// vitest 只把 *.test.tsx 送进 jsdom，而被测模块零 React/DOM 依赖）。
//
// DOM 面（钮在不在、Tooltip 弹的是不是这句）在 StepKnownIssue.test.tsx 里配套钉；
// 这里钉的是**判断本身** —— 每条都对应一个能量出来的错法。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StepKnownIssue } from "../api/report";
import {
  NOTE_MAX_CHARS,
  badgeTooltip,
  knownIssueKey,
  markAt,
  marksForStep,
  noteOverflow,
  stepAcceptsKnownIssue,
} from "./knownIssueState";
import { RERUN_STEP_STATUSES } from "./reportDetailState";

function mark(over: Partial<StepKnownIssue> = {}): StepKnownIssue {
  return {
    step_key: "post", row_no: 0, note: "第三方网关偶发 500",
    marked_by: "u1", marked_by_name: "张三", marked_at: "2026-12-15T03:00:07", ...over,
  };
}

describe("knownIssueKey：标记的寻址键", () => {
  it("row_no 缺省 = 0（节点汇总行），与后端入参默认值同一条口径", () => {
    expect(knownIssueKey("post")).toBe("post:0");
    expect(knownIssueKey("post", 0)).toBe(knownIssueKey("post"));
  });

  it("行号不同就是两条不同的事实（数据集行级标记不被节点吞掉）", () => {
    expect(knownIssueKey("post", 3)).not.toBe(knownIssueKey("post", 0));
  });
});

describe("markAt / marksForStep：从报告载荷里取这一行、这一步的标记", () => {
  const rows = [mark(), mark({ row_no: 3, note: "第 3 行那一条" }), mark({ step_key: "login" })];

  it("按 (step_key,row_no) 精确取；取不到是 undefined（不是 null、不是空对象）", () => {
    expect(markAt(rows, "post", 0)?.note).toBe("第三方网关偶发 500");
    expect(markAt(rows, "post", 3)?.note).toBe("第 3 行那一条");
    expect(markAt(rows, "post")?.note).toBe("第三方网关偶发 500"); // row_no 缺省 = 0
    expect(markAt(rows, "nope", 0)).toBeUndefined();
  });

  it("只有行级标记时，节点行（row_no=0）读不到它 —— 两处用途各查各的", () => {
    // 这条不是随手加的：它决定右栏与左树**故意不一致**。右栏按当前行号精确取（那一格说的是
    // 「这一行」），左树按 step_key 收（那棵树是导航，「有人认过」是节点级的信息）。
    const only = [mark({ row_no: 2 })];
    expect(markAt(only, "post", 0)).toBeUndefined();
    expect(markAt(only, "post", 2)).toBeDefined();
    expect(marksForStep(only, "post")).toHaveLength(1);
  });

  it("按 step_key 收时含所有行号，并按行号升序", () => {
    const got = marksForStep([mark({ row_no: 7 }), mark({ row_no: 0 }), mark({ step_key: "login" })], "post");
    expect(got.map((m) => m.row_no)).toEqual([0, 7]);
  });

  it("没有标记 ⇒ 空数组（不是 undefined）——调用方要能直接 .length", () => {
    expect(marksForStep([], "post")).toEqual([]);
  });
});

describe("stepAcceptsKnownIssue：只有没过的步骤才值得新建标记", () => {
  it("fail / error 可标；pass / skip / cancelled / fake_error / running 不可", () => {
    expect(stepAcceptsKnownIssue({ status: "fail" })).toBe(true);
    expect(stepAcceptsKnownIssue({ status: "error" })).toBe(true);
    for (const s of ["pass", "skip", "cancelled", "fake_error", "running"]) {
      expect(stepAcceptsKnownIssue({ status: s })).toBe(false);
    }
  });

  it("没选中（null）不可标", () => {
    expect(stepAcceptsKnownIssue(null)).toBe(false);
  });

  it("桶与「这一步没过」的唯一出处同源（不另抄一份 fail/error 集合）", () => {
    // 这条钉的是「没抄第二份」这件事本身：以后有人改 RERUN_STEP_STATUSES，这条会跟着变 ——
    // 那是**对的**（两处本来就该同进同退），而字面量断言会假装一切正常。
    expect([...RERUN_STEP_STATUSES].sort()).toEqual(["error", "fail"]);
    for (const s of RERUN_STEP_STATUSES) expect(stepAcceptsKnownIssue({ status: s })).toBe(true);
  });
});

describe("noteOverflow：超长要说清超了多少，且不截断", () => {
  it("上限内的每一档都不报错（含正好等于上限）", () => {
    expect(noteOverflow("")).toBeNull();
    expect(noteOverflow("x".repeat(NOTE_MAX_CHARS))).toBeNull();
  });

  it("超一个字就报，且句子里带上上限与现长（「超了」这句话要能自查）", () => {
    const msg = noteOverflow("x".repeat(NOTE_MAX_CHARS + 1));
    expect(msg).toContain(String(NOTE_MAX_CHARS));
    expect(msg).toContain(String(NOTE_MAX_CHARS + 1));
  });

  it("上限与后端 compare_services.NOTE_MAX_CHARS 逐字同一个数（跨语言漂移钉）", () => {
    // 改这边不改那边的后果是「界面让人打完、后端整段退回」——最坏的一种表单。
    // 尺子是后端的源码文本：本仓同类跨语言钉的先例是 runVocab.test.ts 从后端源码抠常量对表
    // （后端那条 test_r158_readonly_verb_drift.py 是同一路子的反面方向）。
    const src = readFileSync(
      new URL("../../../backend/app/modules/execution/compare_services.py", import.meta.url), "utf8",
    );
    const m = /NOTE_MAX_CHARS\s*=\s*(\d+)/.exec(src);
    expect(m, "后端 compare_services.py 里得还留着 NOTE_MAX_CHARS（改名要同步改这条钉）").toBeTruthy();
    expect(NOTE_MAX_CHARS).toBe(Number(m![1]));
  });
});

describe("badgeTooltip：左树那枚徽标说的那句", () => {
  it("一条：带备注与操作人", () => {
    const t = badgeTooltip([mark()]);
    expect(t).toContain("第三方网关偶发 500");
    expect(t).toContain("张三");
  });

  it("没有备注时明说「没写说明」，不编一句原因", () => {
    expect(badgeTooltip([mark({ note: null })])).toContain("没写说明");
  });

  it("操作人被删时说「操作人已不在」，不把 id 顶成名字", () => {
    const t = badgeTooltip([mark({ marked_by_name: null, marked_by: "u-deleted" })]);
    expect(t).toContain("操作人已不在");
    expect(t).not.toContain("u-deleted");
  });

  it("多行：如实报有几行，不把三条压成一句「已标过」", () => {
    const t = badgeTooltip([mark({ row_no: 0 }), mark({ row_no: 3, note: "第三条" })]);
    expect(t).toContain("2 行");
    expect(t).toContain("第三条");
    expect(t).toContain("第 3 行");
  });

  it("空数组不崩（调用方本来就不画，但这条函数不许是那个崩点）", () => {
    expect(typeof badgeTooltip([])).toBe("string");
  });
});
