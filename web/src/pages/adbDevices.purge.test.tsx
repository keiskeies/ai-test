// adbDevices 卡片墙「破坏性流 + 原话回显」的组件层补测（测试债第十五轮：轴③ 零引用 testid）。
// 手法抄 adbDevices.test.tsx（fetch 层 mock / navSpy / matchMedia / useAuth.setState），
// purge 门禁写法同 ModuleTree.test.tsx:488 的既有先例。覆盖契约（file:line 均指 adbDevices.tsx）：
// ① 彻底删除逐字输名门禁（:464 → :562 gate → :574）：disabled 条件 `purgeName !== purge.name`
//    两侧都钉——空/错名/大小写差/首尾空格不放行，逐字相等才放行；POST /purge 的 URL 与
//    body（project_id/confirm_name/detach_referencing，adb.ts:111-113）只在放行后出现。
// ② 释放引用勾选（:577 → submitPurge :391）：勾选与否决定 body.detach_referencing 的 true/false。
// ③ 409 in_use 点名引用（:588/:595）：details.referring_cases 给 3 条 → 恰好 3 个
//    adb-purge-block-case，名字逐个对上，一条不藏；L-1 追加：每一条带一条去用例详情的
//    哈希链接（前缀来自 shared/subjectRoute.ts），无 adb:case:read 时退成纯文本但名字不丢。
// ④ adb 原话直出（:146 EchoBlock）：重连失败的 message（含「adb: device offline」行）
//    按字节进 <pre>，不翻译不改写。
// ⑤ 测试连接回执（:157/:169）：ok=false 无图；ok=true 带 screenshot_b64 → 恰一张 data: URI 图；
//    ok=true 无截图 → 「这次没截到图」且无 img。字段名以 schema.d.ts 的 AdbDeviceTestOut 为准。
// ⑥ 刷新（:505）：list GET 计数 +1 且 URL 逐字不变；加载失败（:516）：error Alert + 原话，可关。
// ⑦ 添加设备公开开关（:228 → submit :204-207）：默认开；关掉后 create body.project_public=false。
// ⑧ 名称标签（:418）：卡片显 name；名 ≠ 序列号时标签是名字不是序列号。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";

// useNavigate 换 spy（同 adbDevices.test.tsx:11）：其余导出走真实现，ProjectGate 要用。
const navSpy = vi.fn();
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navSpy,
}));

// antd 响应式观察器要 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import AdbDevicesPage from "./adbDevices";
import { useAuth } from "../auth/store";
import type { AdbDeviceOut as Row } from "../api/adb";
import type { components } from "../api/schema";

type Occupation = components["schemas"]["AdbDeviceOccupationOut"];

// 相对**真时钟**构造（同 adbDevices.test.tsx:40 的教训）：钉死日历常量过一天就白红。
const RECENT_ISO = new Date(Date.now() - 2 * 60_000).toISOString();

function device(over: Partial<Row> = {}): Row {
  return {
    id: "d1", project_id: "p1", name: "Pixel6", serial: "192.168.1.20:5555",
    connect_type: "wifi", wifi_addr: "192.168.1.20", enabled: true,
    last_state: { model: "Pixel 6", os: "13", online: true, battery_level: 86,
      last_check_at: RECENT_ISO },
    owner_id: null, project_public: true, status: "normal", updated_by: null,
    created_at: null, updated_at: null, occupied_by: null,
    // D47-b 步5e：占用读数随行——缺省 = 「读到且空闲」（在线卡的正常形状）。
    // 不给这个默认的话在线卡会画「占用未知」（occupation 缺键 = 没读到），不是本文件的靶子。
    occupation: { occupied: false, holder: null, queued: 0 }, ...over,
  };
}

/** 回收站行：名字与序列号不同（门禁比的是 name，:562），彻底删除/恢复按钮只在这出现。 */
function dead(over: Partial<Row> = {}): Row {
  return device({ id: "d9", name: "Pixel6", serial: "192.168.9.99:5555",
    status: "recycled", last_state: null, ...over });
}

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

// ── fetch 层桩（client.ts:77 前缀 /api/v1；409 信封 {code,message,details} 在 client.ts:96-102
//    变成 ApiErr.code/.message/.details，adbDevices.tsx:396 就按 e.code === "in_use" 分流）──
interface Req { url: string; method: string; body?: string }
type Resp = { status: number; body: unknown };
const res = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
// seqAt 交出去必须是 **Response 形状**：直接给 {status, body} 时 client.ts:91 的
// `await res.json()` 会 TypeError → body 落 null、`res.ok` 是 undefined 走错误分支，
// 最后抛的 ApiErr 变成兜底的「请求失败」/`http_undefined`——409 的 in_use 分流就此失效，
// 测试会红得像是产品的问题。
const seqAt = (s: Resp[], i: number) => {
  const r = s[Math.min(i, s.length - 1)];
  return res(r.status, r.body);
};
const jso = (b: string | undefined) => JSON.parse(b ?? "{}") as Record<string, unknown>;

