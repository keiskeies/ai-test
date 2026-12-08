// D320 消息设置页的三条口径用例。
//
// 为什么值得钉：后端那三条口径（事件词表窄、状态真变才发、接收人不带邮箱）在接口层都能测，
// 但界面先松口是这仓反复踩过的形状——界面给出一个填邮箱的框，后面所有校验都在替错误买单。
// 所以这里钉的是「界面向用户承诺了什么」：草稿三项不齐按不住、渠道读不到时如实说而不是造假
// 选项、删钮只在有删位时出现、接收人数据源只有占位符与成员 id 两类。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import NotifySubscriptionTab from "./NotifySubscriptionTab";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

interface Call { url: string; method: string; body?: string }

const SUBS = [
  {
    id: "s1", project_id: "p1", object_type: "DEFECT", event: "CREATE",
    channel_ids: ["c1"], receivers: ["CREATE_USER", "u9"], enabled: true,
    created_by: "admin", updated_at: null,
  },
];

function mockFetch(opts: {
  channelsDenied?: boolean; subs?: typeof SUBS;
  previewDenied?: boolean;
  testSend?: { results: unknown[]; receivers: string[]; skipped_not_member: string[]; skipped_no_email: string[] };
} = {}) {
  const calls: Call[] = [];
  let subs = [...(opts.subs ?? SUBS)];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    const res = (status: number, data: unknown) =>
      ({ ok: status >= 200 && status < 300, status, json: async () => data }) as unknown as Response;
    if (url.includes("/notify-channels")) {
      // 渠道是平台级读位：这里用 403 模拟「这个项目里的人读不到渠道」
      if (opts.channelsDenied) return res(403, { code: "forbidden", message: "没有权限" });
      return res(200, { items: [{ id: "c1", name: "研发群", type: "DINGTALK" }], next_cursor: null });
    }
    if (url.includes("/members")) {
      return res(200, { items: [{ id: "m1", project_id: "p1", user_id: "u9", role_code: "MEMBER", account: "qa", name: "张三" }] });
    }
    // 模板预览（GET，query 带 project_id/object_type/event）——分支必须排在通用
    // notify-subscriptions GET 之前，否则会被 { items } 列表响应吞掉。
    if (url.includes("/template-preview")) {
      if (opts.previewDenied) return res(500, { code: "internal", message: "模板渲染失败" });
      return res(200, { markdown: "### 缺陷 · 新建\n\n示例正文（服务端渲染）", sample: true });
    }
    // 测试发送回执（POST /notify-subscriptions/{id}/test-send）——同样要排在通用 POST 前。
    if (url.includes("/test-send")) {
      return res(200, opts.testSend ?? {
        results: [{ channel_id: "c1", name: "研发群", type: "DINGTALK", sent: true, ok: true,
          latency_ms: 128, error: null, raw: null }],
        receivers: ["张三"], skipped_not_member: [], skipped_no_email: [],
      });
    }
    if (url.includes("/notify-subscriptions") && url.endsWith("/delete")) {
      subs = subs.filter((s) => s.id !== "s1");
      return res(200, { ok: true });
    }
    if (url.includes("/notify-subscriptions") && method === "PATCH") {
      const body = JSON.parse(String(init?.body));
      subs = subs.map((s) => (s.id === "s1" ? { ...s, ...body } : s));
      return res(200, subs[0]);
    }
    if (url.includes("/notify-subscriptions") && method === "POST") {
      const body = JSON.parse(String(init?.body));
      subs = [...subs, { id: "s2", created_at: "2026-11-26T00:00:00+00:00", updated_at: null, ...body }];
      return res(201, subs[subs.length - 1]);
    }
    if (url.includes("/notify-subscriptions")) return res(200, { items: subs });
    return res(200, { items: [] });
  }) as unknown as typeof fetch;
  return calls;
}

const ALL = { canCreate: true, canUpdate: true, canDelete: true };

/** 当前展开着的那个下拉里的选项文本（antd 会把关掉的下拉留在 DOM 里，必须按容器认）。 */
function openLabels(): string[] {
  const dds = Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown"))
    .filter((d) => !d.className.includes("ant-select-dropdown-hidden"));
  const dd = dds[dds.length - 1];
  expect(dd, "没有一个展开着的下拉").toBeTruthy();
  return Array.from(dd!.querySelectorAll<HTMLElement>(".ant-select-item-option-content"))
    .map((n) => n.textContent ?? "");
}

