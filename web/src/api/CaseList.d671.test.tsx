/**
 * D671 接口用例复制的**把手**（前端侧）。
 *
 * 后端 `api_case_copy`（POST /api-cases/{case_id}/copy，perm api:case:create）在 bfb7022
 * 就提交了，界面上一个入口都没有 = 零把手：这条能力对用户不存在。本文件钉的是接线本身，
 * 手法照 CaseList.test.tsx / CaseList.d509.test.tsx（global.fetch 全 mock，不引第二套 harness）。
 *
 * 四件事：
 * ① 权限门口径：复制走 api:case:**create**（后端守的就是这枚位），缺位时「复制」
 *    **不在 DOM**，不是置灰——disabled 的钮点不动但仍在骗人。
 *    只有 create 位的人没有运行/调试/转压测，「复制」因此是他这一行的主操作（数组序
 *    运行 > 调试 > 转压测 > 查看引用 > 复制 > 编辑，mainIdx 取第一个非引用动作），
 *    所以「有没有复制」一律数 testid 的出现次数，不去点某个固定的入口。
 * ② 请求体契约：name 留空 = **不发 name 键**。后端 `name` 是 min_length=1，空串当场 422；
 *    「- 副本」由后端一处定，前端拼一份就是两个名字，而重名 409 的判定只在后端那一处。
 * ③ 失败不是终点：默认名在同接口下撞车是 409（连点两次行内复制的正常下场），
 *    弹窗必须留着、名字框里的字不许丢，改完再点一次就成。红字由 client 弹，页面不再补一条。
 * ④ 成功后必须重拉列表：副本是新的一行，列表由后端算（新建/回收那几条同款口径）。
 */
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

/** 副本回执 = 后端 CaseOut：名字取后端算出来的那一个（前端不许自己拼后缀）。
 *  sort=0 / 没跑过都是后端 api_case_copy 的裁定，这里只当夹具用，不在前端断言。 */
const COPY_OUT = {
  id: "c2", project_id: "p1", definition_id: "d1", name: "已支付订单 - 副本", priority: "P0",
  request: null, assertions: [], extractors: [], dataset_id: null, sort: 0,
  status: "normal", effective_request: null,
};

type CopyBehavior = "ok" | "conflict" | "conflictThenOk";

/**
 * 第二发列表 GET 带回副本行：成功那条要钉「重拉列表」，而重拉的价值就在于屏上多出一行 ——
 * 只数 fetch 次数不认结果，列表原样不动也是绿的。
 */
function mockBackend(behavior: CopyBehavior = "ok"): void {
  let listGets = 0;
  let copyTried = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/api-cases/c1/copy")) {
      copyTried += 1;
      if (behavior === "conflict" || (behavior === "conflictThenOk" && copyTried === 1)) {
        // 原话抄后端 case_services.py 的默认名撞车那一支（409 + details.name）
        return { ok: false, status: 409, json: async () => ({
          code: "conflict", message: "同名副本已存在：请显式指定副本名称，或先删除上一份副本",
          details: { name: "已支付订单 - 副本" },
        }) } as unknown as Response;
      }
      return { ok: true, status: 201, json: async () => COPY_OUT } as unknown as Response;
    }
    if (url.includes("/api-cases?")) {
      listGets += 1;
      const copied = behavior !== "conflict" && listGets > 1;
      return { ok: true, status: 200, json: async () => ({
        items: copied
          ? [caseRow(), caseRow({ id: "c2", name: "已支付订单 - 副本", sort: 0 })]
          : [caseRow()],
        next_cursor: null,
      }) } as unknown as Response;
    }
    return { ok: true, status: 200,
      json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(perms: string[], behavior: CopyBehavior = "ok"): void {
  mockBackend(behavior);
  // motion:false —— rc-motion 的 leave 动画在 jsdom 里不完成，destroyOnHidden 的弹窗
  // 关掉后节点会永远留在 DOM，「弹窗关了没有」这条断言就测不了（CaseList.test.tsx 同款）。
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={perms} />
    </ConfigProvider>,
  );
}

function copyCalls(): { url: string; body: Record<string, unknown> }[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/c1/copy"))
    .map((c) => ({
      url: String(c[0]),
      body: JSON.parse(String(c[1]?.body ?? "{}")) as Record<string, unknown>,
    }));
}

/** 拆掉挂在 body 上的浮层（菜单 / 弹窗 / 提示条），防上一动作的残留混进「不在 DOM」断言。
 *  只在用例**之间**调（beforeEach/afterEach）：用例中途拆会在 React 仍要 removeChild
 *  那些门户节点时炸（实测「The node to be removed is not a child of this node」）。 */
function clearOverlays(): void {
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
}