interface BackendOpts {
  items?: Row[];
  recycled?: Row[];
  occ?: Record<string, Partial<Occupation>>;
  listResp?: Resp[];
  testResp?: Resp[];
  reconnectResp?: Resp[];
  purgeResp?: Resp[];
  recycledResp?: Resp[];
  createResp?: Resp[];
  /** D413：详情腿（refreshOne 会 GET 单台）——不给桩就 throw「未 mock 的请求」。 */
  detailResp?: Resp;
  pairResp?: Resp[];
  refreshResp?: Resp[];
  /** 添加弹窗「扫描本机 ADB 设备」（本会话新增）：GET /adb-devices/discover 的响应。
   *  discover 是 silent 请求，失败时弹窗自己把原文转进 echo，测试给 200 正常形状即可。 */
  discoverResp?: Resp[];
}
function mockBackend(over: BackendOpts = {}): Req[] {
  const calls: Req[] = [];
  const n = { list: 0, recycled: 0, test: 0, reconnect: 0, purge: 0, create: 0, pair: 0, refresh: 0, discover: 0 };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (method === "GET" && url.includes("/adb-devices/discover?")) {
      // 每次都深拷贝：同引用反复交出会被 React 按同一性跳过（假绿）。discover 每次
      // 扫描都要重算（两次扫描之间设备可能变了），列表桩的现拷同款纪律。
      const one = over.discoverResp ?? [{ status: 200, body: { items: [] } }];
      const r = one[Math.min(n.discover, one.length - 1)];
      n.discover += 1;
      return res(r.status, JSON.parse(JSON.stringify(r.body)));
    }
    if (method === "GET" && url.includes("/adb-devices?")) {
      if (url.includes("recycled=true")) {
        return over.recycledResp ? seqAt(over.recycledResp, n.recycled++)
          : res(200, { items: over.recycled ?? [], next_cursor: null });
      }
      return over.listResp ? seqAt(over.listResp, n.list++)
        : res(200, { items: over.items ?? [], next_cursor: null });
    }
    const occ = url.match(/\/adb-devices\/([^/?]+)\/occupation/);
    if (method === "GET" && occ) {
      return res(200, { device_id: occ[1], occupied: false, holder: null, queued: 0,
        ...(over.occ?.[occ[1]] ?? {}) });
    }
    // D413 刷新地址要**排在本条之前**之外的顺序无关，但必须排在这两条 POST 之后不成问题：
    // 详情腿是 GET，动词已经分流。刻意放在 list/occupation 之后：那条 URL 形状最具体。
    const detail = url.match(/\/adb-devices\/([^/?]+)\?/);
    if (method === "GET" && detail) {
      // 必须过 res()：直接交 {status, body} 时 client.ts 的 `await res.json()` 会 TypeError，
      // refreshOne 的 catch 静默吞掉 ⇒ 卡片永远停在列表那一行，断言红得像产品没回填。
      return over.detailResp ? res(over.detailResp.status, over.detailResp.body)
        : res(200, device({ id: detail[1] }));
    }
    if (method === "POST" && url.endsWith("/test")) {
      return seqAt(over.testResp ?? [{ status: 200, body: { ok: true, connected: true,
        message: "默认回执" } }], n.test++);
    }
    if (method === "POST" && url.endsWith("/refresh-addr")) {
      return seqAt(over.refreshResp ?? [{ status: 200, body: {
        device: device(), source: "mdns", old_serial: "192.168.1.20:5555",
        new_serial: "192.168.1.20:5555", changed: false, lock_migrated: null,
        candidates: [], note: null } }], n.refresh++);
    }
    if (method === "POST" && url.endsWith("/reconnect")) {
      return seqAt(over.reconnectResp ?? [{ status: 200, body: device() }], n.reconnect++);
    }
    if (method === "POST" && url.endsWith("/purge")) {
      return seqAt(over.purgeResp ?? [{ status: 200, body: { ok: true } }], n.purge++);
    }
    if (method === "POST" && url.endsWith("/adb-devices/pair")) {
      return seqAt(over.pairResp ?? [{ status: 201, body: {
        device: device(), paired_addr: "192.168.1.20:39001", connect_addr: "192.168.1.20:38765",
        pair_text: "Successfully paired to 192.168.1.20:39001", session_saved: true } }], n.pair++);
    }
    if (method === "POST" && url.endsWith("/api/v1/adb-devices")) {
      return seqAt(over.createResp ?? [{ status: 201, body: device() }], n.create++);
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return calls;
}

const posts = (c: Req[], re: RegExp) => c.filter((x) => x.method === "POST" && re.test(x.url));
const listGets = (c: Req[]) => c.filter((x) => x.method === "GET" && x.url.includes("/adb-devices?"));

function renderPage() {
  // motion:false（ModuleTree.test.tsx:121 同款）：jsdom 里 rc-motion 不完成，弹窗开关断言会失真
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter><AdbDevicesPage /></MemoryRouter>
    </ConfigProvider>,
  );
}

/**
 * 卡片动作合并为「主操作 + ⋯」（2026-12-03 交互规范 §3）：次要动作先展开这张卡的菜单。
 * 与 adbDevices.test.tsx 的同名辅助一致（本文件只补这一处，断言一个字没动）。
 */
async function openCardMenu(cardId: string, expectId: string): Promise<void> {
  const more = await waitFor(() => {
    const el = screen.getByTestId("adb-device-card-" + cardId)
      .querySelector('[data-testid="adb-device-row-actions-more"]') as HTMLElement | null;
    if (!el) throw new Error("这张卡没有 ⋯ 菜单（无权限或身份不对）");
    return el;
  });
  fireEvent.click(more);
  await waitFor(() => expect(screen.getAllByTestId(expectId).length).toBeGreaterThan(0));
}

/**
 * 通路四选是 Segmented：label 不是可点元素，点它对应的 input
 * （同 adbDevices.test.tsx:633 的 pick 手法）。D412 与 D413 两组用例都要换档，放模块作用域。
 */
function pickTransport(label: string): void {
  const seg = screen.getByTestId("adb-device-add-transport");
  const input = Array.from(seg.querySelectorAll("input")).find((el) =>
    (el.closest("label")?.textContent ?? "").includes(label)) as HTMLInputElement | undefined;
  if (!input) throw new Error("通路选择里没有「" + label + "」");
  fireEvent.click(input);
}

/** 进回收站视图并点开 d9 的「彻底删除」弹窗。 */
async function openPurgeModal(): Promise<void> {
  fireEvent.click(await screen.findByTestId("adb-device-recycled"));
  // 回收站那一页到货后整批卡片会被换掉：等 d9 真在场再查钮，
  // 拿换掉之前那个节点点下去是空点（实测 isConnected=false、弹窗 0 个）。
  await waitFor(() => expect(screen.getByTestId("adb-device-card-d9")).not.toBeNull());
  // 彻底删除是危险项，收在 ⋯ 里（2026-12-03 §3.2：危险项不进主操作位）
  await openCardMenu("d9", "adb-device-purge");
  fireEvent.click(screen.getByTestId("adb-device-purge"));
  await screen.findByTestId("adb-device-purge-confirm");
}

