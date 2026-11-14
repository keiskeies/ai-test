// useAuth：token/user/当前项目；token 与当前项目在 localStorage，内存态经 Zustand。
import { create } from "zustand";
import { get, getToken, onUnauthorized, post, setToken } from "../api/client";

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
}

interface AuthState {
  user: UserOut | null;
  project: ProjectOut | null;
  ready: boolean;
  login: (account: string, password: string) => Promise<void>;
  logout: () => void;
  bootstrap: () => Promise<void>;
  setProject: (p: ProjectOut | null) => void;
}

const PROJ_KEY = "tp_project";

export const useAuth = create<AuthState>((set) => ({
  user: null,
  project: null,
  ready: false,
  login: async (account, password) => {
    const out = await post<{ token: string; user: UserOut }>("/auth/login", { account, password });
    setToken(out.token);
    set({ user: out.user });
  },
  logout: () => {
    setToken(null);
    localStorage.removeItem(PROJ_KEY);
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
    } catch {
      set({ user: null, project: null, ready: true });
    }
  },
  setProject: (p) => {
    if (p) localStorage.setItem(PROJ_KEY, JSON.stringify(p));
    else localStorage.removeItem(PROJ_KEY);
    set({ project: p });
  },
}));
