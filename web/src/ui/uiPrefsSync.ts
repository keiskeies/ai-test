// 布局偏好的跨设备同步（2026-12-02）。
//
// 为什么需要：W3 把面板宽高、折叠态、密度这些偏好收进了 localStorage（`tp.ui.*`），
// 换台电脑打开就是另一套布局——「我调好的场景三栏宽度呢？」这类问题没法用「再调一次」
// 回答。而服务端**已经**有存偏好且只存自己的地方：`app_user.prefs`（JSON），
// 配合 `PATCH /personal/profile` 的 merge 语义（personal_services.py:101
// `{**user.prefs, **payload.prefs}`）。所以这一层不需要新表、新端点、新迁移。
//
// 真相分层：
//   · localStorage —— 渲染期唯一读源（同步、零延迟、离线可用，隐私模式失败也能跑）；
//   · prefs.ui —— 跨设备备份。**不是**读源，把它做成读源就会在首屏多一次网络等待。
//
// 三条纪律：
//   ① 远端优先、本地补缺：hydrate 时远端有值就覆盖本地（换台设备看到的是上次的布局），
//      本地独有的键反向补推一次（老版本纯本地偏好，第一次上线就带上云）。
//   ② 写盘后 debounce 800ms 合并推送：拖一次 Splitter 会触发几十次 setter，
//      不合并就是几十个 PATCH；合并后一次请求带完整 map。
//   ③ 失败静默：同步是增强不是功能。拉不到/推不上时本地照常用，不弹错、不挡操作。
import { get, api } from "../api/client";

/** 与 usePersistedUiState 的 storageKey 同前缀；键的生成仍然只有那一处。 */
const PREFIX = "tp.ui.";
/** hydrate 完成 / 远端值写回本地后广播：让已挂载的 hook 重读一次。 */
export const UI_PREFS_EVENT = "tp:ui-prefs-synced";
const PUSH_DEBOUNCE_MS = 800;

interface Box { v?: number; value?: unknown }
type BoxMap = Record<string, Box>;

/** 远端全集（不含本次待推送）：PATCH 是全量替换 prefs.ui，漏了谁就等于删了谁。 */
let remoteAll: BoxMap = {};
let pending: BoxMap = {};
let timer: number | undefined;
let hydratedFor: string | null = null;
let hydrating: Promise<void> | null = null;

function readBox(key: string): Box | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Box) : null;
  } catch {
    return null;
  }
}

function writeBox(key: string, box: Box): void {
  try { localStorage.setItem(key, JSON.stringify(box)); } catch { /* 隐私模式：只丢同步，不毁页面 */ }
}

function collectLocal(): BoxMap {
  const out: BoxMap = {};
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      const box = readBox(k);
      if (box) out[k] = box;
    }
  } catch { /* 同上 */ }
  return out;
}

/** 推一次（合并 pending 与远端全集）。失败留在 pending，下次写盘再试。 */
async function flush(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = undefined; }
  const batch = pending;
  if (Object.keys(batch).length === 0) return;
  pending = {};
  const body: BoxMap = { ...remoteAll, ...batch };
  try {
    await api("/personal/profile", {
      method: "PATCH",
      body: JSON.stringify({ prefs: { ui: body } }),
      silent: true,
    });
    remoteAll = body;
  } catch {
    // 交还给 pending（新的写入优先），不弹错——布局偏好推不上去不该打断任何操作。
    pending = { ...batch, ...pending };
  }
}

/** 每次写盘后调用：debounce 合并。 */
export function scheduleUiPrefsPush(fullKey: string, box: Box): void {
  // 非浏览器环境（node 测试、SSR 预渲染）只落盘不推送。
  if (typeof window === "undefined") return;
  pending[fullKey] = box;
  // 还没拿到远端全集就先不发：PATCH 是**整体替换** prefs.ui，此时 remoteAll 是空的，
  // 发出去等于把其它设备存的键一起删了。攒在 pending 里，hydrate 成功后统一 flush。
  if (hydratedFor === null) return;
  if (timer) clearTimeout(timer);
  timer = window.setTimeout(() => { void flush(); }, PUSH_DEBOUNCE_MS);
}

/** 拉取远端偏好并入本地。幂等：同一用户只跑一次；换用户会重跑（各账号各有布局）。 */
export function hydrateUiPrefs(userId: string): Promise<void> {
  if (hydratedFor === userId && !hydrating) return Promise.resolve();
  if (hydrating && hydratedFor === userId) return hydrating;
  hydratedFor = userId;
  hydrating = (async () => {
    try {
      const profile = await get<{ prefs?: { ui?: BoxMap } }>("/personal/profile", { silent: true });
      const remote = profile?.prefs?.ui;
      if (!remote || typeof remote !== "object") return;
      const local = collectLocal();
      let changed = false;
      for (const [k, box] of Object.entries(remote)) {
        // 只认本前缀的键：prefs 里可能还有主题等别的偏好，别把它们写进 tp.ui.*。
        if (!k.startsWith(PREFIX) || !box || typeof box !== "object") continue;
        if (box.v === undefined) continue;
        const cur = local[k];
        // 远端优先：逐字比较，相同就不写（避免无谓的 localStorage 事件与重读）。
        if (!cur || JSON.stringify(cur) !== JSON.stringify(box)) { writeBox(k, box); changed = true; }
      }
      // 本地独有（远端没有）→ 补推：老版本纯本地偏好第一次上线不丢。
      // 连同「hydrate 之前就写盘」攒下的 pending 一起发（此时 remoteAll 已是远端全集）。
      const extra: BoxMap = {};
      for (const [k, box] of Object.entries(local)) if (!(k in remote)) extra[k] = box;
      remoteAll = remote;
      if (Object.keys(extra).length > 0) pending = { ...extra, ...pending };
      if (Object.keys(pending).length > 0) void flush();
      if (changed) window.dispatchEvent(new CustomEvent(UI_PREFS_EVENT));
    } catch {
      // 网络不通 / 未登录：本地照旧。清掉标记，下次用户切换或刷新会再试。
      hydratedFor = null;
    } finally {
      hydrating = null;
    }
  })();
  return hydrating;
}

/** 登出时调用：不能让下一个账号继承上一个账号的远端缓存。 */
export function resetUiPrefsSync(): void {
  remoteAll = {};
  pending = {};
  hydratedFor = null;
  hydrating = null;
  if (timer) { clearTimeout(timer); timer = undefined; }
}

// 页面被隐藏/关闭时把没发出去的推送补上：拖完 Splitter 立刻关标签页，
// 800ms 的 debounce 会把它吞掉。beforeunload 里同步请求不可靠，用 keepalive 的 fetch
// 也不保证完成，所以退一步只在 hidden 时尽力而为（失败仍有 localStorage 兜底）。
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flush();
  });
}