beforeEach(() => {
  cleanup();
  // ⋯ 菜单是 body 上的 portal，antd 默认不销毁展开过的浮层：不清会串进下一用例。
  document.querySelectorAll(".ant-modal-root, .ant-dropdown").forEach((n) => n.remove());
  navSpy.mockClear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("彻底删除：逐字输名门禁（:464/:562/:574）", () => {
  it("空/错名/大小写差/首尾空格全部不放行；逐字相等才发 POST /purge，URL+body 逐字对 adb.ts", async () => {
    const calls = mockBackend({ items: [device()], recycled: [dead()] });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openPurgeModal();

    const ok = () => screen.getByTestId("adb-device-purge-ok") as HTMLButtonElement;
    const input = screen.getByTestId("adb-device-purge-confirm") as HTMLInputElement;
    const purgePosts = () => posts(calls, /\/api\/v1\/adb-devices\/d9\/purge$/);

    expect(ok().disabled).toBe(true); // 空输入：gate purgeName !== "Pixel6"
    for (const wrong of ["Pixel", "Pixel66", "pixel6", " Pixel6", "Pixel6 "]) {
      fireEvent.change(input, { target: { value: wrong } });
      expect(ok().disabled).toBe(true); // 大小写差/带空格都算不等（!== 严格比较）
      fireEvent.click(ok()); // disabled 的钮点了也不该发请求
      expect(purgePosts()).toHaveLength(0);
    }

    fireEvent.change(input, { target: { value: "Pixel6" } });
    await waitFor(() => expect(ok().disabled).toBe(false));
    fireEvent.click(ok());
    await waitFor(() => expect(purgePosts()).toHaveLength(1));
    expect(purgePosts()[0].url).toBe("/api/v1/adb-devices/d9/purge");
    // confirm_name 送的是设备本名；detach 没勾就是 false（adb.ts:111-113 的三字段）
    expect(jso(purgePosts()[0].body)).toEqual({
      project_id: "p1", confirm_name: "Pixel6", detach_referencing: false,
    });
    // 成功后重拉列表（load()，:394）
    await waitFor(() => expect(listGets(calls).filter((x) => x.url.includes("recycled=true")).length)
      .toBeGreaterThanOrEqual(2));
  });

  it("「释放引用」勾选（:577）进 payload：未勾 detach_referencing=false，勾上=true（两次 payload 不同）", async () => {
    const calls = mockBackend({ items: [device()], recycled: [dead()] });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openPurgeModal();
    const purgePosts = () => posts(calls, /\/api\/v1\/adb-devices\/d9\/purge$/);

    // 第一轮：不勾，逐字输名放行 → body.detach_referencing false
    fireEvent.change(screen.getByTestId("adb-device-purge-confirm"), { target: { value: "Pixel6" } });
    await waitFor(() => expect((screen.getByTestId("adb-device-purge-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("adb-device-purge-ok"));
    await waitFor(() => expect(purgePosts()).toHaveLength(1));
    expect(jso(purgePosts()[0].body).detach_referencing).toBe(false);

    // posts() 数的是「发出」：purge 响应落地（慢后端下晚到）才跑 submitPurge 的
    // setPurge(null)/setPurgeName("")/setDetach(false) 复位（:396），随后才 await load()
    // （:397）重拉回收站列表。不等它就在飞行中重开弹窗，迟到的复位会关掉重开的弹窗、
    // 把 detach/confirm 冲回初始（实测 cb.checked 断言正红在这）。门不能用重开前的
    // OK 按钮 ant-btn-loading：弹窗不 destroyOnClose，关着期间整棵子树不重渲染，
    // 类名冻在 LOADING 不掉（实测：purge 成功、busy 已 false 之后 700ms，关着的 OK 按钮
    // className 仍含 ant-btn-loading）——下面 :238 那条同款等待之所以有效，是因为它在
    // 重开之后、弹窗开着跑。
    // 用 GET 计数当门：recycled 列表第 2 次拉取的「发出」排在 :396 复位同一拍之后
    // （load() 同步派 fetch），数到它 = 复位必然已应用。下面 :238 保留——那钉的是
    // setPurging(false) 压轴（finally :404）在 load()（:397 连占用逐拉）全部落定后
    // 才释放 OK 的 loading，开着弹窗时类名如实更新，点击不被 rc-button 吞。
    await waitFor(() => expect(listGets(calls).filter((x) => x.url.includes("recycled=true")).length)
      .toBeGreaterThanOrEqual(2));

    // 第二轮：重新开弹窗（成功后 submitPurge 把 name/detach 复位，:393）→ 勾选 → true
    fireEvent.click(await screen.findByTestId("adb-device-purge"));
    await screen.findByTestId("adb-device-purge-confirm");
    const cb = screen.getByTestId("adb-device-purge-detach") as HTMLInputElement;
    expect(cb.checked).toBe(false); // 复位断言：上一轮没带过来
    fireEvent.click(cb);
    expect(cb.checked).toBe(true);
    fireEvent.change(screen.getByTestId("adb-device-purge-confirm"), { target: { value: "Pixel6" } });
    await waitFor(() => expect((screen.getByTestId("adb-device-purge-ok") as HTMLButtonElement).disabled).toBe(false));
    // 第一次 submitPurge（:390-405）的 setPurging(false) 在 finally，要等 :397 的 await load()
    // 连占用逐拉都跑完才释放；这段窗口里 OK 挂着 ant-btn-loading，rc-button 直接吞点击
    // （满载实测：第二次 click 空点，POST 停在 1）。等上一提交真正落定再按。
    await waitFor(() => expect(screen.getByTestId("adb-device-purge-ok").className).not.toContain("ant-btn-loading"));
    fireEvent.click(screen.getByTestId("adb-device-purge-ok"));
    await waitFor(() => expect(purgePosts()).toHaveLength(2));
    expect(jso(purgePosts()[1].body).detach_referencing).toBe(true);
    // 勾选只改 detach 这一个字段，confirm_name/URL 不变
    expect(jso(purgePosts()[1].body)).toEqual({
      project_id: "p1", confirm_name: "Pixel6", detach_referencing: true,
    });
  });
});

describe("purge 被引用硬拦（409 in_use → :588/:595 点名每一条）", () => {
  it("referring_cases 三条 → 恰好三个 adb-purge-block-case，名字逐个对上，一条不藏", async () => {
    const cases = [
      { id: "c1", name: "登录成功链路" },
      { id: "c2", name: "下单-退款" },
      { id: "c3", name: "扫码支付冒烟" },
    ];
    const calls = mockBackend({
      items: [device()], recycled: [dead()],
      purgeResp: [{ status: 409, body: {
        code: "in_use", message: "仍被 3 条用例设为默认设备",
        details: { device_id: "d9", referring_cases: cases },
      } }],
    });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openPurgeModal();
    fireEvent.change(screen.getByTestId("adb-device-purge-confirm"), { target: { value: "Pixel6" } });
    await waitFor(() => expect((screen.getByTestId("adb-device-purge-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("adb-device-purge-ok"));

    const block = await screen.findByTestId("adb-purge-block");
    const items = screen.getAllByTestId("adb-purge-block-case");
    expect(items).toHaveLength(3); // 「一条都不藏」：数量
    expect(items.map((li) => li.textContent)).toEqual(["登录成功链路", "下单-退款", "扫码支付冒烟"]); // 名字+顺序
    expect(block.textContent).toContain("Pixel6");
    expect(block.textContent).toContain("被 3 条 ADB 用例设为 default_device"); // 计数与文案同屏
    expect(posts(calls, /\/purge$/)).toHaveLength(1); // 只试了一次，没有自动重试

    // 被拦后 purge 弹窗状态复位（:399 setPurgeName("")/setDetach(false)）：重开是空名未勾。
    // 「关掉」不能断 toBeNull：antd Modal 不 destroyOnClose，关后 wrap 只是 display:none
    // （同 SceneEditor.test.tsx:59 记过的坑）——按同一口径判「看不见」。
    const blockGone = () => {
      const wrap = screen.queryByTestId("adb-purge-block")
        ?.closest(".ant-modal-wrap") as HTMLElement | null;
      return wrap === null || wrap.style.display === "none";
    };
    fireEvent.click(await screen.findByTestId("adb-purge-block-ok"));
    await waitFor(() => expect(blockGone()).toBe(true));
    fireEvent.click(screen.getByTestId("adb-device-purge"));
    await screen.findByTestId("adb-device-purge-confirm");
    expect((screen.getByTestId("adb-device-purge-confirm") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("adb-device-purge-detach") as HTMLInputElement).checked).toBe(false);
  });

  it("L-1：点名的每一条各自带一条去用例详情的链接；无 adb:case:read 时退成纯文本", async () => {
    // 这条拦截的全部价值是「带你去把引用改掉」。只点名不指路，用户得回用例列表按名字搜
    // ——名字不唯一，那是「大概能找到」冒充「就是这一条」。
    // 链接走 shared/subjectRoute.ts 的前缀（手抄 `/adb/cases/` 拼错一次就是一次静默 404），
    // 哈希路由要求 href 带 `#` 前缀（app.tsx createHashRouter）：写 `href="/adb/cases/c1"`
    // 在页内点击会走整页跳转，jsdom 里不报错、真浏览器里丢状态——所以两向都钉。
    // 无读位时**不渲染链接**（不是置灰、也不是画一条必吃 403 的假门），但名字必须还在：
    // 这条拦截说的 facts 与有没有用例读位无关。
    const cases = [
      { id: "c1", name: "登录成功链路" },
      { id: "c2", name: "下单-退款" },
    ];
    const block409 = { status: 409, body: {
      code: "in_use", message: "仍被 2 条用例设为默认设备",
      details: { device_id: "d9", referring_cases: cases },
    } };

    // ① 有用例读位 → 两条都是链接，且是哈希链接
    mockBackend({ items: [device()], recycled: [dead()], purgeResp: [block409] });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openPurgeModal();
    fireEvent.change(screen.getByTestId("adb-device-purge-confirm"), { target: { value: "Pixel6" } });
    await waitFor(() => expect((screen.getByTestId("adb-device-purge-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("adb-device-purge-ok"));
    await screen.findByTestId("adb-purge-block");
    const links = screen.getAllByTestId("adb-purge-block-case")
      .map((li) => li.querySelector("a")) as HTMLAnchorElement[];
    expect(links.map((a) => a?.getAttribute("href")))
      .toEqual(["#/adb/cases/c1", "#/adb/cases/c2"]);
    expect(links[0]?.textContent).toBe("登录成功链路"); // 链接文字是用例名，不是 id

    // ② 没有 adb:case:read（保留设备删除位，所以拦截照样弹）→ 零链接、名字一条不藏
    cleanup();
    useAuth.setState({
      project: { ...PROJECT, my_perms: ["adb:device:read", "adb:device:delete"] },
    });
    mockBackend({ items: [device()], recycled: [dead()], purgeResp: [block409] });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openPurgeModal();
    fireEvent.change(screen.getByTestId("adb-device-purge-confirm"), { target: { value: "Pixel6" } });
    await waitFor(() => expect((screen.getByTestId("adb-device-purge-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("adb-device-purge-ok"));
    await screen.findByTestId("adb-purge-block");
    const items = screen.getAllByTestId("adb-purge-block-case");
    expect(items.map((li) => li.querySelector("a"))).toEqual([null, null]);
    expect(items.map((li) => li.textContent)).toEqual(["登录成功链路", "下单-退款"]);
  });
});

describe("adb 原话直出（:146 EchoBlock，不翻译不改写）", () => {
  it("重连失败：弹窗标题是「重连失败：<设备名>」，<pre> 内容逐字节等于 adb 原话", async () => {
    const RAW = "adb: device offline\nerror: cannot connect to 192.168.1.20:5555\n"
      + "* daemon not running; starting now at tcp:5037";
    mockBackend({
      items: [device()],
      reconnectResp: [{ status: 422, body: { code: "connect_failed", message: RAW } }],
    });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    // 重连收在 ⋯ 里（2026-12-03 §3：一张卡两个点击目标）
    await openCardMenu("d1", "adb-device-reconnect");
    fireEvent.click(screen.getByTestId("adb-device-reconnect"));

    await screen.findByTestId("adb-echo-text");
    // 原话按字节进 <pre>：换行、星号、英文原样，不 paraphrase
    expect(screen.getByTestId("adb-echo-text").textContent).toBe(RAW);
    expect(screen.getByTestId("adb-echo-text").textContent).toContain("adb: device offline");
    expect(screen.getByText("重连失败：Pixel6")).not.toBeNull();
    // 说明文案自己也说「未做翻译或改写」
    expect(document.body.textContent).toContain("未做翻译或改写");
  });
});

describe("测试连接回执（:157 adb-test-result / :169 adb-test-shot）", () => {
  const cardTestBtn = async () => {
    const card = await screen.findByTestId("adb-device-card-d1");
    return card.querySelector('[data-testid="adb-device-test"]') as HTMLElement;
  };

  it("ok=false：error Alert 带 adb 原话，且没有截图 img", async () => {
    const failMsg = "adb connect 192.168.1.20:5555 失败: unable to connect to daemon";
    mockBackend({ items: [device()], testResp: [{ status: 200, body: {
      ok: false, connected: false, message: failMsg,
    } }] });
    renderPage();
    fireEvent.click(await cardTestBtn());

    const box = await screen.findByTestId("adb-test-result");
    expect(box.querySelector(".ant-alert")!.className).toContain("ant-alert-error");
    expect(box.querySelector(".ant-alert-message")!.textContent).toBe(failMsg);
    expect(screen.queryByTestId("adb-test-shot")).toBeNull();
    expect(box.textContent).toContain("以上是 adb 的原始输出（未翻译未改写）");
  });

  it("ok=true 带 screenshot_b64：恰好一张 adb-test-shot，src 是 data:image/png;base64, 前缀", async () => {
    mockBackend({ items: [device()], testResp: [{ status: 200, body: {
      ok: true, connected: true, message: "连接成功", model: "Pixel 6", os_version: "13",
      screenshot_b64: "iVBORw0KGgoAAAANSUhEUg==",
    } }] });
    renderPage();
    fireEvent.click(await cardTestBtn());

    await screen.findByTestId("adb-test-result");
    const shots = screen.getAllByTestId("adb-test-shot");
    expect(shots).toHaveLength(1);
    expect((shots[0] as HTMLImageElement).src)
      .toBe("data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==");
    expect(screen.getByTestId("adb-test-result").textContent).toContain("机型 Pixel 6 · 系统 13");
  });

  it("ok=true 无 screenshot_b64：画「这次没截到图」，没有 img", async () => {
    mockBackend({ items: [device()], testResp: [{ status: 200, body: {
      ok: true, connected: true, message: "连接成功", screenshot_b64: null,
    } }] });
    renderPage();
    fireEvent.click(await cardTestBtn());

    const box = await screen.findByTestId("adb-test-result");
    expect(box.textContent).toContain("这次没截到图（screencap 未回 PNG 字节）。");
    expect(screen.queryByTestId("adb-test-shot")).toBeNull();
  });

  // D410：auth_hint（我们给的那句话）与 adb 原话分两格渲染，且 USB 设备不配网络排错话。
  // 两条互为阴阳：只有正例的话，「USB 也念一遍 5555」这种错没人拦；只有反例的话，
  // 「hint 永远不渲染」也能绿。
  it("ok=false 带 auth_hint：授权指引单独一格（adb-test-hint），原话仍在 Alert 里", async () => {
    const failMsg = "adb connect 192.168.1.20:5555 失败: device unauthorized";
    mockBackend({ items: [device()], testResp: [{ status: 200, body: {
      ok: false, connected: false, message: failMsg, transport: "tcpip",
      auth_state: "unauthorized", error_kind: "auth",
      auth_hint: "设备未授权：点亮屏幕，在「允许 USB 调试」上点允许",
    } }] });
    renderPage();
    fireEvent.click(await cardTestBtn());

    const box = await screen.findByTestId("adb-test-result");
    const hint = await screen.findByTestId("adb-test-hint");
    expect(hint.textContent).toContain("允许 USB 调试");
    // 两格各说各话：Alert 主消息是 adb 的原话，hint 里不含原话字节
    expect(box.querySelector(".ant-alert-message")!.textContent).toBe(failMsg);
    expect(hint.textContent).not.toContain("adb connect");
    // 网络通路才给「常见原因」段
    expect(box.textContent).toContain("5555 端口未开无线调试");
  });

  it("ok=false 且 transport=usb：不再念「先跑 adb connect / 5555」那段网络指引", async () => {
    mockBackend({ items: [device({ connect_type: "usb" })], testResp: [{ status: 200, body: {
      ok: false, connected: false, message: "adb: device offline", transport: "usb",
      auth_state: "offline", error_kind: "connection",
      auth_hint: "设备离线：先重连（USB 用 adb reconnect，网络通路断开再连）",
    } }] });
    renderPage();
    fireEvent.click(await cardTestBtn());

    const box = await screen.findByTestId("adb-test-result");
    expect(box.textContent).not.toContain("5555 端口未开无线调试");
    expect(box.textContent).toContain("这台设备走 USB 线，不经 adb connect。");
    // USB 也照样给那句能照着做的话（离线 ≠ 只能干看着）
    expect((await screen.findByTestId("adb-test-hint")).textContent).toContain("adb reconnect");
  });

  it("ok=false 但后端没给 auth_hint：不渲染空的 adb-test-hint 盒子", async () => {
    mockBackend({ items: [device()], testResp: [{ status: 200, body: {
      ok: false, connected: false, message: "failed to get screenshot", auth_hint: null,
    } }] });
    renderPage();
    fireEvent.click(await cardTestBtn());
    await screen.findByTestId("adb-test-result");
    expect(screen.queryByTestId("adb-test-hint")).toBeNull();
  });
});

describe("刷新与加载失败（:505/:516）", () => {
  it("点「刷新」→ list GET 计数 +1 且用的是同一个 URL", async () => {
    const calls = mockBackend({ items: [device()] });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    expect(listGets(calls)).toHaveLength(1);

    fireEvent.click(screen.getByTestId("adb-device-reload"));
    await waitFor(() => expect(listGets(calls)).toHaveLength(2));
    // 同 URL 重拉（project_id+size 一个字符没变），不是拍了个别的端点
    expect(listGets(calls)[1].url).toBe(listGets(calls)[0].url);
    expect(listGets(calls)[0].url).toContain("/api/v1/adb-devices?");
  });

  it("列表 500：Alert 原样带后端 message，且刻意没有 ×（关不掉是设计）", async () => {
    mockBackend({ listResp: [{ status: 500, body: {
      code: "db_down", message: "数据库连接池耗尽（内部错误码 0x5f3759df）",
    } }] });
    renderPage();
    const alert = await screen.findByTestId("adb-device-load-error");
    expect(alert.textContent).toContain("设备列表加载失败");
    // 描述位是 EchoBlock：后端 message 原话逐字进 <pre>
    expect(screen.getByTestId("adb-echo-text").textContent)
      .toBe("数据库连接池耗尽（内部错误码 0x5f3759df）");

    // 不给 closable：脚注与空卡墙都读同一个 loadError，加个 × 就是给用户一个
    // 「把故障擦成实测零台」的按钮——关掉后墙上会画「还没有设备」+「共 0 台」。
    // 要它消失只有刷新成功一条路（同 reportDetail.tsx:346「报告没取到」不 closable）。
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
    expect(document.body.textContent).toContain("本次设备列表加载失败，本行计数不作数");
    expect(screen.queryByTestId("adb-device-empty")).toBeNull();
  });
});

describe("添加设备公开开关 + 通路提交（D412-a：connect_type 不再由前端发）", () => {
  it("开关默认开；关掉提交 body.project_public=false；body 带 transport 且**不带** connect_type", async () => {
    const calls = mockBackend({ items: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));

    const sw = screen.getByTestId("adb-device-public");
    expect(sw.getAttribute("aria-checked")).toBe("true"); // 初值 useState(true)，:194
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("false");

    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "新机甲" } });
    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: " 192.168.9.9:38765 " } });
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(1));
    // D412-a：这一格**没有** connect_type 键——它是 transport 的投影，后端缺省为 None 才
    // 表达「没表态」。用 toEqual（不是 objectContaining）正是关键：多出 connect_type 就红，
    // 那会让 transport=usb 的请求被前端自己的缺省判成自相矛盾（后端 device_services.py 的 422）。
    expect(jso(posts(calls, /\/api\/v1\/adb-devices$/)[0].body)).toEqual({
      project_id: "p1", name: "新机甲", serial: "192.168.9.9:38765",
      transport: "wireless_tls", wifi_addr: null, enabled: true, project_public: false,
    });

    // 成功后 submit 复位 pub=true（:209）→ 重开弹窗开关回到开，直接再提交 → true。
    // 但 posts() 数的是「发出」：create 响应落地（慢后端下晚到）才跑 submit 的
    // setName("")/setSerial("")/setPub(true) 复位（:209），随后 onClose()（:210）、
    // await onCreated()（:211 = load 重拉列表）——不等它就重开，迟到的复位会把刚
    // 填的名字/序列号清空、开关冲回 true（实测 sw2 aria-checked 断言正红在这）。
    // 门不能用 OK 按钮 ant-btn-loading：弹窗不 destroyOnClose，关着期间整棵子树不
    // 重渲染，类名冻在 LOADING 不掉（实测：create 成功、busy 已 false 之后 700ms，关着的
    // OK 按钮 className 仍含 ant-btn-loading）——下面 :442 那条同款等待有效，是因为它在
    // 重开之后、弹窗开着跑。
    // 用 GET 计数当门：list 第 2 次拉取的「发出」排在 :209 复位同一拍之后（load()
    // 同步派 fetch），数到它 = 复位必然已应用。:424 保留——那钉的是 setBusy(false)
    // （finally :214，压在 await onCreated :211 之后）真正释放，点击不被 rc-button 吞。
    await waitFor(() => expect(listGets(calls).length).toBeGreaterThanOrEqual(2));
    fireEvent.click(await screen.findByTestId("adb-device-add"));
    const sw2 = await screen.findByTestId("adb-device-public");
    expect(sw2.getAttribute("aria-checked")).toBe("true");
    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "新机乙" } });
    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: "192.168.9.10:5555" } });
    // 同 purge 那条的机制：submit（:198-215）的 setBusy(false) 排在 await onCreated()
    // （:211 → load 重拉列表）之后，第一次 create 落定前 add-ok 一直 ant-btn-loading，
    // 点下去被 rc-button 吞掉（满载实测 POST 停在 1）。等 busy 真正释放再提交。
    await waitFor(() => expect(screen.getByTestId("adb-device-add-ok").className).not.toContain("ant-btn-loading"));
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(2));
    expect(jso(posts(calls, /\/api\/v1\/adb-devices$/)[1].body).project_public).toBe(true);
  });
});

describe("添加弹窗的通路四选（D412-a §8 分通路表单）", () => {
  it("四选齐且顺序稳定；缺省是无线调试存地址；换通路时 serial 占位与动词说明跟着换", async () => {
    mockBackend({ items: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));

    const seg = screen.getByTestId("adb-device-add-transport");
    const opts = Array.from(seg.querySelectorAll(".ant-segmented-item-label")).map((n) => n.textContent);
    expect(opts).toEqual(["无线调试 · 存地址", "无线调试 · 自动发现", "网络 adb tcpip", "USB 线"]);

    const serialInput = screen.getByTestId("adb-device-add-serial") as HTMLInputElement;
    expect(serialInput.placeholder).toContain("配对后设备屏幕");

    // D412 的口径：serial 的取值域跟着通路变（§4.1），所以占位必须跟着换。
    // 「WiFi 地址 ip:port」在 USB 格是假话——USB 的 serial 是不含冒号的串号。
    pickTransport("USB 线");
    expect(serialInput.placeholder).toContain("设备串号");
    expect(serialInput.placeholder).not.toContain("ip:port");
    const hint = screen.getByTestId("adb-device-add-verify-hint").textContent ?? "";
    expect(hint).toContain("不发 connect");
    // 阳性对照（同命名空间）：同一谓词在 tcpip 格必须是红的，否则「不含 connect」只是恒真。
    pickTransport("网络 adb tcpip");
    expect(screen.getByTestId("adb-device-add-verify-hint").textContent ?? "").toContain("adb connect");
    // D14 的封锁话术必须整页绝迹（本仓「已翻案的旧口径留在话里」出现过不止一次）。
    // 阳性对照＝同一块里那句活着的口径确实在渲染——否则 not.toContain 数的是空文本。
    expect(document.body.textContent).toContain("连不上不会入库");
    expect(document.body.textContent).not.toContain("一期不开放");
  });

  it("选 USB 提交：body 带 transport=usb 且无 connect_type；必填提示跟着通路说人话", async () => {
    const calls = mockBackend({ items: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));

    // 阴性腿先跑：空 serial 点确定必须**不发请求**，且提示不能是「WiFi 地址必填」
    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "USB机" } });
    pickTransport("USB 线");
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(document.body.textContent).toContain("设备串号必填"));
    expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(0);

    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: "R58N123ABC" } });
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(1));
    expect(jso(posts(calls, /\/api\/v1\/adb-devices$/)[0].body)).toEqual({
      project_id: "p1", name: "USB机", serial: "R58N123ABC",
      transport: "usb", wifi_addr: null, enabled: true, project_public: true,
    });
  });
});