/**
 * 「这一行有没有复制把手」= testid 出现次数，**不去点某个固定入口**：只有 create 位的人
 * 没有运行/调试/转压测，此时「复制」被 mainIdx 提成主操作（屏上一颗文字钮）；有 run 位时
 * 它才藏在 ⋯ 里。两种形状都得算「有把手」，否则测的是菜单位置而不是权限门。
 * 点击一次 + 数一次，**不用 waitFor 重试点击**（antd 门户在 RTL 里被重复点击会冻死进程）。
 */
async function copyHandleCount(): Promise<number> {
  await screen.findByTestId("case-row");
  const onScreen = screen.queryAllByTestId("case-copy").length;
  const more = screen.queryAllByTestId("case-row-actions-more")[0];
  if (!more) return onScreen;
  fireEvent.click(more);
  // 等菜单真的展开：菜单项只在浮层挂载后进 DOM，用「有没有菜单项」当同步点而不是猜动画。
  await waitFor(() => expect(visibleMenuLabels().length).toBeGreaterThan(0));
  return screen.queryAllByTestId("case-copy").length;
}

/** 当前**可见**浮层里的菜单项文字。类名必须是 antd Dropdown 的 `.ant-dropdown-menu-item`：
 *  写成 `.ant-menu-item` 扫不到任何节点，于是一切反向断言（「复制不在」）都白过、
 *  一切等待都红在等待本身上而不是红在契约上。 */
function visibleMenuLabels(): string[] {
  return Array.from(document.querySelectorAll(
    ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item",
  )).map((n) => n.textContent ?? "");
}

/** 打开复制弹窗：把手当前那颗（主操作或菜单项）就挂在同一枚 testid 下。 */
async function openCopyModal(): Promise<void> {
  fireEvent.click(screen.getAllByTestId("case-copy")[0]);
  await screen.findByTestId("case-copy-ok");
}

const messages = (): string =>
  Array.from(document.querySelectorAll(".ant-message")).map((n) => n.textContent).join("|");

beforeEach(() => {
  cleanup();
  // RowActions 的 ⋯ 菜单挂在 body 上且 antd 默认不销毁展开过的浮层：上一用例的菜单会带着
  // case-copy 混进下一用例的「不在 DOM」断言（CaseList.test.tsx:74 同款清理）。
  clearOverlays();
  localStorage.clear();
});
// 本仓 vitest 未开 globals → RTL 自动 cleanup 没挂上；antd 浮层的 3s 定时器还要显式拆掉。
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  clearOverlays();
  vi.restoreAllMocks();
});

