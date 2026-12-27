// 设备卡片墙（§11.4.14）的纯逻辑 + 组件测试（1D T9；D47-b 步5e 改页码 + state 下推）。
// 纯逻辑四件（cardStateOf/batteryBadge/queueBadgeLabel/agoLabel）是本页全部「数据→展示」
// 判断；组件测试钉取数形状（current/size/state 下推、占用随行、失败分腿）+ D17（排队徽标只显
// 真实人数、全页不出现「预计」）+ 权限位缺按钮就**不渲染**（不是 disabled）。fetch 全 mock，
// 同 workbench.test.tsx 手法。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";

// useNavigate 换成可断言的 spy（要抓第二个参数 state 对象，所以不能只靠 MemoryRouter）。
// 其余导出走真实现（ProjectGate 也用 useNavigate，不能整体断掉）。
const navSpy = vi.fn();
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navSpy,
}));

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import AdbDevicesPage, {
  agoLabel, batteryBadge, capLabel, cardStateOf, planVerdict, queueBadgeLabel, PILOT_DRAFT_MAX,
  pilotDraftFor, riskBannerText,
} from "./adbDevices";
import { useAuth } from "../auth/store";
import { resetPilot, usePilot } from "../agent/store";
import type { AdbDeviceOut as Row, AdbDeviceRiskOut, AdbDeviceRowOccupation,
  AdbDeviceTroubleshootOut } from "../api/adb";

const NOW = Date.parse("2026-11-16T10:00:00+08:00"); // 东八区上午 10 点（UTC 02:00）

// 组件里的「N前」用真 Date.now()（nowMs 初始化自 Date.now），所以喂给组件的时间戳
// 必须相对**真时钟**构造，不能钉死日历常量——否则过一天断言从「2m前」变「1d前」白红。
const RECENT_ISO = new Date(Date.now() - 2 * 60_000).toISOString();

function device(over: Partial<Row> = {}): Row {
  return {
    id: "d1", project_id: "p1", name: "Pixel6", serial: "192.168.1.20:5555",
    connect_type: "wifi", wifi_addr: "192.168.1.20", enabled: true,
    last_state: { model: "Pixel 6", os: "13", online: true, battery_level: 86,
      last_check_at: RECENT_ISO },
    owner_id: null, project_public: true, status: "normal", updated_by: null,
    created_at: null, updated_at: null, occupied_by: null,
    // D47-b 步5e：占用读数随行（默认 = 读到了、真空闲）。null/缺键 = 没读到 → 卡片画
    // 「占用未知」，缺省给「读到且空闲」才符合真实列表响应（无 state 腿正常时的形状）。
    occupation: { occupied: false, holder: null, queued: 0 }, ...over,
  };
}

function rowOcc(over: Partial<AdbDeviceRowOccupation> = {}): AdbDeviceRowOccupation {
  return { occupied: false, holder: null, queued: 0, ...over };
}

describe("cardStateOf（row + 随行占用读数 → 卡片状态；离线压倒占用，缺失 ≠ 空闲）", () => {
  it("在线且读到「无人持有」= 空闲", () => {
    expect(cardStateOf(device(), rowOcc())).toBe("idle");
  });
  it("在线且有持有者 = 占用（不管排没排队）", () => {
    expect(cardStateOf(device(), rowOcc({ occupied: true, holder: "run:r1:1:h", queued: 2 })))
      .toBe("occupied");
  });
  it("心跳说离线 = 离线，优先于占用读数", () => {
    const off = device({ last_state: { online: false, model: "Pixel 6", battery_level: 30 } });
    expect(cardStateOf(off, rowOcc({ occupied: true, holder: "run:r1:1:h" }))).toBe("offline");
  });
  it("从没测过（last_state 缺失/null）= 按离线灰，不装空闲", () => {
    expect(cardStateOf(device({ last_state: null }), null)).toBe("offline");
    expect(cardStateOf(device({ last_state: {} }), undefined)).toBe("offline");
  });
  it("在线但 occupation=null（批量读锁故障，整页同缺）= 「占用未知」，绝不塌缩成空闲", () => {
    // D47-b 步5e 业主裁决（§13 纪律 1）：旧兜底「缺失退化为在线=空闲」在逐台拉挂时只脏
    // 一张卡，换成随行批量读数后一次脏一整页——那条退化从此是成片的谎。
    expect(cardStateOf(device(), null)).toBe("unknown");
    expect(cardStateOf(device(), undefined)).toBe("unknown");
    // 离线压倒缺失：离线行同时缺读数仍画灰，不画「占用未知」
    const off = device({ last_state: { online: false } });
    expect(cardStateOf(off, null)).toBe("offline");
  });
});

describe("batteryBadge（电量徽标阈值）", () => {
  it("86% 绿（sketch 的「电86%」）", () => {
    expect(batteryBadge(86)).toEqual({ text: "电 86%", color: "green" });
  });
  it("20-50 橙，19 及以下红", () => {
    expect(batteryBadge(50).color).toBe("orange");
    expect(batteryBadge(20).color).toBe("orange");
    expect(batteryBadge(19).color).toBe("red");
    expect(batteryBadge(0).color).toBe("red");
  });
  it("取不到 = 「电量未知」，绝不画 0%（建连首帧没有电量）", () => {
    expect(batteryBadge(null)).toEqual({ text: "电量未知", color: "default" });
    expect(batteryBadge(undefined).text).toBe("电量未知");
    expect(batteryBadge(Number.NaN).text).toBe("电量未知");
  });
  it("越界值折回 0-100，小数四舍五入", () => {
    expect(batteryBadge(120).text).toBe("电 100%");
    expect(batteryBadge(-5).text).toBe("电 0%");
    expect(batteryBadge(85.6).text).toBe("电 86%");
  });
});

describe("queueBadgeLabel（D17：只显真实位次，不做估算）", () => {
  it("queued=2 → 「排队 #2」", () => {
    expect(queueBadgeLabel(2)).toBe("排队 #2");
    expect(queueBadgeLabel(1)).toBe("排队 #1");
  });
  it("没人排队 = 没有徽标（null），不是「排队 #0」", () => {
    expect(queueBadgeLabel(0)).toBeNull();
    expect(queueBadgeLabel(null)).toBeNull();
    expect(queueBadgeLabel(undefined)).toBeNull();
  });
});

describe("agoLabel（「最后心跳3m前」）", () => {
  it("两分钟前 = 2m前", () => {
    expect(agoLabel("2026-11-16T09:58:00+08:00", NOW)).toBe("2m前");
  });
  it("59 秒内 = 刚刚；59m 仍是分钟档，60m 进小时档", () => {
    expect(agoLabel(new Date(NOW - 59_000).toISOString(), NOW)).toBe("刚刚");
    expect(agoLabel(new Date(NOW - 59 * 60_000).toISOString(), NOW)).toBe("59m前");
    expect(agoLabel(new Date(NOW - 60 * 60_000).toISOString(), NOW)).toBe("1h前");
    expect(agoLabel(new Date(NOW - 3 * 86_400_000).toISOString(), NOW)).toBe("3d前");
  });
  it("未来时刻不画负数（按刚刚）；缺失/非法 = null 由调用方画「尚无心跳」", () => {
    expect(agoLabel(new Date(NOW + 90_000).toISOString(), NOW)).toBe("刚刚");
    expect(agoLabel(null, NOW)).toBeNull();
    expect(agoLabel("昨天", NOW)).toBeNull();
  });
});

// ── 组件级（fetch mock 到 client 的 fetch 层）────────────────────────────────

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

// D224：设备页工具栏要的 /filter-meta。supported_view_types 必须含 adb_device，
// 否则工具栏会把「桩没 mock 到」演成「本页不支持」——那是拿故障演事实。
const ADB_DEVICE_META = {
  view_type: "adb_device",
  fields: [
    { field: "name", label: "设备名", kind: "text",
      ops: ["CONTAINS", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN"] },
    { field: "enabled", label: "启用", kind: "bool", ops: ["EQUALS", "NOT_EQUALS"] },
  ],
  supported_view_types: ["adb_device"],
  view_label: "设备管理",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

const OCCUPIED = device({ id: "d2", name: "小米13", serial: "192.168.1.21:5555",
  occupation: rowOcc({ occupied: true, holder: "run:r9:1:host", queued: 2 }),
  last_state: { model: "小米 13", os: "14", online: true, battery_level: 40,
    last_check_at: "2026-11-16T09:59:00+08:00" } });
const OFFLINE = device({ id: "d3", name: "Nexus5", serial: "192.168.1.22:5555",
  last_state: { model: "Nexus 5", os: "8", online: false, battery_level: 12,
    last_check_at: "2026-11-16T09:57:00+08:00" } });

// ── 请求风暴刹车（罩住本文件全部 fetch 桩）──────────────────────────────────────
// 「挂载恰好一条列表请求」的绊线挡的是「取数落地把自己写的 state（rows/total）塞回 load
// 依赖」的无限回路。它的表现形式不是报红，是**整份文件挂死**（uiElements 步5d 实测：回路
// 每一跳都排在微任务里，act() 冲不干净，vitest 的用例超时自己也是宏任务、被同一条链饿死，
// 连绊线那一行都执行不到）→ 「跑不到」会被读成「守住了」。刹车两处形状照抄
// uiElements.test.tsx：① 超阈值不抛错（抛错 → catch → setRows([]) → 新数组 → 依赖又脏 →
// 回路自己续命），反复交出同一个冻结响应体让 React 按同一性跳过；② cap 不能高（25 时
// worker 已被冲崩，日志只剩 onUnexpectedExit，又没有汇总行）。包在 vi.fn **里面**：
// 包外面会把被刹掉的请求挡在 mock.calls 之外，绊线报出一个偏小的假数字。
const LIST_STORM_CAP = 10;
const STORM_BODY = Object.freeze({ items: Object.freeze([]), next_cursor: null, total: 0 });
function stormyFetch(inner: typeof fetch): typeof fetch {
  let listCalls = 0;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/\/adb-devices\?/.test(String(input))) {
      listCalls += 1;
      if (listCalls > LIST_STORM_CAP) {
        return { ok: true, status: 200, json: async () => STORM_BODY } as unknown as Response;
      }
    }
    return inner(input, init);
  }) as unknown as typeof fetch;
}

/** 列表响应（页码模式：{items, next_cursor: null, total}）。total 缺省 = 行数。 */
function pageResp(items: Row[], over: { total?: number | null } = {}) {
  const body: Record<string, unknown> = { items, next_cursor: null };
  if (over.total !== null) body.total = over.total ?? items.length;
  return body;
}

/**
 * D47-b 步5e 的 fetch 桩：占用读数**随行**给出（不再有逐台 GET /occupation ——
 * 桩里不注册那个路由，若页面还在逐台拉它就会 throw「未 mock 的请求」，N+1 复活当场红）。
 * rows/recycledRows 按 URL 的 state / recycled 参数过滤后切片，报 total（筛完全集长度）。
 * 每次调用现拷一份全新响应体（JSON.parse(JSON.stringify)）——同引用反复交出会把无限回路
 * 吃成假绿（计划 §六 步 3b 的学费）。
 */
