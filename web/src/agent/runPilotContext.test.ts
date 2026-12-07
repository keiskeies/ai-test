// D425 run→Pilot 草稿纯函数的单测（node 环境，无 DOM——模块不引 antd/router/store 的
// 前提在这里兑现；seedDraft 用 vi.fn() 注入，不碰真 store）。
import { describe, expect, it, vi } from "vitest";
import { PILOT_DRAFT_MAX, clipMarked } from "../api/debugPilot";
import { FAILURE_UNKNOWN_LABEL } from "../shared/failureVocab";
import {
  askPilotAboutRun, buildRunPilotDraft, RUN_ERROR_CLIP,
  type FlakySignal, type RunRowProjection,
} from "./runPilotContext";

const run = (over: Partial<RunRowProjection> = {}): RunRowProjection => ({
  id: "run-42",
  subject_name: "下单主链路",
  subject_type: "scenario",
  status: "failed",
  env_name: "staging",
  error: "1/3 条断言未通过：金额 期望 100 实际 99",
  failure_kind: "assertion_failed",
  ...over,
});

const flakySuspect: FlakySignal = {
  suspect: true, label: "疑似不稳定",
  samples: 8, passes: 3, fails: 4, inconclusive: 1, window: 15, min_samples: 5,
};

describe("buildRunPilotDraft：失败运行带全上下文", () => {
  it("失败类型走中文标签 + 下一步建议（话术来自词表投影，不是本地编的）", () => {
    const d = buildRunPilotDraft(run(), null);
    expect(d).toContain("失败类型：断言未通过");
    expect(d).toContain("下一步建议：逐条看未通过的断言（期望 vs 实际），判定是断言过期还是功能回归。");
  });

  it("骨架锚点齐：对象（类型标签）/状态/运行 ID/环境/报错句", () => {
    const d = buildRunPilotDraft(run(), null);
    expect(d).toContain("运行对象：下单主链路（场景）");
    expect(d).toContain("运行状态：断言失败");
    expect(d).toContain("运行 ID：run-42");
    expect(d).toContain("环境：staging");
    expect(d).toContain("运行级报错：1/3 条断言未通过：金额 期望 100 实际 99");
  });

  it("failed + NULL 归因 → 未分类话术整段出现：判不出来不许演成没失败", () => {
    const d = buildRunPilotDraft(run({ failure_kind: null }), null);
    expect(d).toContain("失败类型：" + FAILURE_UNKNOWN_LABEL);
    expect(d).toContain("不自动猜");
  });

  it("词表外键（后端加键的窗口期）→ 渲染原文、建议行整行省略", () => {
    const d = buildRunPilotDraft(run({ failure_kind: "quantum_leak" }), null);
    expect(d).toContain("失败类型：quantum_leak");
    expect(d).not.toContain("下一步建议");
  });
});

describe("buildRunPilotDraft：flaky 是推断不是结论", () => {
  it("suspect=True → 「疑似不稳定」+ 样本证据随行给出（不许只回布尔）", () => {
    const d = buildRunPilotDraft(run(), flakySuspect);
    expect(d).toContain("稳定性推断：疑似不稳定（近 8 次里 通过 3 / 失败 4 / 误报取消 1）");
  });

  it("「近 N 次」的 N 用实际样本数而不是窗口上限：样本没取满时不吹证据面", () => {
    const d = buildRunPilotDraft(run(), { ...flakySuspect, samples: 6, inconclusive: 0 });
    expect(d).toContain("近 6 次里 通过 3 / 失败 4");
    expect(d).not.toContain("近 15 次");
    // inconclusive=0 时不硬凑「误报取消 0」这种没信息量的尾巴
    expect(d).not.toContain("误报取消");
  });

  it("suspect=False → 中性话术，绝不出现「疑似不稳定」字样", () => {
    const d = buildRunPilotDraft(run(), { ...flakySuspect, suspect: false, label: null });
    expect(d).toContain("未见不稳定信号（近 8 次里 通过 3 / 失败 4 / 误报取消 1）");
    expect(d).not.toContain("疑似不稳定");
  });

  it("flaky 拿不到 → 稳定性行整行省略（宁缺不编）", () => {
    for (const absent of [null, undefined]) {
      const d = buildRunPilotDraft(run(), absent);
      expect(d).not.toContain("稳定性推断");
      expect(d).not.toContain("疑似");
    }
  });
});

describe("buildRunPilotDraft：未失败的运行同样不抛、且不说失败话", () => {
  it("passed + NULL：中性问法，失败类型段整段省略", () => {
    const d = buildRunPilotDraft(run({ status: "passed", failure_kind: null, error: null }), null);
    expect(d).toContain("请帮我解读这次运行的结果。");
    expect(d).not.toContain("失败类型");
    expect(d).not.toContain("下一步建议");
    expect(d).not.toContain("运行级报错");
    expect(d).toContain("运行状态：通过");
  });

  it("queued / running / fake_error / 词表外状态都不抛，未知状态渲染原文", () => {
    for (const status of ["queued", "running", "fake_error", "teleported"]) {
      const d = buildRunPilotDraft(run({ status, failure_kind: null, error: null }), null);
      expect(d).toContain("运行状态：" + (status === "queued" ? "排队中"
        : status === "running" ? "运行中"
        : status === "fake_error" ? "误报" : status));
    }
  });

  it("cancelled 有归因值：走词表标签（取消不是失败，但草稿要解释得清）", () => {
    const d = buildRunPilotDraft(run({ status: "cancelled", failure_kind: "cancelled", error: null }), null);
    expect(d).toContain("失败类型：已取消");
  });
});

