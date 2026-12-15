// shared/defectDraft.ts 的纯逻辑（S-1 / D682 第 ③ 项的中转层）。
//
// 本仓 vitest 默认环境是 node（只有 *.test.tsx 走 jsdom），而 node 里 `sessionStorage`
// **根本不存在**（node 只给了 localStorage，且要 --localstorage-file）。所以这里自带一个
// Map 版的假存储：既让本文件与运行环境无关，也顺手能测「存储抛异常」那条腿
// （隐私模式下 setItem/getItem 会直接抛 —— 那正是本模块 try/catch 存在的全部理由）。
import { beforeEach, describe, expect, it } from "vitest";
import {
  DRAFT_ERROR_CLIP, DRAFT_MAX, buildStepDefectDraft, clearDefectDraft, defectDraftKey,
  readDefectDraft, stepFailPhrase, writeDefectDraft,
  type DefectDraft, type DraftDetailInput, type DraftRunInput, type DraftStepInput,
} from "./defectDraft";
import { STEP_STATUSES } from "./runVocab";

type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

const DRAFT: DefectDraft = {
  title: "创建订单 断言未通过",
  description: "## 失败断言\n- `$.code` 期望 0 实际 500",
  source_run_id: "r1", source_step_key: "step-a", source_row_no: 0,
};

/** 装一个可用的假 sessionStorage，返回它本体以便直接塞坏数据。 */
function installStore(throws = false): Store & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  const store = {
    raw,
    getItem: (k: string) => { if (throws) throw new Error("denied"); return raw.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (throws) throw new Error("denied"); raw.set(k, v); },
    removeItem: (k: string) => { if (throws) throw new Error("denied"); raw.delete(k); },
  };
  globalThis.sessionStorage = store as unknown as Storage;
  return store;
}

beforeEach(() => { installStore(); });

describe("defectDraft：草稿的读写与三态", () => {
  it("键面逐字钉住：tp-defect-draft:<run_id>", () => {
    // 为什么要钉住这个串而不是只验「读写对称」：写侧在报告页、读侧在缺陷页，中间隔着一次
    // 部署。改了前缀而线上还有一份没消费的草稿，人点「提缺陷」跳过去看见的是空白新建表单，
    // 而他刚攒的那份现场已经找不回来了 —— 这种丢法没有任何报错。
    expect(defectDraftKey("r1")).toBe("tp-defect-draft:r1");
  });

  it("写进去读得回来，逐字段等值", () => {
    expect(writeDefectDraft("r1", DRAFT)).toBe(true);
    const r = readDefectDraft("r1");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") expect(r.draft).toEqual(DRAFT);
  });

  it("键按 run 分开：两份报告各自的草稿不互相覆盖", () => {
    writeDefectDraft("r1", DRAFT);
    writeDefectDraft("r2", { ...DRAFT, title: "另一步的缺陷" });
    const a = readDefectDraft("r1");
    const b = readDefectDraft("r2");
    expect(a.kind === "ok" && a.draft.title).toBe(DRAFT.title);
    expect(b.kind === "ok" && b.draft.title).toBe("另一步的缺陷");
  });

  it("没存过 / runId 为空 → missing，不是 corrupt", () => {
    expect(readDefectDraft("r1").kind).toBe("missing");
    expect(readDefectDraft("").kind).toBe("missing");
    expect(readDefectDraft(null).kind).toBe("missing");
    expect(readDefectDraft(undefined).kind).toBe("missing");
  });

  it("坏 JSON / 非对象 → corrupt（与「没带草稿」是两句不同的话）", () => {
    installStore().raw.set(defectDraftKey("r1"), "{不是 JSON");
    expect(readDefectDraft("r1").kind).toBe("corrupt");
    installStore().raw.set(defectDraftKey("r1"), "[]");
    expect(readDefectDraft("r1").kind).toBe("corrupt");
    installStore().raw.set(defectDraftKey("r1"), "null");
    expect(readDefectDraft("r1").kind).toBe("corrupt");
  });

  // 必填判据这条最容易「看着严其实漏」，逐个字段单独残缺各测一次：
  // 少判一个，抽屉就会拿到 undefined 塞进输入框（React 受控组件会当场警告并变成不可输入）。
  it("必填字段缺一个或形状不对 → corrupt", () => {
    const bad: Record<string, unknown>[] = [
      { ...DRAFT, title: undefined },
      { ...DRAFT, title: 123 },
      { ...DRAFT, description: undefined },
      { ...DRAFT, source_run_id: "" },     // 空串过不了：指针为空 = 建出来的缺陷没有现场
      { ...DRAFT, source_run_id: null },
      { ...DRAFT, source_step_key: "" },
      { ...DRAFT, source_row_no: undefined },
      { ...DRAFT, source_row_no: "0" },    // 字符串 "0" 也不行：后端要 int
    ];
    for (const one of bad) {
      installStore().raw.set(defectDraftKey("r1"), JSON.stringify(one));
      expect(readDefectDraft("r1").kind).toBe("corrupt");
    }
  });

  it("row_no = 0 是合法值，不被当成「没填」", () => {
    // 0 在这里是真数据（报告页只带汇总步，行号恒 0），拿 `if (!row_no)` 判会把它判没。
    writeDefectDraft("r1", { ...DRAFT, source_row_no: 0 });
    const r = readDefectDraft("r1");
    expect(r.kind === "ok" && r.draft.source_row_no).toBe(0);
  });

  it("读回来的对象只带这五个字段：键里多出来的东西不许跟着进 POST body", () => {
    installStore().raw.set(defectDraftKey("r1"), JSON.stringify({ ...DRAFT, evil: "<script/>" }));
    const r = readDefectDraft("r1");
    expect(r.kind === "ok" && Object.keys(r.draft).sort())
      .toEqual(["description", "source_row_no", "source_run_id", "source_step_key", "title"]);
  });

  it("隐私模式：写返回 false（调用方要如实报错），读回 missing，清不抛", () => {
    installStore(true);
    expect(writeDefectDraft("r1", DRAFT)).toBe(false);
    expect(readDefectDraft("r1").kind).toBe("missing");
    expect(() => clearDefectDraft("r1")).not.toThrow();
  });

  it("清掉就读不到了；runId 为空时 clear 是空操作而不是炸", () => {
    writeDefectDraft("r1", DRAFT);
    clearDefectDraft("r1");
    expect(readDefectDraft("r1").kind).toBe("missing");
    expect(() => clearDefectDraft(null)).not.toThrow();
  });

  it("清键只清自己这一条：别人（页签状态、滚动位置）的原样留着", () => {
    const store = installStore();
    store.raw.set("tp-shell-tabs", "{\"tabs\":[]}");
    writeDefectDraft("r1", DRAFT);
    clearDefectDraft("r1");
    expect(store.raw.has("tp-shell-tabs")).toBe(true);
    expect(store.raw.has(defectDraftKey("r1"))).toBe(false);
  });
});