// ── 添加弹窗「扫描本机 ADB 设备」回填（本会话）：──────────────────────────────
// 后端零改动（复用 D403 discover/import）。点「扫描」→ 弹窗内出未登记可连的设备清单 →
// 选一台回填 name（仅当名字还没填）/ serial / transport（跟 suggested_transport，不跟人
// 手选——拿 USB 串号去 tcpip connect 必失败，D412-b）。已登记 / 未授权离线禁选：「连不了」
// 不画成「没有」。失败回执与手输同口径：echo 原样回显（复用 failureText/EchoBlock）。
function discoverItem(over: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = {
    serial: "192.168.1.20:38765", source: "enumerated", auth_state: "ready",
    raw_state: null, model: "Pixel 6", transport_id: null, hw_serial: "R58N123ABC",
    host: "192.168.1.20", port: 38765, mdns_service: null,
    suggested_transport: "wireless_tls", suggested_name: "Pixel 6",
    registered_device_id: null, registered_recycled: false,
    likely_same_host_device_id: null, likely_same_host_serial: null,
    connectable: true, note: "",
  };
  return { ...base, ...over };
}

describe("添加弹窗「扫描本机 ADB 设备」回填", () => {
  it("扫描 → 选未登记可连的行：name（名字未填时）/ serial / transport 一起回填，提交 body 三者齐全；已登记行禁选", async () => {
    const calls = mockBackend({
      items: [],
      discoverResp: [{ status: 200, body: { items: [
        discoverItem({}),
        discoverItem({
          serial: "192.168.1.21:5555", suggested_transport: "tcpip",
          suggested_name: "OnePlus 12", model: "OnePlus 12", connectable: true,
        }),
        // 已登记：置灰禁选（进弹窗清单但不可点），与「未授权离线」是同一档禁选
        discoverItem({
          serial: "192.168.1.22:5555", suggested_transport: "tcpip",
          suggested_name: "已登记的机器", registered_device_id: "d-reg", registered_recycled: false,
        }),
        // 未授权/离线：可连性为 false，note 给原因（"unauthorized"）——禁选但如实列出
        discoverItem({
          serial: "192.168.1.23:5555", suggested_transport: "tcpip",
          suggested_name: "没授权的机器", connectable: false, note: "unauthorized: 去设备上点允许",
        }),
      ] } }],
    });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));
    fireEvent.click(screen.getByTestId("adb-device-add-scan"));

    // 弹窗内清单：四行都在（含 suggested_transport/suggested_name 的投影）
    const row2 = await screen.findByTestId("adb-device-scan-item-192.168.1.21:5555");
    expect(row2.textContent).toContain("OnePlus 12");
    expect(row2.textContent).toContain("网络 adb tcpip");
    expect(screen.getByTestId("adb-device-scan-item-192.168.1.20:38765").textContent).toContain("Pixel 6");

    // 已登记 / 未授权离线：禁选（button disabled）+ 原因在行里
    const reg = screen.getByTestId("adb-device-scan-item-192.168.1.22:5555");
    expect((reg as HTMLButtonElement).disabled).toBe(true);
    expect(reg.textContent).toContain("已登记");
    const noAuth = screen.getByTestId("adb-device-scan-item-192.168.1.23:5555");
    expect((noAuth as HTMLButtonElement).disabled).toBe(true);
    expect(noAuth.textContent).toContain("unauthorized");

    // 名字还没填 → 点 tcpip 那一行，name+serial+transport 一起回填
    fireEvent.click(row2);
    expect((screen.getByTestId("adb-device-name") as HTMLInputElement).value).toBe("OnePlus 12");
    expect((screen.getByTestId("adb-device-add-serial") as HTMLInputElement).value).toBe("192.168.1.21:5555");
    // transport 跟 suggested_transport（Segmented 舛选文本；点 tcpip 行必须从缺省
    // wireless_tls 切到 tcpip，否则「transport 跟着回填」就是恒真的）
    const seg = screen.getByTestId("adb-device-add-transport");
    const sel = seg.querySelector(".ant-segmented-item-selected")?.textContent ?? "";
    expect(sel).toContain("网络 adb tcpip");

    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(1));
    expect(jso(posts(calls, /\/api\/v1\/adb-devices$/)[0].body)).toEqual({
      project_id: "p1", name: "OnePlus 12", serial: "192.168.1.21:5555",
      transport: "tcpip", wifi_addr: null, enabled: true, project_public: true,
    });
  });

  it("名字已经手输了：扫描回填只填 serial/transport，不覆盖名字", async () => {
    const calls = mockBackend({
      items: [],
      discoverResp: [{ status: 200, body: { items: [discoverItem({
        serial: "192.168.1.21:5555", suggested_transport: "tcpip", suggested_name: "OnePlus 12",
      })] } }],
    });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));
    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "我的机器" } });
    fireEvent.click(screen.getByTestId("adb-device-add-scan"));
    fireEvent.click(await screen.findByTestId("adb-device-scan-item-192.168.1.21:5555"));

    expect((screen.getByTestId("adb-device-name") as HTMLInputElement).value).toBe("我的机器");
    expect((screen.getByTestId("adb-device-add-serial") as HTMLInputElement).value).toBe("192.168.1.21:5555");
    // 名字已被尊重 → 提交 body 用「我的机器」，不用 suggested_name
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(1));
    expect(jso(posts(calls, /\/api\/v1\/adb-devices$/)[0].body).name).toBe("我的机器");
  });

  it("扫描失败 422：弹窗不关、adb 原话逐字进 echo（回头手输的路子还在）", async () => {
    mockBackend({
      items: [],
      discoverResp: [{ status: 422, body: { code: "adb_missing", message: "adb: 不是有效命令（安装指引）" } }],
    });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));
    fireEvent.click(screen.getByTestId("adb-device-add-scan"));

    // 回执原样进 echo（复用 EchoBlock），弹窗还开着（手输格子仍在）
    await waitFor(() => expect(screen.getByTestId("adb-device-add-echo").textContent)
      .toContain("adb: 不是有效命令"));
    expect(screen.getByTestId("adb-device-name")).not.toBeNull();
    expect(screen.getByTestId("adb-device-add-serial")).not.toBeNull();
  });
});

