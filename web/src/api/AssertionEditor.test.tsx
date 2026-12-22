// 断言行编辑器组件本体（api/AssertionEditor.tsx）的单测。jsdom 渲染（*.test.tsx → jsdom）。
//
// 为什么与 RequestEditor.test.tsx 不重复：那边钉的是**接线**——RequestEditor 用
// req- 前缀把断言区接进整张请求表单、Auth 页签、超时草稿等。这里钉**组件本体的判据**：
//   ① 默认前缀下按 rows 渲染行，每行六个 testid（type/path/expected/timeout/enabled/up+down）齐；
//   ② add 追加的默认行是 { type: status_code, expected: 200 }（不是空行、不是别的类型）；
//   ③ 切类型把上一类型的载荷（path/expected/timeout_ms/code）一律归零——旧 code 不该跟着
//      status_code 存进请求（执行人看见却永不执行）；
//   ④ status_code 的 expected 走 /^\d+$/ 转 Number（非纯数字保留字符串，如 404 Not Found 的变体）；
//   ⑤ up/down 用 swap 改数组顺序（后端按数组顺序求值，顺序即语义），首行 up 禁用 / 末行 down 禁用；
//   ⑥ ro（只读）隐藏增删移钮、禁编辑（受控值只读展示）。
// CodeEditor（lazy + monaco）在 jsdom 里渲染不了，按 PropsPanel.assert / RequestEditor 同法 mock 成
// textarea 桩。antd Select 靠 mousedown 在 selector 上触发下拉（同 RequestEditor 的 openSelect）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

vi.mock("../components/CodeEditor", () => ({
  default: (props: { value?: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code-editor-stub" value={props.value ?? ""} disabled={props.readOnly}
      onChange={(e) => props.onChange?.(e.target.value)} />
  ),
}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import AssertionEditor from "./AssertionEditor";
import type { Assertion } from "./req";

/** 受控包装：真实页面（RequestEditor / EnvPanel）都是 state 驱动，编辑器自己不改值。 */
function Harness({ initial, onChange, prefix = "ae", ro = false }: {
  initial: Assertion[]; onChange?: (v: Assertion[]) => void; prefix?: string; ro?: boolean;
}) {
  const [rows, setRows] = useState<Assertion[]>(initial);
  return (
    <AssertionEditor rows={rows} prefix={prefix} ro={ro}
      onChange={(v) => { setRows(v); onChange?.(v); }} />
  );
}

/** 在展开的类型下拉里按 label 点选项。 */
function pickType(i: number, label: string): void {
  const sel = screen.getByTestId("ae-assert-type-" + i).closest(".ant-select")!
    .querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
  const opts = Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[];
  const opt = opts.find((o) => (o.textContent ?? "").includes(label))!;
  fireEvent.click(opt);
}

function inputOf(testId: string): HTMLInputElement {
  const node = screen.getByTestId(testId);
  return (node.tagName === "INPUT" ? node : node.querySelector("input")!) as HTMLInputElement;
}

beforeEach(() => cleanup());

describe("行渲染与 testid 齐备", () => {
  it("按 rows 渲染，每行 type/expected/enabled/up/down testid 都在", () => {
    render(<Harness initial={[
      { type: "status_code", expected: 200 },
      { type: "body_contains", expected: "ok" },
    ]} />);
    expect(screen.getAllByTestId("ae-assert-row").length).toBe(2);
    expect(screen.getByTestId("ae-assert-type-0")).toBeTruthy();
    expect(screen.getByTestId("ae-assert-type-1")).toBeTruthy();
    expect(screen.getByTestId("ae-assert-expected-0")).toBeTruthy();
    expect(screen.getByTestId("ae-assert-enabled-0")).toBeTruthy();
    expect(screen.getByTestId("ae-assert-up-1")).toBeTruthy();
    expect(screen.getByTestId("ae-assert-down-0")).toBeTruthy();
  });

  it("status_code 行的 expected 显示为字符串值（受控）", () => {
    render(<Harness initial={[{ type: "status_code", expected: 200 }]} />);
    expect(inputOf("ae-assert-expected-0").value).toBe("200");
  });
});

describe("add：默认行形状", () => {
  it("点添加断言追加 { type: status_code, expected: 200 }", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[]} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByTestId("ae-assert-add"));
    expect(last).toEqual([{ type: "status_code", expected: 200 }]);
  });

  it("在已有行后追加（不替换已有行）", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "regex", path: "$.a", expected: "^x$" }]} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByTestId("ae-assert-add"));
    expect(last.length).toBe(2);
    expect(last[1]).toEqual({ type: "status_code", expected: 200 });
  });
});

