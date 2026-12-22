// D529：接口编辑抽屉里，调试结果下方的两个落库方向（对位 MS 调试页的「更新接口 / 另存为接口」）。
// 钉四件事：
// ① 没调试过 → 整行不渲染（没有「这份结果」可落，画两枚空钮是假门）；
// ② 「更新接口」→ PATCH 带乐观锁 version 与新名；抽屉**不关**、响应**不丢**（keepResult 那条
//    裁定：用户正是看着这份响应才点的更新）、基线重压到新库值（点 × 不再弹「未保存」确认）；
// ③ 「另存为接口」→ POST 的是新建形状（name/method/path 从当前草稿来），且**不动**当前编辑态
//    （接口名没被回执覆写、基线没被压——创建的是兄弟接口）；
// ④ 门位：只剩 canUpdate 无 canCreate 时，行在、「更新接口」在、「另存为接口」整项不渲染
//    （§11.5.1 无权限不渲染）。反方向「只剩 canCreate」**故意不测**：进编辑器的两条路
//    （api-edit / detail-edit）都 gate 在 canUpdate 上，无 canUpdate 根本进不了编辑器，
//    那条腿是永远测不到的假腿。
//
// 与 api.p06.test.tsx 的**一处刻意偏离**：那把桩对所有 /api-definitions 一律回列表形状，
// 本文件的写端点必须回**定义对象**——persistDefinition 拿回执读 out.version 拼 toast，
// openEditor(saved, true) 更要拿它整份重灌编辑态；回列表形状时 saved 是 {items:[...]}，
// toast 会拼成「已保存 vundefined」、编辑态被洗成垃圾，测出来的绿毫无意义。
// 冻结的 testid：debug-act-row / debug-act-update / debug-act-saveas。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiPage from "./api";
import { useAuth } from "../auth/store";
import type { ApiDef } from "../api/api";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// 腿④的门位：显式拒绝优先于 "*"（perms.ts matchPerm 第一条循环就是 deny 扫描），
// 于是 canUpdate=true 能进编辑器、canCreate=false 收走「另存为接口」。
const PROJECT_NO_CREATE = { ...PROJECT, my_perms: ["*", "-api:def:create"] };

// 带**完整请求对象**的行（p06 同款）：另存为的 POST body 要能验出 method/path 是从这份
// 请求草稿清洗出来的，而不是从定义行的冗余列抄的。
const REQ = {
  method: "POST", url: "/order/{id}",
  params: [["page", "1"]], headers: [["X-Tenant", "a"]],
  body: { type: "json", content: '{"a":1}' }, auth: { type: "none" },
  timeout_ms: 10000, assertions: [{ type: "status_code", expected: 200 }],
};

function def(over: Partial<ApiDef> = {}): ApiDef {
  return {
    id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "POST",
    path: "/order/{id}", request: REQ as never, status: "complete", version: 3,
    owner_id: null, project_public: true, description: null, tags: [], ...over,
  };
}

// /api-debug 的最小真实回执（字段与 DebugResult 对齐；assertions 空数组=没有断言可挂）。
const DEBUG_OK = {
  run_id: "r1", ok: true, passed: true, status: 200, headers: {}, body_text: "{}",
  truncated: false, body_size: 2, elapsed_ms: 5, error: null, assertions: [],
  env_name: "默认",
};

/** 写请求收集（p06 同两条正则：背景里的 POST /api-def-case-summary-batch 是读聚合，
 *  不能算写）。差别见文件头：PATCH 回**更新后的定义对象**（v3 → v4，乐观锁+1 是后端的
 *  services.py:992 行为），POST 回**新建出来的对象**。 */
function mockBackend(rows: ApiDef[]) {
  const definitionWrites: { url: string; body: Record<string, unknown> }[] = [];
  const debugCalls: Record<string, unknown>[] = [];
  const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && /\/api-debug\b/.test(url)) {
      debugCalls.push(JSON.parse(String(init?.body ?? "{}")));
      return json(DEBUG_OK);
    }
    if (method === "PATCH" && /\/api-definitions\/[^/?]/.test(url)) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      definitionWrites.push({ url, body });
      // 后端语义的最小镜像：name 采纳、version +1、其余按请求体所见即所得。
      return json(def({ name: String(body.name ?? ""), version: 4 }));
    }
    if (method === "POST" && /\/api-definitions\?|\/api-definitions$/.test(url)) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      definitionWrites.push({ url, body });
      return json(def({ id: "d9", name: String(body.name ?? ""), version: 1 }));
    }
    return json(url.includes("/api-definitions")
      ? { items: rows, next_cursor: null, total: rows.length }
      : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
  }) as unknown as typeof fetch;
  return { definitionWrites, debugCalls };
}

function renderPage() {
  render(<MemoryRouter><ApiPage /></MemoryRouter>);
}

/** 行 → 详情抽屉 → [编辑] → 全屏编辑器（p06 同一条真实路径）。 */
async function openEditorFromRow(): Promise<void> {
  fireEvent.click(await screen.findByTestId("api-row"));
  fireEvent.click(await screen.findByTestId("detail-edit"));
  await screen.findByTestId("def-name");
}