describe("裁剪与兜底上限", () => {
  it("error 超长：clipMarked 标出原文长度与截取量", () => {
    const long = "e".repeat(RUN_ERROR_CLIP + 77);
    const d = buildRunPilotDraft(run({ error: long }), null);
    expect(d).toContain("运行级报错：" + "e".repeat(RUN_ERROR_CLIP));
    expect(d).toContain("已截断：原文 " + (RUN_ERROR_CLIP + 77) + " 字符，只带前 " + RUN_ERROR_CLIP);
  });

  it("整体超限：≤ PILOT_DRAFT_MAX，且如实报「未带入」的字符数、数跟着真丢的量走", () => {
    // 本模块各段有列宽上界，现实数据顶不到 20000——用异常上游数据（超长主体名）触发兜底。
    const d1 = buildRunPilotDraft(run({ subject_name: "s".repeat(PILOT_DRAFT_MAX) }), flakySuspect);
    expect(d1.length).toBeLessThanOrEqual(PILOT_DRAFT_MAX);
    expect(d1).toContain("草稿整体超限，末尾内容未带入：");
    const stated = (s: string) => Number(s.match(/未带入：(\d+) 字符/)?.[1] ?? -1);
    const d2 = buildRunPilotDraft(run({ subject_name: "s".repeat(PILOT_DRAFT_MAX * 2) }), flakySuspect);
    expect(d2.length).toBeLessThanOrEqual(PILOT_DRAFT_MAX);
    expect(stated(d2)).toBeGreaterThan(stated(d1));
    expect(stated(d1)).toBeGreaterThan(0);
  });

  it("普通长度草稿不碰任何截断标记", () => {
    const d = buildRunPilotDraft(run(), flakySuspect);
    expect(d).not.toContain("截断");
    expect(d).not.toContain("超限");
  });

  it("正对照：clipMarked 本身未超限原样返回（草稿断言不是恒真）", () => {
    expect(clipMarked("short", 300)).toBe("short");
  });
});

describe("voice：字段面共用、称呼可覆写", () => {
  // 这组腿钉的是「为什么不各页面各拼一遍」的代价边界：不传 voice 必须逐字保持运行页
  // 口径（runs.tsx 靠这个默认值），传了 voice 只换那三处称呼、字段段一个字都不动。
  it("不传 voice：运行页三句原文（默认值就是 runs.tsx 的口径，改默认值会红在这里）", () => {
    const d = buildRunPilotDraft(run(), null);
    expect(d.startsWith("请帮我解释这次运行的失败原因。")).toBe(true);
    expect(d).toContain("运行对象：下单主链路（场景）");
    expect(d).toContain("运行 ID：run-42");
  });

  it("不传 voice 且未失败：中性问法也按默认称呼（voice 缺席不改变默认话术）", () => {
    const d = buildRunPilotDraft(run({ status: "passed", failure_kind: null, error: null }), null);
    expect(d.startsWith("请帮我解读这次运行的结果。")).toBe(true);
    expect(d).toContain("运行 ID：run-42");
  });

  it("传 voice：三处称呼各自换掉，其余字段段与默认版逐字同长同内容", () => {
    const plain = buildRunPilotDraft(run(), flakySuspect);
    const voiced = buildRunPilotDraft(run(), flakySuspect, {
      ask: "请帮我总结这份运行报告的失败原因。",
      subjectLabel: "报告对象：",
      idLabel: "报告 ID：",
    });
    expect(voiced.startsWith("请帮我总结这份运行报告的失败原因。")).toBe(true);
    expect(voiced).toContain("报告对象：下单主链路（场景）");
    expect(voiced).toContain("报告 ID：run-42");
    // 反向：覆写后不得再出现运行页称呼（漏改一处 = 同一页两套口径）。
    expect(voiced).not.toContain("运行对象：");
    expect(voiced).not.toContain("运行 ID：");
    // 判别：除三处称呼外**什么都没有**变。ID 行本身在字段段中间，所以不能切首句对比；
    // 改成把默认版的三个标签原地换成 voice 版，必须与 voiced 完全相等。
    // 每处先钉「恰好出现一次」，否则 replace 吞掉多处出现会把真漂移洗成相等。
    const swap = (s: string, from: string, to: string) => {
      expect(s.split(from).length - 1).toBe(1);
      return s.split(from).join(to);
    };
    let expected = plain;
    expected = swap(expected, "请帮我解释这次运行的失败原因。", "请帮我总结这份运行报告的失败原因。");
    expected = swap(expected, "运行对象：", "报告对象：");
    expected = swap(expected, "运行 ID：", "报告 ID：");
    expect(voiced).toBe(expected);
  });

  it("voice 只给一部分：没给的沿用默认（覆写是逐格可选，不是整段替换）", () => {
    const d = buildRunPilotDraft(run(), null, { subjectLabel: "报告对象：" });
    expect(d).toContain("报告对象：下单主链路（场景）");
    expect(d.startsWith("请帮我解释这次运行的失败原因。")).toBe(true);
    expect(d).toContain("运行 ID：run-42");
  });
});

describe("askPilotAboutRun：只交草稿，没有第二种副作用", () => {
  it("seedDraft 恰好收到一次整段草稿；模块不碰网络不碰 store", () => {
    const seed = vi.fn();
    askPilotAboutRun(run(), flakySuspect, seed);
    expect(seed).toHaveBeenCalledTimes(1);
    const text = seed.mock.calls[0][0] as string;
    expect(text).toBe(buildRunPilotDraft(run(), flakySuspect));
  });
});