function openSelect(testid: string): void {
  const el = screen.getByTestId(testid);
  fireEvent.mouseDown(el.querySelector(".ant-select-selector")!);
}

/** 某个下拉把手上当前显示的值（没选 = 空串）——「换对象要清掉已选事件」只能这样看。 */
function displayOf(testid: string): string {
  const item = screen.getByTestId(testid).querySelector(".ant-select-selection-item");
  return item ? (item.textContent ?? "") : "";
}

function allDropdowns(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown"))
    .filter((d) => !d.className.includes("ant-select-dropdown-hidden"));
}

function optionTexts(dd: HTMLElement): string[] {
  return Array.from(dd.querySelectorAll<HTMLElement>(".ant-select-item-option-content"))
    .map((n) => n.textContent ?? "");
}

/** 按**内容**认出某个下拉并读出它的整份选项。
 *
 * jsdom 里 antd 收起上一个下拉不会把 hidden 打上（实测：切完对象再点事件下拉，
 * `ant-select-dropdown-hidden` 一个都没有，按「最后展开的那个」读会拿到 ['缺陷','功能用例']
 * 当成事件词表——正是「切了对象没换词表」的假绿形状）。所以认下拉只能靠它自己的词：
 * marker 必须是**只在目标下拉里出现**的那一个（分叉词，如「新建用例」「用例创建人」；
 * 两边同名的「状态变化」「关注人」不能当 marker），等到它出现才读——等本身就是断言。
 */
async function labelsOf(marker: string): Promise<string[]> {
  let dd: HTMLElement | undefined;
  await waitFor(() => {
    const hits = allDropdowns().filter((d) => optionTexts(d).includes(marker));
    // 「不止一个」与「一个都没有」是两种病：前者是两份词表混在一起，后者通常是这个下拉
    // 压根没被点开、或那个词的**文案**被改了（例如多出「（已订阅）」后缀）。消息两头都写。
    expect(hits, "找「" + marker + "」的下拉：一个都没有，或不止一个").toHaveLength(1);
    dd = hits[0];
  });
  return optionTexts(dd!);
}

async function pickOption(marker: string): Promise<void> {
  await labelsOf(marker);
  const opt = Array.from(allDropdowns()
    .find((d) => optionTexts(d).includes(marker))!
    .querySelectorAll<HTMLElement>(".ant-select-item-option-content"))
    .find((n) => (n.textContent ?? "") === marker)!;
  fireEvent.click(opt);
}

beforeEach(() => cleanup());

describe("列表渲染与如实降级", () => {
  it("渠道名与接收人按名字渲染，不是把 id 摊在页面上", async () => {
    mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    expect(await screen.findByText("新建缺陷")).not.toBeNull();
    expect(screen.getByTestId("notify-sub-chan").textContent).toBe("研发群");
    const recv = screen.getAllByTestId("notify-sub-recv").map((n) => n.textContent);
    // 占位符翻成中文角色名，成员 id 翻成成员名——两个都认不出的原样显示（不猜）
    expect(recv).toContain("缺陷创建人");
    expect(recv).toContain("张三");
  });

  it("渠道读不到：顶部如实说去渠道页，不给假选项", async () => {
    mockFetch({ channelsDenied: true });
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    expect(await screen.findByTestId("notify-sub-no-channel")).not.toBeNull();
  });
});