function editorHost(): HTMLElement {
  const host = (screen.getByTestId("def-name") as HTMLElement)
    .closest(".ant-drawer") as HTMLElement | null;
  if (!host) throw new Error("找不到编辑器抽屉的根节点");
  return host;
}
function editorClose(): HTMLElement {
  const btn = editorHost().querySelector(".ant-drawer-close") as HTMLElement | null;
  if (!btn) throw new Error("找不到抽屉的 × 关闭钮");
  return btn;
}

const confirmBox = () => document.querySelector(".ant-modal-confirm");
const editorGone = () => expect(screen.queryByTestId("def-name")).toBeNull();

/** 调试一次并等动作行出现（不用 debug-panel：详情抽屉里也挂着一份空态 DebugPanel，
 *  同名节点会撞 Found multiple；debug-act-row 只有编辑器画，全局取唯一）。 */
async function debugOnce(): Promise<void> {
  fireEvent.click(await screen.findByTestId("api-debug"));
  await screen.findByTestId("debug-act-row", {}, { timeout: 3000 });
}

function toastList(): string[] {
  return Array.from(document.querySelectorAll(".ant-message-notice-content"))
    .map((n) => n.textContent ?? "");
}
async function waitForToast(rx: RegExp): Promise<string> {
  for (let i = 0; i < 100; i += 1) {
    const hit = toastList().find((t) => rx.test(t));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("等不到含 " + rx + " 的 toast，实际是：" + JSON.stringify(toastList()));
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  // 上一条的 toast 不清掉，waitForToast 会读到别人的话（defects.test.tsx:679 同款坑：
  // 摘 notice-wrapper 不摘 holder——holder 是 antd 静态方法缓存复用的，删了后续不渲染）。
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
});
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("D529 调试结果下的落库动作", () => {
  it("① 没调试过：动作行整行不画（没有「这份结果」可落）", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    expect(screen.queryByTestId("debug-act-row")).toBeNull();
    expect(screen.queryByTestId("debug-act-update")).toBeNull();
    expect(screen.queryByTestId("debug-act-saveas")).toBeNull();
  });

  it("② 更新接口：PATCH 带乐观锁与新名；抽屉不关、响应不丢、基线重压（× 不再拦）", async () => {
    const m = mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "改了名的接口" } });
    await debugOnce();
    fireEvent.click(screen.getByTestId("debug-act-update"));
    await waitFor(() => expect(m.definitionWrites.length).toBe(1));
    const w = m.definitionWrites[0];
    // 乐观锁发的是**入场时**那份的 version（3），不是回执里没出现过的数：
    // 后端 services.py:938 拿它比对，撞了 409「他人已修改」由 client 原话 toast。
    expect(w.url).toContain("/api-definitions/d1");
    expect(w.body.version).toBe(3);
    expect(w.body.name).toBe("改了名的接口");
    await waitForToast(/已保存 v4/);
    // 抽屉不关（persistDefinition 自己只写库；关抽屉是 save() 那一侧的事），
    // 且这份响应还在——keepResult=true 生效的最直接证据就是动作行还在。
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("改了名的接口");
    expect(screen.getByTestId("debug-act-update")).not.toBeNull();
    // 基线已重压到 v4：库里就是眼前这份，点 × 不该再拿「未保存」拦人。
    fireEvent.click(editorClose());
    await waitFor(editorGone);
    expect(confirmBox()).toBeNull();
  });

  it("③ 另存为接口：POST 新建形状；当前编辑态一字不动（名没被覆写、基线没被压）", async () => {
    const m = mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    await debugOnce();
    fireEvent.click(screen.getByTestId("debug-act-saveas"));
    await waitFor(() => expect(m.definitionWrites.length).toBe(1));
    const w = m.definitionWrites[0];
    expect(w.url).toMatch(/\/api-definitions$/);
    // 新建体：method/path 来自请求草稿与档案，不是行上的冗余列（REQ.method=POST）。
    expect(w.body.name).toBe("查询订单");
    expect(w.body.protocol).toBe("http");
    expect(w.body.method).toBe("POST");
    expect(w.body.path).toBe("/order/{id}");
    expect((w.body.request as Record<string, unknown>).method).toBe("POST");
    await waitForToast(/接口已创建/);
    // 编辑态没被动过：接口名还是原来那份、抽屉里也没有被回执灌进来的痕迹；
    // 又因为一个字没改过，× 直接关（基线若被回执洗过，这条照样绿——所以关键在上一条：
    // 「另存为」成功后**不**出现「已保存 v」那种 toast、也没有 PATCH，写的是 POST 一条）。
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("查询订单");
    expect(m.definitionWrites.filter((x) => /\/api-definitions\//.test(x.url))).toEqual([]);
    fireEvent.click(editorClose());
    await waitFor(editorGone);
    expect(confirmBox()).toBeNull();
  });

  it("④ 无 api:def:create：动作行在、「更新接口」在、「另存为接口」整项不渲染", async () => {
    useAuth.setState({ project: PROJECT_NO_CREATE });
    mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    await debugOnce();
    expect(screen.getByTestId("debug-act-row")).not.toBeNull();
    expect(screen.getByTestId("debug-act-update")).not.toBeNull();
    expect(screen.queryByTestId("debug-act-saveas")).toBeNull();
  });
});
