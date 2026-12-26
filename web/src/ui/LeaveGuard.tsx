// 未保存离开确认的共用件（UI 用例详情 / ADB 用例详情）。
//
// 三个口子：
// ① useBlocker：data router（app.tsx 的 createHashRouter）下的 nav()/Link/浏览器后退；
// ② beforeunload：刷新/关标签页；
// ③ registerTabGuard：页签栏点关闭时 shellTabsStore 会先问一次。
// 没有 DataRouter 上下文（比如旧测试里的 MemoryRouter）时直接不挂载——
// useBlocker 在那种环境会抛错，旧 harness 不需要为它改。
import { useContext, useEffect, useState } from "react";
import { Alert, Modal } from "antd";
import { UNSAFE_DataRouterContext, useBlocker } from "react-router-dom";
import { registerTabGuard } from "../layout/shellTabsStore";

export default function LeaveGuard(props: {
  dirty: boolean;
  tabPath: string;
  prefix: string;
  /** 页面自己发起的跳转（保存并新建、执行后跳运行记录）不算「离开」，不拦。 */
  allowNavRef?: { current: boolean };
}) {
  const ctx = useContext(UNSAFE_DataRouterContext);
  if (!ctx) return null;
  return <BlockerGuard {...props} />;
}

function BlockerGuard({ dirty, tabPath, prefix, allowNavRef }: {
  dirty: boolean;
  tabPath: string;
  prefix: string;
  allowNavRef?: { current: boolean };
}) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && !(allowNavRef?.current ?? false)
      && currentLocation.pathname !== nextLocation.pathname);
  const [open, setOpen] = useState(blocker.state === "blocked");
  useEffect(() => { setOpen(blocker.state === "blocked"); }, [blocker.state]);

  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  useEffect(() => registerTabGuard(tabPath, () => dirty), [tabPath, dirty]);

  return (
    <Modal centered open={open} destroyOnHidden data-testid={`${prefix}-leave-guard-modal`}
      title="有未保存的修改"
      okText="放弃修改并离开" okButtonProps={{ danger: true, "data-testid": `${prefix}-leave-go` }}
      cancelText="留下继续编辑" cancelButtonProps={{ "data-testid": `${prefix}-leave-stay` }}
      onOk={() => { if (blocker.state === "blocked") blocker.proceed(); setOpen(false); }}
      onCancel={() => { if (blocker.state === "blocked") blocker.reset(); setOpen(false); }}>
      <Alert type="warning" showIcon message="现在离开会丢掉未保存的修改。" />
    </Modal>
  );
}