describe("切类型归零上一类型的载荷", () => {
  it("json_path_equals（带 path）切到 status_code：path/expected 归 null", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "json_path_equals", path: "$.status", expected: "ok" }]} onChange={(v) => { last = v; }} />);
    pickType(0, "状态码");
    expect(last[0]).toEqual({ type: "status_code", path: null, expected: null, timeout_ms: null, code: null, comparator: null });
  });

  it("script（带 code）切到 status_code：code 归 null（旧脚本不该跟着存进请求）", async () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "script", code: "assert x==1", timeout_ms: 3000 }]} onChange={(v) => { last = v; }} />);
    // script 行的代码框是 lazy 的，等桩出现
    const editor = await within(screen.getByTestId("ae-assert-code-0")).findByTestId("code-editor-stub");
    expect((editor as HTMLTextAreaElement).value).toBe("assert x==1");
    pickType(0, "状态码");
    expect(last[0]).toEqual({ type: "status_code", path: null, expected: null, timeout_ms: null, code: null, comparator: null });
  });
});

describe("status_code 的 expected 转 Number", () => {
  it("纯数字 → Number（不是字符串）", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "status_code", expected: 200 }]} onChange={(v) => { last = v; }} />);
    fireEvent.change(inputOf("ae-assert-expected-0"), { target: { value: "404" } });
    expect(last[0].expected).toBe(404);
    expect(typeof last[0].expected).toBe("number");
  });

  it("非纯数字（含字母）→ 保留字符串，不 NaN", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "status_code", expected: 200 }]} onChange={(v) => { last = v; }} />);
    fireEvent.change(inputOf("ae-assert-expected-0"), { target: { value: "4xx" } });
    expect(last[0].expected).toBe("4xx");
  });
});

describe("up/down 排序 = 数组顺序", () => {
  it("点 down 把第 0 行与第 1 行对调", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[
      { type: "status_code", expected: 200 },
      { type: "body_contains", expected: "ok" },
    ]} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByTestId("ae-assert-down-0"));
    expect(last.map((a) => a.type)).toEqual(["body_contains", "status_code"]);
  });

  it("首行 up 禁用、末行 down 禁用（无越界交换）", () => {
    render(<Harness initial={[
      { type: "status_code", expected: 200 },
      { type: "body_contains", expected: "ok" },
    ]} />);
    expect(screen.getByTestId("ae-assert-up-0")).toBeTruthy();
    // antd 禁用按钮落在 <button disabled> 上
    const up0 = screen.getByTestId("ae-assert-up-0").closest("button")!;
    const down1 = screen.getByTestId("ae-assert-down-1").closest("button")!;
    expect((up0 as HTMLButtonElement).disabled).toBe(true);
    expect((down1 as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ro 只读", () => {
  it("ro=true 隐藏添加钮，不渲染 up/down/删除钮", () => {
    render(<Harness initial={[{ type: "status_code", expected: 200 }]} ro />);
    expect(screen.queryByTestId("ae-assert-add")).toBeNull();
    expect(screen.queryByTestId("ae-assert-up-0")).toBeNull();
    expect(screen.queryByTestId("ae-assert-down-0")).toBeNull();
    // 类型选择器仍在（只读展示），但 disabled
    const sel = screen.getByTestId("ae-assert-type-0").closest(".ant-select")!;
    expect(sel.className).toContain("ant-select-disabled");
  });

  it("ro=false 时添加钮在", () => {
    render(<Harness initial={[]} />);
    expect(screen.getByTestId("ae-assert-add")).toBeTruthy();
  });
});

describe("timeout_ms（response_time_lt / script 共用）", () => {
  it("response_time_lt 行用 InputNumber，输数字落 Number", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "response_time_lt", timeout_ms: 500 }]} onChange={(v) => { last = v; }} />);
    fireEvent.change(inputOf("ae-assert-timeout-0"), { target: { value: "1500" } });
    expect(last[0].timeout_ms).toBe(1500);
  });
});