function mockBackend(items: Row[], opts: {
  recycledRows?: Row[]; total?: number | null; listStatus?: number; listBody?: unknown;
  /** D415 排错抽屉的取数桩：不给这条 = 页面发 troubleshoot 时当场抛（静默降级演不成正常）。 */
  ts?: (q: URLSearchParams) => unknown;
} = {}) {
  const listUrls: string[] = [];
  const tsUrls: string[] = [];
  const resp = (json: unknown, status = 200) =>
    ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
  global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL) => {
    const url = String(input);
    // D224：工具栏的两条配置读（不参与「列表请求」计数）
    if (url.includes("/filter-meta")) return resp(ADB_DEVICE_META);
    if (url.includes("/saved-views")) return resp([]);
    // D415：抽屉取数。**排在列表正则之前且互不误伤**——/\/adb-devices\?/ 只认「紧跟 ?」的
    // 列表 URL，troubleshoot 中间隔着 /{id}/，两条谓词天然正交（stormyFetch 的刹车同理
    // 只数列表，抽屉不会把绊线吃成假数字）。
    if (/\/adb-devices\/[^/]+\/troubleshoot\?/.test(url)) {
      tsUrls.push(url);
      if (!opts.ts) throw new Error("这条测试没备 troubleshoot 响应桩");
      return resp(opts.ts(new URLSearchParams(url.split("?")[1])));
    }
    if (/\/adb-devices\?/.test(url)) {
      listUrls.push(url);
      if (opts.listStatus) {
        return resp(opts.listBody ?? { code: "db_error", message: "设备库挂了", details: null },
          opts.listStatus);
      }
      const q = new URLSearchParams(url.split("?")[1]);
      const size = Number(q.get("size") ?? "20");
      const current = Number(q.get("current") ?? "1");
      const wantRecycled = q.get("recycled") === "true";
      const state = q.get("state");
      const pool = wantRecycled ? opts.recycledRows ?? [] : items;
      // 桩按后端三档谓词过滤（离线压倒占用；state 词表与后端逐字对齐）
      const hit = pool.filter((d) => {
        const online = d.last_state?.online === true;
        if (state === "offline") return !online;
        if (state === "occupied") return online && d.occupation?.occupied === true;
        if (state === "idle") return online && d.occupation != null && !d.occupation.occupied;
        return true;
      });
      const pageItems = hit.slice((current - 1) * size, (current - 1) * size + size);
      // total 原样透传：opts.total=undefined → 筛完全集长度 hit.length（**不是**切页后的
      // pageItems.length——那会把 25 条的 total 报成 20，第 2 页永远点不到）；
      // opts.total=null → pageResp 整个不给 total 键（游标式旧形状），不许折叠成数字。
      return resp(pageResp(pageItems, { total: opts.total === undefined ? hit.length : opts.total }));
    }
    throw new Error("未 mock 的请求: " + url);
  })) as unknown as typeof fetch;
  return { listUrls, tsUrls };
}
function lastListQ(h: { listUrls: string[] }): URLSearchParams {
  return new URLSearchParams(h.listUrls[h.listUrls.length - 1].split("?")[1]);
}
const cardCount = () => screen.queryAllByTestId(/^adb-device-card-/).length;
/** 页码一律走 .ant-pagination-item-N 类选择器（uiElements.test.tsx 同款：AntD 往两汉字
 *  按钮里插空格，文本断言不可用）。 */
function clickPage(n: number): void {
  fireEvent.click(screen.getByTestId("list-pager")
    .querySelector(`.ant-pagination-item-${n} a`) as Element);
}

