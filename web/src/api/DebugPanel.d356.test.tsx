// D356 调试面板的「提取到的变量」回显：三态必须分得开（台账 §165.2 口径——回显是底线证据，
// 看不见等于没执行）。后端 DebugOut.extracted 就按三态给：
//   undefined / null = 这条用例没配提取器 → 整块不画；
//   {}              = 配了但任一条取不到 ⇒ 成套作废 → 明说「一条都没写回」并指路到断言行；
//   有键            = 取到了 → 逐条列出 ${变量} = 值。
// 合成一态就是把「没配」演成「全没取到」：用户会去查一个根本不存在的提取器。
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import DebugPanel from "./DebugPanel";
import type { DebugResult } from "./DebugPanel";

const base = {
  run_id: "r1", ok: true, passed: true, status: 200, headers: {}, body_text: '{"data":{"token":"tk-1"}}',
  truncated: false, body_size: 24, elapsed_ms: 12, error: null, env_name: "本地",
} as const;

const res = (x: Partial<DebugResult>): DebugResult => ({ ...base, assertions: [], ...x } as DebugResult);

beforeEach(() => cleanup());

describe("DebugPanel 提取变量回显（D356 三态）", () => {
  it("取到变量 → 列出 ${名} = 值，且不出现「一条都没写回」", () => {
    render(<DebugPanel result={res({
      extracted: { tk: "tk-1", code: "200" },
      assertions: [{ type: "extract", path: "$.data.token", expected: "从 last_response 取 tk",
        actual: "tk-1", passed: true }],
    })} />);
    const box = screen.getByTestId("debug-extract-vars");
    expect(box.textContent).toContain("${tk}");
    expect(box.textContent).toContain("tk-1");
    expect(box.textContent).toContain("${code}");
    expect(screen.queryByTestId("debug-extract-empty")).toBeNull();
    // 提取证据行本身也要在断言卡里看得见（后端把 scope=extract 行追加进 assertions）
    expect(screen.getByTestId("assertion-card").textContent).toContain("extract");
    expect(screen.getByTestId("assertion-card").textContent).toContain("$.data.token");
  });

  it("extracted={} → 明说成套作废 + 变量表保持旧值，绝不画空变量表", () => {
    render(<DebugPanel result={res({
      passed: false, extracted: {},
      assertions: [{ type: "extract", path: "$.data.token", passed: false,
        expected: "从 last_response 取 tk", actual: null,
        error: "提取失败：变量 tk —— 表达式 $.data.token 取不到值（路径不存在）" }],
    })} />);
    const alert = screen.getByTestId("debug-extract-empty");
    expect(alert.textContent).toContain("一条变量都没写回");
    expect(alert.textContent).toContain("成套作废");
    expect(alert.textContent).toContain("变量表保持本次执行前的值");
    expect(screen.queryByTestId("debug-extract-vars")).toBeNull();
    // 具体差在哪一句必须落在断言卡里（面板只说结论，原话在行上）
    expect(screen.getByTestId("assertion-card").textContent)
      .toContain("提取失败：变量 tk —— 表达式 $.data.token 取不到值（路径不存在）");
  });

  it("extracted 缺席（没配提取器）与 null 两态都不画：既不给变量表也不给警告", () => {
    const { unmount } = render(<DebugPanel result={res({})} />);
    expect(screen.queryByTestId("debug-extract-vars")).toBeNull();
    expect(screen.queryByTestId("debug-extract-empty")).toBeNull();
    unmount();
    render(<DebugPanel result={res({ extracted: null })} />);
    expect(screen.queryByTestId("debug-extract-vars")).toBeNull();
    expect(screen.queryByTestId("debug-extract-empty")).toBeNull();
    // 正对照：同一次渲染里给一个有键的形状，两个 testid 必须画得出来
    //（否则上面四句「缺席」断言只是面板根本不渲染，覆盖面为 0）。
    cleanup();
    render(<DebugPanel result={res({ extracted: { tk: "a" } })} />);
    expect(screen.getByTestId("debug-extract-vars")).not.toBeNull();
  });

  it("值是 dict/list 的 stringify 结果原样显示（后端 ensure_ascii=False 保中文）", () => {
    render(<DebugPanel result={res({ extracted: { obj: '{"名称":"订单"}' } })} />);
    expect(screen.getByTestId("debug-extract-vars").textContent).toContain('{"名称":"订单"}');
  });
});
