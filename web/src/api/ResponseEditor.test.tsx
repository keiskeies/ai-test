// ResponseEditor（响应契约编辑器）默认导出直挂 + clampStatus 补充分支 + 组件行为钉。
// 与 RequestEditor.test.tsx 的分工：那边只 import { clampStatus } 测四条基础夹取，
// 这边把默认导出接走（② 债），并钉组件自身：契约说明、示例增删、只读门、EXAMPLE_LIMIT、
// 预设下拉、响应头表接线。clampStatus 只补那边没覆盖的分支（清空串/非有限串/截断），不重复。
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { useState } from "react";
import ResponseEditor, { clampStatus } from "./ResponseEditor";
import { EMPTY_RESPONSE_DRAFT } from "./req";
import type { ResponseDraft, ResponseExampleRow } from "./req";

// antd 响应式观察器要 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

/** 受控包装：草稿态握在手里，onChange 既回灌又录一份给断言（组件是受控的）。 */
function Harness({ initial, onChange, readOnly, prefix }: {
  initial: ResponseDraft; onChange?: (v: ResponseDraft) => void; readOnly?: boolean; prefix?: string;
}) {
  const [d, setD] = useState<ResponseDraft>(initial);
  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <ResponseEditor value={d} readOnly={readOnly} prefix={prefix}
        onChange={(v) => { setD(v); onChange?.(v); }} />
    </ConfigProvider>
  );
}

/** InputNumber 的 testid 落点是版本细节：可能就是 input，也可能挂 wrapper（PropsPanel 同款）。 */
function numInput(testid: string): HTMLInputElement {
  const n = screen.getByTestId(testid);
  return (n.tagName === "INPUT" ? n : n.querySelector("input")) as HTMLInputElement;
}

/** 一条空白示例（与 newExample 同形），over 覆盖个别字段。 */
function ex(over: Partial<ResponseExampleRow> = {}): ResponseExampleRow {
  return { status: 200, headers: [], body: "", description: "", ...over };
}

beforeEach(() => { cleanup(); });

describe("clampStatus（补 RequestEditor.test 没覆盖的分支）", () => {
  it("清空串 = 回到 200，不是夹到下限 100（100 是几乎没人契约的状态）", () => {
    expect(clampStatus("")).toBe(200);
  });
  it("非有限串（NaN / Infinity）= 回到 200，绝不把 NaN 存进草稿", () => {
    expect(clampStatus("abc")).toBe(200);
    expect(clampStatus("1e400")).toBe(200); // Number("1e400") = Infinity
  });
  it("小数截断到整数：201.7 / 201.9 都进 201", () => {
    expect(clampStatus("201.7")).toBe(201);
    expect(clampStatus(201.9)).toBe(201);
  });
});