beforeEach(() => {
  cleanup();
  // RowActions 的 ⋯ 菜单挂在 body 上，且 antd 默认不销毁展开过的浮层：不清就会带着
  // adb-device-purge 之类串进下一用例的「不在 DOM」断言（同 uiCases.test.tsx 的处置）。
  document.querySelectorAll(".ant-modal-root, .ant-dropdown").forEach((n) => n.remove());
  navSpy.mockClear();
  // Pilot 是全局悬浮窗宿主：不清就把上一条的草稿带进下一条（「draft 非空」那条 waitFor 会假绿）
  resetPilot();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

/**
 * 卡片动作合并为「主操作 + ⋯」（2026-12-03 交互规范 §3）：次要动作要先展开这张卡的菜单。
 * 菜单是 portal（不在卡里），所以按卡定位 ⋯ 按钮、按全局查菜单项；expectId 传这一张卡
 * 菜单里必现的项，兼作「菜单真的展开了」的同步点。浮层关掉后节点仍在（实测），因此
 * 「两张卡各开一次 → 该项计数为 2」是可用写法；负向断言则要排在展开含该项的菜单之前。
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

describe("卡片墙渲染", () => {
  it("三张卡各按状态着色带；占用卡出「排队 #2」徽标且全页无「预计」字样（D17）", async () => {
    const h = mockBackend([device(), OCCUPIED, OFFLINE]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());

    const labels = ["d1", "d2", "d3"].map((id) =>
      screen.getByTestId("adb-device-card-" + id).querySelector('[data-testid="adb-device-state"]')!.textContent);
    expect(labels).toEqual(["空闲", "占用", "离线"]);

    // sketch 字段逐一点名：型号/系统/电量/WiFi 地址/最后心跳
    const c1 = screen.getByTestId("adb-device-card-d1");
    expect(c1.textContent).toContain("Pixel 6");
    expect(c1.textContent).toContain("Android 13");
    expect(c1.textContent).toContain("电 86%");
    expect(c1.textContent).toContain("192.168.1.20");
    expect(c1.textContent).toContain("最后心跳 2m前");

    // 占用卡：排队 #2（真实人数），且整页任何地方都不许出现「预计」
    expect(screen.getByTestId("adb-device-card-d2").textContent).toContain("排队 #2");
    expect(document.body.textContent).not.toContain("预计");
    // 离线卡是灰态：没有红色「异常」过滤器按钮（D18）
    expect(document.body.textContent).not.toContain("异常");

    // 无限回路绊线（全文件最早挂载列表的这条，uiElements 步5d 同法）：取数落地把自己写的
    // state 塞回 load 依赖 = 每跳微任务、整份文件挂死，绊线放后面每条用例都带着后台回路跑。
    await new Promise((r) => setTimeout(r, 300));
    expect(h.listUrls).toHaveLength(1);
  });

  it("占用读数随行：整页零次逐台 GET /occupation（D47-b 步5e 的 N+1 退场）", async () => {
    // 桩只注册列表路由：页面若还在按 r.items.map(...) 逐台 GET /occupation，fetch 会 throw
    // 「未 mock 的请求」并落到 loadError，这条在行渲染前就红。断言逐条扫 mock.calls 是
    // 第二把锁（throw 之后 fetch 桩仍记录了调用，能点名是哪台）。
    mockBackend([device(), OCCUPIED, OFFLINE]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d3")).not.toBeNull());
    const calls = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0]));
    expect(calls.filter((u) => /\/adb-devices\/[^/]+\/occupation/.test(u))).toHaveLength(0);
    expect(calls.filter((u) => /\/adb-devices\?/.test(u))).toHaveLength(1);
    // 三台的占用读数各归各：只有 d2 显示占用/排队，d1 空闲、d3 离线
    expect(screen.getByTestId("adb-device-card-d1")
      .querySelector('[data-testid="adb-device-state"]')!.textContent).toBe("空闲");
    expect(screen.queryAllByTestId("adb-device-queue")).toHaveLength(1);
  });

  it("只读成员（无 create/update/delete）：添加/重连/强制释放/删除按钮不渲染，测试连接仍在", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] } });
    mockBackend([device(), device({ ...OCCUPIED, occupation: rowOcc({ occupied: true, holder: "run:r9:1:host", queued: 1 }) })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    // 隐藏不是禁用：节点根本不在 DOM 里
    expect(screen.queryByTestId("adb-device-add")).toBeNull();
    // 合并后次要动作都住在 ⋯ 里：先展开这张卡的菜单，负向断言才不是长在「菜单没打开」上
    await openCardMenu("d1", "adb-device-ask-pilot");
    expect(screen.queryByTestId("adb-device-reconnect")).toBeNull();
    expect(screen.queryByTestId("adb-device-edit")).toBeNull(); // D121：编辑同走 :update，无权限不渲染
    expect(screen.queryByTestId("adb-device-force-release")).toBeNull();
    expect(screen.queryByTestId("adb-device-delete")).toBeNull();
    // /test 是 POST 但权限 adb:device:read——只读成员能测连接（读得到才算诚实）
    expect(screen.getAllByTestId("adb-device-test").length).toBe(2);
  });

  it("D159：MEMBER（持 update 无 manage）不渲染强制释放，重连仍在——门是 :manage 不是 :update", async () => {
    // 旧实现把强制释放挂在 canUpdate 上：MEMBER 的 ["*","-*:delete","-*:manage",…]
    // 顺手放行 → 与三处「管理员」承诺相违。新契约：按钮只跟 adb:device:manage 走。
    // 同页放一个 canUpdate 按钮（重连）做对照组：MEMBER 下它必须在，
    // 证明红/绿来自 :manage 这一位，而不是「整个 OPERATOR 面被错杀」。
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["*", "-*:delete", "-*:manage", "-system:*"] } });
    mockBackend([device(), device({ ...OCCUPIED, occupation: rowOcc({ occupied: true, holder: "run:r9:1:host", queued: 1 }) })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("占用"));
    // §11.5.1 隐藏不是禁用：强制释放节点不在 DOM 里——两张卡的菜单都展开后再查
    // （d2 是占用卡：门若错挂在 :update 上，它的菜单里就会长出强制释放）
    await openCardMenu("d1", "adb-device-reconnect");
    await openCardMenu("d2", "adb-device-reconnect");
    expect(screen.queryByTestId("adb-device-force-release")).toBeNull();
    // 对照组：update 位按钮照常（不是把 MEMBER 当成了只读）——两张卡各一份
    expect(screen.getAllByTestId("adb-device-reconnect").length).toBe(2);
    expect(screen.getByTestId("adb-device-add")).not.toBeNull();
  });

  it("D159：PROJECT_ADMIN（持 manage）强制释放仍在——翻案不是收权到只有系统管理员", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "PROJECT_ADMIN",
      my_perms: ["*", "-system:*"] } });
    mockBackend([device(), device({ ...OCCUPIED, occupation: rowOcc({ occupied: true, holder: "run:r9:1:host", queued: 1 }) })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("占用"));
    await openCardMenu("d2", "adb-device-force-release");
  });

  it("强制释放后占用读数刷新（M13：refreshOne 的 occupation 合并被摘掉就没人拦）", async () => {
    // 本文件 mockBackend 的桩**只注册列表路由**，getDevice/occupation 一律 throw——于是
    // 逐台刷新（重连/强制释放走 refreshOne）从来没被任何用例走到成功路径：
    // refreshOne 里那行 `{...row, occupation:{...}}` 摘掉、卡上的「占用」停在旧读数，
    // 全套还绿（变异实测 SURVIVED）。本例把这两条路由补上，把强制释放的收尾钉死：
    // force-release 成功 → 重新 GET 详情（详情**不带** occupation，后端 adb_device_get
    // 就是 `return _out(d)`，occupation 全靠列表腿填）→ GET /occupation 拿新锁读 →
    // 合并写回该行。卡片必须从「占用」变成「空闲」；「占用未知」（读没到）也要有。
    const occCall: AdbDeviceRowOccupation = { occupied: true, holder: "run:r9:1:host", queued: 0 };
    const afterRelease: AdbDeviceRowOccupation = { occupied: false, holder: null, queued: 0 };
    let occState: AdbDeviceRowOccupation = occCall;
    const detail = device({ id: "d2", name: "小米13",
      occupation: undefined, // 详情端不带 occupation（后端形状）
      last_state: { model: "小米 13", os: "14", online: true, battery_level: 40,
        last_check_at: RECENT_ISO } });
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && /\/adb-devices\?/.test(url)) {
        return { ok: true, status: 200, json: async () => pageResp([device({
          id: "d2", name: "小米13", occupation: occState,
          last_state: { model: "小米 13", os: "14", online: true, battery_level: 40,
            last_check_at: RECENT_ISO },
        })]) } as unknown as Response;
      }
      if (method === "GET" && /\/adb-devices\/d2\/occupation/.test(url)) {
        return { ok: true, status: 200, json: async () =>
          ({ device_id: "d2", ...occState }) } as unknown as Response;
      }
      if (method === "GET" && /\/adb-devices\/d2(?:\?|$)/.test(url)) {
        return { ok: true, status: 200, json: async () => detail } as unknown as Response;
      }
      if (method === "POST" && /\/adb-devices\/d2\/force-release/.test(url)) {
        occState = afterRelease; // 释放成功后，锁读立刻是空
        return { ok: true, status: 200, json: async () =>
          ({ ok: true, device_id: "d2", released_holder: "run:r9:1:host" }) } as unknown as Response;
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    })) as unknown as typeof fetch;
    useAuth.setState({ project: { ...PROJECT, my_role: "PROJECT_ADMIN", my_perms: ["*"] } });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("占用"));
    await openCardMenu("d2", "adb-device-force-release");
    fireEvent.click(screen.getByTestId("adb-device-force-release"));
    // Modal.confirm 的确认钮（与 notifyChannels.test.tsx:631 同款：okButtonProps 的
    // data-testid 会被 cloneElement 吞掉，按容器内按钮文字找；antd 会在 CJK 字之间插空格，
    // 匹配时先剥光空白再比对）。赋值走「查得到才返回」的辅助，不用闭包变量
    // （闭包内赋值 TS 证明不了赋值发生过：TS2454）。
    const findOk = () => Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-confirm-btns button"))
      .find((b) => (b.textContent ?? "").replace(/\s+/g, "") === "确认强制释放");
    await waitFor(() => expect(findOk()).toBeTruthy());
    fireEvent.click(findOk() as HTMLElement);
    // 收尾走 refreshOne：详情 + /occupation 两次 GET，卡从「占用」变「空闲」
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("空闲"));
  });

  it("回收站两列（§11.4.18）：删除人显人名不显 id；正常视图不出现删除人行", async () => {
    // updated_by 是 UUID：正常卡片把它当「删除人」渲染是说谎（那是最后编辑人），
    // 所以删除人行只在 inRecycled 渲染（卡片里的守卫是这条钉的靶子）。
    const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null,
      updated_by: "u-deleter-uuid", updated_by_name: "删设备的老李",
      updated_at: "2026-11-16T10:00:00+08:00" });
    const alive = device({ updated_by: "u-editor-uuid", updated_by_name: "还在编辑的老李",
      updated_at: "2026-11-16T09:00:00+08:00" });
    mockBackend([alive], { recycledRows: [dead] });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    // 正常视图：删除人行不在 DOM，人名不许从任何地方露出
    expect(screen.queryByTestId("adb-device-recycler")).toBeNull();
    expect(document.body.textContent).not.toContain("删设备的老李");

    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await waitFor(() => expect(screen.getByTestId("adb-device-restore")).not.toBeNull());
    // 回收站视图：人名来自 updated_by_name，时间换算成东八区（fmtTime，§3.4-6）
    const recycler = screen.getByTestId("adb-device-recycler").textContent;
    expect(recycler).toContain("删设备的老李");
    expect(recycler).toContain("2026-11-16 10:00");
    // 查不到人 = 后端给 null → 画「—」，绝不把 updated_by 的 UUID 摊到界面上
    expect(document.body.textContent).not.toContain("u-deleter-uuid");
  });

  it("空库：诚实空态文案引导「添加会真的 adb connect 验证」，不画假网格", async () => {
    mockBackend([]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-empty")).not.toBeNull());
    expect(document.body.textContent).toContain("点「添加设备」输入 ip:port");
    expect(document.body.textContent).toContain("adb connect");
  });
});

// ── D84「让 Pilot 排查」：预填出口（seedDraft，零写库、不建会话、不跳页）─────────
describe("让 Pilot 排查（预填草稿，D84 诚实切片）", () => {
  /** 本用例里发出去的全部 POST（悬浮窗预填阶段必须一条都不发——建会话惰性到首条消息）。 */
  function postCalls(): string[] {
    return (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String((c[1] as RequestInit | undefined)?.method ?? "GET").toUpperCase() === "POST")
      .map((c) => String(c[0]));
  }

  /** 展开 d1 卡的 ⋯ 点「让 Pilot 排查」，返回递进 Pilot 悬浮窗的草稿。 */
  async function clickAskPilot(cardId = "d1"): Promise<string> {
    await openCardMenu(cardId, "adb-device-ask-pilot");
    // 菜单项是纯文字（2026-12-03 §3.2：菜单不带图标）——入口名字从旧的 aria-label 改读文字本体
    const btn = screen.getAllByTestId("adb-device-ask-pilot").at(-1) as HTMLElement;
    expect(btn.textContent).toContain("让 Pilot 排查");
    fireEvent.click(btn);
    // 观测点从「navSpy 的 (to, state)」换成 store：/bench 路由已随悬浮窗改版删除
    await waitFor(() => expect(usePilot.getState().draft).not.toBe(""));
    // 开窗是「人过目」的前提；不跳页是这一轮的新不变量（navSpy 装了却没被调用才算没跳）
    expect(usePilot.getState().open).toBe(true);
    expect(navSpy).not.toHaveBeenCalled();
    return usePilot.getState().draft;
  }

  it("设备卡上有「让 Pilot 排查」入口（在 ⋯ 菜单里，纯文字）", async () => {
    mockBackend([device()]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    await openCardMenu("d1", "adb-device-ask-pilot");
    expect(screen.getByTestId("adb-device-ask-pilot").textContent).toContain("让 Pilot 排查");
  });

  it("点击 → 草稿进 Pilot 悬浮窗并开窗，草稿含设备名与序列号，且零 POST", async () => {
    // 占用读数随行到货（同一次列表响应），没有旧「等逐台 /occupation 落地」的中间态了
    // （R31 那条等待连同逐台拉取一起退役——随行读数和行本体同一次 setState，同帧可见）。
    mockBackend([device()]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    const draft = await clickAskPilot();
    expect(draft).toContain("Pixel6");
    expect(draft).toContain("192.168.1.20:5555");
    expect(draft).toContain("项目：履约"); // project.name，卡片数据之外本页真实持有
    expect(draft).toContain("- 卡片状态：空闲");
    expect(draft).toContain("- 电量：电 86%");
    expect(draft).toContain("- 占用：无人持有");
    expect(draft).toContain("最后心跳");
    expect(draft.length).toBeLessThanOrEqual(PILOT_DRAFT_MAX);
    // 预填 ≠ 发送：既不建会话也不写库
    expect(postCalls()).toEqual([]);
    expect(usePilot.getState().sessionId).toBeNull();
  });

  it("occupation=null 的卡草稿写「占用读数缺失」；有读数的卡不写（两端都实测）", async () => {
    // 批量读锁故障的形状：整行 occupation=null（后端把「没读到」逐行摊给清单腿）
    mockBackend([device({ occupation: null }),
      device({ ...OCCUPIED, occupation: rowOcc({ occupied: true, holder: "run:r9:1:host", queued: 1 }) })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    // 先证 d2 的占用读数真的落卡（「占用」状态带），再点它——否则「不含缺失」可能只是时序巧合
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("占用"));

    const missing = await clickAskPilot("d1");
    expect(missing).toContain("占用读数缺失");
    // 「卡片状态」行说「占用未知」——草稿不许替读数缺失的卡把状态写成空闲
    expect(missing).toContain("- 卡片状态：占用未知");

    resetPilot();
    const present = await clickAskPilot("d2");
    expect(present).not.toContain("占用读数缺失");
    expect(present).toContain("被 run:r9:1:host 持有");
    expect(present).toContain("- 排队：1 人");
  });

  it("新按钮不挂权限位（READONLY 也有），且没改动 test/force-release 的渲染条件", async () => {
    // 管理员：test / force-release（占用卡）/ ask-pilot 全在
    const occ1 = rowOcc({ occupied: true, holder: "run:r9:1:host" });
    mockBackend([device(), device({ ...OCCUPIED, occupation: occ1 })]);
    const { unmount } = render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("占用"));
    expect(screen.getAllByTestId("adb-device-test").length).toBe(2);
    // 次要动作在 ⋯ 里：两张卡的菜单各开一次，计数才等于「两张卡都有这个入口」
    await openCardMenu("d1", "adb-device-ask-pilot");
    await openCardMenu("d2", "adb-device-force-release");
    expect(screen.getByTestId("adb-device-force-release")).not.toBeNull();
    expect(screen.getAllByTestId("adb-device-ask-pilot").length).toBe(2);
    unmount();

    // 只读成员：test 仍在、force-release 仍不渲染（与改动前的既有断言同条件）、ask-pilot 不受权限影响
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] } });
    mockBackend([device(), device({ ...OCCUPIED, occupation: occ1 })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    await waitFor(() => expect(
      screen.getByTestId("adb-device-card-d2").querySelector('[data-testid="adb-device-state"]')!.textContent,
    ).toBe("占用"));
    expect(screen.getAllByTestId("adb-device-test").length).toBe(2);
    // 只读成员：两张卡的 ⋯ 都展开，危险/管理动作依然一份都没有（占用卡也不给强制释放）
    await openCardMenu("d1", "adb-device-ask-pilot");
    await openCardMenu("d2", "adb-device-ask-pilot");
    expect(screen.queryByTestId("adb-device-force-release")).toBeNull();
    expect(screen.getAllByTestId("adb-device-ask-pilot").length).toBe(2);
  });

  it("回收站视图没有这个出口（邻居「测试连接」在那里同样隐藏，保持同一诚实面）", async () => {
    const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null });
    mockBackend([device()], { recycledRows: [dead] });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await waitFor(() => expect(screen.getByTestId("adb-device-restore")).not.toBeNull());
    // 回收卡展开 ⋯ 也没有排查/测试出口（菜单里只有彻底删除）——不是「没点开所以看不到」
    await openCardMenu("d9", "adb-device-purge");
    expect(screen.queryByTestId("adb-device-ask-pilot")).toBeNull();
    expect(screen.queryByTestId("adb-device-test")).toBeNull();
  });

  it("pilotDraftFor：缺失字段整行省略、超长截断到 20000", () => {
    const bare = device({ name: "裸机", last_state: null, wifi_addr: null });
    const d = pilotDraftFor(bare, null, { projectName: null, nowMs: Date.now() });
    expect(d).not.toContain("- 电量"); // last_state 缺失 → 不编电量
    expect(d).not.toContain("项目：");
    expect(d).toContain("占用读数缺失");
    expect(d).toContain("尚无心跳");
    const huge = device({ name: "x".repeat(PILOT_DRAFT_MAX * 2) });
    expect(pilotDraftFor(huge, rowOcc(), { projectName: "p", nowMs: Date.now() })
      .length).toBe(PILOT_DRAFT_MAX);
  });
});

