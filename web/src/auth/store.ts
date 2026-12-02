// useAuth：token/user/当前项目；token 与当前项目在 localStorage，内存态经 Zustand。
import { create } from "zustand";
import { callLogout, get, getToken, onUnauthorized, post, setToken } from "../api/client";
import { resetUiPrefsSync } from "../ui/uiPrefsSync";

export interface UserOut {
  id: string;
  account: string;
  name: string;
  email: string | null;
  is_system_admin: boolean;
  status: string;
}

export interface ProjectOut {
  id: string;
  name: string;
  description: string | null;
  status: string;
  my_role: string;
  /** 服务端下发的生效权限模式串（§10.1 按钮级渲染的事实源） */
  my_perms?: string[];
}

interface AuthState {
  user: UserOut | null;
  project: ProjectOut | null;
  ready: boolean;
  login: (account: string, password: string) => Promise<void>;
  logout: () => void;
  bootstrap: () => Promise<void>;
  setProject: (p: ProjectOut | null) => void;
  refreshProject: () => Promise<void>;
}

const PROJ_KEY = "tp_project";

export const useAuth = create<AuthState>((set, getState) => ({
  user: null,
  project: null,
  ready: false,
  login: async (account, password) => {
    const out = await post<{ token: string; user: UserOut }>("/auth/login", { account, password });
    setToken(out.token);
    set({ user: out.user });
  },
  logout: () => {
    // 后端 refresh 是无状态 Cookie：这一步让服务端清掉 HttpOnly refresh Cookie，
    // 本地清态照旧，请求失败不阻塞登出（client.callLogout 自己吞错）。
    callLogout();
    setToken(null);
    localStorage.removeItem(PROJ_KEY);
    // 远端偏好缓存按用户隔离：不清掉，下一个账号会继承上一个账号的布局
    // （hydrate 有「同用户只跑一次」的短路，换人时必须让标记失效）。
    resetUiPrefsSync();
    set({ user: null, project: null });
    onUnauthorized();
  },
  bootstrap: async () => {
    if (!getToken()) {
      set({ ready: true });
      return;
    }
    try {
      const u = await get<UserOut>("/auth/me");
      const raw = localStorage.getItem(PROJ_KEY);
      let proj: ProjectOut | null = null;
      if (raw) {
        try {
          proj = JSON.parse(raw) as ProjectOut;
        } catch {
          proj = null;
        }
      }
      set({ user: u, project: proj, ready: true });
      // 项目快照必须和库对得上（2026-11-25 业主实机）：localStorage 里的 tp_project 是
      // 整体信任的，项目被删/库被重置/换了身份之后，顶栏就一直显示那串旧 uuid，
      // 全站项目页对着一具尸体发请求（实测 ab8974c1… 已不存在 → /projects/{id} 403、
      // 顶栏下拉里只剩一个别的项目）。所以进站一律回拉一次：
      //   403/404 = 服务端明确说「这个项目对你没有了」→ 清快照，退回「先选项目」；
      //   其它错误（网络抖动/500）= 状态未知 → 保留快照，不打断当前操作。
      // 顺带把 my_perms 更新成服务端当前生效的那份（旧快照可能缺这个字段）。
      if (proj) {
        void get<ProjectOut>("/projects/" + proj.id, { silent: true })
          .then((fresh) => {
            localStorage.setItem(PROJ_KEY, JSON.stringify(fresh));
            set({ project: fresh });
          })
          .catch((err: unknown) => {
            const status = (err as { status?: number } | null)?.status;
            if (status === 403 || status === 404) {
              localStorage.removeItem(PROJ_KEY);
              set({ project: null });
            }
          });
      }
    } catch {
      set({ user: null, project: null, ready: true });
    }
  },
  setProject: (p) => {
    if (p) localStorage.setItem(PROJ_KEY, JSON.stringify(p));
    else localStorage.removeItem(PROJ_KEY);
    set({ project: p });
  },
  refreshProject: async () => {
    const cur = getState().project;
    if (!cur) return;
    try {
      // 角色是可以在设置页被改掉的：重新拉一次项目，按钮显隐才跟服务端一致，
      // 而不是等用户刷新页面（拉不到就沿用旧快照，不打断当前操作）。
      const fresh = await get<ProjectOut>("/projects/" + cur.id, { silent: true });
      localStorage.setItem(PROJ_KEY, JSON.stringify(fresh));
      set({ project: fresh });
    } catch { /* 403/网络抖动：保留当前项目态 */ }
  },
}));
