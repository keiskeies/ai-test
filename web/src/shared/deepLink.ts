/**
 * 深链定位的共享判断（L-4）。
 *
 * 【为什么现在有这份文件】同一个「用户从别处带了一个 id 过来，这一屏要把它认出来」
 * 的判断，此前在三个页面各抄了一份逐字相同的 `pickDeepLinkHit`
 * （`pages/runs.tsx:118` / `pages/schedules.tsx:142` / `pages/notifyChannels.tsx:166`）。
 * L-4 要给接口用例列表加第四个消费者——第四份复制的代价已经大于抽出来的代价，所以落地这里。
 * 三处旧实现暂不动：它们各自带着已提交的测试（`pages/runs.test.tsx:39`、
 * `pages/notifyChannels.test.tsx:24` 直接 import 本模块符号），收拢它们是一次独立重构，
 * 不该混在 L-4 的行为改动里。**新增的深链定位一律用本文件，不许再抄第五份。**
 *
 * 【口径】只在**已加载行**里认。行不在加载集就返回 null：宁可什么都不标，
 * 也绝不把高亮编到别的行上（`pages/runs.tsx:112-121` 的原始理由，原样继承）。
 */
import { useEffect, useRef, useState } from "react";

/** 命中返回该 id（用于行高亮），没 target / 行没到 / 不在加载集 → null。纯函数。 */
export function pickDeepLinkHit<T extends { id: string }>(rows: T[], target: string | null): string | null {
  if (!target || rows.length === 0) return null;
  return rows.some((r) => r.id === target) ? target : null;
}

export interface RowDeepLink {
  /** 认到的行 id（喂 `rowClassName` 的 `tp-row-hit`）；没认到就是 null。 */
  hitId: string | null;
  /** 查询串带了 id、行也已落地、但那行不在已加载集里 = 该对用户摊开说的一句话。 */
  missed: boolean;
}

/**
 * 带滚动与客户端翻页的深链定位（`pickDeepLinkHit` 的组件半边）。
 *
 * 【输入是调用方解析好的 id，本模块不碰 URL】这条边界是硬要求：多页签壳
 * （`layout/TabPanes.tsx`）给每个 pane 冻结了它自己的 LocationContext，藏着的 pane
 * 里 `useLocation()` 读到的必须是**自己那次进入**的地址；谁在这里读
 * `window.location.search`，就是在让背景页签跟着当前页签的查询串跳舞
 * （`TabPanes.tsx:8` 的注释记的就是这个坑）。
 *
 * 【为什么带结算锁】调用方的 effect 必须盯 `rows`（行没到就没有目标行可滚），
 * 而列表取数会不断产生新数组。没有锁，用户手动翻页之后行再出现时会被第二次滚动——
 * 那是把用户的滚动位置抢过去（`pages/api.tsx:556` 的 `consumed` latch 同一顾虑）。
 * 锁记的是**已结算过的 target**：换一个 id 就重新认一次。
 *
 * 【onHit 的用处】客户端翻页的列表（已加载行在前端分页）需要先把页码切到目标行所在
 * 那页，DOM 里才有那一行可滚。回调与内部 setState 在同一批更新里，因此滚动 effect
 * 跑的时候页码已经落地。缺省不做任何事——服务端分页的列表翻不了页（游标分页没有
 * 「第几页」可算，见 `api/CaseList.tsx:333`），那种列表该把 miss 摊开说。
 *
 * 不写横幅文案：三态横幅（已标出 / 正在找 / 不在这一页）各页措辞不同，
 * 由调用方按自己的词表写（见 `pages/runs.tsx:455-473`）。
 */