describe("卡片名称标签（:418 adb-device-name-label）", () => {
  it("每卡渲染 name；名 ≠ 序列号的设备标签是名字，序列号只出现在序列号行", async () => {
    mockBackend({ items: [
      device(),
      device({ id: "d7", name: "测试机乙", serial: "10.0.0.9:5555", wifi_addr: null }),
    ] });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await screen.findByTestId("adb-device-card-d7");

    const labels = screen.getAllByTestId("adb-device-name-label").map((n) => n.textContent);
    expect(labels).toEqual(["Pixel6", "测试机乙"]);
    // 名字标签绝不用序列号顶名
    expect(labels).not.toContain("10.0.0.9:5555");
    // 序列号在 serial 行如实出现（wifi_addr 为 null 时回落到 serial）
    const serials = screen.getAllByTestId("adb-device-serial").map((n) => n.textContent);
    expect(serials).toEqual(["192.168.1.20", "10.0.0.9:5555"]);
  });
});

describe("添加弹窗的配对分路（D413 §8：填了配对两格才走 pair）", () => {
  it("填了配对码：发 POST /adb-devices/pair 且 body 逐字；没填仍走 create（两条通路各说各话）", async () => {
    const calls = mockBackend({ items: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));

    // 阳性对照先跑：同一段代码不填配对两格必须走 create——否则下面的 pair 断言
    // 可能只是「任何提交都打到 pair」。
    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "已配对机" } });
    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: "192.168.1.20:38765" } });
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/api\/v1\/adb-devices$/)).toHaveLength(1));
    expect(posts(calls, /\/adb-devices\/pair$/)).toHaveLength(0);

    // 等第 2 次列表拉取发出（= 上一轮 submit 的复位已应用，见上面那条用例的长注释）
    await waitFor(() => expect(listGets(calls).length).toBeGreaterThanOrEqual(2));
    fireEvent.click(await screen.findByTestId("adb-device-add"));
    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "新配的一台" } });
    fireEvent.change(screen.getByTestId("adb-device-add-pair-addr"), { target: { value: "192.168.1.20:39001" } });
    fireEvent.change(screen.getByTestId("adb-device-add-pair-code"), { target: { value: "246813" } });
    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: "192.168.1.20:38765" } });
    // 按钮文案跟着分路变：这一趟真会 adb pair，写「测试连接并添加」是少说一件事
    expect((screen.getByTestId("adb-device-add-ok") as HTMLButtonElement).textContent).toContain("配对");
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(posts(calls, /\/adb-devices\/pair$/)).toHaveLength(1));
    // toEqual 而非 objectContaining：多出 serial/connect_type 就红——pair 入参里没有这两把旧尺
    expect(jso(posts(calls, /\/adb-devices\/pair$/)[0].body)).toEqual({
      project_id: "p1", name: "新配的一台", pair_addr: "192.168.1.20:39001", pair_code: "246813",
      connect_addr: "192.168.1.20:38765", transport: "wireless_tls", enabled: true, project_public: true,
    });
  });

  it("只填一半 = 不发请求；非无线存地址通路根本没有配对格（画饼的输入框比缺框更坏）", async () => {
    const calls = mockBackend({ items: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));

    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "半台" } });
    fireEvent.change(screen.getByTestId("adb-device-add-pair-addr"), { target: { value: "192.168.1.20:39001" } });
    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: "192.168.1.20:38765" } });
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));
    await waitFor(() => expect(document.body.textContent).toContain("要一起填"));
    expect(posts(calls, /adb-devices/)).toHaveLength(0);

    // 换到 USB：配对两格整块消失。判别句「这条在什么输入下会红？」——
    // 只要配对输入框改成常驻，这条立刻红（USB 根本没有配对码这件事）。
    pickTransport("USB 线");
    expect(screen.queryByTestId("adb-device-add-pair-code")).toBeNull();
    expect(screen.queryByTestId("adb-device-add-pair-addr")).toBeNull();
    // 阳性对照（同命名空间）：切回无线存地址两格必须回来，否则上面的 null 是恒真
    pickTransport("存地址");
    expect(screen.getByTestId("adb-device-add-pair-code")).not.toBeNull();
  });

  it("pair 422：refresh_hint 排在 adb 原话前面、弹窗不关、原话一个字不删", async () => {
    const RAW = "adb.exe: device not found\nerror: protocol fault (could not read status length)";
    mockBackend({ items: [], pairResp: [{ status: 422, body: {
      code: "connect_failed", message: RAW,
      details: { paired: true, pair_addr: "192.168.1.20:39001",
        refresh_hint: "配对已成功，只是没连上：把连接地址改对再提交一次即可建档" },
    } }] });
    renderPage();
    fireEvent.click(await screen.findByTestId("adb-device-add"));
    fireEvent.change(screen.getByTestId("adb-device-name"), { target: { value: "漂移机" } });
    fireEvent.change(screen.getByTestId("adb-device-add-pair-addr"), { target: { value: "192.168.1.20:39001" } });
    fireEvent.change(screen.getByTestId("adb-device-add-pair-code"), { target: { value: "111222" } });
    fireEvent.change(screen.getByTestId("adb-device-add-serial"), { target: { value: "192.168.1.20:40000" } });
    fireEvent.click(screen.getByTestId("adb-device-add-ok"));

    const echo = await screen.findByTestId("adb-device-add-echo");
    const text = echo.textContent ?? "";
    expect(text).toContain(RAW); // 原话逐字节进 <pre>（§9 规则 2）
    expect(text).toContain("配对已成功，只是没连上");
    // 顺序即口径：先给人能照做的动作，再给证据。反了就红。
    expect(text.indexOf("配对已成功")).toBeLessThan(text.indexOf("adb.exe:"));
    // 弹窗不关且值还在（还要改连接地址重交）——只查 ok 按钮存在证不了「值没被清」
    expect((screen.getByTestId("adb-device-add-serial") as HTMLInputElement).value)
      .toBe("192.168.1.20:40000");
    expect((screen.getByTestId("adb-device-add-pair-code") as HTMLInputElement).value).toBe("111222");
  });
});

