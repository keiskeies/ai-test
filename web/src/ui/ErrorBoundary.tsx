// 全局错误边界：任何一个路由组件渲染时 throw，不让整棵树白屏成 React 默认的
// "Something went wrong."（app.tsx:133 记录过这次真实事故：直接输 #/share-manage 进页白屏）。
//
// 为什么是 class 组件：React 的 componentDidCatch / getDerivedStateFromError 只在 class 里
// 存在，函数组件没有等价的渲染期错误捕获。这里只做两件事：接住错误、给一个能重试的页面。
// 重试 = 清掉错误态让 React 重渲染子树；子树自己再 throw 会再次进这里，所以重试不是死循环。
// fallback 复用 ui/EmptyState 的 error 变体，与全站「加载失败」语气一致，不另造一套视觉。
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "antd";
import EmptyState from "./EmptyState";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 错误只进控制台，不上报远端——本仓没有错误上报通道，静默吞掉会更难查。
    console.error("[ErrorBoundary] 渲染错误", error, info.componentStack);
  }

  private retry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <EmptyState
        variant="error"
        title="页面出错了"
        desc="这个页面渲染时遇到了问题。你可以重试，或刷新整个页面。"
        primary={<Button type="primary" onClick={this.retry} data-testid="error-boundary-retry">重试</Button>}
        testId="error-boundary"
      />
    );
  }
}
