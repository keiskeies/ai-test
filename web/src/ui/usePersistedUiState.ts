// UI 偏好持久化（W3）：布局状态（面板宽高、Tab、树展开、模式…）统一走这里。
// 纪律：
// 1. 命名空间 tp.ui.<project>.<key>，带 version；读档版本不符即回退默认值，
//    后续删面板/改形状时不会读到脏布局（"未知面板裁剪"由调用方按 key 自然完成）。
// 2. 只在 setter 真正被调用时写盘：首次渲染不写，避免把默认值盖掉别人设备上的偏好。
// 3. localStorage 在隐私模式会抛，一律 try/catch；失败时退化为纯内存 state。
// 4. 深链状态（tab / 详情 id）不进这里——那是 URL 的职责，这里只放布局偏好。
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { scheduleUiPrefsPush, UI_PREFS_EVENT } from "./uiPrefsSync";

const GLOBAL_SCOPE = "_global";
/** 形状变更时 +1：旧档自动失效，不写迁移代码。 */
const CURRENT_VERSION = 1;

function storageKey(key: string, projectId: string | null | undefined): string {
  const safe = (projectId && projectId !== "undefined" ? projectId : GLOBAL_SCOPE)
    .replace(/[^A-Za-z0-9_.-]/g, "_");
  return `tp.ui.${safe}.${key}`;
}

/** 纯读（非 Hook）：给 zustand store 等非 React 环境复用同一份版本化口径。 */
export function readPersistedUi<T>(
  key: string, projectId: string | null | undefined, fallback: T,
): T {
  try {
    const raw = localStorage.getItem(storageKey(key, projectId));
    if (raw) {
      const box = JSON.parse(raw) as { v?: number; value?: T };
      if (box?.v === CURRENT_VERSION && box.value !== undefined) return box.value;
    }
  } catch { /* 同上 */ }
  return fallback;
}

/** 纯写（非 Hook）：与 usePersistedUiState 的落盘格式逐字一致。
 *  写盘后顺带排一次跨设备推送（合并、静默失败）——localStorage 仍是读源，
 *  服务端那份只是备份，见 uiPrefsSync.ts。 */
export function writePersistedUi<T>(
  key: string, projectId: string | null | undefined, value: T,
): void {
  const box = { v: CURRENT_VERSION, value };
  try { localStorage.setItem(storageKey(key, projectId), JSON.stringify(box)); }
  catch { /* 隐私模式 */ }
  scheduleUiPrefsPush(storageKey(key, projectId), box);
}

export function usePersistedUiState<T>(
  key: string,
  initial: T | (() => T),
  options: { projectId?: string | null } = {},
): [T, Dispatch<SetStateAction<T>>] {
  // 默认值只求一次：远端 hydrate 覆盖后要按同一份默认值回读，函数式初值不能每次重算
  // （重算会拿到新对象，用引用比较就永远判定为「变了」）。
  const fallbackRef = useRef<T | undefined>(undefined);
  const [state, setState] = useState<T>(() => {
    const fb = typeof initial === "function" ? (initial as () => T)() : initial;
    fallbackRef.current = fb;
    return readPersistedUi<T>(key, options.projectId, fb);
  });
  const ref = useRef(state);
  ref.current = state;

  const set = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const value = typeof next === "function"
      ? (next as (prev: T) => T)(ref.current)
      : next;
    ref.current = value;
    setState(value);
    writePersistedUi(key, options.projectId, value);
  }, [key, options.projectId]);

  // 跨设备同步拉回远端值后重读：只比 JSON，相同就不 setState——
  // 免得每次 hydrate 都把整棵子树重渲染一遍（Splitter 这类组件会因此丢拖拽手柄）。
  useEffect(() => {
    const onSynced = (): void => {
      const next = readPersistedUi<T>(key, options.projectId, fallbackRef.current as T);
      if (JSON.stringify(next) !== JSON.stringify(ref.current)) {
        ref.current = next;
        setState(next);
      }
    };
    window.addEventListener(UI_PREFS_EVENT, onSynced);
    return () => window.removeEventListener(UI_PREFS_EVENT, onSynced);
  }, [key, options.projectId]);

  return [state, set];
}

/** 供测试/工具读取持久化原始键，不参与生产逻辑。 */
export function persistedUiKey(key: string, projectId?: string | null): string {
  return storageKey(key, projectId);
}
