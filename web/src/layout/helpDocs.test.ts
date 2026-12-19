// helpDocs.ts 帮助文档唯一真相表单测（收敛测试债①：文档入口口径，零直接测试）。
// 业主硬规矩：未配置帮助文档时诚实置灰，不放占位链接。钉住 API_DOCS 永远在、
// helpDocEntry 的 href 口径、helpDocs 组合、helpDocsNow 读 useSiteUrl 快照。
import { afterEach, describe, expect, it } from "vitest";
import { API_DOCS, helpDocEntry, helpDocs, helpDocsNow } from "./helpDocs";
import { useSiteUrl } from "../api/systemParams";

afterEach(() => { useSiteUrl.setState({ helpUrl: "" }); });

describe("API_DOCS：后端自带文档永远在", () => {
  it("含 Swagger UI 与 OpenAPI JSON 两条，均 external", () => {
    expect(API_DOCS.map((d) => d.key).sort()).toEqual(["api-docs", "openapi-json"]);
    for (const d of API_DOCS) expect(d.external).toBe(true);
  });
  it("href 跟后端配置走（/api/docs 与 /api/v1/openapi.json，非默认 /docs）", () => {
    expect(API_DOCS.find((d) => d.key === "api-docs")?.href).toBe("/api/docs");
    expect(API_DOCS.find((d) => d.key === "openapi-json")?.href).toBe("/api/v1/openapi.json");
  });
});

describe("helpDocEntry：未配置诚实置灰，不放占位链接", () => {
  it("helpUrl 为空 → href=null + missingReason", () => {
    const e = helpDocEntry(null);
    expect(e.href).toBeNull();
    expect(e.missingReason).toContain("未配置");
  });
  it("helpUrl 空白串 → 同样置灰", () => {
    expect(helpDocEntry("   ").href).toBeNull();
  });
  it("配置了 → href 取 trim 后的值", () => {
    expect(helpDocEntry(" https://help.example.com ").href).toBe("https://help.example.com");
  });
});

describe("helpDocs / helpDocsNow", () => {
  it("helpDocs = API_DOCS + 帮助文档条目", () => {
    expect(helpDocs(null)).toHaveLength(API_DOCS.length + 1);
    expect(helpDocs(null).map((d) => d.key)).toContain("help");
  });
  it("helpDocsNow 读 useSiteUrl 快照", () => {
    useSiteUrl.setState({ helpUrl: "https://h" });
    expect(helpDocsNow().find((d) => d.key === "help")?.href).toBe("https://h");
  });
});