describe("ResponseEditor（默认导出直挂）", () => {
  it("契约说明与三段页签都在场（文档面的口径句逐字）", () => {
    render(<Harness initial={EMPTY_RESPONSE_DRAFT} />);
    expect(screen.getByText(/响应契约是文档/)).toBeTruthy();
    expect(screen.getByText("响应头")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "响应体" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "状态码" })).toBeTruthy();
  });

  it("无示例：空态那句在场；点『添加响应示例』出一条 200 的空白示例", () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={EMPTY_RESPONSE_DRAFT} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    expect(screen.getByText("还没有示例。按状态码各写一条，正文放一份真实返回的裁剪版。")).toBeTruthy();
    fireEvent.click(screen.getByTestId("resp-add"));
    expect((last as unknown as ResponseDraft).examples).toEqual([ex()]);
  });

  it("状态码输入经 clampStatus 夹回区间并写进草稿；清空回 200（组件级也钉住）", () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={{ headers: [], examples: [ex()] }} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    fireEvent.change(numInput("resp-status-0"), { target: { value: "404" } });
    expect((last as unknown as ResponseDraft).examples[0].status).toBe(404);
    fireEvent.change(numInput("resp-status-0"), { target: { value: "" } });
    expect((last as unknown as ResponseDraft).examples[0].status).toBe(200);
  });

  it("『常用』预设下拉选 404 写进草稿（Select 无 testid，落在示例条内）", async () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={{ headers: [], examples: [ex()] }} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    const exBox = screen.getByTestId("resp-example-0");
    const sel = exBox.querySelector(".ant-select") as HTMLElement;
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await screen.findByText("404", { selector: ".ant-select-item-option-content" });
    fireEvent.click(opt);
    expect((last as unknown as ResponseDraft).examples[0].status).toBe(404);
  });

  it("描述与正文写进草稿（描述在状态码页签，正文在响应体页签）", () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={{ headers: [], examples: [ex()] }} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    fireEvent.change(screen.getByTestId("resp-example-desc-0"), { target: { value: "订单不存在" } });
    fireEvent.click(screen.getByRole("tab", { name: "响应体" }));
    fireEvent.change(screen.getByTestId("resp-example-body-0"), { target: { value: "订单正文示例" } });
    expect((last as unknown as ResponseDraft).examples[0].description).toBe("订单不存在");
    expect((last as unknown as ResponseDraft).examples[0].body).toBe("订单正文示例");
  });

  it("删示例：点第 0 条的删除钮去掉它，其余原样", () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={{ headers: [], examples: [ex(), ex({ status: 404 })] }}
      onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    fireEvent.click(screen.getByRole("button", { name: "删示例0" }));
    expect((last as unknown as ResponseDraft).examples).toHaveLength(1);
    expect((last as unknown as ResponseDraft).examples[0].status).toBe(404);
  });

  it("只读态：『添加响应示例』与删钮都不渲染，状态码输入 disabled", () => {
    render(<Harness initial={{ headers: [], examples: [ex()] }} readOnly />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    expect(screen.queryByTestId("resp-add")).toBeNull();
    expect(screen.queryByRole("button", { name: "删示例0" })).toBeNull();
    expect(numInput("resp-status-0").disabled).toBe(true);
  });

  it("EXAMPLE_LIMIT=20：满 20 条后『添加响应示例』置灰（上限是常量，不是拍的）", () => {
    const many = Array.from({ length: 20 }, () => ex());
    render(<Harness initial={{ headers: [], examples: many }} />);
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    expect((screen.getByTestId("resp-add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("响应头表接线：空态那句在场，点『添加一行』写进 value.headers", () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={EMPTY_RESPONSE_DRAFT} onChange={(v) => { last = v; }} />);
    expect(screen.getByText("没有声明响应头")).toBeTruthy();
    fireEvent.click(screen.getByTestId("resp-header-add"));
    expect((last as unknown as ResponseDraft).headers).toHaveLength(1);
  });
});

// D1040：响应体对齐 MS 的「模版 | 预览」两档。正文仍是一个字符串——预览是本地只读视图，
// 不改草稿、不增字段、不改保存形状；格式只是按正文内容临时识别出来的提示。
describe("D1040 响应体预览", () => {
  const json = JSON.stringify({ code: 0, data: { id: 1 } });

  it("有正文时给只读预览：JSON 缩进呈现，且不写回草稿", () => {
    let last: ResponseDraft | null = null;
    render(<Harness initial={{ headers: [], examples: [ex({ body: json })] }} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "响应体" }));
    expect(screen.getByTestId("resp-example-body-kind-0").textContent).toContain("JSON");
    fireEvent.click(screen.getByTestId("resp-example-body-preview-toggle-0"));
    const pre = screen.getByTestId("resp-example-body-preview-0");
    expect(pre.textContent).toBe(JSON.stringify(JSON.parse(json), null, 2));
    // 预览只读：切过去没有把 body 改写成缩进后的文本
    expect(last).toBeNull();
    // 可以回到编辑，正文原文还在输入框里
    fireEvent.click(screen.getByTestId("resp-example-body-preview-toggle-0"));
    expect((screen.getByTestId("resp-example-body-0") as HTMLTextAreaElement).value).toBe(json);
  });

  it("空正文不画预览入口，也没有格式提示", () => {
    render(<Harness initial={{ headers: [], examples: [ex()] }} />);
    fireEvent.click(screen.getByRole("tab", { name: "响应体" }));
    expect(screen.queryByTestId("resp-example-body-preview-toggle-0")).toBeNull();
    expect(screen.queryByTestId("resp-example-body-kind-0")).toBeNull();
  });

  it("非 JSON 正文原样呈现为纯文本，不猜结构", () => {
    render(<Harness initial={{ headers: [], examples: [ex({ body: "plain text body" })] }} />);
    fireEvent.click(screen.getByRole("tab", { name: "响应体" }));
    expect(screen.getByTestId("resp-example-body-kind-0").textContent).toContain("纯文本");
    fireEvent.click(screen.getByTestId("resp-example-body-preview-toggle-0"));
    expect(screen.getByTestId("resp-example-body-preview-0").textContent).toBe("plain text body");
  });
});
