/**
 * D497 判据（界面那一半）：调试结果上要有「生成断言」这一钮。
 *
 * MS 的断言面板有两个钮（推荐JSONPath断言 / 清空JSONPath断言），把「调试通了」直接变成
 * 「校验上了」。我方此前只有读侧：面板报告结果，用户想留校验得照着响应体手敲六个键——
 * 于是绝大多数人调试完什么都不加，列表里一堆「未校验」。
 *
 * 钉的三条：
 * 1. **不传回调就不画**：用例覆盖层与运行记录抽屉没有可写的断言表，画一个点了没处存的
 *    钮是假门（与 showResponse / showScripts 同一条纪律）。
 * 2. **点了之后交给调用方**：面板不改值，只把「现有草稿 + 本次该补的」整体交回去，
 *    落哪一层（接口定义 / 用例覆盖）由外面决定。
 * 3. **没得补就置灰并说清为什么**：请求失败、或该有的断言都已存在时，按钮不许装作还有活干。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import DebugPanel from "./DebugPanel";
import type { DebugResult } from "./DebugPanel";

const base = {
  run_id: "r1", ok: true, passed: true, status: 200, headers: {}, truncated: false,
  body_size: 10, elapsed_ms: 12, error: null, env_name: "本地", assertions: [],
} as const;

const res = (x: Partial<DebugResult>): DebugResult => ({ ...base, ...x } as DebugResult);

beforeEach(() => cleanup());

describe("D497 调试结果上的「生成断言」", () => {
  it("不传 onApplyAssertions 就不画：没有可写断言表的地方不给假钮", () => {
    render(<DebugPanel result={res({ body_text: '{"code":0}' })} />);
    expect(screen.queryByTestId("debug-suggest")).toBeNull();
  });

  it("传了回调才有钮，点击把「原草稿 + 状态码 + 正文叶子」整体交回", () => {
    const onApply = vi.fn();
    render(<DebugPanel result={res({ body_text: '{"code":0,"msg":"ok"}' })}
      draftAssertions={[{ type: "body_contains", expected: "ok" }]} onApplyAssertions={onApply} />);
    fireEvent.click(screen.getByTestId("debug-suggest"));
    expect(onApply).toHaveBeenCalledWith([
      { type: "body_contains", expected: "ok" },
      { type: "status_code", expected: 200 },
      { type: "json_path_equals", path: "$.code", expected: 0 },
      { type: "json_path_equals", path: "$.msg", expected: "ok" },
    ]);
  });

  it("该有的都已存在：钮置灰并说明没什么可补，不装作还有活干", () => {
    const onApply = vi.fn();
    render(<DebugPanel result={res({ body_text: '{"code":0}' })} onApplyAssertions={onApply}
      draftAssertions={[
        { type: "status_code", expected: 200 },
        { type: "json_path_equals", path: "$.code", expected: 0 },
      ]} />);
    const btn = screen.getByTestId("debug-suggest") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("请求失败：同样置灰——异常正文钉成期望值是写故障契约", () => {
    render(<DebugPanel result={res({ ok: false, passed: false, status: null, body_text: "boom",
      error: "连接超时", assertions: [] })} onApplyAssertions={vi.fn()} />);
    expect((screen.getByTestId("debug-suggest") as HTMLButtonElement).disabled).toBe(true);
  });

  it("没传草稿也不炸：空草稿 + 本次响应 = 从零补上", () => {
    const onApply = vi.fn();
    render(<DebugPanel result={res({ body_text: '{"code":0}' })} onApplyAssertions={onApply} />);
    fireEvent.click(screen.getByTestId("debug-suggest"));
    expect(onApply).toHaveBeenCalledWith([
      { type: "status_code", expected: 200 },
      { type: "json_path_equals", path: "$.code", expected: 0 },
    ]);
  });
});
