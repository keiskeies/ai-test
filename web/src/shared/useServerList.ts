// 列表取数的唯一实现（D47-b 的页码模式口径不变：请求永不带 cursor）。
//
// 页面负责把「分页 / 关键词 / 高级筛选 / 模块 / 回收站」拼成一个 **memo 化**的 query，
// 本 hook 负责四件被 21 个页面各抄过一遍的事：
//   ① query 变就取一次（query 的引用身份是唯一触发条件，页面必须 useMemo）；
//   ② 请求代次：两次在途时只有最新那次能落库，旧响应（成功或失败）一行不碰——
//      这正是「模块树已翻正常、列表还停在回收站」那类两把尺子脱节的根；
//   ③ 失败清行清 total（页码模式口径：陈旧行 + 新 current 同屏 = 我在第几页有两把尺）；
//   ④ reload 可等待：变更后 `await reload()` 才关 loading/弹窗，避免「弹窗关了数据没来」。
//
// 刻意不做的事：
//   · 不把 rows/total 放进 effect 依赖（写者进自己的依赖 = 无限请求回路，uiElements 实测挂死）；
//   · 不替页面拼请求参数（空条件上不上线、module_ids 是直属还是子树，各页有自己的口径）；
//   · 不缓存（页码模式是替换语义，跨页缓存属于另一个决定）。
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ApiErr } from "../api/client";

export interface ServerListPayload<T, S = unknown> {
  items: T[];
  /** null/undefined = 该接口不报总数（游标式），ListPager 整块不渲染。 */
  total: number | null;
  /** 与列表同一批落库的旁路数据（模块树等）：只在最新一次成功时交给 onLoaded。 */
  side?: S;
}

export interface UseServerListOptions<T, Q, S = unknown> {
  /** 必须 memo 化：引用变了就发请求。 */
  query: Q;
  /** 为 false 时不发请求（权限未到 / 门禁页）：rows 保持现状，loading 恒 false。 */
  enabled?: boolean;
  load: (query: Q) => Promise<ServerListPayload<T, S>>;
  /** 最新一次成功落库后调用（与 rows/total 同一 tick，React 18 自动批处理）。 */
  onLoaded?: (query: Q, payload: ServerListPayload<T, S>) => void;
  /** 失败文案：字符串是**兜底**（后端 ApiErr 仍报后端原文）；函数则完全接管。 */
  errorText?: string | ((e: unknown) => string);
}

export interface UseServerListResult<T> {
  rows: T[];
  total: number | null;
  loading: boolean;
  error: string | null;
  /** 同 query 重取；resolve 于本次请求落库之后（含失败）。 */
  reload: () => Promise<void>;
  /** 受控改写：只给「以服务端回执为准的单行更新」（如关注数），不许拿它做乐观更新。 */
  setRows: Dispatch<SetStateAction<T[]>>;
}

export function useServerList<T, Q, S = unknown>(
  opts: UseServerListOptions<T, Q, S>,
): UseServerListResult<T> {
  const { query, enabled = true, load, onLoaded, errorText } = opts;
  const [rows, setRows] = useState<T[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  // 初值 false 与旧页面一致：effect 当拍才置 true，测试里的首批断言看到的不是「凭空转圈」。
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const gen = useRef(0);
  // 回调走 ref：页面偶尔传内联函数，不该因此重发请求。
  const loadRef = useRef(load); loadRef.current = load;
  const onLoadedRef = useRef(onLoaded); onLoadedRef.current = onLoaded;
  const errorTextRef = useRef(errorText); errorTextRef.current = errorText;
  const waiters = useRef<Array<() => void>>([]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const my = ++gen.current;
    setLoading(true);
    setError(null);
    void loadRef.current(query)
      .then((p) => {
        if (cancelled || my !== gen.current) return;
        setRows(p.items);
        setTotal(p.total ?? null);
        onLoadedRef.current?.(query, p);
      })
      .catch((e: unknown) => {
        if (cancelled || my !== gen.current) return;
        // 失败清行清 total：旧「失败不清行」的口径随游标世界一起退役。
        setRows([]);
        setTotal(null);
        const et = errorTextRef.current;
        // 字符串是兜底而不是覆盖：后端给了 ApiErr 原文就报原文（「元素库挂了」这类诊断
        // 不能被一句通用文案吃掉），只有非 ApiErr（网络层/未知）才落到页面的兜底句。
        setError(typeof et === "function" ? et(e)
          : (e instanceof ApiErr ? e.message : et ?? "列表加载失败"));
      })
      .finally(() => {
        if (!cancelled && my === gen.current) setLoading(false);
        // 只有最新那次结算才叫醒等待者：旧请求回来晚了一撤，等于提前关掉新请求的 busy。
        if (my === gen.current) {
          const ws = waiters.current;
          waiters.current = [];
          for (const w of ws) w();
        }
      });
    return () => { cancelled = true; };
  }, [enabled, query, nonce]);

  const reload = useCallback((): Promise<void> => {
    return new Promise<void>((resolve) => {
      waiters.current.push(resolve);
      setNonce((n) => n + 1);
    });
  }, []);

  return { rows, total, loading, error, reload, setRows };
}