describe("D539：json_path_equals 的比较符下拉", () => {
  it("json_path_equals 行出现比较符下拉，缺省显示 等于；其它类型行不出现", () => {
    render(<Harness initial={[
      { type: "json_path_equals", path: "$.code", expected: "0" },
      { type: "regex", expected: "^x$" },
      { type: "status_code", expected: 200 },
    ]} />);
    expect(screen.getByTestId("ae-assert-comparator-0")).toBeTruthy();
    expect(screen.queryByTestId("ae-assert-comparator-1")).toBeNull();
    expect(screen.queryByTestId("ae-assert-comparator-2")).toBeNull();
    expect(screen.getByTestId("ae-assert-comparator-0").textContent).toContain("等于");
  });

  function pickComparator(i: number, label: string): void {
    const sel = screen.getByTestId("ae-assert-comparator-" + i).closest(".ant-select")!
      .querySelector(".ant-select-selector")!;
    fireEvent.mouseDown(sel);
    const opts = Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[];
    const opt = opts.find((o) => (o.textContent ?? "").trim() === label)!;
    fireEvent.click(opt);
  }

  it("选 包含 → onChange 写 comparator:contains（其余字段不动）", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "json_path_equals", path: "$.msg", expected: "hi" }]} onChange={(v) => { last = v; }} />);
    pickComparator(0, "包含");
    expect(last[0]).toEqual({ type: "json_path_equals", path: "$.msg", expected: "hi", comparator: "contains" });
  });

  it("选回 等于 → comparator 写 null（缺省/老数据同形，不存冗余 equals）", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "json_path_equals", path: "$.msg", expected: "hi", comparator: "contains" }]} onChange={(v) => { last = v; }} />);
    pickComparator(0, "等于");
    expect(last[0].comparator).toBeNull();
    expect(last[0].type).toBe("json_path_equals");
  });

  it("带 comparator 的 json_path_equals 切到 status_code → comparator 也归 null", () => {
    let last: Assertion[] = [];
    render(<Harness initial={[{ type: "json_path_equals", path: "$.n", expected: 3, comparator: "gt" }]} onChange={(v) => { last = v; }} />);
    pickType(0, "状态码");
    expect(last[0].comparator).toBeNull();
  });

  it("ro=true 时比较符下拉 disabled（只读不可改）", () => {
    render(<Harness initial={[{ type: "json_path_equals", path: "$.n", expected: 3, comparator: "gt" }]} ro />);
    const sel = screen.getByTestId("ae-assert-comparator-0").closest(".ant-select")!;
    expect(sel.className).toContain("ant-select-disabled");
  });

  it("比较符选项 == req.ts ASSERT_COMPARATORS 的 7 项", async () => {
    const { ASSERT_COMPARATORS } = await import("./req");
    render(<Harness initial={[{ type: "json_path_equals", path: "$.a", expected: 1 }]} />);
    const sel = screen.getByTestId("ae-assert-comparator-0").closest(".ant-select")!
      .querySelector(".ant-select-selector")!;
    fireEvent.mouseDown(sel);
    const labels = Array.from(document.querySelectorAll(".ant-select-item-option-content"))
      .map((n) => (n.textContent ?? "").trim());
    for (const c of ASSERT_COMPARATORS) expect(labels).toContain(c.label);
  });
});