// ── D47-b 步5e：state 三档下推 + 页码请求形状 ──────────────────────────────────
// 旧「脚注现攒共 N 台 / 游标 hedging」整组用例随游标世界退役（scenes/uiElements 同款先例），
// 「共 N 台」从此只有服务端 total 这一张嘴（ListPager「共 N 条」）。
describe("D47-b 步5e 取数形状：current/size 上线、state 下推、不带 cursor", () => {
  it("① 挂载恰好一条 current=1&size=10 的请求，不带 cursor 也不带 state", async () => {
    const h = mockBackend([device(), OCCUPIED, OFFLINE]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    expect(h.listUrls).toHaveLength(1);
    const q = lastListQ(h);
    expect(q.get("current")).toBe("1");
    expect(q.get("size")).toBe("10");
    expect(q.has("cursor")).toBe(false); // current+cursor 同传后端直接 400，永不同屏
    expect(q.has("state")).toBe(false); // 「全部」= 不带 state 参数（后端 None = 不过滤）
  });

  it("② 三档筛选各自的 state 词与后端逐字对齐，且都回第 1 页", async () => {
    // 变异靶：把 FILTER_TO_STATE 的词表打乱（空闲→occupied…）或筛选不发参数 → 本条红。
    // 词表是「三档各自的 total 相加 == 不带 state 的 total」这条后端总账的前端一半，
    // 词错了不报错，只是筛选与卡片各说一套——正是本刀要消灭的说谎。
    const rows = [device(), OCCUPIED, OFFLINE];
    const h = mockBackend(rows);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    const pick = (label: string) => {
      const seg = screen.getByTestId("adb-device-filter");
      const input = Array.from(seg.querySelectorAll("input")).find((el) =>
        (el.closest("label")?.textContent ?? "").includes(label)) as HTMLInputElement | undefined;
      if (!input) throw new Error("筛选条里没有「" + label + "」");
      fireEvent.click(input);
    };
    for (const [label, state] of [["空闲", "idle"], ["占用", "occupied"], ["离线", "offline"]] as const) {
      const before = h.listUrls.length;
      pick(label);
      await waitFor(() => expect(h.listUrls.length).toBe(before + 1));
      const q = lastListQ(h);
      expect(q.get("state")).toBe(state);
      expect(q.get("current")).toBe("1"); // 筛选必须回第 1 页（patchFilters 唯一写入口）
      expect(q.has("cursor")).toBe(false);
    }
    // 桩按 state 过滤后墙上只剩对应档：循环结束时正停在「离线」，只剩 d3。
    // （Segmented 同值再点不触发 onChange，别再 pick 一次——pick 同项 = 空点。）
    await waitFor(() => expect(cardCount()).toBe(1));
    expect(screen.getByTestId("adb-device-card-d3")).not.toBeNull();
  });

  it("③ 点第 2 页恰好一条 current=2，行是替换不是追加", async () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      device({ id: "d" + (i + 1), name: "机" + (i + 1) }));
    const h = mockBackend(rows);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 300));
    expect(h.listUrls).toHaveLength(1);
    clickPage(2);
    await waitFor(() => expect(h.listUrls).toHaveLength(2));
    expect(lastListQ(h).get("current")).toBe("2");
    await waitFor(() => expect(cardCount()).toBe(10));
    expect(screen.getByTestId("adb-device-card-d11")).not.toBeNull();
    expect(screen.queryByTestId("adb-device-card-d1")).toBeNull(); // 替换语义：第 1 页的行下桌
  });

  it("④ 停在第 3 页切回收站 → recycled=true 与 current=1 一起上线", async () => {
    // 变异靶：回收站钮改回 setInRecycled((v) => !v)（绕开 patchFilters）→ current 停在 3，
    // 回收集只有 1 行、第 3 页切片为空——「切回收站把数据切没了」，正向对照（d9 到货）同条钉住。
    const rows = Array.from({ length: 55 }, (_, i) => device({ id: "d" + (i + 1), name: "机" + (i + 1) }));
    const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null });
    const h = mockBackend(rows, { recycledRows: [dead] });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    clickPage(3);
    await waitFor(() => expect(lastListQ(h).get("current")).toBe("3"));
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await waitFor(() => expect(screen.getByTestId("adb-device-restore")).not.toBeNull());
    const q = lastListQ(h);
    expect(q.get("recycled")).toBe("true");
    expect(q.get("current")).toBe("1"); // 唯一写入口的回页
  });

  it("④b 停在第 3 页选状态筛选 → state 与 current=1 一起上线（筛选钮不许绕开回页）", async () => {
    // ② 从第 1 页点筛选，current=1 恒成立——「筛选钮绕开 patchFilters」的变异在那是瞎的
    // （F9 同款教训：只在正向路径测 latch = 没测）。这条先真走到第 3 页再点「空闲」：
    // 绕开回页 = current 停在 3，45 台的 idle 档第 3 页只剩 5 行，点筛选后仍停 5 行且
    // current=3（断言双红）；正确实现回第 1 页 → 10 行。
    const rows = Array.from({ length: 45 }, (_, i) => device({ id: "d" + (i + 1), name: "机" + (i + 1) }));
    const h = mockBackend(rows);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    clickPage(3);
    await waitFor(() => expect(lastListQ(h).get("current")).toBe("3"));
    const seg = screen.getByTestId("adb-device-filter");
    const input = Array.from(seg.querySelectorAll("input")).find((el) =>
      (el.closest("label")?.textContent ?? "").includes("空闲")) as HTMLInputElement;
    fireEvent.click(input);
    await waitFor(() => expect(lastListQ(h).get("state")).toBe("idle"));
    expect(lastListQ(h).get("current")).toBe("1"); // 回页：确实从第 3 页被拍回第 1 页
    // 正向对照：25 台全在线无锁 → idle 档第 1 页有行（不是「筛选把数据筛没了」）
    await waitFor(() => expect(cardCount()).toBe(10));
  });

  it("停在第 3 页换档位到 50 → 恰好一条 size=50&current=1（ListPager 内部回页）", async () => {
    const rows = Array.from({ length: 65 }, (_, i) => device({ id: "d" + (i + 1), name: "机" + (i + 1) }));
    const h = mockBackend(rows);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    clickPage(3);
    await waitFor(() => expect(lastListQ(h).get("current")).toBe("3"));
    const before = h.listUrls.length;
    // 档位文案由 AntD locale 拼装（测试环境「50 / page」），只认数字前缀——照
    // shared/listPagination.test.tsx / uiElements.test.tsx 的 pickSize，别拼全文。
    const sizeChanger = screen.getByTestId("list-pager")
      .querySelector(".ant-pagination-options-size-changer .ant-select-selector") as HTMLElement;
    fireEvent.mouseDown(sizeChanger);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "").startsWith("50"))).toBe(true));
    const opt = Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "").startsWith("50")) as Element;
    fireEvent.click(opt);
    await waitFor(() => expect(h.listUrls.length).toBe(before + 1));
    const q = lastListQ(h);
    expect(q.get("size")).toBe("50");
    expect(q.get("current")).toBe("1"); // 换档位必回第 1 页（listPagination.tsx 注释③）
  });
});

// ── D47-b 步5e：「共 N 台」只有服务端 total 这一张嘴 + 失败清行清 total ─────────
describe("页脚 total 只认服务端；失败清行清 total、503/400 各说各话", () => {
  it("total=45 而行数 3：pager 说「共 45 台」的数，脚注不再现攒「共 3 台」", async () => {
    mockBackend([device(), OCCUPIED, OFFLINE], { total: 45 });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    expect(screen.getByTestId("list-pager").textContent).toContain("共 45 条");
    expect(document.body.textContent).not.toContain("共 3 台"); // 行数不是总数（旧现攒腿已删）
    expect(document.body.textContent).not.toContain("后面还有没取的"); // 游标 hedging 退役
    expect(document.body.textContent).not.toContain("筛自"); // 「筛自 rows.length」也退役
  });

  it("响应没有 total 键 → pager 整块不渲染，不报假「共 0 条」", async () => {
    mockBackend([device()], { total: null });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(document.body.textContent).not.toContain("共 0 条");
  });

  it("刷新失败清行清 total：无卡、pager 消失、脚注只说不作数（失败 ≠ 这一档没有设备）", async () => {
    // 可翻故障的桩：成功一轮再翻 fail。页码模式下失败必须清行清 total——陈旧卡/陈旧
    // 「共 N 条」+ 新 current 同屏就是「我在第几页」的两把尺子（uiElements 步5d 同款分歧）。
    let fail = false;
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(stormyFetch(async () => {
      if (fail) return resp({ code: "db_error", message: "设备库挂了", details: null }, 500);
      return resp(pageResp([device(), OCCUPIED], { total: 45 }));
    })) as unknown as typeof fetch;
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    expect(screen.getByTestId("list-pager").textContent).toContain("共 45 条");
    fail = true;
    fireEvent.click(screen.getByTestId("adb-device-reload"));
    await screen.findByTestId("adb-device-load-error");
    expect(cardCount()).toBe(0);
    expect(screen.queryByTestId("list-pager")).toBeNull(); // 陈旧「共 45 条」不许挂在空墙上
    expect(document.body.textContent).not.toContain("共 45 条");
    expect(document.body.textContent).toContain("本次设备列表加载失败，本行计数不作数");
    expect(screen.queryByTestId("adb-device-empty")).toBeNull(); // 失败不许演成空态
  });

  it("503 lock_store_unavailable：说自己那腿的话 + 指路，不演空列表", async () => {
    // 后端占用/空闲腿：Redis 挂 → 整请求 503（列表根本给不出，与「这一档没有设备」是两回事）
    mockBackend([device()], { listStatus: 503, listBody: {
      code: "lock_store_unavailable",
      message: "设备锁读数不可用（Redis 故障），state=occupied/idle 无法给出可信的列表与 total；请去掉 state 先看设备清单，或稍后重试",
      details: { state: "occupied" } } });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    const alert = await screen.findByTestId("adb-device-load-error");
    // 标题说占用腿的事（不许合并成一句「设备列表加载失败」）
    expect(alert.textContent).toContain("占用读数不可用，这一档列不出来");
    // 后端原话逐字回显（缩小范围/重试的出口写在其内）
    expect(screen.getByTestId("adb-echo-text").textContent).toContain("Redis 故障");
    // 前端指路：哪些档不受影响（真把手：筛选条上就摆着）
    expect(alert.textContent).toContain("「全部」「离线」");
    expect(alert.textContent).toContain("刷新");
    // 不演空列表：没有卡、没有 pager、没有空态
    expect(cardCount()).toBe(0);
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(screen.queryByTestId("adb-device-empty")).toBeNull();
  });

  it("400 state_filter_too_broad：说自己那腿的话，后端缩小范围的出口摊开可见", async () => {
    mockBackend([device()], { listStatus: 400, listBody: {
      code: "state_filter_too_broad",
      message: "在线设备超过 2000 台：occupied/idle 需要整集读锁才报得出真 total，本次拒绝给一个只数了部分行的假「共 N 台」。"
        + "缩小范围：改用 state=offline 先排除离线的、切 recycled 视图、或按项目拆小。",
      details: { state: "occupied", cap: 2000 } } });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    const alert = await screen.findByTestId("adb-device-load-error");
    expect(alert.textContent).toContain("占用/空闲这一档的筛选范围过大");
    expect(alert.textContent).not.toContain("设备列表加载失败"); // 不与通用失败共用一句话
    // 后端 message 原话直出：三个出口（offline / 回收站 / 按项目拆）一个不缩
    expect(screen.getByTestId("adb-echo-text").textContent)
      .toContain("改用 state=offline 先排除离线的、切 recycled 视图、或按项目拆小");
    expect(cardCount()).toBe(0);
    expect(screen.queryByTestId("adb-device-empty")).toBeNull();
  });
});

