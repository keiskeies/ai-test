// 项目设置 · 模板与字段（D192）组件测试。
// 钉：① 列表渲染；② 新建字段的 POST body；③ 新建模板带字段；④ 只读时写钮不在 DOM；
// ⑤ D247 两表各接三件套（选视图 → filter 参数重查；列设置只藏勾掉的那列）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ProjectMetaTab from "./ProjectMetaTab";

const calls: { url: string; method: string; body: unknown }[] = [];

const FIELD = {
  id: "f1", project_id: "p1", scene: "bug", name: "严重程度", field_key: "severity",
  type: "select", description: null, sort: 0, internal: false,
  options: [{ value: "s1", label: "致命" }], template_count: 1,
  created_at: null, updated_at: null,
};
const TEMPLATE = {
  id: "t1", project_id: "p1", scene: "bug", name: "系统默认（缺陷）", description: null,
  internal: true, is_default: true, sort: 0, field_count: 1, created_at: null, updated_at: null,
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

// D247：工具栏元数据。两页都登记（supported_view_types），字段照后端白名单的真实形状给。
const FILTER_META = {
  operators: ["CONTAINS", "EQUALS"],
  labels: { CONTAINS: "包含", EQUALS: "等于" },
  kinds: { text: ["CONTAINS", "EQUALS"] },
  unavailable: {},
  supported_view_types: ["template", "custom_field"],
  view_label: "模板",
  fields: [
    { field: "name", label: "模板名称", kind: "text", ops: ["CONTAINS", "EQUALS"] },
    { field: "internal", label: "系统内置", kind: "bool", ops: ["EQUALS", "NOT_EQUALS"] },
  ],
};

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/filter-meta?")) return resp(200, FILTER_META);
    if (url.includes("/saved-views?")) return resp(200, []);
    if (url.includes("/templates?") && method === "GET") return resp(200, { items: [TEMPLATE] });
    if (url.includes("/custom-fields?") && method === "GET") return resp(200, { items: [FIELD] });
    // D310：模板作用域（说明面）
    if (url.includes("/template-enable-config")) {
      return resp(200, { scenes: { functional: "project", bug: "project" } });
    }
    if (url.endsWith("/custom-fields") && method === "POST") {
      return resp(201, { ...FIELD, id: "f9", ...body });
    }
    if (url.endsWith("/templates") && method === "POST") {
      return resp(201, { ...TEMPLATE, id: "t9", internal: false, is_default: false, ...body, fields: [] });
    }
    // D640 P1：编号配置读/写。
    if (url.includes("/num-config?") && method === "GET") {
      return resp(200, { project_id: "p1", scene: "bug", prefix: "QC-",
        start_num: 200001, step: 5 });
    }
    if (url.endsWith("/num-config/set") && method === "POST") {
      return resp(200, { project_id: "p1", scene: body?.scene ?? "bug",
        prefix: body?.prefix ?? null, start_num: body?.start_num ?? 100001,
        step: body?.step ?? 1 });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(cleanup);

function renderTab(canWrite = true): void {
  render(<ProjectMetaTab projectId="p1" canCreate={canWrite} canUpdate={canWrite}
    canDelete={canWrite} canSaveView={canWrite} canDeleteView={canWrite} />);
}

/** 模板行操作 = 编辑 + ⋯：设默认/复制到项目/删除要先展开菜单。 */
async function openTemplateMenu(index = 0): Promise<void> {
  fireEvent.click(screen.getAllByTestId("pm-template-row-actions-more")[index]);
  await waitFor(() => expect(screen.getByTestId("pm-template-copy-to")).toBeTruthy());
}

describe("模板与字段", () => {
  it("渲染模板/字段列表", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    expect(screen.getByText("严重程度")).toBeTruthy();
    expect(screen.getByText("severity")).toBeTruthy();
  });

  it("新建字段：POST body 逐字段", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("严重程度")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pm-field-new"));
    fireEvent.change(screen.getByTestId("pm-field-name"), { target: { value: "影响版本" } });
    fireEvent.change(screen.getByTestId("pm-field-key"), { target: { value: "affected_version" } });
    fireEvent.click(screen.getByTestId("pm-field-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/custom-fields"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1", scene: "bug", name: "影响版本",
        field_key: "affected_version", type: "input", options: [],
      });
    });
  });

  it("新建模板：带勾选字段与必填", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("严重程度")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pm-template-new"));
    fireEvent.change(screen.getByTestId("pm-template-name"), { target: { value: "缺陷模板B" } });
    // 模板弹窗里的字段表：把「严重程度」行勾进模板
    const hits = screen.getAllByText("严重程度");
    const row = hits[hits.length - 1].closest("tr")!;
    const boxes = row.querySelectorAll("input[type=checkbox]");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]); // 必填
    fireEvent.click(screen.getByTestId("pm-template-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/templates"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1", scene: "bug", name: "缺陷模板B",
        fields: [{ field_id: "f1", required: true, sort: 0 }],
      });
    });
  });

  it("只读：新建/编辑/删除都不在 DOM", async () => {
    renderTab(false);
    await waitFor(() => expect(screen.getByText("严重程度")).toBeTruthy());
    expect(screen.queryByTestId("pm-field-new")).toBeNull();
    expect(screen.queryByTestId("pm-template-new")).toBeNull();
    // 没有写位时连 ⋯ 都不该出现——否则「菜单文字不在 DOM」是菜单压根没展开造成的假绿。
    expect(screen.queryAllByTestId("pm-template-row-actions-more")).toHaveLength(0);
    expect(screen.queryAllByTestId("pm-field-row-actions-more")).toHaveLength(0);
    expect(screen.queryByText("编辑")).toBeNull();
    expect(screen.queryByText("删除")).toBeNull();
  });

  // —— D247：两表各接三件套 --------------------------------------------------------
  it("选中模板视图 → 条件作为 filter 重查模板表；字段表不被牵连", async () => {
    const view = {
      id: "v1", project_id: "p1", view_type: "template", name: "只看系统模板",
      conditions: { search_mode: "AND", conditions: [
        { field: "internal", operator: "EQUALS", value: true }] },
      pos: 0, updated_at: null,
    };
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push({ url, method: "GET", body: undefined });
      if (url.includes("/filter-meta?")) return resp(200, FILTER_META);
      // 视图按页隔离：模板页有这条视图，字段页没有
      if (url.includes("/saved-views?")) {
        return resp(200, url.includes("view_type=template") ? [view] : []);
      }
      if (url.includes("/templates?")) return resp(200, { items: [TEMPLATE] });
      if (url.includes("/custom-fields?")) return resp(200, { items: [FIELD] });
      if (url.includes("/template-enable-config")) return resp(200, { scenes: { bug: "project" } });
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;

    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());

    fireEvent.click(screen.getAllByTestId("lt-view")[0]);
    fireEvent.click(await screen.findByText("只看系统模板"));

    await waitFor(() => {
      const last = calls.filter((c) => c.url.includes("/templates?")).at(-1)!;
      expect(last.url).toContain("filter=");
      expect(decodeURIComponent(last.url)).toContain('"field":"internal"');
    });
    // 条件不串页：字段表这一次重查不带模板页的条件
    const lastField = calls.filter((c) => c.url.includes("/custom-fields?")).at(-1)!;
    expect(lastField.url).not.toContain("filter=");
  });

  it("列设置取消「更新时间」→ 只藏这一列（key 与 cols 逐字对齐）", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    const header = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(header()).toContain("更新时间");

    fireEvent.click(screen.getAllByTestId("lt-cols")[0]);
    const panel = await screen.findByTestId("lt-col-panel");
    fireEvent.click(within(panel).getByText("更新时间").closest("label")!);

    await waitFor(() => expect(header()).not.toContain("更新时间"));
    // 别的列不受牵连（收窄只作用于勾掉的那一列）
    expect(header()).toContain("字段数");
  });
});