describe("新增草稿的必填门", () => {
  it("三项不齐时按钮按不住，一项都不发请求", async () => {
    const calls = mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    const add = await screen.findByTestId("notify-sub-add");
    expect(add.hasAttribute("disabled")).toBe(true);
    fireEvent.click(add);
    expect(calls.filter((c) => c.method === "POST" && c.url.includes("/notify-subscriptions"))).toHaveLength(0);
  });

  it("三项齐了才发一条 POST，且请求体里没有任何邮箱字段", async () => {
    const calls = mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    const event = await screen.findByTestId("notify-sub-event");
    fireEvent.mouseDown(event.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("状态变化"));
    const chan = screen.getByTestId("notify-sub-channels");
    fireEvent.mouseDown(chan.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("研发群（DINGTALK）"));
    const recv = screen.getByTestId("notify-sub-receivers");
    fireEvent.mouseDown(recv.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("关注人"));
    await waitFor(() => expect(screen.getByTestId("notify-sub-add").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("notify-sub-add"));
    const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/notify-subscriptions"));
    await waitFor(() => expect(posts).toHaveLength(1));
    const body = JSON.parse(String(posts[0].body));
    expect(body.object_type).toBe("DEFECT");
    expect(body.event).toBe("STATUS_CHANGED");
    expect(body.channel_ids).toEqual(["c1"]);
    expect(body.receivers).toEqual(["FOLLOW_PEOPLE"]);
    expect(JSON.stringify(body)).not.toMatch(/mail|@/i);
  });

  it("词表里的五条事件在界面上都点得到，选了新词就照发那个词", async () => {
    // D321 的界面腿：后端词表扩到五条之后，界面只画三条就是「订阅建不出来」。
    // 这里既点得到（选项存在），也发得出（请求体里就是那个词），两头都钉。
    const calls = mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    const event = await screen.findByTestId("notify-sub-event");
    fireEvent.mouseDown(event.querySelector(".ant-select-selector")!);
    await screen.findByText("新增评论");
    // 只从事件下拉自己的选项容器里认：表格里也有一枚同名的事件标签，用 getByText 会撞车。
    const opts = openLabels();
    expect(opts.length).toBe(5);
    for (const label of ["新建缺陷", "状态变化", "移入回收站", "新增评论", "分配处理人"]) {
      expect(opts.filter((o) => o.startsWith(label))).toHaveLength(1);
    }
    fireEvent.click(screen.getByText("新增评论"));
    const chan = screen.getByTestId("notify-sub-channels");
    fireEvent.mouseDown(chan.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("研发群（DINGTALK）"));
    const recv = screen.getByTestId("notify-sub-receivers");
    fireEvent.mouseDown(recv.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("处理人"));
    await waitFor(() => expect(screen.getByTestId("notify-sub-add").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByTestId("notify-sub-add"));
    const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/notify-subscriptions"));
    await waitFor(() => expect(posts).toHaveLength(1));
    const body = JSON.parse(String(posts[0].body));
    expect(body.event).toBe("COMMENT");
    expect(body.receivers).toEqual(["PROCESSOR"]);
  });
});

// D322 打开对象轴：这一组钉的是「按对象分叉」在界面上真的分了。
// 后端 test_d322_object_axis.py 钉的是两份词表逐字相等 + 钩子两张分叉表；这边钉的是
// 用户能看到的三处：事件/接收人下拉随对象换词、表格里每行按**自己**的对象翻称呼、
// 「已订阅」只在同类对象内判。三处的共同失效方式都是「拿当前草稿的对象去翻全部」，
// 而那只有第二类对象上场才看得出——所以每条都以「切到功能用例」为动作。
describe("对象轴（D322）：换对象就换一套词", () => {
  it("对象下拉有全部三类，切到功能用例后事件与接收人换成用例的词", async () => {
    mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    await screen.findByTestId("notify-sub-object");
    openSelect("notify-sub-object");
    // 三条：D323 之后这里必须是全量，不是「含功能用例」。用 toContain 会让「第三类压根没进
    // 下拉」照样绿——而那正是这条腿要拦的形状（分叉表少一类 = 订阅建不出来）。
    expect((await labelsOf("缺陷")).sort()).toEqual(["功能用例", "测试计划", "缺陷"]);

    await pickOption("功能用例");
    await waitFor(() => expect(
      (screen.getByTestId("notify-sub-object").querySelector(".ant-select-selection-item") as HTMLElement)
        .textContent).toBe("功能用例"));

    openSelect("notify-sub-receivers");
    const recvCase = await labelsOf("用例创建人");
    expect(recvCase).toContain("用例创建人");
    expect(recvCase).toContain("责任人");
    expect(recvCase).not.toContain("缺陷创建人");
    expect(recvCase).not.toContain("处理人");

    // 换对象要把已选事件清掉。**留着的后果不是后端 422**——事件的 value 跨对象共用
    // （CREATE/STATUS_CHANGED/…，D323 后计划只是取子集，缺陷↔用例那份完全相同），只有 label
    // 按对象分叉，所以旧值对新对象照样合法。
    // 实测（变异掉 setDraftEvent(null) 后打印把手）：显示从空串变成「新建缺陷（已订阅）」，
    // 也就是**静默存成另一类对象的订阅**并被 201 接受——比报错更难发现。所以这条腿钉的是
    // 把手必须清空，而不是钉一个并不会发生的错误码。
    openSelect("notify-sub-event");
    const caseEvs = await labelsOf("指派责任人");
    expect(caseEvs).toHaveLength(5);
    expect(caseEvs.filter((o) => o.startsWith("指派责任人"))).toHaveLength(1);
    expect(caseEvs.filter((o) => o.startsWith("新建用例"))).toHaveLength(1);
    expect(caseEvs.filter((o) => o.startsWith("分配处理人"))).toHaveLength(0);
    await pickOption("新建用例");
    await waitFor(() => expect(displayOf("notify-sub-event")).toBe("新建用例"));
    openSelect("notify-sub-object");
    await pickOption("缺陷");
    await waitFor(() => expect(displayOf("notify-sub-event")).toBe(""));

    openSelect("notify-sub-event");
    const evs = await labelsOf("分配处理人");
    expect(evs).toHaveLength(5);
    expect(evs.filter((o) => o.startsWith("分配处理人"))).toHaveLength(1);
    expect(evs.filter((o) => o.startsWith("指派责任人"))).toHaveLength(0);
    expect(evs.filter((o) => o.startsWith("新建用例"))).toHaveLength(0);
    expect(evs).toContain("新建缺陷（已订阅）");

    openSelect("notify-sub-receivers");
    const recv = await labelsOf("缺陷创建人");
    expect(recv).toContain("处理人");
    expect(recv).not.toContain("用例创建人");
    expect(recv).not.toContain("责任人");
  });

  it("同一页两行：缺陷行念处理人、用例行念责任人，各按自己那行的对象翻", async () => {
    mockFetch({
      subs: [
        ...SUBS,
        {
          id: "s2", project_id: "p1", object_type: "FUNCTIONAL_CASE", event: "ASSIGN",
          channel_ids: ["c1"], receivers: ["PROCESSOR"], enabled: true,
          created_by: "admin", updated_at: null,
        },
      ],
    });
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    expect(await screen.findByText("指派责任人")).not.toBeNull();
    expect(screen.getAllByTestId("notify-sub-obj").map((n) => n.textContent))
      .toEqual(["缺陷", "功能用例"]);
    const recv = screen.getAllByTestId("notify-sub-recv").map((n) => n.textContent);
    expect(recv).toContain("缺陷创建人");
    expect(recv).toContain("责任人");
    // 「处理人」一次都不许出现：草稿的对象是缺陷，用草稿去翻全部行就会把用例行翻成处理人，
    // 于是正文喊「责任人：张三」而订阅页说这条通知发给「处理人」——同一个 token 两个名字。
    expect(recv.filter((r) => r === "处理人")).toEqual([]);
  });

  it("「已订阅」只在同类对象内判：订了缺陷新建不等于订了用例新建", async () => {
    mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    await screen.findByText("新建缺陷"); // 等列表回来：「已订阅」是拿已有订阅算出来的
    openSelect("notify-sub-event");
    const def = await labelsOf("新建缺陷（已订阅）");
    expect(def).toHaveLength(5);

    openSelect("notify-sub-object");
    await pickOption("功能用例");
    openSelect("notify-sub-event");
    const evs = await labelsOf("新建用例");
    expect(evs).toHaveLength(5);
    expect(evs.filter((o) => o.includes("已订阅"))).toEqual([]);
    expect(evs).toContain("新建用例");
  });
});

// D323 第三类对象上场。这组腿钉的**不是**「对象下拉多了一项」，而是「事件面按对象给」这件
// 事第一次真的收窄：前两类各五条，彼此可抄，抄漏了也看不出；计划是第一份真子集，所以两类
// 失效方向在这里才分得开——
// ① eventsFor 退回全局词表（或计划那份被抄成五条）⇒ 计划也画出五条；
// ② 计划那份照抄缺陷的展示词 ⇒ 「移入回收站」出现在一个物理删除的对象上。
// 两者都不是报错而是**静默的假订阅**（存得进去、永不触发），所以只能靠选项条数与文案拦。
describe("对象轴（D323）：测试计划只给三条事件", () => {
  it("对象下拉有三类，切到测试计划后事件收成三条、称呼换成计划的词", async () => {
    mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    await screen.findByTestId("notify-sub-object");
    openSelect("notify-sub-object");
    // 排序是我算出来的，不是记出来的：按码位 功(529F) < 测(6D4B) < 缺(7F3A)。
    expect((await labelsOf("缺陷")).sort()).toEqual(["功能用例", "测试计划", "缺陷"]);

    await pickOption("测试计划");
    await waitFor(() => expect(displayOf("notify-sub-object")).toBe("测试计划"));

    openSelect("notify-sub-event");
    const evs = await labelsOf("新建计划");
    expect(evs).toHaveLength(3);
    expect([...evs].sort()).toEqual(["已删除", "指派责任人", "新建计划"]);
    // 计划表上没有状态列（状态每次请求现算），也没有评论表：这两个词摆到计划上就是假订阅。
    expect(evs.filter((o) => o.startsWith("状态变化"))).toEqual([]);
    expect(evs.filter((o) => o.startsWith("新增评论"))).toEqual([]);
    // 同一个 DELETED 在两类对象上是两句话：缺陷进回收站可逆，计划是物理删不可逆。
    expect(evs.filter((o) => o.startsWith("移入回收站"))).toEqual([]);

    openSelect("notify-sub-receivers");
    const recv = await labelsOf("计划创建人");
    expect(recv).toContain("责任人");
    expect(recv).toContain("关注人");
    expect(recv).not.toContain("缺陷创建人");
    expect(recv).not.toContain("用例创建人");
    expect(recv).not.toContain("处理人");
  });

  it("计划行照实念「已删除」与「责任人」，不借用缺陷那一行的词", async () => {
    mockFetch({
      subs: [
        ...SUBS,
        {
          id: "s3", project_id: "p1", object_type: "TEST_PLAN", event: "DELETED",
          channel_ids: ["c1"], receivers: ["PROCESSOR", "FOLLOW_PEOPLE"], enabled: true,
          created_by: "admin", updated_at: null,
        },
      ],
    });
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    expect(await screen.findByText("已删除")).not.toBeNull();
    expect(screen.getAllByTestId("notify-sub-obj").map((n) => n.textContent))
      .toEqual(["缺陷", "测试计划"]);
    const recv = screen.getAllByTestId("notify-sub-recv").map((n) => n.textContent);
    expect(recv).toContain("责任人");
    expect(recv.filter((r) => r === "处理人")).toEqual([]);
    // 草稿的对象仍是缺陷（默认第一类）。用草稿对象去翻全部行会把计划行翻成「处理人」——
    // 与 111 行那条 D322 口径同源，第三条对象上场时才又一次成立。
  });

  it("计划的事件不与缺陷互认「已订阅」：订了计划新建不等于订了缺陷新建", async () => {
    mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    await screen.findByText("新建缺陷");
    openSelect("notify-sub-object");
    await pickOption("测试计划");
    openSelect("notify-sub-event");
    const evs = await labelsOf("新建计划");
    expect(evs.filter((o) => o.includes("已订阅"))).toEqual([]);
  });
});

describe("权限位各管各的入口", () => {
  it("只有读位：草稿与写动作都不画，但行照旧看得见、预览点得到", async () => {
    mockFetch();
    render(<NotifySubscriptionTab projectId="p1"
      canCreate={false} canUpdate={false} canDelete={false} />);
    await screen.findByText("新建缺陷");
    expect(screen.queryByTestId("notify-sub-draft")).toBeNull();
    expect(screen.queryByTestId("notify-sub-del-s1")).toBeNull();
    // 测试发送是写动作（后端 :update），读位下菜单里不许有它。
    expect(screen.queryByTestId("notify-sub-test-s1")).toBeNull();
    // 预览是纯读动作（后端 :read）：读位用户照样点得到——这不是漏收的按钮。
    expect(screen.getByTestId("notify-sub-preview-s1")).not.toBeNull();
    // 开关还在，只是禁用：看得见状态但改不动，与后端 403 同向
    expect(screen.getByTestId("notify-sub-enabled-s1").hasAttribute("disabled")).toBe(true);
  });

  it("有删位才有删钮：⋯ 菜单里点删除，Modal.confirm 确认后发一条 delete", async () => {
    const calls = mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    // 行操作合并后删除收进 ⋯（契约门：key:"ops" 里多钮不许用 Popconfirm 旁路，
    // 且 ⋯ 弹层里点不到第二层气泡——确认走 Modal.confirm，OrgTab 同款口径）。
    fireEvent.click(await screen.findByTestId("notify-sub-row-actions-s1-more"));
    fireEvent.click(await screen.findByTestId("notify-sub-del-s1"));
    await screen.findByText("删除这条订阅？", { selector: ".ant-modal-confirm-title" });
    // 菜单项本身也叫「删除」，只从确认框自己的按钮容器里认（notifyChannels.test.tsx 同款）。
    const ok = Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-confirm-btns button"))
      .find((b) => /^删\s*除$/.test((b.textContent ?? "").trim()))!;
    fireEvent.click(ok);
    await waitFor(() => expect(
      calls.filter((c) => c.url.endsWith("/delete") && c.method === "POST")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("notify-sub-preview-s1")).toBeNull());
  });
});

// G3（6.5）：模板预览与测试发送。这两条腿各自拦一种假绿：
// ① 预览若在前端拼模板，接口挂了也能"预览成功"——所以 mock 只回服务端 markdown，
//    断言渲染的就是它，且失败走错误条而不是空弹窗；
// ② 测试发送若前端自造"发送成功"，渠道坏了没人知道（D319 同族）——所以回执逐项
//    钉 sent/ok 两态，界面文本里永远不许出现无凭据的「发送成功」。
describe("模板预览与测试发送（G3）", () => {
  it("预览：主钮点开，正文是服务端渲染的 markdown，且明说载荷是示例", async () => {
    const calls = mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    fireEvent.click(await screen.findByTestId("notify-sub-preview-s1"));
    expect((await screen.findByTestId("notify-sub-preview-md")).textContent)
      .toContain("示例正文（服务端渲染）");
    expect(screen.getByTestId("notify-sub-preview-sample").textContent).toContain("示例载荷");
    const req = calls.find((c) => c.url.includes("/template-preview"))!;
    expect(req.method).toBe("GET");
    expect(req.url).toContain("project_id=p1");
    expect(req.url).toContain("object_type=DEFECT");
    expect(req.url).toContain("event=CREATE");
  });

  it("预览取不到：如实报错，不弹一个空壳", async () => {
    mockFetch({ previewDenied: true });
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    fireEvent.click(await screen.findByTestId("notify-sub-preview-s1"));
    expect((await screen.findByTestId("notify-sub-preview-error")).textContent).toBeTruthy();
    expect(screen.queryByTestId("notify-sub-preview-md")).toBeNull();
  });

  it("测试发送：⋯ 里点一次，回执逐渠道如实渲染送达态", async () => {
    const calls = mockFetch();
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    fireEvent.click(await screen.findByTestId("notify-sub-row-actions-s1-more"));
    fireEvent.click(await screen.findByTestId("notify-sub-test-s1"));
    const receipts = await screen.findByTestId("notify-sub-test-receipts");
    expect(receipts.textContent).toContain("已送达");
    expect(receipts.textContent).toContain("128 ms");
    expect(receipts.textContent).toContain("张三");
    const req = calls.find((c) => c.url.includes("/test-send"))!;
    expect(req.method).toBe("POST");
    expect(req.url).toContain("/notify-subscriptions/s1/test-send");
    // 界面不造无凭据的成功话术：「发送成功」四个字永远不许出现（回执只说送达与否）。
    expect(document.body.textContent).not.toContain("发送成功");
  });

  it("渠道失败照实念失败与原因，不粉饰", async () => {
    mockFetch({ testSend: {
      results: [{ channel_id: "c1", name: "研发群", type: "DINGTALK", sent: true, ok: false,
        latency_ms: 900, error: "机器人被移出群", raw: null }],
      receivers: ["张三"], skipped_not_member: [], skipped_no_email: [],
    } });
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    fireEvent.click(await screen.findByTestId("notify-sub-row-actions-s1-more"));
    fireEvent.click(await screen.findByTestId("notify-sub-test-s1"));
    const receipts = await screen.findByTestId("notify-sub-test-receipts");
    expect(receipts.textContent).toContain("失败");
    expect(receipts.textContent).toContain("机器人被移出群");
    expect(receipts.textContent).not.toContain("已送达");
  });

  it("没打出去的渠道念「未发送」，与「失败」是两回事", async () => {
    mockFetch({ testSend: {
      results: [{ channel_id: "c1", name: "值班邮箱", type: "EMAIL", sent: false, ok: false,
        latency_ms: 0, error: "接收人均无邮箱地址，未发送", raw: null }],
      receivers: ["张三"], skipped_not_member: [], skipped_no_email: ["张三"],
    } });
    render(<NotifySubscriptionTab projectId="p1" {...ALL} />);
    fireEvent.click(await screen.findByTestId("notify-sub-row-actions-s1-more"));
    fireEvent.click(await screen.findByTestId("notify-sub-test-s1"));
    const receipts = await screen.findByTestId("notify-sub-test-receipts");
    expect(receipts.textContent).toContain("未发送");
    expect(receipts.textContent).toContain("接收人均无邮箱地址，未发送");
    expect(receipts.textContent).toContain("跳过（无邮箱）：张三");
    expect(receipts.textContent).not.toContain("已送达");
    expect(receipts.textContent).not.toContain("失败");
  });
});