// ══════════════════ 草稿内容：一条失败步骤 → 标题 + 正文 ══════════════════
const RUN: DraftRunInput = { id: "r1", subject_name: "下单场景", status: "failed", env_name: "预发" };
const STEP: DraftStepInput = { step_key: "step-a", row_no: 0, status: "fail", subject_name: "创建订单" };
const DETAIL: DraftDetailInput = {
  request: { method: "POST", url: "http://t/orders", headers: { "x-a": "1" }, body: { sku: "A" } },
  response: { status: 500, headers: {}, elapsed_ms: 1200, body_size: 9, truncated: false,
    body: '{"code":"500"}' },
  assertions: [
    { type: "status_code", passed: true, expected: 200, actual: 500, error: null },
    { type: "json_path_equals", path: "$.code", passed: false, expected: "0", actual: "500", error: null },
  ],
  error: null,
};

describe("buildStepDefectDraft：现场 → 缺陷正文", () => {
  it("指针三件从 run/step 原样带过去（这是这条草稿存在的全部理由）", () => {
    const d = buildStepDefectDraft(RUN, STEP, DETAIL);
    expect(d.source_run_id).toBe("r1");
    expect(d.source_step_key).toBe("step-a");
    expect(d.source_row_no).toBe(0);
  });

  it("标题带上步骤名与未通过的原因，正文带上对象/ID/环境/步骤/请求/状态码", () => {
    const d = buildStepDefectDraft(RUN, STEP, DETAIL);
    expect(d.title).toContain("创建订单");
    expect(d.title).toContain("断言失败"); // STEP_STATUSES.fail 的中文
    expect(d.description).toContain("运行对象：下单场景");
    expect(d.description).toContain("运行 ID：r1");
    expect(d.description).toContain("环境：预发");
    expect(d.description).toContain("步骤：创建订单（step-a，状态 断言失败）");
    expect(d.description).toContain("请求：POST http://t/orders");
    expect(d.description).toContain("状态码：500");
  });

  it("断言逐条列出并说清几条没过（复用 debugPilot 的行话术，不另起一套）", () => {
    const d = buildStepDefectDraft(RUN, STEP, DETAIL);
    expect(d.description).toContain("断言结果（共 2 条，其中 1 条未通过）");
    // describeAssertRow 的形状：`[败] 类型 路径 · 期望 … · 实际 …`
    expect(d.description).toContain("[败] json_path_equals $.code");
    expect(d.description).toContain("[过] status_code");
  });

  it("响应体逐字带出，并给出报告页地址（正文不是完整报文，全文回报告看）", () => {
    const d = buildStepDefectDraft(RUN, STEP, DETAIL);
    expect(d.description).toContain('{"code":"500"}');
    expect(d.description).toContain("现场报告：#/reports/r1");
  });

  it("缺什么就整行省略：无环境 / 无请求 / 无响应体 / 无断言时不编句子", () => {
    const d = buildStepDefectDraft(
      { id: "r2", subject_name: "S", status: "error" },
      { step_key: "k", row_no: 0, status: "error", subject_name: null },
      {},
    );
    expect(d.description).not.toContain("环境：");
    expect(d.description).not.toContain("请求：");
    expect(d.description).not.toContain("状态码：");
    expect(d.description).not.toContain("断言结果");
    expect(d.description).not.toContain("响应体：");
    // 步骤名缺席时说「某一步」，标题里不出现 "null"
    expect(d.title).toContain("某一步");
    expect(d.title).not.toContain("null");
    expect(d.description).toContain("步骤：某一步（k，状态 请求失败）");
  });

  it("二进制响应（body=null）：说没有正文，不拿 headers 凑一段", () => {
    const d = buildStepDefectDraft(RUN, STEP,
      { ...DETAIL, response: { status: 200, headers: {}, body: null, body_size: 900, truncated: false } });
    expect(d.description).toContain("状态码：200");
    expect(d.description).not.toContain("响应体：");
  });

  it("步骤报错进标题（认同一个问题靠的就是这一句）", () => {
    const d = buildStepDefectDraft(RUN, { ...STEP, status: "error" },
      { ...DETAIL, error: "ConnectError: 连不上靶子" });
    expect(d.title).toContain("ConnectError");
    expect(d.description).toContain("报错：ConnectError: 连不上靶子");
  });

  it("标题总额 ≤255：步骤名与报错各自有额度，谁长都不许把「哪一步」挤掉", () => {
    const long = "X".repeat(900);
    const d = buildStepDefectDraft(RUN, { ...STEP, subject_name: "Y".repeat(400), status: "error" },
      { error: long });
    expect(d.title.length).toBeLessThanOrEqual(255);
    // 静态前缀不被截掉：截了（连「【」都留不住）就没人知道这是哪一步的缺陷。
    // 断言不写死步骤名的额度常量：常量调大调小都不该红，要紧的是「以【 开头、带省略号、
    // 后面还跟着状态词」这三件事同时成立。
    expect(d.title.startsWith("【Y")).toBe(true);
    expect(d.title).toContain("…");
    expect(d.title).toContain("请求失败】");
    // 正文给的是**没裁过**的全名（标题放不下 ≠ 数据丢了）
    expect(d.description).toContain("步骤：" + "Y".repeat(400) + "（");
  });

  it("陌生步骤状态出原码（词表回落），原码最长是列宽 16 → 标题仍 ≤255", () => {
    const d = buildStepDefectDraft(RUN, { ...STEP, status: "brand_new_status_x" },
      { error: "E".repeat(900) });
    expect(d.title).toContain("brand_new_status_x");
    expect(d.title.length).toBeLessThanOrEqual(255);
  });

  it("超长响应体：截断必须留痕，不许拿截断的正文冒充完整正文", () => {
    const d = buildStepDefectDraft(RUN, STEP,
      { ...DETAIL, response: { status: 200, body: "Z".repeat(20000), truncated: false } });
    expect(d.description).toContain("已截断：原文 20000 字符");
  });

  it("几十条断言把正文顶穿时按 DRAFT_MAX 兜底，并如实报出没带入多少", () => {
    const many = Array.from({ length: 400 }, (_, i) => ({
      type: "json_path_equals", path: "$.a" + i, passed: false,
      expected: "E".repeat(80), actual: "A".repeat(80), error: null,
    }));
    const d = buildStepDefectDraft(RUN, STEP,
      { ...DETAIL, assertions: many, response: { status: 500, body: "B".repeat(9000) } });
    expect(d.description.length).toBeLessThanOrEqual(DRAFT_MAX + 200);
    expect(d.description).toContain("正文超限，末尾内容未带入");
    expect(d.description).toContain("全文见上面的报告链接");
  });

  it("数据集那一行（row_no>0）：指针与正文都带行号；0 不标（0 = 非数据集行）", () => {
    const d = buildStepDefectDraft(RUN, { ...STEP, row_no: 7 }, DETAIL);
    expect(d.source_row_no).toBe(7);
    expect(d.description).toContain("数据集第 7 行");
    expect(buildStepDefectDraft(RUN, STEP, DETAIL).description).not.toContain("数据集第 0 行");
  });

  it("「哪一步没过」的中文取自 STEP_STATUSES，不另抄一份（改词表这里跟着变）", () => {
    expect(stepFailPhrase("fail")).toBe(STEP_STATUSES.fail.label);
    expect(stepFailPhrase("error")).toBe(STEP_STATUSES.error.label);
    // 表外值原样出原码（vocabMeta 的纪律），不编中文
    expect(stepFailPhrase("weird_status")).toBe("weird_status");
  });

  it("DRAFT_ERROR_CLIP 与标题上限的关系写死：前缀 + 截断句不会顶穿 255", () => {
    // 这条是上面那条「≤255」的算术依据：clip 到 120 + 前后缀，留足余量。
    expect(DRAFT_ERROR_CLIP).toBeLessThan(255);
    expect(DRAFT_MAX).toBeLessThan(20000); // 与 MessageIn.content 上限无关，但别写成更大的数
  });
});