// ── D346：跨项目复制模板 ──────────────────────────────────────────────────
// 钉：① 写权位在才出现「复制到项目」钮；② 开窗拉项目列表＋选目标后 POST /templates/copy
// 的 body 逐字段（源/目标/模板 id）；③ 只读时写钮不在 DOM。
describe("D346 模板跨项目复制", () => {
  beforeEach(() => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.includes("/filter-meta?")) return resp(200, FILTER_META);
      if (url.includes("/saved-views?")) return resp(200, []);
      if (url.includes("/templates?") && method === "GET") return resp(200, { items: [TEMPLATE] });
      if (url.includes("/custom-fields?") && method === "GET") return resp(200, { items: [FIELD] });
      if (url.includes("/template-enable-config")) return resp(200, { scenes: { bug: "project" } });
      if (url.includes("/projects?")) {
        return resp(200, { items: [
          { id: "p2", name: "目标项目", my_perms: ["project:template:create"] },
          { id: "p3", name: "无权限项目", my_perms: [] },
        ] });
      }
      if (url.endsWith("/templates/copy") && method === "POST") {
        return resp(201, {
          template_id: "t9", target_project_id: "p2", scene: "bug", name: "系统默认（缺陷）_副本",
          reused_fields: 1, cloned_fields: 0,
        });
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  });

  it("点「复制到项目」→ 选目标 → POST /templates/copy 带源/目标/模板 id", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    await openTemplateMenu();
    fireEvent.click(screen.getAllByTestId("pm-template-copy-to")[0]);
    await waitFor(() => expect(screen.getByTestId("pm-template-copy-modal")).toBeTruthy());
    // 目标项目下拉里选「目标项目」
    const sel = screen.getByTestId("pm-template-copy-project");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("目标项目"));
    fireEvent.click(screen.getByTestId("pm-template-copy-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/templates/copy"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        source_project_id: "p1", source_template_id: "t1", target_project_id: "p2",
      });
    });
  });

  it("只读：「复制到项目」钮不在 DOM", async () => {
    renderTab(false);
    await waitFor(() => expect(screen.getByText("系统默认（缺陷）")).toBeTruthy());
    expect(screen.queryAllByTestId("pm-template-copy-to")).toHaveLength(0);
  });
});

