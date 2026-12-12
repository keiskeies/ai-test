/**
 * D509 用例列表「执行结果 / 通过率」两列（前端侧）——对齐 MS 用例列表 execResult / passRate。
 *
 * 后端把两格算好了送出来（last_run_* = 最近一次，pass_total/passed/rate = 历史全量），
 * 这里只钉界面把这两句话**分开说**：
 * - 没跑过 = 两格都是「—」；跑过但一次没过 = 通过率 0%。「没数据」与「全挂」是两句
 *   不同的话，画成同一个符号就说不清了（后端 last_run_status=null 与 pass_rate=0 可分）。
 * - 结果徽标可点开最近一份报告；后端没给 last_run_id 时不许画链接（指向空报告的链接是假门）。
 * - 词表外的状态渲染原文，不编友好标签（同 runVocab 的「宁可生码，不可撒谎」）。
 * - 行内「运行」跑完必须重拉列表：这两格是后端算的，不重拉就是执行完还指着「—」说话
 *   （批量执行早就 await load()，单条运行漏了——同一件事两条路两种口径）。
 *
 * 两列都是默认可见（默认显隐本身归 CaseList.d508.test.tsx 钉），所以这里不写列偏好。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order", status: "complete", version: 1,
  owner_id: null, project_public: true,
  request: { method: "GET", url: "https://x.test/order" } as never,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "登录后查询", priority: "P1",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order" } as never,
    // 与后端缺省一致：没跑过 = 两格都空（不是 0% 也不是「失败」）
    last_run_status: null, last_run_id: null, last_run_at: null,
    pass_total: 0, pass_passed: 0, pass_rate: null, ...over,
  };
}

async function openList(rows: CaseRow[]): Promise<void> {
  global.fetch = vi.fn(async () => ({
    ok: true, status: 200,
    json: async () => ({ items: rows, next_cursor: null }),
  })) as unknown as typeof fetch;
  localStorage.clear();
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <CaseList def={DEF} envId={null} perms={["*"]} />
  </ConfigProvider>);
  await screen.findByTestId("case-row");
}

const cell = (which: "exec" | "pass") =>
  screen.getByTestId(`case-${which}-c1`).textContent?.trim() ?? "";

beforeEach(() => { cleanup(); localStorage.clear(); });

describe("D509 用例列表执行结果 / 通过率两列", () => {
  it("没跑过：两格都是「—」，不是 0% 也不是「失败」", async () => {
    await openList([caseRow()]);
    expect(cell("exec")).toBe("—");
    expect(cell("pass")).toBe("—");
    expect(document.querySelector('[data-testid="case-exec-link-c1"]')).toBeNull();
  });

  it("跑过但一次没过：通过率画 0%，与「没跑过」的「—」分得开", async () => {
    await openList([caseRow({
      last_run_status: "failed", last_run_id: "r1", last_run_at: "2026-12-02T03:24:00+00:00",
      pass_total: 3, pass_passed: 0, pass_rate: 0,
    })]);
    expect(cell("exec")).toBe("断言失败");
    expect(cell("pass")).toContain("0%");
  });

  it("两列各说各的：结果=最近一次（通过），通过率=历史（1/2）", async () => {
    await openList([caseRow({
      last_run_status: "passed", last_run_id: "r2", last_run_at: "2026-12-02T03:24:00+00:00",
      pass_total: 2, pass_passed: 1, pass_rate: 0.5,
    })]);
    expect(cell("exec")).toBe("通过");
    // 「50%（1/2）」：分子用后端给的 pass_passed，不是 rate×total 反推
    expect(cell("pass")).toBe("50%（1/2）");
  });

  it("结果徽标点开最近报告（MS 同行为）", async () => {
    await openList([caseRow({
      last_run_status: "error", last_run_id: "run-42",
      pass_total: 1, pass_passed: 0, pass_rate: 0,
    })]);
    const link = screen.getByTestId("case-exec-link-c1");
    expect(link.getAttribute("href")).toBe("#/reports/run-42");
    expect(cell("exec")).toBe("请求失败");
  });

  it("后端没给 last_run_id → 画状态但不画链接（不摆指向空报告的假门）", async () => {
    await openList([caseRow({
      last_run_status: "cancelled", last_run_id: null,
      pass_total: 1, pass_passed: 0, pass_rate: 0,
    })]);
    expect(cell("exec")).toBe("已取消");
    expect(document.querySelector('[data-testid="case-exec-link-c1"]')).toBeNull();
  });

  it("词表外的状态渲染原文，不编一个友好标签", async () => {
    await openList([caseRow({
      last_run_status: "STOPPED", last_run_id: "r9",
      pass_total: 1, pass_passed: 0, pass_rate: 0,
    })]);
    expect(cell("exec")).toBe("STOPPED");
  });

  // 「运行」与「调试」在库里是同一张 run_record（trigger 分别 manual/debug，后端
  // services.api_debug 的 case_id 分支照常 save_run），所以两条路跑完都得重拉。
  // 只补运行不补调试 = 同一个事实两套口径。
  for (const [label, click] of [["运行", "case-run"], ["调试", "case-debug"]] as const) {
    it(`${label}跑完重拉列表：新列由后端算，不重拉就是执行完还指着「—」`, async () => {
      let listCalls = 0;
      global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const verb = (init?.method ?? "GET").toUpperCase();
        if (verb === "POST" && (url.includes("/run") || url.includes("/api-debug"))) {
          return { ok: true, status: 200, json: async () => ({
            run_id: "r7", ok: true, passed: false, status: 500, run_status: "failed",
          }) } as unknown as Response;
        }
        if (url.includes("/api-cases?")) {
          listCalls += 1;
          // 第一次（进页面）没跑过，执行后重拉那次才有结果——后端的唯一真相
          const ran = listCalls > 1;
          return { ok: true, status: 200, json: async () => ({ items: [caseRow(ran ? {
            last_run_status: "failed", last_run_id: "r7", last_run_at: "2026-12-12T01:02:03+00:00",
            pass_total: 1, pass_passed: 0, pass_rate: 0,
          } : {})], next_cursor: null }) } as unknown as Response;
        }
        return { ok: true, status: 200,
          json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
      }) as unknown as typeof fetch;
      localStorage.clear();
      render(<ConfigProvider theme={{ token: { motion: false } }}>
        <CaseList def={DEF} envId={null} perms={["*"]} />
      </ConfigProvider>);
      await screen.findByTestId("case-row");
      expect(cell("exec")).toBe("—");
      // 「调试」不是主操作，藏在行操作 ⋯ 里（RowActions 的第二个点击目标）
      if (click === "case-debug") {
        fireEvent.click(await screen.findByTestId("case-row-actions-more"));
      }
      fireEvent.click(await screen.findByTestId(click));
      // 执行回执的 toast / 调试面板都不算数：这两格得跟着后端重拉才许改口
      await waitFor(() => expect(cell("exec")).toBe("断言失败"));
      expect(cell("pass")).toContain("0%");
      expect(listCalls).toBeGreaterThanOrEqual(2);
    });
  }
});