// 「占用未知」卡（在线 + occupation=null，批量读锁故障整页同缺）：业主裁决的仅显示态。
describe("占用读数缺失的卡：「占用未知」+ 缺失说明行，不进筛选条也不冒充空闲", () => {
  function missingCard(): HTMLElement {
    const el = screen.getByTestId("adb-device-card-d1");
    return el;
  }
  it("卡片状态词=「占用未知」，卡上有缺失说明行，且没有强制释放按钮", async () => {
    mockBackend([device({ occupation: null })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    const card = missingCard();
    const stateTag = card.querySelector('[data-testid="adb-device-state"]')!;
    // 状态词精确 =「占用未知」——旧兜底「缺失退化为空闲」哪怕换了措辞也红（逐字比）
    expect(stateTag.textContent).toBe("占用未知");
    // 卡面一句话（完整原因收进 tooltip）：37 字版本会折成两行、把同排卡片撑高 40px。
    expect(screen.getByTestId("adb-device-occ-missing").textContent)
      .toContain("占用读数缺失（不能断定空闲/占用）");
    // 强制释放只在「读到占用」时给——读数缺失时按下它等于对一次读数失败做破坏性动作。
    // 展开这张卡的 ⋯ 再查：合并后危险项住在菜单里，收起时的「查不到」不构证据。
    await openCardMenu("d1", "adb-device-ask-pilot");
    expect(screen.queryByTestId("adb-device-force-release")).toBeNull();
    // 占用详情的入口也不在（标签不可点，没有 holder 可展示）
    expect(card.querySelector('[data-testid="adb-device-state"]')!.getAttribute("style") ?? "")
      .not.toContain("pointer");
  });
  it("「占用未知」不进筛选条：FILTERS 仍是全部/空闲/占用/离线四项（后端兑现不了就是假按钮）", async () => {
    mockBackend([device({ occupation: null })]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    const seg = screen.getByTestId("adb-device-filter");
    const opts = Array.from(seg.querySelectorAll(".ant-segmented-item-label")).map((n) => n.textContent);
    expect(opts).toEqual(["全部", "空闲", "占用", "离线"]);
  });
});

// ── D180（第二十四轮）：回收站模板跟「已到货的数据」（shownRecycled），行身份逐行认
// d.status。视图旗标在点击瞬间翻、行要等下一次 list() 落定才换——那截在途窗口（以及
// refetch 一直失败期间）按旗标挂回收模板，就是给活行套「删除人」+「彻底删除」。
// 竞态用手工 deferred 定格（不用 setTimeout：见 snapshot-vs-live 口径），四条各钉一面：
// 在途 / 取数 500 / 成功到货（正对照，独立于既有 :212 那条）/ 回收列表混入 status:normal。
// 别在本页找「空态那条腿」（其余五页各有 ⑤）：本页空态是 !loading && visible.length===0
// 的独立 Card（adbDevices.tsx:535），在途窗口里 loading=true → 根本没有空态节点可断言。
// 第三十四轮实测：空项目 + 回收站请求扣住不放行，屏上是「(无空卡)」；两个实现（读
// shownRecycled / 读 inRecycled）在这一格里输出逐字相同 → 那是等价变异，不是漏测。
// 生产侧同口径见 :544 注释（空态可见时 loading 已落，两旗标事实上等值）。
describe("D180 回收站模板跟数据：点击与取数之间不给活行套回收模板", () => {
  const alive = device({ id: "d1", updated_by: "u-editor-uuid",
    updated_by_name: "最后编辑的老李", updated_at: "2026-11-16T09:00:00+08:00" });
  const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null,
    updated_by: "u-deleter-uuid", updated_by_name: "删设备的老李",
    updated_at: "2026-11-16T10:00:00+08:00" });
  const stray = device({ id: "d8", name: "混进来的活机",
    updated_by: "u-stray-uuid", updated_by_name: "混进来的编辑者",
    updated_at: "2026-11-16T09:30:00+08:00" });

  const okResp = (items: Row[]) => ({ ok: true, status: 200,
    json: async () => pageResp(items) }) as unknown as Response;

  /** 正常页恒回 [alive]；recycled=true 那一页按 mode：hold=手工 deferred / fail=500 / ok=直接给。 */
  function mockRecycledFetch(recycledItems: Row[], mode: "hold" | "fail" | "ok" = "ok") {
    let release: ((r: Response) => void) | null = null;
    let gets = 0;
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (/\/adb-devices\?/.test(url)) {
        if (url.includes("recycled=true")) {
          gets += 1;
          if (mode === "fail") {
            return { ok: false, status: 500, json: async () => ({
              code: "db_error", message: "回收站取挂了", details: null }) } as unknown as Response;
          }
          return new Promise<Response>((r) => {
            if (mode === "hold") release = r;
            else r(okResp(recycledItems));
          });
        }
        return okResp([alive]);
      }
      throw new Error("未 mock 的请求: " + url);
    })) as unknown as typeof fetch;
    return { recycledGets: () => gets, release: () => release!(okResp(recycledItems)) };
  }

  it("点击回收站 + refetch 在途：活行保持正常模板，脚注不预告「回收站视图」", async () => {
    const ctl = mockRecycledFetch([dead], "hold");
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    // deferred 门：回收站请求已发出且未 resolve——此刻页面上是「新旗标 + 旧数据」。
    await waitFor(() => expect(ctl.recycledGets()).toBe(1));
    expect(screen.queryByTestId("adb-device-recycler")).toBeNull();
    // 活行此刻画的就是正常操作（负断言不挂在永不渲染的分支里）：主操作在卡上，
    // ⋯ 展开后也没有恢复/彻底删除——合并后「菜单没打开」不算负证据，所以先点开再查。
    const card = screen.getByTestId("adb-device-card-d1");
    expect(card.querySelector('[data-testid="adb-device-test"]')).not.toBeNull();
    await openCardMenu("d1", "adb-device-ask-pilot");
    expect(screen.queryByTestId("adb-device-purge")).toBeNull();
    expect(screen.queryByTestId("adb-device-restore")).toBeNull();
    // 活行自己的 updated_by_name（「删除人」位上它是指鹿为马）与回收站文案都不许出现
    expect(document.body.textContent).not.toContain("最后编辑的老李");
    expect(document.body.textContent).not.toContain("删除人");
    expect(document.body.textContent).not.toContain("回收站视图");
    // 放行：同一段查询此刻必须查得到——上面负断言的正对照
    ctl.release();
    await waitFor(() => expect(screen.getByTestId("adb-device-recycler")).not.toBeNull());
  });

  it("点击回收站 + refetch 500：清行照旧，但模板不跟着翻；脚注不预告「回收站视图」", async () => {
    mockRecycledFetch([dead], "fail");
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    const alert = await screen.findByTestId("adb-device-load-error");
    expect(alert.textContent).toContain("回收站取挂了");
    expect(screen.queryByTestId("adb-device-recycler")).toBeNull();
    expect(document.body.textContent).not.toContain("删除人");
    // shownRecycled 不跟失败的点击：脚注继续按旧数据说话
    expect(document.body.textContent).not.toContain("回收站视图");
    // 既有失败陈述原样保留：catch 清行 → 脚注不作数、空卡墙被 !loadError 挡住
    expect(document.body.textContent).toContain("本次设备列表加载失败，本行计数不作数");
    expect(screen.queryByTestId("adb-device-empty")).toBeNull();
  });

  it("成功切进回收站：删除人照旧出（人名不是 UUID）+ 删除时间走 fmtTime（正对照）", async () => {
    mockRecycledFetch([dead], "ok");
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await waitFor(() => expect(screen.getByTestId("adb-device-restore")).not.toBeNull());
    const recycler = screen.getByTestId("adb-device-recycler").textContent!;
    expect(recycler).toContain("删设备的老李");
    expect(recycler).toContain("2026-11-16 10:00");
    expect(document.body.textContent).not.toContain("u-deleter-uuid");
    expect(document.body.textContent).toContain("回收站视图");
  });

  it("混数据：回收列表里 status:normal 的行没有删除人/彻底删除，真回收行两样都有", async () => {
    mockRecycledFetch([dead, stray], "ok");
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d8")).not.toBeNull());
    const deadCard = screen.getByTestId("adb-device-card-d9");
    const strayCard = screen.getByTestId("adb-device-card-d8");
    // 混进来的活行（d8）先展开 ⋯：它的菜单里没有彻底删除。顺序有意义——
    // 回收行那份菜单一旦进过 DOM，浮层不会自动销毁，负断言就查不到东西了。
    await openCardMenu("d8", "adb-device-ask-pilot");
    expect(strayCard.querySelector('[data-testid="adb-device-recycler"]')).toBeNull();
    expect(screen.queryByTestId("adb-device-purge")).toBeNull();
    // 真回收行（d9）：主操作「恢复」长在卡上，彻底删除在 ⋯ 里
    expect(deadCard.querySelector('[data-testid="adb-device-restore"]')).not.toBeNull();
    expect(deadCard.querySelector('[data-testid="adb-device-recycler"]')!.textContent)
      .toContain("删设备的老李");
    await openCardMenu("d9", "adb-device-purge");
    expect(screen.getByTestId("adb-device-purge")).not.toBeNull();
    expect(document.body.textContent).not.toContain("混进来的编辑者");
    // 正对照：活行按正常操作画（视图级文案仍跟到货的视图走，不受逐行闸影响）
    expect(strayCard.querySelector('[data-testid="adb-device-test"]')).not.toBeNull();
    expect(document.body.textContent).toContain("回收站视图");
  });
});

