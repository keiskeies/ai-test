// CustomFieldForm 的硬契约（D192 动态自定义字段，131 行，12 种类型分发）：
//   ① 空字段集 → 「当前模板没有自定义字段」；
//   ② 值以 native 形式持有，空值（undefined/null/""/空数组）从 values 删除；
//   ③ 必填字段标签带红色 *；
//   ④ 未知类型原样渲染只读文本（R112 陌生码不翻译、不隐藏），多值类型前缀「未知多值类型：」；
//   ⑤ 成员选项 label 取 name ?? account ?? user_id。
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { describe, expect, it, vi, afterEach } from "vitest";
import CustomFieldForm from "./CustomFields";
import type { FieldType, TemplateField } from "../api/projectMeta";

// antd Select/Radio 要 matchMedia（全仓同款桩）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});

const f = (over: Partial<TemplateField>): TemplateField => ({
  field_id: "f1", field_key: "k1", name: "字段一", type: "input", required: false, options: [],
  ...over,
} as TemplateField);

describe("CustomFieldForm", () => {
  afterEach(cleanup);
  it("空字段集 → 提示文案", () => {
    render(<CustomFieldForm fields={[]} values={{}} onChange={() => {}} />);
    expect(screen.getByText("当前模板没有自定义字段")).toBeTruthy();
  });

  it("必填字段标签带红色 *", () => {
    render(<CustomFieldForm fields={[f({ required: true })]} values={{}} onChange={() => {}} />);
    expect(screen.getByText("*")).toBeTruthy();
  });

  it("input 类型渲染文本框，onChange 回传 native 值", () => {
    const onChange = vi.fn();
    render(<CustomFieldForm fields={[f({ type: "input" })]} values={{}} onChange={onChange} />);
    const input = screen.getByTestId("custom-field-k1").querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "hello" } });
    expect(onChange).toHaveBeenCalledWith({ f1: "hello" });
  });

  it("空值（undefined/null/空串/空数组）从 values 删除", () => {
    const onChange = vi.fn();
    render(<CustomFieldForm fields={[f({ type: "input" })]} values={{ f1: "旧值", other: "留" }} onChange={onChange} />);
    const input = screen.getByTestId("custom-field-k1").querySelector("input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({ other: "留" }); // f1 被删
  });

  it("未知类型原样渲染只读文本（R112）", () => {
    // 未知类型是后端可能回传的陌生码，测试故意构造一个不在 FieldType 里的值；
    // TemplateField.type 是闭合联合，这里只在夹具处对这一个值断言一次类型边界。
    render(<CustomFieldForm fields={[f({ type: "weird_type" as unknown as FieldType })]} values={{}} onChange={() => {}} />);
    expect(screen.getByText("未知字段类型：weird_type")).toBeTruthy();
  });

  it("成员选项 label 取 name ?? account ?? user_id", () => {
    render(<CustomFieldForm fields={[f({ type: "member" })]} values={{}} onChange={() => {}}
      members={[{ user_id: "u1", name: null, account: "acc1" }, { user_id: "u2", name: "张三", account: null }]} />);
    // 打开 Select 看选项（jsdom 里点 Select 触发下拉）
    const select = screen.getByTestId("custom-field-k1").querySelector(".ant-select") as HTMLElement;
    fireEvent.mouseDown(select.querySelector(".ant-select-selector") as HTMLElement);
    expect(screen.getByText("acc1")).toBeTruthy();
    expect(screen.getByText("张三")).toBeTruthy();
  });
});
