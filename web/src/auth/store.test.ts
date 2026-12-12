// @vitest-environment jsdom
// ↑ 本文件不是组件测试（没有 React），但 bootstrap 读写 localStorage —— vitest.config 默认
//   node 环境（只有 *.test.tsx 自动走 jsdom），所以这里显式要 jsdom，而不是为了跑测试
//   把一个纯 store 单测改名成 .tsx。
//
// bootstrap 对 localStorage 项目快照的处置（store.ts:60-84）。
//
// 起因（2026-11-25 业主实机）：顶栏项目选择框显示一串 uuid `ab8974c1-…`，全站项目页
// 对着一个库里已经不存在的项目发请求（GET /projects/{id} → 403）。原因是 tp_project 被
// 整体信任：项目被删、库被重置、身份被移出项目之后，快照还在，就一直用下去。
//
// 口径钉三条，正反都在：
//   ① 服务端明确说「没有这个项目」（403/404）→ 清快照 + 项目归零（退回「先选项目」）；
//   ② 服务端说不清（500/网络断）→ **保留**快照（网络抖一下不该把人的项目抹掉）；
//   ③ 服务端认这个项目 → 用服务端那份覆盖（my_perms 可能变了，旧快照里甚至没有这个字段）。
// 【不证明什么】
//   · 按钮级渲染怎么消费 my_perms 归 auth/perms.test.ts 与各页测试；
//   · 顶栏「当前项目已失效，请重新选择」那句占位是 shell.tsx 的事（gone 由列表比对得出），
//     本文件只钉快照本身会不会被清。
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  getToken: vi.fn(() => "tok"),
  setToken: vi.fn(),
  onUnauthorized: vi.fn(),
  callLogout: vi.fn(),
}));
vi.mock("../api/client", () => api);

import { useAuth } from "./store";
import type { ProjectOut, UserOut } from "./store";

const KEY = "tp_project";
const USER: UserOut = {
  id: "u1", account: "admin", name: "系统管理员", email: null,
  is_system_admin: true, status: "active",
};
const SNAPSHOT: ProjectOut = {
  id: "ab8974c1-2d3f-404e-846f-34b92e7baa52", name: "旧项目", description: null,
  status: "normal", my_role: "PROJECT_ADMIN",
};

/** 放行一次微任务队列：bootstrap 里那次回拉是 fire-and-forget（不阻塞首屏）。 */
async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

function bad(status: number): Error & { status: number } {
  return Object.assign(new Error("http_" + status), { status });
}

beforeEach(() => {
  localStorage.clear();
  api.get.mockReset();
  api.getToken.mockReturnValue("tok");
  useAuth.setState({ user: null, project: null, ready: false });
});

describe("bootstrap：项目快照必须和库对得上", () => {
  it("GET /projects/{id} 403（项目已删/已移出）→ 快照删除、project 归零", async () => {
    localStorage.setItem(KEY, JSON.stringify(SNAPSHOT));
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      if (path === "/projects/" + SNAPSHOT.id) throw bad(403);
      throw new Error("unexpected " + path);
    });
    await useAuth.getState().bootstrap();
    expect(useAuth.getState().project?.id).toBe(SNAPSHOT.id); // 首帧仍按快照渲染（不闪）
    await flush();
    expect(useAuth.getState().project).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(useAuth.getState().ready).toBe(true);
  });

  it("404 同 403：都是「这个项目对你没有了」的确定答复", async () => {
    localStorage.setItem(KEY, JSON.stringify(SNAPSHOT));
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      throw bad(404);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("500 / 网络断 → 保留快照，不许把人的项目抹掉（对照上两条）", async () => {
    localStorage.setItem(KEY, JSON.stringify(SNAPSHOT));
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      throw bad(500);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project?.id).toBe(SNAPSHOT.id);
    expect(JSON.parse(localStorage.getItem(KEY)!).id).toBe(SNAPSHOT.id);
  });

  it("服务端认这个项目 → 用服务端那份覆盖（my_perms 以服务端为准，旧快照没有也补上）", async () => {
    localStorage.setItem(KEY, JSON.stringify(SNAPSHOT));
    const fresh = { ...SNAPSHOT, name: "履约（改名）", my_perms: ["*:read"] };
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      if (path === "/projects/" + SNAPSHOT.id) return fresh;
      throw new Error("unexpected " + path);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project).toEqual(fresh);
    expect(JSON.parse(localStorage.getItem(KEY)!).my_perms).toEqual(["*:read"]);
  });

  it("没有快照就不发 /projects/{id} 回拉（空手进站，省一次 403）；P0-1 后改发列表探测", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      if (path === "/projects?size=1") return { items: [] };
      throw new Error("不该请求 " + path);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project).toBeNull();
    // P0-1 之前这里断言只有 ["/auth/me"]；现在空手进站多一次 size=1 的列表探测，
    // 但「不定向回拉 /projects/{id}」这条老口径不变。
    expect(api.get.mock.calls.map((c) => c[0])).toEqual(["/auth/me", "/projects?size=1"]);
  });
});

describe("bootstrap：P0-1 登录后自动选项目", () => {
  const P1: ProjectOut = {
    id: "p-1", name: "最新项目", description: null,
    status: "normal", my_role: "PROJECT_ADMIN",
  };

  it("无快照 + /projects 有一条 → 自动选中第一条并落 tp_project", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      if (path === "/projects?size=1") return { items: [P1], next_cursor: null };
      throw new Error("unexpected " + path);
    });
    await useAuth.getState().bootstrap();
    await flush();
    // 注意这是「最新创建」（后端 created_at DESC 排序），不是「最近使用」——
    // 本仓没有最近使用表，测试名与产品注释都不许用后者措辞。
    expect(useAuth.getState().project?.id).toBe("p-1");
    expect(JSON.parse(localStorage.getItem(KEY)!).id).toBe("p-1");
  });

  it("无快照 + /projects 空数组 → 保持未选（响应无 total，只认 items.length===0）", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      if (path === "/projects?size=1") return { items: [], next_cursor: null };
      throw new Error("unexpected " + path);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("反证：/projects 失败（网络/5xx）→ 静默保持未选，不许冒充「你没有项目」", async () => {
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      throw bad(500);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(useAuth.getState().ready).toBe(true); // 失败也不能卡住首屏
  });

  it("有快照时不发列表探测（自动选只在 project 为空时补一次）", async () => {
    localStorage.setItem(KEY, JSON.stringify(SNAPSHOT));
    api.get.mockImplementation(async (path: string) => {
      if (path === "/auth/me") return USER;
      if (path === "/projects/" + SNAPSHOT.id) return SNAPSHOT;
      throw new Error("不该请求 " + path);
    });
    await useAuth.getState().bootstrap();
    await flush();
    expect(useAuth.getState().project?.id).toBe(SNAPSHOT.id);
    expect(api.get.mock.calls.map((c) => c[0])).not.toContain("/projects?size=1");
  });
});