// ── D121（第四十六轮）：卡片「编辑」（蓝图 :1391）──────────────────────────────
// 此前按钮从未渲染、只有页头注释空头承诺。弹窗只开 PATCH 认的浅字段
// （device_services.py:218-234），提交按后端 None 语义只送改动过的字段；
// serial 只读 + 后端原话引用（:229-230）。手法抄 purge.test.tsx：fetch 层桩记录 calls、
// motion:false（destroyOnHidden 的关窗断言要能落）。
describe("D121 编辑弹窗：浅字段 PATCH 只送改动位，serial 只读", () => {
  interface Req { url: string; method: string; body?: string }
  const res = (status: number, body: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
  const jso = (b: string | undefined) => JSON.parse(b ?? "{}") as Record<string, unknown>;

  function mockPatch(behavior: { ok?: boolean } = {}): Req[] {
    const calls: Req[] = [];
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
      if (method === "GET" && url.includes("/adb-devices?")) {
        return res(200, pageResp([device()]));
      }
      if (method === "PATCH" && /\/adb-devices\/d1$/.test(url)) {
        if (behavior.ok === false) {
          return res(409, { code: "conflict", message: "设备名在回收站占位，请先恢复",
            details: { name: "Pixel6" } });
        }
        return res(200, device());
      }
      // D47-b 步5e：逐台 GET /occupation 的路由**不注册**——列表加载若还在逐台拉占用，
      // 这里直接 throw → loadError → 卡不渲染，openEdit 等待先红（N+1 复活的兜底之二）。
      throw new Error("未 mock 的请求: " + method + " " + url);
    })) as unknown as typeof fetch;
    return calls;
  }
  const patches = (c: Req[]) => c.filter((x) => x.method === "PATCH");

  function renderAdmin() {
    return render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><AdbDevicesPage /></MemoryRouter>
      </ConfigProvider>,
    );
  }

  /** 展开 d1 卡的 ⋯ 点「编辑」，等弹窗就位。 */
  async function openEdit(): Promise<void> {
    await screen.findByTestId("adb-device-card-d1");
    await openCardMenu("d1", "adb-device-edit");
    // 菜单项纯文字（2026-12-03 §3.2）：入口名字从旧的图标 + aria-label 改读文字本体
    expect(screen.getByTestId("adb-device-edit").textContent).toMatch(/^编辑/);
    fireEvent.click(screen.getByTestId("adb-device-edit"));
    await screen.findByTestId("adb-device-edit-ok");
  }

  /** 弹窗真的在屏上（destroyOnHidden + motion:false 下，关闭 = 节点整个从 DOM 消失）。 */
  function editModalVisible(): boolean {
    const wrap = screen.queryByTestId("adb-device-edit-ok")
      ?.closest(".ant-modal-wrap") as HTMLElement | undefined;
    return wrap != null && wrap.style.display !== "none";
  }

  it("弹窗预填当前值：name=本名、两个开关跟 enabled/project_public、串号只读带后端原话", async () => {
    mockPatch();
    renderAdmin();
    await openEdit();
    expect((screen.getByTestId("adb-device-edit-name") as HTMLInputElement).value).toBe("Pixel6");
    expect(screen.getByTestId("adb-device-edit-enabled").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("adb-device-edit-public").getAttribute("aria-checked")).toBe("true");
    // serial 只读：弹窗里唯一的文本输入框是 name；串号不出现在任何 input 的 value 里
    // （antd5 Switch 是 button[role=switch]，不产 input）
    const modal = screen.getByTestId("adb-device-edit-ok").closest(".ant-modal") as HTMLElement;
    const inputs = Array.from(modal.querySelectorAll("input"));
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toBe(screen.getByTestId("adb-device-edit-name"));
    for (const el of inputs) expect(el.value).not.toContain("5555");
    // hint 行摊出串号 + 后端 422 的原话（debug_services 同款「原话引用」口径）
    const hint = screen.getByTestId("adb-device-edit-serial-hint").textContent!;
    expect(hint).toContain("192.168.1.20:5555");
    expect(hint).toContain("改 serial/connect_type 请用设备的「测试连接」端点完成重验，不直接 PATCH——连不上的对象不该静默入库");
  });

  it("只改名字：PATCH body 逐字 {project_id,name}，其余字段一个不带；成功后关窗并 load() 刷新", async () => {
    const calls = mockPatch();
    renderAdmin();
    await openEdit();
    fireEvent.change(screen.getByTestId("adb-device-edit-name"), { target: { value: "Pixel6 改" } });
    fireEvent.click(screen.getByTestId("adb-device-edit-ok"));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(patches(calls)[0].url).toBe("/api/v1/adb-devices/d1");
    // None 语义：没动的 enabled/project_public 不得出现在 body 里
    expect(jso(patches(calls)[0].body)).toEqual({ project_id: "p1", name: "Pixel6 改" });
    // 成功：toast + 关窗 + 列表重拉（list GET 第 2 次发出 = load()）
    await waitFor(() => expect(editModalVisible()).toBe(false));
    await waitFor(() => expect(calls.filter((x) => x.method === "GET"
      && x.url.includes("/adb-devices?")).length).toBeGreaterThanOrEqual(2));
  });

  it("只拨停用开关：body 逐字 {project_id,enabled:false}，name 原样未送", async () => {
    const calls = mockPatch();
    renderAdmin();
    await openEdit();
    fireEvent.click(screen.getByTestId("adb-device-edit-enabled"));
    fireEvent.click(screen.getByTestId("adb-device-edit-ok"));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(jso(patches(calls)[0].body)).toEqual({ project_id: "p1", enabled: false });
  });

  it("一个字没改：不发 PATCH，直接关窗", async () => {
    const calls = mockPatch();
    renderAdmin();
    await openEdit();
    fireEvent.click(screen.getByTestId("adb-device-edit-ok"));
    await waitFor(() => expect(editModalVisible()).toBe(false));
    expect(patches(calls)).toHaveLength(0);
  });

  it("409 重名（回收站占位变体）：弹窗不关，toast 原话弹回，PATCH 只发过一次", async () => {
    const calls = mockPatch({ ok: false });
    renderAdmin();
    await openEdit();
    fireEvent.change(screen.getByTestId("adb-device-edit-name"), { target: { value: "Pixel6 改" } });
    fireEvent.click(screen.getByTestId("adb-device-edit-ok"));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    // toast 原样带后端消息（client.ts:99 非 silent 必弹）
    await waitFor(() => expect(document.body.textContent).toContain("设备名在回收站占位，请先恢复"));
    expect(editModalVisible()).toBe(true);
  });

  it("回收卡没有「编辑」（只有恢复/彻底删除），且没有「测试连接」", async () => {
    const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null });
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/adb-devices?")) {
        return { ok: true, status: 200, json: async () => pageResp(
          url.includes("recycled=true") ? [dead] : [device()]),
        } as unknown as Response;
      }
      throw new Error("未 mock 的请求: " + url);
    })) as unknown as typeof fetch;
    renderAdmin();
    await screen.findByTestId("adb-device-card-d1");
    // 活卡先立正对照：⋯ 展开后「编辑」在
    await openCardMenu("d1", "adb-device-edit");
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d9")).not.toBeNull());
    const dc = screen.getByTestId("adb-device-card-d9");
    // 回收卡：主操作是恢复，⋯ 里只有彻底删除。活卡那份菜单浮层随卡片卸载一起下桌，
    // 所以下面三条负断言查的是「这一屏真的没有」，不是「没点开所以看不到」。
    expect(dc.querySelector('[data-testid="adb-device-restore"]')).not.toBeNull();
    await openCardMenu("d9", "adb-device-purge");
    expect(screen.queryByTestId("adb-device-edit")).toBeNull();
    expect(screen.queryByTestId("adb-device-test")).toBeNull();
  });
});

// ── D125（第四十七轮）：软删/彻底删除文案不再引后端从不发的「默认设备未绑定」────
// 后端真话只有 debug_services.py:202-204 那一句，且只钉在「默认设备指向不可用设备」这一支；
// purge 勾选解绑走 debug_services.py:195-197（default_device=None → 任一空闲），不因这台设备报错
// ——但 :205-206 还有一句：项目零可用设备时「任一空闲」自己挑不出，文案两半都得说（钉在下面）。
describe("D125 删除文案：引后端原话，解绑说「任一空闲不报错」", () => {
  const SUFFIX = "不在本项目可用设备里（未登记 / 已停用 / 已回收）：这一步没有设备可跑";

  function renderAdmin() {
    return render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><AdbDevicesPage /></MemoryRouter>
      </ConfigProvider>,
    );
  }

  it("软删确认：含后端原话（按该卡 serial 代入 who+repr 前缀），旧假串「默认设备未绑定」绝迹", async () => {
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/adb-devices?")) {
        return { ok: true, status: 200, json: async () => pageResp([device()]) } as unknown as Response;
      }
      throw new Error("未 mock 的请求: " + url);
    })) as unknown as typeof fetch;
    renderAdmin();
    await screen.findByTestId("adb-device-card-d1");
    // 「放入回收站」在 ⋯ 里（2026-12-03 §3：危险项不进主操作位）
    await openCardMenu("d1", "adb-device-delete");
    fireEvent.click(screen.getByTestId("adb-device-delete"));
    const box = await screen.findByText("把「Pixel6」放入回收站？",
      { selector: ".ant-modal-confirm-title" });
    const content = (box.closest(".ant-modal-confirm") as HTMLElement)
      .querySelector(".ant-modal-confirm-content")!.textContent!;
    expect(content).toContain(`默认设备 '192.168.1.20:5555' ${SUFFIX}`);
    expect(document.body.textContent).not.toContain("默认设备未绑定");
  });

  it("彻底删除「释放引用」说明：解绑后按「任一空闲」不报错；旧假串绝迹", async () => {
    const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null });
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/adb-devices?")) {
        return { ok: true, status: 200, json: async () => pageResp(
          url.includes("recycled=true") ? [dead] : [device()]) } as unknown as Response;
      }
      throw new Error("未 mock 的请求: " + url);
    })) as unknown as typeof fetch;
    renderAdmin();
    await screen.findByTestId("adb-device-card-d1");
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await openCardMenu("d9", "adb-device-purge");
    fireEvent.click(screen.getByTestId("adb-device-purge"));
    await screen.findByTestId("adb-device-purge-confirm");
    expect(document.body.textContent).toContain("解绑后那些用例执行时按「任一空闲」挑设备");
    // 后半个真话也要钉：debug_services.py:205-206——项目零可用设备时任一空闲自己也报错。
    // 不钉的话，下一轮「精简文案」会把这半句优化成一张新的空头支票。
    expect(document.body.textContent).toContain("「任一空闲」自己也挑不出");
    expect(document.body.textContent).not.toContain("默认设备未绑定");
  });
});