// ── D310：模板作用域标签 ───────────────────────────────────────────────────
// /template-enable-config 后端一直有、前端零调用——「模板是项目级还是组织级」这问题
// 界面上一个字不提。这里钉：取到了就画一枚「项目级」标签；取不到只是少一枚，
// 不许把模板/字段两张表一起拖成错误页（作用域是说明，不是数据）。
describe("D310 模板作用域", () => {
  it("读到 scenes → 模板标题旁出现「项目级」标签", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("pm-template-scope")).not.toBeNull());
    expect(screen.getByTestId("pm-template-scope").textContent).toContain("项目级");
  });

  it("作用域口挂掉 → 标签不在，但模板与字段照常列出（说明面不许拖垮数据面）", async () => {
    // 只把作用域那一路打成 500，其余沿用 beforeEach 的桩（模板/字段照常）
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/template-enable-config")) {
        return resp(500, { code: "db_error", message: "库挂了", details: null });
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    renderTab();
    await waitFor(() => expect(screen.getByText("严重程度")).toBeTruthy());
    expect(screen.queryByTestId("pm-template-scope")).toBeNull();
    expect(screen.getAllByText("系统默认（缺陷）").length).toBeGreaterThan(0);
  });

  // ── D640 P1：编号配置 ─────────────────────────────────────────────────────
  it("D640 编号规则：开窗拉配置回显，保存发 POST /num-config/set", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByText("严重程度")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pm-num-config"));
    // 开窗即拉当前 scene 的配置并回显。
    await waitFor(() => expect(calls.some((x) => x.url.includes("/num-config?"))).toBe(true));
    await waitFor(() => expect(
      (screen.getByTestId("pm-num-prefix") as HTMLInputElement).value).toBe("QC-"));
    fireEvent.click(screen.getByTestId("pm-num-config-ok"));
    await waitFor(() => expect(calls.some((x) => x.method === "POST"
      && x.url.endsWith("/num-config/set"))).toBe(true));
    const body = calls.find((x) => x.url.endsWith("/num-config/set"))!.body as
      Record<string, unknown>;
    expect(body.prefix).toBe("QC-");
    expect(body.start_num).toBe(200001);
    expect(body.step).toBe(5);
  });
});
