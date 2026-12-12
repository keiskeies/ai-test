/**
 * D506 请求级「自动重定向」（前端侧）——对齐 MS「其他设置」里与「跟随重定向」并列的第二档。
 *
 * 后端语义已在 test_d506_auto_redirects.py 钉死（auto = 跟随 + 每跳一条 redirect 证据行、
 * 单开也跟随、超上限仍失败、存侧/覆盖层三处白名单）。这一份钉「从开关到请求体不断链」：
 * MS 这两档正是「填了不消费」最容易藏身的形状——UI 有钮、请求体没键、执行按缺省跑、
 * 结果照报成功（D501 已在此面板踩过一次）。
 *
 * 钉的四条：
 * 1. 往返不丢：开→存→载→存逐字回来。
 * 2. 关掉不落键：false/缺省都不进请求体（后端只认 true，落 false 只是把快照撑大）。
 * 3. 脏值从别处来也不落键（调试请求体不经编辑器）。
 * 4. 界面上说清它与「跟随重定向」的差别：两档都跟到最终页，自动这档额外留每一跳的痕迹。
 *    写成「自动重定向 = 不跟随」之类就是假话。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

vi.mock("../components/CodeEditor", () => ({
  default: (props: { value?: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code-editor-stub" value={props.value ?? ""} disabled={props.readOnly}
      onChange={(e) => props.onChange?.(e.target.value)} />
  ),
}));

import RequestEditor, { fromDraft, toDraft } from "./RequestEditor";
import type { Draft } from "./RequestEditor";
import { cleanRequest } from "./req";
import type { RequestObject } from "./req";

function Harness({ initial, onChange }: {
  initial: RequestObject | null; onChange?: (v: Draft) => void;
}) {
  const [d, setD] = useState(toDraft(initial));
  return <RequestEditor value={d} onChange={(nd) => { setD(nd); onChange?.(nd); }} />;
}

function openOther(): void {
  fireEvent.click(screen.getByRole("tab", { name: "其他设置" }));
}

function toggle(testId: string): void {
  fireEvent.click(screen.getByTestId(testId));
}

beforeEach(() => cleanup());

describe("D506 自动重定向开关", () => {
  it("打开后进请求体，关掉后不落键", () => {
    const on = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x", auto_redirects: true })));
    expect(on.auto_redirects).toBe(true);
    const off = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x" })));
    expect("auto_redirects" in off).toBe(false);
    const explicitlyOff = cleanRequest(
      fromDraft(toDraft({ method: "GET", url: "/x", auto_redirects: false })));
    expect("auto_redirects" in explicitlyOff).toBe(false);
  });

  it("点开关 → 草稿变 true → 请求体带键（从钮到请求体一条链）", () => {
    let last: Draft | undefined;
    render(<Harness initial={{ method: "GET", url: "/x" }} onChange={(v) => { last = v; }} />);
    openOther();
    expect(screen.getByTestId("req-auto-redirects").getAttribute("aria-checked")).toBe("false");
    toggle("req-auto-redirects");
    expect(last?.auto_redirects).toBe(true);
    expect(cleanRequest(fromDraft(last!)).auto_redirects).toBe(true);
  });

  it("已存的 true 载入后开关是开的", () => {
    render(<Harness initial={{ method: "GET", url: "/x", auto_redirects: true }} />);
    openOther();
    expect(screen.getByTestId("req-auto-redirects").getAttribute("aria-checked")).toBe("true");
  });

  it("脏值从客户端 JSON 直接进来也不落键（调试请求体不经编辑器）", () => {
    for (const v of ["true", 1, "yes", null, undefined, {}]) {
      const out = cleanRequest({ method: "GET", url: "/x", auto_redirects: v } as never);
      expect("auto_redirects" in out).toBe(false);
    }
    expect(cleanRequest({ method: "GET", url: "/x", auto_redirects: true }).auto_redirects)
      .toBe(true);
  });

  it("提示说清真话：这一档同样跟到最终页，区别是把每一跳留成证据", () => {
    render(<Harness initial={{ method: "GET", url: "/x" }} />);
    openOther();
    const pane = (screen.getByTestId("req-auto-redirects") as HTMLElement)
      .closest(".ant-tabs-tabpane")!;
    expect(pane.textContent).toContain("每一跳");
    expect(pane.textContent).toContain("最终");
  });

  it("readOnly：开关画出来但点不动", () => {
    render(<RequestEditor readOnly value={toDraft({ method: "GET", url: "/x" })} />);
    openOther();
    // 同 RequestEditor.test.tsx:568 的开关只读口径——antd Switch 落的是 disabled，不是 aria-disabled
    expect((screen.getByTestId("req-auto-redirects") as HTMLInputElement).disabled).toBe(true);
  });
});