// ── D224：设备卡片墙的 D47-a 三件套（视图保存 / 高级搜索） ─────────────────
describe("D224 高级搜索", () => {
  it("空条件不拼 filter；应用「设备名包含 登录」后列表请求带条件 JSON（卡片墙不渲染列设置）", async () => {
    const h = mockBackend([device(), OCCUPIED]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    expect(lastListQ(h).has("filter")).toBe(false);
    // 卡片墙没有可切列的表格：列设置按钮不渲染（不摆点了没反应的假钮）
    expect(screen.queryByTestId("lt-cols")).toBeNull();

    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));

    await waitFor(() => expect(lastListQ(h).get("filter")).toBeTruthy());
    expect(JSON.parse(lastListQ(h).get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "登录" }],
    });
    // 条件变更回第 1 页（与 state/回收站同一个口径）
    expect(lastListQ(h).get("current")).toBe("1");
  });

  it("与 state 三档并行：先切「空闲」再应用条件，两个参数同时在请求里", async () => {
    const h = mockBackend([device(), OCCUPIED, OFFLINE]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    fireEvent.click(within(screen.getByTestId("adb-device-filter")).getByText("空闲"));
    await waitFor(() => expect(lastListQ(h).get("state")).toBe("idle"));

    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "Pixel" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));

    await waitFor(() => expect(lastListQ(h).get("filter")).toBeTruthy());
    expect(lastListQ(h).get("state")).toBe("idle");
  });
});
// ── §8 六档着色与授权引导（卡片渲染层）─────────────────────────────────────────
// 纯函数与词表的判据在 adb/authState.test.ts；这里只钉「读到了帧之后卡面长成什么样」。
// 每档都配一枚同页对照：只有「未授权变了」的证据，无法排除「整页全变红」这种一起改坏。
describe("§8 卡片六档着色：未授权抢主操作，标签文字一个字不动", () => {
  const UNAUTH_HINT = "设备未授权：点亮屏幕，在「允许 USB 调试」上点允许；Android 11+ 的授权可能 7 天到期，需要重新授权";
  const unauth = (over: Partial<Row> = {}) => device({
    id: "d4", name: "Mi 10 Pro", serial: "c966ebc3", connect_type: "usb", wifi_addr: null,
    last_state: { model: "Mi 10 Pro", os: "13", online: false, battery_level: 71,
      last_check_at: RECENT_ISO, auth_state: "unauthorized", raw_state: "unauthorized",
      error_kind: "auth", auth_hint: UNAUTH_HINT }, ...over,
  });

  it("未授权卡：点=红 var、标签仍是「离线」二字、卡不灰、主操作换成「去看授权引导」", async () => {
    mockBackend([unauth(), OFFLINE]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d4")).not.toBeNull());
    const card = screen.getByTestId("adb-device-card-d4");

    // ① 点着色：读的是 auth_state 不是 online —— online 此刻是 false，若代码还读 online
    //    这里就是灰色 var（下面的 offline 对照正是灰的，能区分开）。
    expect(card.querySelector('[data-testid="adb-device-dot"]')!.getAttribute("style") ?? "")
      .toContain("--tp-func-error");
    // ② 诚实口径冻结：标签文字仍是「离线」（与筛选条/后端 state 词表逐字对齐），只有色跟手
    expect(card.querySelector('[data-testid="adb-device-state"]')!.textContent).toBe("离线");
    expect(card.querySelector('[data-testid="adb-device-state"]')!.className).toContain("ant-tag-red");
    // ③ 不许只有一片灰：opacity 保持 1（灰的是同页那台真离线机）
    expect(card.getAttribute("style") ?? "").toContain("opacity: 1");
    expect(screen.getByTestId("adb-device-card-d3").getAttribute("style") ?? "")
      .toContain("opacity: 0.72");
    // ④ 卡面那句「动什么」用后端原话，一字不改
    expect(screen.getByTestId("adb-device-auth-line").textContent).toBe(UNAUTH_HINT);
    // ⑤ 主操作换人：引导在主操作位，「测试连接」退 ⋯（能力不撤，只是让位）
    expect(screen.getByTestId("adb-device-auth-guide").textContent).toBe("去看授权引导");
    expect(card.querySelector('[data-testid="adb-device-test"]')).toBeNull();
    await openCardMenu("d4", "adb-device-test");
    expect(screen.getAllByTestId("adb-device-test").length).toBeGreaterThan(0);
    // 同页对照：真离线那台主操作仍是「测试连接」、没有引导入口
    expect(screen.getByTestId("adb-device-card-d3").querySelector('[data-testid="adb-device-auth-guide"]')).toBeNull();
    expect(screen.getByTestId("adb-device-card-d3").querySelector('[data-testid="adb-device-test"]')).not.toBeNull();
  });

  it("点引导打开正文：步骤逐条列、出处单独一行、hint 与 adb 原词各占一格", async () => {
    mockBackend([unauth()]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-auth-guide")).not.toBeNull());
    fireEvent.click(screen.getByTestId("adb-device-auth-guide"));

    const box = await screen.findByTestId("adb-auth-guide");
    expect(screen.getByTestId("adb-auth-guide-dot").getAttribute("style") ?? "").toContain("--tp-func-error");
    expect(screen.getByTestId("adb-auth-guide-hint").textContent).toBe(UNAUTH_HINT);
    // 官方成文 vs 社区经验分开标：AOSP 常量是前者，「撤销授权在哪一版」是后者
    expect(box.textContent).toContain("604800000");
    expect(screen.getByTestId("adb-auth-guide-source").textContent).toContain("社区经验");
    expect(screen.getAllByTestId("adb-auth-guide-steps").length).toBe(1);
    expect(within(screen.getByTestId("adb-auth-guide-steps")).getAllByRole("listitem").length)
      .toBeGreaterThanOrEqual(2);
    // 关掉后不再占屏（弹窗是 open 直连，不关会带进下一条的「不在 DOM」断言）
    fireEvent.click(screen.getByTestId("adb-auth-guide-close"));
    await waitFor(() => expect(screen.queryByTestId("adb-auth-guide")).toBeNull());
  });

  it("authorizing 只给话不抢主操作（正确处置是「等」）；error 无 hint 时补 adb 原词", async () => {
    mockBackend([
      device({ id: "d5", last_state: { model: "Pixel 7", os: "14", online: false, battery_level: 55,
        last_check_at: RECENT_ISO, auth_state: "authorizing", raw_state: "authorizing",
        error_kind: "auth", auth_hint: "设备正在协商授权，等 2–5 秒再刷新，先别急着重连" } }),
      device({ id: "d6", last_state: { model: "Nexus 5", os: "8", online: false, battery_level: 30,
        last_check_at: RECENT_ISO, auth_state: "error", raw_state: "bootloader", error_kind: "other",
        auth_hint: null } }),
    ]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d5")).not.toBeNull());

    const c5 = screen.getByTestId("adb-device-card-d5");
    expect(screen.getByTestId("adb-device-card-d5").querySelector('[data-testid="adb-device-dot"]')!
      .getAttribute("style") ?? "").toContain("--tp-func-processing");
    // 等字辈不给动手入口：主操作仍是「测试连接」，引导钮不在（这一条钉住 authGuideOpen 的窄口径）
    expect(c5.querySelector('[data-testid="adb-device-auth-guide"]')).toBeNull();
    expect(c5.querySelector('[data-testid="adb-device-test"]')).not.toBeNull();
    // 协商中/连接中也不算「这台没了」：不压灰
    expect(c5.getAttribute("style") ?? "").toContain("opacity: 1");

    const c6 = screen.getByTestId("adb-device-card-d6");
    expect(c6.querySelector('[data-testid="adb-device-dot"]')!.getAttribute("style") ?? "")
      .toContain("--tp-func-warning");
    expect(within(c6).getByTestId("adb-device-auth-line").textContent).toContain("bootloader");
    expect(c6.getAttribute("style") ?? "").toContain("opacity: 0.72");
  });

  it("旧行没有 auth_state（历史帧）：点回到灰 var、无授权行、主操作仍是测试连接——不抛不猜", async () => {
    mockBackend([device()]);
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("adb-device-card-d1")).not.toBeNull());
    const card = screen.getByTestId("adb-device-card-d1");
    expect(card.querySelector('[data-testid="adb-device-dot"]')!.getAttribute("style") ?? "")
      .toContain("--tp-text-4");
    expect(screen.queryByTestId("adb-device-auth-line")).toBeNull();
    expect(card.querySelector('[data-testid="adb-device-auth-guide"]')).toBeNull();
    expect(card.querySelector('[data-testid="adb-device-test"]')).not.toBeNull();
  });
});

// ── D415 排错抽屉 + D408-b CVE 黄条 ──────────────────────────────────────────
// 三条口径各配一条腿，因为它们是三种不同的错法：① 「没读到」被画成结论（三态塌缩）；
// ② 我们的建议混进 adb 原话（§9 规则 1）；③ 没命中时补一句通用安慰话（§9 规则 2）。
// 纯函数三条（riskBannerText/capLabel/planVerdict）在组件外就能判全，组件腿只补
// 「这些判断真接到了 DOM 上」——第十三道门：能力被算出来但没派发，等于没有。

const RISK_HIT: AdbDeviceRiskOut = {
  triggered: true, sdk: 33, port: 5555, sdk_ok: true, transport_ok: true, port_ok: true,
  text: "后端那句 CVE 原文（前端不抄，只渲染这一串）",
};
const RISK_UNKNOWN: AdbDeviceRiskOut = {
  triggered: null, sdk: null, port: 5555, sdk_ok: null, transport_ok: true, port_ok: true, text: null,
};
const RISK_MISS: AdbDeviceRiskOut = {
  triggered: false, sdk: 30, port: 5556, sdk_ok: true, transport_ok: true, port_ok: false, text: null,
};

function tsOut(over: Partial<AdbDeviceTroubleshootOut> = {}): AdbDeviceTroubleshootOut {
  return {
    device_id: "d1", name: "Pixel6", serial: "192.168.1.20:5555", transport: "tcpip",
    auth_state: "unauthorized", auth_hint: "在设备屏幕上点「允许 USB 调试」",
    raw_state: "unauthorized", sdk: 33, os_version: "13", model: "Pixel 6", hw_serial: "ABC",
    last_check_at: RECENT_ISO,
    error: null,
    device_caps: { wireless_tls: true, tv_wear_wireless: false },
    host_caps: { pair_cli: true, mdns: null, adb_wifi2_auto_reconnect: false },
    host_readings_fresh: false,
    plan: { ok: true, gate: null, reason: null, verbs: ["connect", "get_state"],
      reconnect_via: "disconnect_connect", advisory: false },
    risk: null, ...over,
  };
}

/** 点开一张卡的排错抽屉并等取数落地（菜单是 portal，先展开再点，同 openCardMenu）。 */
async function openTroubleshoot(cardId = "d1"): Promise<void> {
  await openCardMenu(cardId, "adb-device-troubleshoot");
  fireEvent.click(screen.getByTestId("adb-device-troubleshoot"));
  await screen.findByTestId("adb-ts-body");
}

describe("riskBannerText（D408-b：只有 triggered===true 才画，且只画后端那句）", () => {
  it("true → 后端原文；false / null / 缺键 / text=null → 什么都不画", () => {
    expect(riskBannerText(RISK_HIT)).toBe(RISK_HIT.text);
    // false =「实读且不成立」：理直气壮地不画
    expect(riskBannerText(RISK_MISS)).toBeNull();
    // null =「判不了」：不画黄条，也不许由这里返回一句「无风险」（调用方拿到 null 就是不渲染）
    expect(riskBannerText(RISK_UNKNOWN)).toBeNull();
    expect(riskBannerText(null)).toBeNull();
    expect(riskBannerText(undefined)).toBeNull();
    // triggered=true 但 text 缺失（后端常量被搬走）→ null，不画一个空警告条
    expect(riskBannerText({ ...RISK_HIT, text: null })).toBeNull();
  });
  it("判据是 triggered 这一枚，不由 sdk_ok 之类分维代劳", () => {
    // 反例形状：三枚分维全 true 但总判定是 null（分维与总值各自三态，前端不许自己「与」一遍）
    expect(riskBannerText({ ...RISK_HIT, triggered: null })).toBeNull();
    // 再钉另一个方向：**有句子但没有命中**也不画。后端当前保证 text 只在 triggered=True 时给
    // （adb_risk.py:129），所以这条在真实响应里撞不到——它钉的是**前端的判据本身**：
    // 万一哪天 text 改成「两种情况都填、由前端挑」，`triggered != null` 这种写法就会把
    // false 也画成黄条。上一版的腿只喂 text=null 的 false，那条变异（`!= null`）当场存活。
    expect(riskBannerText({ ...RISK_MISS, text: "一句后端给的话" })).toBeNull();
    expect(riskBannerText({ ...RISK_UNKNOWN, text: "一句后端给的话" })).toBeNull();
  });
});

describe("capLabel / planVerdict（能力位与通路结论的三态措辞）", () => {
  it("true/false/null 是三个词：「未知」不等于「否」", () => {
    expect(capLabel(true)).toBe("是");
    expect(capLabel(false)).toBe("否");
    expect(capLabel(null)).toBe("未知");
    expect(capLabel(undefined)).toBe("未知");
  });
  it("advisory 那一格不许写成「这台不行」", () => {
    const adv = planVerdict({ ok: false, gate: "sdk_unknown", reason: "读不到设备 SDK",
      verbs: [], reconnect_via: "none", advisory: true });
    expect(adv?.tone).toBe("advisory");
    expect(adv?.label).toContain("不是这台不行");
    // 真闸门与 advisory 是两种话：把 blocked 也写成软话等于替缺陷打掩护
    expect(planVerdict({ ok: false, gate: "mdns_unavailable", reason: "宿主机没有 mDNS",
      verbs: [], reconnect_via: "none", advisory: false })?.tone).toBe("blocked");
    expect(planVerdict({ ok: true, gate: null, reason: null, verbs: ["connect"],
      reconnect_via: "disconnect_connect", advisory: false })?.tone).toBe("ok");
    expect(planVerdict(null)).toBeNull();
    expect(planVerdict(undefined)).toBeNull();
  });
});

describe("D415 排错抽屉：入口、出处时刻、原文/建议分离、能力位分栏", () => {
  it("⋯ 菜单里有「排错」，点开默认不发 host_probe（打开抽屉不起 adb 子进程）", async () => {
    const h = mockBackend([device()], { ts: () => tsOut() });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    expect(h.tsUrls.length).toBe(1);
    const q = new URLSearchParams(h.tsUrls[0].split("?")[1]);
    expect(q.get("project_id")).toBe("p1");
    // 「probe=false 不拼参数」是 api/adb.ts 的写法；这里钉的是**默认路径没有 true**
    expect(q.has("host_probe")).toBe(false);
  });

  it("点「重新检测本机 adb」把 host_probe=true 发出去（第二次取数是真的重探）", async () => {
    const h = mockBackend([device()], { ts: () => tsOut({ host_readings_fresh: true }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    fireEvent.click(screen.getByTestId("adb-ts-probe"));
    await waitFor(() => expect(h.tsUrls.length).toBe(2));
    const q = new URLSearchParams(h.tsUrls[1].split("?")[1]);
    expect(q.get("host_probe")).toBe("true");
    // footer 那句跟着读数走：这次说的是「刚刚探的」
    await waitFor(() => expect(screen.getByTestId("adb-ts-readings-fresh").textContent)
      .toContain("刚刚探的"));
  });

  it("打开即说「这是 X 前那次读到的」，缓存态与实探态两种措辞都在（不许冒充实时）", async () => {
    mockBackend([device()], { ts: () => tsOut({ host_readings_fresh: false }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    expect(screen.getByTestId("adb-ts-stamp").textContent).toContain("不是此刻的 adb 状态");
    expect(screen.getByTestId("adb-ts-stamp").textContent).toMatch(/心跳\/测试/);
    expect(screen.getByTestId("adb-ts-readings-fresh").textContent).toContain("缓存");
    // 全抽屉不许出现「此刻一切正常」式的实时断言：「此刻」这个词只允许出现在上面那句否定里
    expect((screen.getByTestId("adb-ts-body").textContent ?? "").split("此刻")).toHaveLength(2);
  });

  it("原文走 EchoBlock 直出，建议是另一格：两者不混排（§9 规则 1）", async () => {
    mockBackend([device()], { ts: () => tsOut({
      error: { kind: "auth", where: "device_ui", message: "设备端未点允许",
        action: "在设备上点「允许」后重连", marker: "unauthorized",
        text: "error: device unauthorized. This adb server $ADB_VENDOR_KEYS is not set",
        ownership_note: null, state_error_kind: "auth" } }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    const pre = screen.getByTestId("adb-echo-text");
    // 原话一格：逐字（未翻译未精简），且**只有**原话
    expect(pre.textContent).toContain("$ADB_VENDOR_KEYS is not set");
    expect(pre.textContent).not.toContain("设备端未点允许");
    // 建议一格：message 与 action 各在其位
    expect(screen.getByTestId("adb-ts-advice").textContent).toContain("设备端未点允许");
    expect(screen.getByTestId("adb-ts-action").textContent).toContain("在设备上点「允许」后重连");
  });

  it("没命中（message=null）时明说没有建议，不补通用安慰话（§9 规则 2）", async () => {
    mockBackend([device()], { ts: () => tsOut({
      error: { kind: "unknown", where: "device_ui", message: null, action: null, marker: null,
        text: "some brand-new adb wording nobody has seen", ownership_note: null,
        state_error_kind: "other" } }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    expect(screen.getByTestId("adb-echo-text").textContent)
      .toContain("some brand-new adb wording nobody has seen");
    expect(screen.getByTestId("adb-ts-unknown").textContent).toContain("没有对应的处置建议");
    // 状态词也没认出来时那句附话要在（state_error_kind=other 的那格）
    expect(screen.getByTestId("adb-ts-unknown").textContent).toContain("状态词也没认出来");
    // 诚实口径的句子是冻结项 ⇒ **整句全等**，不是 toContain。上一版配的两条
    // `not.toContain("重启设备试试")` / `not.toContain("换个 USB 线")` 全被
    // 「试试重启设备或换一根 USB 线。」这种改写绕过（变异实测存活）——字符串型负向断言
    // 挡不住换词的编造，只有整句锁定才行。
    expect(screen.getByTestId("adb-ts-unknown").textContent?.replace(/\s+/g, "")).toBe(
      "这条原文我们没有对应的处置建议，只做原文照抄。（状态词也没认出来。）");
    // 硬负向：建议格不存在
    expect(screen.queryByTestId("adb-ts-advice")).toBeNull();
    // 全抽屉不出现「动手类」祈使句：按**语气**筛而不是按具体措辞列黑名单（黑名单可被换词绕过）。
    // 抽屉里唯一许可的祈使来自后端 auth_hint（那句本就该是指路），所以只看未知那一格所在段。
    const body = screen.getByTestId("adb-ts-body").textContent ?? "";
    expect(/试试|换个?USB|重启一下/.test(body)).toBe(false);
  });

  it("没有原文 ≠ 没有错误：裸状态词时明说「只有状态词」", async () => {
    mockBackend([device()], { ts: () => tsOut({ error: null }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    expect(screen.getByTestId("adb-ts-no-error-text").textContent).toContain("只有状态词");
    expect(screen.queryByTestId("adb-echo-text")).toBeNull();
    // 状态那格仍在：它是此刻唯一的证据，不能因为「没有错误块」就一起消失
    expect(screen.getByTestId("adb-ts-auth-state").textContent).toBe("unauthorized");
    expect(screen.getByTestId("adb-ts-auth-hint").textContent).toContain("允许 USB 调试");
  });

  it("host/platform 的归属句单独一格（人不该去折腾没坏的 USB 线）", async () => {
    mockBackend([device()], { ts: () => tsOut({
      error: { kind: "permission", where: "host", message: "宿主机没装 adb 驱动",
        action: null, marker: "no such device", text: "adb: no such device",
        ownership_note: "这不是你的设备的问题，是这台执行机（宿主机）的问题。",
        state_error_kind: "host" } }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    expect(screen.getByTestId("adb-ts-ownership").textContent).toContain("不是你的设备的问题");
  });

  it("能力位分两栏且三态各自可见：设备侧与主机侧不合并（跨主语会造出假绿）", async () => {
    mockBackend([device()], { ts: () => tsOut() });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    const body = screen.getByTestId("adb-ts-body");
    // 两栏的标题都在（合并成一栏就没有第二句标题）
    expect(body.textContent).toContain("这台设备（按 Android 版本）");
    expect(body.textContent).toContain("这台执行机（按 adb 版本与 mDNS 探活");
    // **键集合全等**，不是「该在的都在」。上一版只断言 device-wireless_tls / device-tv_wear /
    // host-mdns 三枚存在，于是把 host 三枚并进设备栏的变异（主语合并，正是本卡要消灭的
    // 「设备是 A14 所以 mDNS 可用」）照样存活——存在性断言看不见多出来的那一半。
    const capIds = (prefix: string) => [...screen.getByTestId("adb-ts-caps")
      .querySelectorAll(`[data-testid^="${prefix}"]`)]
      .map((n) => n.getAttribute("data-testid"))!.sort();
    expect(capIds("adb-ts-cap-device-")).toEqual([
      "adb-ts-cap-device-tv_wear_wireless", "adb-ts-cap-device-wireless_tls"]);
    expect(capIds("adb-ts-cap-host-")).toEqual([
      "adb-ts-cap-host-adb_wifi2_auto_reconnect", "adb-ts-cap-host-mdns", "adb-ts-cap-host-pair_cli"]);
    expect(screen.getByTestId("adb-ts-cap-device-wireless_tls").textContent).toContain("是");
    expect(screen.getByTestId("adb-ts-cap-device-tv_wear_wireless").textContent).toContain("否");
    // mdns=null → 画「未知」，不许塌成「否」（否＝探过且不支持，未知＝压根没探）
    expect(screen.getByTestId("adb-ts-cap-host-mdns").textContent).toContain("未知");
    expect(screen.getByTestId("adb-ts-cap-host-pair_cli").textContent).toContain("是");
    expect(screen.getByTestId("adb-ts-cap-host-adb_wifi2_auto_reconnect").textContent).toContain("否");
  });

  it("通路那一格说清「这一步会发什么」并声明一个都没发", async () => {
    mockBackend([device()], { ts: () => tsOut() });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    const verbs = screen.getByTestId("adb-ts-plan-verbs").textContent ?? "";
    expect(verbs).toContain("connect → get_state");
    expect(verbs).toContain("一个都没发");
    expect(verbs).toContain("disconnect_connect");
    expect(screen.getByTestId("adb-ts-plan-tone").textContent).toContain("可以连");
  });

  it("抽屉里 CVE 读数不全时说的是「判不了 + 三枚分维」，而不是「无风险」", async () => {
    mockBackend([device()], { ts: () => tsOut({ risk: RISK_UNKNOWN }) });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    const txt = screen.getByTestId("adb-ts-risk-unknown").textContent ?? "";
    // 诚实口径句子是冻结项 ⇒ 整句全等（子串 + 黑名单会被换词绕过，见上面那条「改写绕过」的学费）。
    // 两侧同抹空白：JSX 里换行 + 缩进会造出/吞掉 textContent 的空格（`SDK {x}` 这种插值前后
    // 根本没空格），只抹一侧等于把排版写进了断言。
    const flat = (s: string) => s.replace(/\s+/g, "");
    expect(flat(txt)).toBe(flat(
      "安全读数不全，判不了这台是否落在影响面里（SDK 未知 · 通路 是 · 端口 是）。"
      + "「没有提示」不等于「没有风险」。"));
    expect(txt).toContain("SDK 未知");
    expect(screen.queryByTestId("adb-ts-risk")).toBeNull();
  });

  it("取数失败：原话画在正文里（silent 请求不靠 toast 交代）", async () => {
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => json }) as unknown as Response;
    global.fetch = vi.fn(stormyFetch(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/filter-meta")) return resp(ADB_DEVICE_META);
      if (url.includes("/saved-views")) return resp([]);
      if (/\/troubleshoot\?/.test(url)) {
        return resp({ code: "not_found", message: "ADB 设备不存在（在回收站）" }, 404);
      }
      if (/\/adb-devices\?/.test(url)) return resp(pageResp([device()]));
      throw new Error("未 mock 的请求: " + url);
    })) as unknown as typeof fetch;
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    await openTroubleshoot();
    expect(screen.getByTestId("adb-ts-error").textContent).toContain("取不到排错信息");
    expect(screen.getByTestId("adb-echo-text").textContent).toContain("在回收站");
  });
});

describe("D408-b 卡片黄条", () => {
  it("triggered=true 的卡画黄条且句子逐字是后端那句；false/null/缺键的卡什么都不画", async () => {
    mockBackend([
      device({ id: "d1", risk: RISK_HIT }),
      device({ id: "d2", name: "小米", risk: RISK_MISS }),
      device({ id: "d3", name: "Nexus", risk: RISK_UNKNOWN }),
      device({ id: "d4", name: "没这格", risk: undefined }),
    ], { ts: () => tsOut() });
    render(<MemoryRouter><AdbDevicesPage /></MemoryRouter>);
    await screen.findByTestId("adb-device-card-d1");
    const banner = screen.getByTestId("adb-device-risk");
    expect(banner.textContent).toBe(RISK_HIT.text);
    // 只有一张卡有黄条：false 不画（读到了且不成立），null 也不画（判不了 ≠ 有风险）
    expect(document.querySelectorAll('[data-testid="adb-device-risk"]').length).toBe(1);
    for (const id of ["d2", "d3", "d4"]) {
      expect(screen.getByTestId("adb-device-card-" + id)
        .querySelector('[data-testid="adb-device-risk"]')).toBeNull();
    }
    // 卡片上**不**冒出反向结论：没黄条的三张卡也不许被标成「无风险」
    expect(document.body.textContent).not.toContain("无风险");
  });

  it("回收站卡不给排错入口（与后端 not_found 拦截同一口径，前端不摆必败的按钮）", async () => {
    const dead = device({ id: "d9", name: "被删的机器", status: "recycled", last_state: null });
    mockBackend([device()], { recycledRows: [dead], ts: () => tsOut() });
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><AdbDevicesPage /></MemoryRouter>
      </ConfigProvider>,
    );
    await screen.findByTestId("adb-device-card-d1");
    fireEvent.click(screen.getByTestId("adb-device-recycled"));
    await screen.findByTestId("adb-device-card-d9");
    // 回收站卡的 ⋯ 里只有「彻底删除」
    await openCardMenu("d9", "adb-device-purge");
    expect(screen.queryByTestId("adb-device-troubleshoot")).toBeNull();
  });
});