export function useRowDeepLink<T extends { id: string }>(opts: {
  /** 要定位的行 id；null / 空串 = 这次进入没带定位意图。 */
  target: string | null;
  /** 当前已加载的行（认行与滚动都只认这些）。 */
  rows: T[];
  /**
   * 列表正在取数。**在途期间一条都不结算**——两个理由都跟「谎」有关：
   * ① 挂载时 rows 还是空数组，此时结算会立刻判一次「这条不在列表里」，
   *    而真相是「还没取回来」（`pages/runs.tsx:461` 为此专门画一条「正在查找」）；
   * ② 换接口 / 换版本时旧行还挂在屏上，那一刻认出来的行已经不是新这一屏的行
   *    （`api/CaseList.tsx` 的 load 依赖 `def.id` 与 `def.version`，两条都会换血）。
   * 缺省 false 只适用于「行永远同帧到位」的静态列表。
   */
  loading?: boolean;
  /** 认到之后、滚动之前的一次通知（客户端翻页在这里切页码）。每个 target 只调一次。 */
  onHit?: (id: string, indexInRows: number) => void;
}): RowDeepLink {
  const { target, rows, loading = false } = opts;
  // 回调走 ref 而不是依赖：调用方传的都是行内箭头函数，每渲染换一次身份，
  // 把它放进依赖等于每次渲染重跑 effect（真正的副作用由下面的锁把关）。
  const onHitRef = useRef(opts.onHit);
  onHitRef.current = opts.onHit;
  // 状态里带上 target：换 id 时旧结论自动作废（done 认不出来就当没带意图），不必手动清
  const [st, setSt] = useState<{ target: string; hit: string | null } | null>(null);
  // 【结论每批行重认，翻页只翻一次】结论跟着当前行走：那条用例被删掉、被筛掉，
  // 高亮就该没了、横幅该翻成「不在这一批里」，不能停在上一句结论上
  // （`pages/runs.tsx:202`：「行真出现时横幅必须翻成『已标出』」是同一件事的反方向）。
  // 只有 onHit（切页码）按 target 锁死一次：否则用户自己翻到第 3 页会被拽回第 1 页。
  const pagedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!target || loading || rows.length === 0) return;
    const hit = pickDeepLinkHit(rows, target);
    setSt((prev) => (prev && prev.target === target && prev.hit === hit ? prev : { target, hit }));
    if (hit && pagedFor.current !== target) {
      pagedFor.current = target;
      onHitRef.current?.(hit, rows.findIndex((r) => r.id === hit));
    }
  }, [target, rows, loading]);
  const done = st !== null && st.target === target;
  const hitId = done ? st.hit : null;
  // 滚动单独一条 effect，且**每「次进入 × 每个 id」只滚一次**：hitId 常在 onHit 切完
  // 页码的下一次渲染里才成立（那时 DOM 才有那一行）。记 target 而不只记 id：
  // 从用例 X 跳到 Y 再跳回 X 时 id 会重复，那仍是用户新点的一次定位，该再滚一次。
  const scrolled = useRef<{ target: string; id: string } | null>(null);
  useEffect(() => {
    if (!hitId || !target) return;
    if (scrolled.current?.target === target && scrolled.current.id === hitId) return;
    scrolled.current = { target, id: hitId };
    // 第二个 `?.` 不是装饰：jsdom **根本没定义** Element.prototype.scrollIntoView，
    // 只挡 null 会在这里抛 "scrollIntoView is not a function" 把整轮测试崩掉（实测）。
    // 所以写法必须和 scene/PropsPanel.tsx:424 逐字一致：`?.scrollIntoView?.(...)`。
    // 也就是说滚动本身在 jsdom 里量不到 —— 这里钉的是「认对行 + 找对锚点」，
    // 真滚动了多少像素只能在真浏览器里量（AGENTS.md §6）。
    document.querySelector(`[data-row-id="${hitId}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [hitId, target]);
  return { hitId, missed: done && st.hit === null };
}

/**
 * 「返回」该回哪儿（L-4 第二条腿）。
 *
 * 【问题形状】详情页的返回按钮写死一个列表页，而这个详情页其实有多个入口时，
 * 按钮就会把人送去他刚才根本没待过的页面，还会把他原来那页的筛选当成没发生过。
 * `pages/performanceReport.tsx` 就是这个形状：5 个入口里 3 个来自性能报告列表。
 *
 * 【口径】来源只能由入口**明说**（`?from=<路由名>`），不许靠 `history.length` /
 * `document.referrer` 猜——那些在「新标签直接打开深链」「从站内信进来」时给出的是
 * 另一个答案，而猜错的返回比没有返回更难查（用户以为是自己点错的）。
 * 并且**只认调用方列出的那几个来源**：`?from=` 是用户可改的地址的一部分，
 * 拿它直接拼跳转等于让人一键把别人送去 catch-all 弹回首页。认不出来源（没带、
 * 带了个没列出的串）就退回 `fallback`，同时把「回的是哪儿」写进按钮文案：
 * **按钮说自己去哪，就不要让人以为它是「回到我来时那页」**。
 * 同族的另外三个详情页（`caseReviewDetail.tsx:383` / `defectDetail.tsx:315` /
 * `functionalCaseDetail.tsx:493`）只有一个入口，那句「返回列表」名副其实，不必改。
 *
 * @param from    `?from=` 的原始值（可为 null）
 * @param allowed 本页承认真正存在的来源路由名，例如 `["/performance-reports"]`。
 *                名单属于** honour 它的那个页面**，不放本模块：本模块对业务域一无所知，
 *                收下一份域名单就会长成第二个路由表（而路由表的真源是 `app.tsx`）。
 * @param fallback 没有可信来源时的去处（入口列表页）
 */
export function backTarget(from: string | null, allowed: readonly string[], fallback: string): string {
  if (!from) return fallback;
  // 归一：`performance-reports` 与 `/performance-reports/` 是同一个去处。
  // 值必须**对上名单**才采用：`?from=` 是地址里用户可改的一段，拿它直接拼跳转
  // 等于让人一键把别人送去 catch-all 弹回首页。
  const norm = "/" + from.replace(/^\/+/, "").replace(/\/+$/, "");
  return allowed.includes(norm) ? norm : fallback;
}
