/**
 * D499 其他设置补 MS 两档：连接重试次数 + 重定向次数上限（前端侧）。
 *
 * 后端语义已在 `backend/tests/test_d499_connect_retries.py` 钉死（只重试连接级失败、
 * 不传=零重试、封顶 5、超上限报失败）。这一份钉的是**从输入框到请求体不断链**：
 * MS 那两档是「填了不消费」最容易藏身的形状——UI 有框、请求体没键、执行层按缺省跑、
 * 结果照报成功，本仓反复登记的就是这一类洞。
 *
 * 钉的四条：
 * 1. **往返不丢**：填 2 次重试 + 5 跳上限，存→载→存逐字回来。
 * 2. **没填就不落键**：空 / 0 / 负数 / 脏类型都不进请求体——落 `0` 会把「跟随后端默认」
 *    说成「我配了不重试」，落 `null` 只是给每版请求快照添 diff 噪声。
 * 3. **脏值从别处来也不落键**：调试请求体不经编辑器，客户端 JSON 能塞字符串、布尔、
 *    负数进来，写侧门自己得挡住（照抄 D400 半填超时的第二腿打法）。
 * 4. **界面上的默认口径是真话**：不填 = 一次不补 / 不填 = 跟随后端默认，
 *    写「默认 3 次」这种话就是假话（后端 MAX_CONNECT_RETRIES=5 是封顶不是默认）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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
import { cleanRequest } from "./req";
import type { RequestObject } from "./req";
import { useState } from "react";
import type { Draft } from "./RequestEditor";

function Harness({ initial, onChange }: {
  initial: RequestObject | null; onChange?: (v: Draft) => void;
}) {
  const [d, setD] = useState(toDraft(initial));
  return <RequestEditor value={d}
    onChange={(nd) => { setD(nd); onChange?.(nd); }} />;
}

function openOther(): void {
  fireEvent.click(screen.getByRole("tab", { name: "其他设置" }));
}

beforeEach(() => cleanup());

describe("D499 连接重试 + 重定向上限", () => {
  it("填了的两档往返逐字回来，cleanRequest 照样落键", () => {
    const r: RequestObject = { method: "GET", url: "/x", connect_retries: 2, max_redirects: 5 };
    const d = toDraft(r);
    expect(d.connect_retries).toBe(2);
    expect(d.max_redirects).toBe(5);
    const out = cleanRequest(fromDraft(d));
    expect(out.connect_retries).toBe(2);
    expect(out.max_redirects).toBe(5);
  });

  it("没填就不落键：0 / 空 / 缺省都不进请求体", () => {
    const bare = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x" })));
    expect("connect_retries" in bare).toBe(false);
    expect("max_redirects" in bare).toBe(false);
    // 0 在界面上等于「没填」，落成键就是把默认口径写死进快照
    const zero = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x",
      connect_retries: 0, max_redirects: 0 })));
    expect("connect_retries" in zero).toBe(false);
    expect("max_redirects" in zero).toBe(false);
  });

  it("脏值从客户端 JSON 直接进来也不落键（调试请求体不经编辑器）", () => {
    const dirty = (v: unknown): RequestObject =>
      cleanRequest({ method: "GET", url: "/x", connect_retries: v, max_redirects: v } as never);
    for (const v of ["2", true, -1, 1.5, null, undefined, {}]) {
      const out = dirty(v);
      expect("connect_retries" in out).toBe(false);
      expect("max_redirects" in out).toBe(false);
    }
    expect(cleanRequest({ method: "GET", url: "/x", connect_retries: 3, max_redirects: 2 }).connect_retries)
      .toBe(3);
  });

  it("其他设置里出现两个输入框，填的值经 onChange 落进草稿", () => {
    let last: Draft | undefined;
    render(<Harness initial={{ method: "GET", url: "/x" }} onChange={(v) => { last = v; }} />);
    openOther();
    fireEvent.change(screen.getByTestId("req-connect-retries"), { target: { value: "2" } });
    fireEvent.change(screen.getByTestId("req-max-redirects"), { target: { value: "5" } });
    expect(last?.connect_retries).toBe(2);
    expect(last?.max_redirects).toBe(5);
  });

  it("默认口径写的是真话：不填 = 不重试 / 跟随后端默认", () => {
    render(<Harness initial={{ method: "GET", url: "/x" }} />);
    openOther();
    const retries = screen.getByTestId("req-connect-retries") as HTMLInputElement;
    const redirects = screen.getByTestId("req-max-redirects") as HTMLInputElement;
    expect(retries.value).toBe("");
    expect(redirects.value).toBe("");
    const pane = retries.closest(".ant-tabs-tabpane")!;
    expect(pane.textContent).toContain("不重试");
    expect(pane.textContent).toContain("只重试");
  });

  it("已存的值载入后输入框显示它，清空即回到不落键", () => {
    let last: Draft | undefined;
    render(<Harness initial={{ method: "GET", url: "/x", connect_retries: 2, max_redirects: 5 }}
      onChange={(v) => { last = v; }} />);
    openOther();
    expect((screen.getByTestId("req-connect-retries") as HTMLInputElement).value).toBe("2");
    fireEvent.change(screen.getByTestId("req-connect-retries"), { target: { value: "" } });
    expect(last?.connect_retries).toBeNull();
    expect("connect_retries" in cleanRequest(fromDraft(last!))).toBe(false);
  });

  it("readOnly：两个框画出来但点不动", () => {
    render(<RequestEditor readOnly value={toDraft({ method: "GET", url: "/x" })} />);
    openOther();
    expect((screen.getByTestId("req-connect-retries") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("req-max-redirects") as HTMLInputElement).disabled).toBe(true);
  });
});