describe("D671 用例列表的行内复制把手", () => {
  it("有 api:case:create → 行里有「复制」把手", async () => {
    renderList(["api:case:read", "api:case:create"]);
    expect(await copyHandleCount()).toBe(1);
  });

  it("没有 api:case:create → 「复制」整条不渲染（不是置灰），哪怕有 run/update/delete", async () => {
    // 这一组故意给满 run + update + delete：行菜单确实展开得出来（等得到 case-del），
    // 于是「复制不在」是权限判定的结果，而不是「这一行压根没有菜单」。
    renderList(["api:case:read", "api:case:run", "api:case:update", "api:case:delete"]);
    await screen.findByTestId("case-row");
    fireEvent.click((await screen.findAllByTestId("case-row-actions-more"))[0]);
    await waitFor(() => expect(screen.getByTestId("case-del")).toBeTruthy());
    expect(screen.queryByTestId("case-copy")).toBeNull();
    // 也没有置灰形态的替身：菜单里没有第二项写着「复制」
    expect(visibleMenuLabels().some((t) => t.includes("复制"))).toBe(false);
  });

  it("点复制 → 改名 → 确定：POST /api-cases/{id}/copy，body 带 name / project_id / case_id", async () => {
    renderList(["*"]);
    await copyHandleCount();
    await openCopyModal();
    fireEvent.change(await screen.findByTestId("case-copy-name"),
      { target: { value: "已支付订单 v2" } });
    fireEvent.click(screen.getByTestId("case-copy-ok"));
    await waitFor(() => expect(copyCalls().length).toBe(1));
    const { url, body } = copyCalls()[0];
    // 地址由 client 拼 /api/v1 前缀，所以只断言路径片段而不是全等
    expect(url).toContain("/api/v1/api-cases/c1/copy");
    expect(body.name).toBe("已支付订单 v2");
    expect(body.project_id).toBe("p1");
    expect(body.case_id).toBe("c1");
  });

  it("首尾空白吃掉：一个空格不构成名字，别让「看不见的改动」变成 422", async () => {
    renderList(["*"]);
    await copyHandleCount();
    await openCopyModal();
    fireEvent.change(await screen.findByTestId("case-copy-name"),
      { target: { value: "  已支付订单 v2  " } });
    fireEvent.click(screen.getByTestId("case-copy-ok"));
    await waitFor(() => expect(copyCalls().length).toBe(1));
    expect(copyCalls()[0].body.name).toBe("已支付订单 v2");
  });

  it("名字留空 → body 里根本没有 name 键（空串撞 min_length=1 的 422，后缀由后端一处定）", async () => {
    renderList(["*"]);
    await copyHandleCount();
    await openCopyModal();
    // placeholder 必须说清「留空会得到什么」，否则用户以为留空 = 报错
    expect(screen.getByTestId("case-copy-name").getAttribute("placeholder"))
      .toContain("已支付订单 - 副本");
    fireEvent.click(screen.getByTestId("case-copy-ok"));
    await waitFor(() => expect(copyCalls().length).toBe(1));
    const body = copyCalls()[0].body;
    expect(body).not.toHaveProperty("name");
    expect(body).toEqual({ project_id: "p1", case_id: "c1" });
  });

  it("成功后关弹窗、报后端算出的副本名，并重拉列表把副本画出来", async () => {
    const onChanged = vi.fn();
    mockBackend("ok");
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} onChanged={onChanged} />
      </ConfigProvider>,
    );
    await copyHandleCount();
    await openCopyModal();
    fireEvent.click(screen.getByTestId("case-copy-ok"));
    await waitFor(() => expect(copyCalls().length).toBe(1));
    // 副本那一行来自重拉之后的列表（data-row-id 是 Table 的 onRow 锚点，不是第二枚 testid）
    await waitFor(() => expect(document.querySelector('[data-row-id="c2"]')).not.toBeNull());
    await waitFor(() => expect(messages()).toContain("已复制为「已支付订单 - 副本」"));
    expect(onChanged).toHaveBeenCalled();
    // 弹窗关掉（destroyOnHidden + motion:false ⇒ 节点离开 DOM）
    await waitFor(() => expect(screen.queryByTestId("case-copy-ok")).toBeNull());
  });

  it("默认名撞车 409：弹窗不关、输入不丢、改名再点就成；红字只有 client 那一条", async () => {
    renderList(["*"], "conflictThenOk");
    await copyHandleCount();
    await openCopyModal();
    fireEvent.change(await screen.findByTestId("case-copy-name"),
      { target: { value: "已支付订单 - 副本" } });
    fireEvent.click(screen.getByTestId("case-copy-ok"));
    await waitFor(() => expect(copyCalls().length).toBe(1));
    // 第一次点：409 回来后弹窗必须还开着、框里的字一个字不许丢（用户要的就是改名重试）
    expect(screen.getByTestId("case-copy-modal")).toBeTruthy();
    expect((screen.getByTestId("case-copy-name") as HTMLInputElement).value)
      .toBe("已支付订单 - 副本");
    await waitFor(() => expect(messages()).toContain("同名副本已存在"));
    // 页面自己不许再补一条同义红字（client 已弹原话）
    expect(messages().split("同名副本已存在").length - 1).toBe(1);
    fireEvent.change(screen.getByTestId("case-copy-name"),
      { target: { value: "已支付订单 - 副本2" } });
    fireEvent.click(screen.getByTestId("case-copy-ok"));
    await waitFor(() => expect(copyCalls().length).toBe(2));
    expect(copyCalls()[1].body.name).toBe("已支付订单 - 副本2");
    await waitFor(() => expect(screen.queryByTestId("case-copy-ok")).toBeNull());
  });

  it("回收站里的行不给复制把手：后端对回收态源直接 404，摆个必失败的按钮是骗人", async () => {
    // 权限挑 read + create + update 这一组，是有意的：**没有 run/debug 位时「复制」被
    // mainIdx 提成主操作**，正常视图里它就在屏上（不用展开菜单），回收站那一支则整项不在 ——
    // 同一次 render、同一枚 testid、一次对照就够，不必去点两回 ⋯。
    // （不能只用 read + create：回收站那颗入口按 update/delete 渲染，那种权限下根本进不去。）
    mockBackend("ok");
    let listGets = 0;
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(
      async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api-cases?")) {
          listGets += 1;
          const recycled = url.includes("recycled=true");
          return { ok: true, status: 200, json: async () => ({
            items: [caseRow({ status: recycled ? "recycled" : "normal" })], next_cursor: null,
          }) } as unknown as Response;
        }
        return { ok: true, status: 200,
          json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
      },
    );
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null}
          perms={["api:case:read", "api:case:create", "api:case:update"]} />
      </ConfigProvider>,
    );
    // 正向对照：正常视图这一行就有复制把手（否则下面的「不在」等于「压根没渲染」）
    await screen.findByTestId("case-copy");
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    // 回收站那一行只剩「恢复」⇒ 行操作渲染出来了，而其中没有复制
    await waitFor(() => expect(screen.getByTestId("case-restore")).toBeTruthy());
    expect(document.querySelector('[data-row-id="c1"] [data-testid="case-copy"]')).toBeNull();
    expect(listGets).toBeGreaterThanOrEqual(2);
  });
});