describe("卡片「刷新地址」入口（D413：只在会端口漂移的两档出现）", () => {
  /**
   * 只渲染这一台设备 → 展开它的 ⋯ 菜单 → 返回这份菜单里的动作 testId 集合。
   *
   * 为什么一次只挂一张卡：⋯ 菜单是 body 上的 portal，antd 默认不销毁收起的浮层，
   * 同一页展开过两张卡的菜单后 DOM 里同时挂着两份，而 jsdom 里**分不出哪份是收起的**
   * （实测两份都是 `display:block`、无 `hidden` 属性、无 `ant-dropdown-hidden`）。
   * 整页 querySelectorAll 因此会把「tcpip 那份」算进「USB 那份」的阴性分母里。
   * 一次一张卡 ⇒ 菜单恰好一份，阴性断言数的就是这张卡自己的菜单；
   * 「重连」在（所有非回收站卡都有）钉住这份菜单确实渲染了，不是数空气。
   */
  async function cardMenuTestIds(row: Row): Promise<string[]> {
    cleanup();
    mockBackend({ items: [row] });
    renderPage();
    const more = await waitFor(() => {
      const el = screen.getByTestId("adb-device-card-" + row.id)
        .querySelector('[data-testid="adb-device-row-actions-more"]') as HTMLElement | null;
      if (!el) throw new Error("这张卡没有 ⋯ 菜单");
      return el;
    });
    fireEvent.click(more);
    await waitFor(() => expect(document.querySelectorAll(".ant-dropdown")).toHaveLength(1));
    const menu = document.querySelector(".ant-dropdown") as HTMLElement;
    const ids = Array.from(menu.querySelectorAll("[data-testid]"))
      .map((n) => n.getAttribute("data-testid") ?? "");
    expect(ids).toContain("adb-device-reconnect");
    return ids;
  }

  it("wireless_tls 卡有这一枚；changed=true 时点名 old→new 并单独刷新这一台", async () => {
    const calls = mockBackend({
      items: [device({ transport: "wireless_tls" })],
      // 详情腿回的是**回填之后**的档案（wifi_addr 置 null 让 serial 行走 serial，
      // 否则卡片显示的是旧的 wifi_addr 主机名，断言就量不到新地址）
      detailResp: { status: 200, body: device({ transport: "wireless_tls", serial: "192.168.1.20:41000", wifi_addr: null }) },
      refreshResp: [{ status: 200, body: {
        device: device({ serial: "192.168.1.20:41000", transport: "wireless_tls" }),
        source: "usb_tls_port", old_serial: "192.168.1.20:5555", new_serial: "192.168.1.20:41000",
        changed: true, lock_migrated: true, candidates: ["192.168.1.20:41000"], note: null } }],
    });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openCardMenu("d1", "adb-device-refresh-addr");
    fireEvent.click(screen.getByTestId("adb-device-refresh-addr"));
    await waitFor(() => expect(posts(calls, /\/adb-devices\/d1\/refresh-addr$/)).toHaveLength(1));
    // 没手填地址 ⇒ new_addr 显式 null（不是缺键）：后端把「手填兜底」表达成 None
    expect(jso(posts(calls, /\/adb-devices\/d1\/refresh-addr$/)[0].body))
      .toEqual({ project_id: "p1", new_addr: null });
    // 卡片本身换成新地址（= refreshOne 的详情腿真写回了这一行），回执点名 old → new
    await waitFor(() => expect(screen.getByTestId("adb-device-serial").textContent)
      .toBe("192.168.1.20:41000"));
    await waitFor(() => expect(document.body.textContent)
      .toContain("192.168.1.20:5555 → 192.168.1.20:41000"));
    // 整墙不重刷：回填只走单台详情腿，列表分页请求仍只有进来那一次
    expect(listGets(calls)).toHaveLength(1);
  });

  it("tcpip 与 wireless_tls 长出这一枚，usb 与 wireless_mdns 没有", async () => {
    // 阳性两档（同命名空间）：会端口漂移的才给入口
    expect(await cardMenuTestIds(device({ id: "d2", transport: "tcpip" })))
      .toContain("adb-device-refresh-addr");
    expect(await cardMenuTestIds(device({ id: "d5", transport: "wireless_tls" })))
      .toContain("adb-device-refresh-addr");
    // 阴性：USB 串号由 USB 栈给，没有可回填的地址这件事
    expect(await cardMenuTestIds(
      device({ id: "d3", transport: "usb", serial: "R58N123ABC", wifi_addr: null })),
    ).not.toContain("adb-device-refresh-addr");
    // 阴性：mDNS 存的是实例名，端口由 adb 自己跟（后端同样会 422 挡一道）
    expect(await cardMenuTestIds(device({ id: "d4", transport: "wireless_mdns",
      serial: "Pixel-6:_adb-tls-connect._tcp", wifi_addr: null })),
    ).not.toContain("adb-device-refresh-addr");
  });

  it("changed=false：弹窗说清来源与后端原话，不把「查过、没问题」塌成一句没变化", async () => {
    mockBackend({
      items: [device({ transport: "wireless_tls" })],
      refreshResp: [{ status: 200, body: {
        device: device({ transport: "wireless_tls" }), source: "mdns",
        old_serial: "192.168.1.20:5555", new_serial: "192.168.1.20:5555",
        changed: false, lock_migrated: null, candidates: [],
        note: "mDNS 没认出这台主机下的实例，也没有可认领的 USB 线" } }],
    });
    renderPage();
    await screen.findByTestId("adb-device-card-d1");
    await openCardMenu("d1", "adb-device-refresh-addr");
    fireEvent.click(screen.getByTestId("adb-device-refresh-addr"));
    const text = (await screen.findByTestId("adb-echo-text")).textContent ?? "";
    expect(text).toContain("mDNS 自动发现");
    expect(text).toContain("mDNS 没认出这台主机下的实例");
  });
});
