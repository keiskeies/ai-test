// 全局测试收尾（vitest setupFiles）。
//
// 只做一件事：在 jsdom 拆掉之前，关掉 antd 的浮层（message / notification / Modal）。
//
// 为什么需要：antd 的提示条自带 3s 自动关闭定时器，它属于 **rc-notification 的内部 state**，
// 不随组件卸载消失。用例里点一下「保存」弹个 toast，断言完就结束，定时器还在排队；
// jsdom 环境被拆掉之后它才触发，于是 React 的 dispatchSetState 去读 window → 
// `ReferenceError: window is not defined`。
//
// 这条不是「无害噪音」：vitest 把它记成 Unhandled Error，**退出码变 1**——2750 条断言全绿
// 但流水线是红的，而这恰恰是最容易被当成「偶发」放过去的一类红（2026-12-03 全量套件实测
// 抓到一次，来源 src/pages/uiCaseDetail.test.tsx）。
//
// 关掉浮层等价于用户点一下关闭：不改变任何断言、不缩短任何等待，只是不让定时器活过本轮。
import { afterEach } from "vitest";

afterEach(async () => {
  // 纯 node 环境的单测（*.test.ts）没有 DOM，也就没有浮层可关。
  if (typeof window === "undefined") return;
  const { message, notification, Modal } = await import("antd");
  message.destroy();
  notification.destroy();
  Modal.destroyAll();
});
