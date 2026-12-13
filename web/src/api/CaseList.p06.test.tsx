// P0-6：用例编辑弹窗的「未保存离开」拦截接线。钉的是**这一处把 dirty 算对了**，
// 公共件那套闸门归 ui/ModalShell.test.tsx，这里一条都不重测（也刻意不改动它的断言）。
//
// 为什么单开一个文件而不是塞进 CaseList.test.tsx：那个文件 861 行、二十来条用例共用一份
// serverMock，本文件的夹具要的是另一套形状（带 effective_request 的行 + 提取器）。
//
// 五件事，前四件是本仓口径「没改不弹 / 改了才弹 / 选继续编辑内容不丢 / 选放弃才真关」，
// 第五件钉的是这段接线**独有**的那处难点（简报点名）：提取器要过 cleanExtractors 再比。
// ① 打开编辑一个字没动 → 点 × 不弹确认，直接关；
// ② 改名字 → 点「取消」被拦；选「继续编辑」→ 弹窗还开着、改的内容一个字没丢；
// ③ 改名字 → 点「取消」→ 选「放弃修改」→ 真关（destroyOnHidden ⇒ 内容离开 DOM）；
// ④ 新建态同样两条路都算得出：刚打开不脏，填了名字就脏；
// ⑤ **加一行空提取器不算脏**：save() 提交前过 cleanExtractors（CaseList.tsx:646），
//    空行根本发不出去。dirty 若漏掉这一道清洗，「点了加行又没填」就拦人——
//    这是三处接线里最容易算错、也最容易被漏测的一处（它不在 touched/unset 里）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order/{id}", request: null, status: "complete", version: 1,
  owner_id: null, project_public: true,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over,
  };
}

function mockBackend(rows: CaseRow[]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.endsWith("/api-cases")) {
      return { ok: true, status: 200, json: async () => caseRow({ id: "c9" }) } as unknown as Response;
    }
    return { ok: true, status: 200,
      json: async () => (url.includes("/api-cases?")
        ? { items: rows, next_cursor: null } : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(rows: CaseRow[]) {
  mockBackend(rows);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={"env-1"} perms={["*"]} />
    </ConfigProvider>,
  );
}

/** 行操作的编辑在 ⋯ 里（同 CaseList.d356.test.tsx:86）。 */
async function openEditorFromRow(): Promise<void> {
  fireEvent.click((await screen.findAllByTestId("case-row-actions-more"))[0]);
  fireEvent.click(await screen.findByTestId("case-edit"));
  await screen.findByTestId("case-modal");
}

async function openCreate(): Promise<void> {
  fireEvent.click(await screen.findByTestId("case-new"));
  await screen.findByTestId("case-modal");
}

/** 弹窗的 ×（不是确认框的）：本弹窗带 footer，antd 的 × 只有一个，取第一个即可。 */
function modalClose(): HTMLElement {
  const btn = document.querySelector(".ant-modal-close") as HTMLElement | null;
  if (!btn) throw new Error("找不到弹窗的 × 关闭钮");
  return btn;
}

const confirmBox = () => document.querySelector(".ant-modal-confirm");
async function clickConfirm(testId: string): Promise<void> {
  // 确认框在 document 门户里，不在组件容器里 → 一律全局 getByTestId（简报的 vitest 坑）
  fireEvent.click(await screen.findByTestId(testId));
}

/** 这个弹窗带 destroyOnHidden，所以「关了」= 内容真的离开 DOM（与导入向导那条不同路）。 */
const modalGone = () => expect(screen.queryByTestId("case-modal")).toBeNull();

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => {
  cleanup();
  // 静态 Modal.confirm 挂 body 的独立 root，cleanup 拆不掉（ModalShell.test.tsx:11 同款账）；
  // 不拆干净，下一条用例点关闭会先撞上上一轮留下的那个确认框。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("P0-6 用例编辑弹窗的离开拦截", () => {
  it("打开编辑一个字没动：点 × 不弹确认，直接关（误拦一次就把整个确认框弄贬值）", async () => {
    renderList([caseRow()]);
    await openEditorFromRow();
    fireEvent.click(modalClose());
    await waitFor(() => expect(screen.queryByTestId("case-modal")).toBeNull());
    expect(confirmBox()).toBeNull();
  });

  it("改了名字：点「取消」被拦；选「继续编辑」→ 还开着且内容不丢", async () => {
    renderList([caseRow()]);
    await openEditorFromRow();
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "改了名的用例" } });
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    const box = await screen.findByTestId("shell-leave-confirm-keep");
    expect((confirmBox() as HTMLElement).textContent).toContain("放弃未保存的修改？");
    fireEvent.click(box);
    // 弹窗没关、改的内容还在（destroyOnHidden 一关就没得验，所以这里必须是「没关」）。
    // 不去断言确认框节点消失：antd 的 confirm 落定后只是隐藏，不保证摘除（实测过）。
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("case-modal")).not.toBeNull();
    expect((screen.getByTestId("case-name") as HTMLInputElement).value).toBe("改了名的用例");
  });

  it("改了名字：点「取消」→ 选「放弃修改」→ 真关了", async () => {
    renderList([caseRow()]);
    await openEditorFromRow();
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "改了名的用例" } });
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    await clickConfirm("shell-leave-confirm-discard");
    await waitFor(modalGone);
  });

  it("新建态两条路都算得出：刚打开不脏（点 × 直接关），填了名字就脏", async () => {
    renderList([caseRow()]);
    await openCreate();
    fireEvent.click(modalClose());
    await waitFor(modalGone);
    expect(confirmBox()).toBeNull();

    cleanup();
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    renderList([caseRow()]);
    await openCreate();
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "才起了个名" } });
    fireEvent.click(modalClose());
    await clickConfirm("shell-leave-confirm-keep");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("case-modal")).not.toBeNull();
    expect((screen.getByTestId("case-name") as HTMLInputElement).value).toBe("才起了个名");
  });

  it("只加一行**空**提取器不算脏（save() 提交前洗掉它，发不出去的东西不算改动）", async () => {
    renderList([caseRow()]);
    await openEditorFromRow();
    fireEvent.click(await screen.findByRole("tab", { name: /^提取器/ }));
    fireEvent.click(screen.getByTestId("case-extract-add"));
    // 一行没填变量名：cleanExtractors 会把它整行丢掉（ExtractorListEditor.test.tsx:90 钉过）
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    await waitFor(modalGone);
    expect(confirmBox()).toBeNull();
  });

  it("正对照：同一枚「加行」钮，填上变量名就变脏（证明上一条不是在「永远不脏」上蒙对）", async () => {
    renderList([caseRow()]);
    await openEditorFromRow();
    fireEvent.click(await screen.findByRole("tab", { name: /^提取器/ }));
    fireEvent.click(screen.getByTestId("case-extract-add"));
    const idx = (screen.getAllByTestId(/^case-extract-var-\d+$/) as HTMLElement[])
      .map((e) => e.getAttribute("data-testid")!.slice("case-extract-var-".length))
      .sort((a, b) => Number(b) - Number(a))[0];
    fireEvent.change(screen.getByTestId("case-extract-var-" + idx), { target: { value: "tk" } });
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    await clickConfirm("shell-leave-confirm-keep");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("case-modal")).not.toBeNull();
  });
});
