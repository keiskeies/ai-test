// 未读数状态源（D329）：顶栏铃铛与消息中心页共用一份，别各拉各的。
//
// 为什么要有这个 store 而不是让铃铛自己 useState：
// ① 消息中心页点「已读」「删除」「全部已读」之后，铃铛必须当场掉数。若两处各存一份，
//    用户在同一次会话里看到的是「页面说没有未读、铃铛上还挂着 3」——同一条事实两个数。
// ② 轮询只该有一条。两条 30s 定时器意味着两份服务端负载，还有互不知道对方存在的竞态。
// ③ 形状与 themeMode.ts 同取向：模块级 zustand 单例 + 一个 init 函数返回 cleanup，
//    这样 App 挂载一处启动，测试里 setState 直接重置（不需要渲染壳才能改状态）。
import { create } from "zustand";
import { INBOX_POLL_MS, notifyInboxApi } from "../api/notifyInbox";

interface InboxState {
  unread: number;
  /** 拉一次未读数；失败保留旧值，理由在 refresh 体内的 catch 上。 */
  refresh: () => Promise<void>;
  /** 写操作后端直接回「还剩几条」，所以这里能被服务端真相纠正，而不是本地 -1 猜。 */
  setUnread: (n: number) => void;
}

export const useInbox = create<InboxState>((set) => ({
  unread: 0,
  refresh: async () => {
    try {
      const r = await notifyInboxApi.unreadCount();
      set({ unread: Number(r.unread) || 0 });
    } catch {
      // 拉不到就留着上一次的数：未读数是提示，不是权限判据。
      // 每次轮询失败都弹一条 toast 会变成「每 30 秒一次红条」，那比数字旧 30 秒糟得多。
    }
  },
  setUnread: (n) => set({ unread: n < 0 ? 0 : n }),
}));

/** 启动轮询（App 挂载调一次）。返回停表函数，卸载时清掉——不清的后果是切页之后
 *  定时器还在跑，且每次重新挂载都再加一条。 */
export function initInboxPolling(): () => void {
  void useInbox.getState().refresh();
  const t = window.setInterval(() => void useInbox.getState().refresh(), INBOX_POLL_MS);
  return () => window.clearInterval(t);
}
