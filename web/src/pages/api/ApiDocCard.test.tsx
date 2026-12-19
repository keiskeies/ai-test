// 站内接口文档卡片（P1-8）单测：request 按 请求/断言/响应/备注 结构化展示，
// 不再只有一坨 JSON.stringify；空 request、非 HTTP 协议都有诚实降级。
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import ApiDocCard from "./ApiDocCard";
import type { ApiDef } from "../../api/api";

afterEach(cleanup);

function def(over: Partial<ApiDef> = {}): ApiDef {
  return {
    id: "d1", project_id: "p1", module_id: null, name: "查询订单",
    protocol: "http", method: "GET", path: "/order/{id}",
    request: null, status: "complete", version: 1, owner_id: null,
    project_public: true, description: null, tags: [],
    ...over,
  };
}

describe("ApiDocCard 接口文档卡片结构化", () => {
  it("请求/断言/响应/备注分段展示，不再只丢 raw JSON", () => {
    render(<ApiDocCard def={def({
      description: "按订单号查详情",
      tags: ["订单", "查询"],
      request: {
        method: "GET",
        url: "https://api.x/order/{id}",
        params: [["verbose", "1", "0", "是否返回明细", "1"]],
        path_params: [["id", "42", "1"]],
        headers: [["X-Trace", "abc", "0", "链路 ID", "1"]],
        auth: { type: "basic", config: { username: "u" } },
        body: { type: "json", content: "{\"a\":1}" },
        assertions: [
          { type: "status_code", expected: 200 },
          { type: "json_path_equals", path: "$.code", expected: 0 },
        ],
        response: {
          headers: [["Content-Type", "application/json", "0", "响应类型", "1"]],
          examples: [{
            status: 200, description: "成功",
            headers: [["X-Env", "dev", "0", "", "1"]],
            body: "{\"code\":0}",
          }],
        },
      } as never,
    })} />);

    expect(screen.getByTestId("api-doc-remark").textContent).toContain("按订单号查详情");
    expect(screen.getByTestId("api-doc-tags").textContent).toContain("订单");

    const req = screen.getByTestId("api-doc-request");
    expect(req.textContent).toContain("GET");
    expect(req.textContent).toContain("https://api.x/order/{id}");
    expect(req.textContent).toContain("verbose");
    expect(req.textContent).toContain("是否返回明细");
    expect(req.textContent).toContain("路径参数");
    expect(req.textContent).toContain("X-Trace");
    expect(req.textContent).toContain("Basic（用户名 u）");
    expect(within(req).getByTestId("api-doc-body-content").textContent).toContain("{\"a\":1}");

    const asserts = screen.getByTestId("api-doc-assertions");
    expect(asserts.textContent).toContain("状态码");
    expect(asserts.textContent).toContain("JSON 路径相等");
    expect(asserts.textContent).toContain("$.code");

    const resp = within(screen.getByTestId("api-doc-response"));
    expect(resp.getByTestId("api-doc-response-headers").textContent).toContain("Content-Type");
    const ex = resp.getByTestId("api-doc-response-example");
    expect(ex.textContent).toContain("200");
    expect(ex.textContent).toContain("成功");
    expect(within(ex).getByTestId("api-doc-example-body").textContent).toContain("{\"code\":0}");

    // 原始 JSON 仍保留（未知键/脚本等不静默丢）
    expect(screen.getByTestId("api-doc-raw").textContent).toContain("https://api.x/order/{id}");
  });

  it("request 为空：如实说未配置请求、响应未声明，不崩也不编", () => {
    render(<ApiDocCard def={def({ request: null })} />);
    expect(screen.getByTestId("api-doc-request").textContent).toContain("未配置请求定义");
    expect(screen.getByTestId("api-doc-response").textContent).toContain("未声明响应契约");
    expect(screen.queryByTestId("api-doc-assertions")).toBeNull();
    expect(screen.queryByTestId("api-doc-raw")).toBeNull();
  });

  it("非 HTTP 协议：请求定义退回原始 JSON，不按 HTTP 字段硬解", () => {
    render(<ApiDocCard def={def({
      protocol: "tcp",
      request: { host: "10.0.0.1", port: 9000, payload: "PING" } as never,
    })} />);
    expect(screen.getByTestId("api-doc-request").textContent).toContain("非 HTTP 协议");
    expect(screen.queryByTestId("api-doc-assertions")).toBeNull();
    expect(screen.getByTestId("api-doc-raw").textContent).toContain("10.0.0.1");
  });
});
