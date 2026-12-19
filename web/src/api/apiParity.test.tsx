import { describe, expect, it } from "vitest";
import { detectBodyFormat, formatBodyText, formatBytes, contentTypeKind, toTable } from "./bodyView";
import { EMPTY_MOCK_EXTRAS, extrasFromRule, extrasToPayload } from "./MockRuleExtras";

describe("0127 P0-4 bodyView 纯函数", () => {
  it("content-type 与内容启发式识别格式", () => {
    expect(contentTypeKind("application/json; charset=utf-8")).toBe("json");
    expect(contentTypeKind("application/xml")).toBe("xml");
    expect(contentTypeKind("text/html")).toBe("html");
    expect(contentTypeKind("image/png")).toBe("image");
    expect(contentTypeKind("text/plain")).toBe("text");
    expect(detectBodyFormat('{"a":1}', null)).toBe("json");
    expect(detectBodyFormat("[1,2]", null)).toBe("json");
    expect(detectBodyFormat("<!DOCTYPE html><html></html>", null)).toBe("html");
    expect(detectBodyFormat("<root/>", null)).toBe("xml");
    expect(detectBodyFormat("plain", null)).toBe("text");
    expect(detectBodyFormat("anything", "image/png")).toBe("picture");
    expect(detectBodyFormat("", null)).toBe("text");
  });

  it("JSON 自动格式化；text 原样保留", () => {
    expect(formatBodyText('{"a":1}', "auto", null)).toBe('{\n  "a": 1\n}');
    expect(formatBodyText("  keep me ", "text", null)).toBe("  keep me ");
    expect(formatBodyText("<a/>", "xml", null)).toBe("<a/>");
    expect(formatBodyText(null, "json", null)).toBe("");
  });

  it("表格化：对象数组取列并集，二维数组命名列", () => {
    const t = toTable('[{"a":1,"b":"x"},{"c":true}]');
    expect(t?.columns).toEqual(["a", "b", "c"]);
    expect(t?.rows[0]).toEqual(["1", "x", ""]);
    const t2 = toTable('[[1,2],[3]]');
    expect(t2?.columns).toEqual(["c1", "c2"]);
    expect(t2?.rows).toEqual([["1", "2"], ["3"]]);
    expect(toTable("not json")).toBeNull();
  });

  it("字节格式化不编造小数位", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
  });
});

describe("0127 P0-1 MockRuleExtras 表单 ↔ 载荷", () => {
  it("空规则回显为默认值，提交空 extras 带显式清空位", () => {
    const d = extrasFromRule(null);
    expect(d.bodyType).toBe("raw");
    expect(d.matchAll).toBe(true);
    expect(d.rspEncode).toBe("utf-8");
    const { fields, errors } = extrasToPayload(EMPTY_MOCK_EXTRAS);
    expect(errors).toEqual([]);
    expect(fields.match_rules).toBeNull();
    expect(fields.variables).toBeNull();
    expect(fields.script).toBeNull();
    expect(fields.match_rules_clear).toBe(true);
    expect(fields.variables_clear).toBe(true);
    expect(fields.script_clear).toBe(true);
    expect(fields.body_schema_clear).toBe(true);
  });

  it("回显 → 再提交保持条件/变量/编码/Schema 原样", () => {
    const d = extrasFromRule({
      match_rules: [{ location: "rest", key: "id", match_range: "contain", value: "9", type: "text" }],
      match_all: false,
      request_body_schema: { type: "object" },
      body_type: "json_schema",
      body_schema: { type: "object", properties: { ok: { type: "boolean" } } },
      from_api_id: null,
      rsp_encode: "base64",
      variables: [{ name: "uid", value: "1", range_type: "eq", type: "text" }],
      script: "print('x')",
    });
    expect(d.matchAll).toBe(false);
    expect(d.rspEncode).toBe("base64");
    const { fields, errors } = extrasToPayload(d);
    expect(errors).toEqual([]);
    expect(fields.match_rules).toEqual([
      { location: "rest", key: "id", match_range: "contain", value: "9", type: "text", description: "" },
    ]);
    expect(fields.body_type).toBe("json_schema");
    expect(fields.body_schema).toEqual({ type: "object", properties: { ok: { type: "boolean" } } });
    expect(fields.request_body_schema).toEqual({ type: "object" });
    expect(fields.rsp_encode).toBe("base64");
    expect(fields.script).toBe("print('x')");
    expect(fields.variables_clear).toBe(false);
  });

  it("校验：条件缺 key、变量缺 name、Schema 非 JSON、from_api 缺来源、脚本过长", () => {
    const bad = {
      ...EMPTY_MOCK_EXTRAS,
      matchRules: [{ location: "query" as const, key: "", match_range: "eq" as const, value: "v", type: "text" as const }],
      variables: [{ name: "", value: "x", range_type: "" as const, type: "text" as const }],
      bodyType: "json_schema" as const,
      bodySchemaText: "[1,2]",
      fromApiId: null,
    };
    const r = extrasToPayload(bad);
    expect(r.errors.some((e) => e.includes("key 必填"))).toBe(true);
    expect(r.errors.some((e) => e.includes("缺少 name"))).toBe(true);
    expect(r.errors.some((e) => e.includes("JSON Schema"))).toBe(true);

    const fa = extrasToPayload({ ...EMPTY_MOCK_EXTRAS, bodyType: "from_api", fromApiId: null });
    expect(fa.errors.some((e) => e.includes("来源接口"))).toBe(true);
    const faOk = extrasToPayload({ ...EMPTY_MOCK_EXTRAS, bodyType: "from_api", fromApiId: "def-1" });
    expect(faOk.errors).toEqual([]);
    expect(faOk.fields.from_api_id).toBe("def-1");

    const long = extrasToPayload({ ...EMPTY_MOCK_EXTRAS, script: "x".repeat(20001) });
    expect(long.errors.some((e) => e.includes("20000"))).toBe(true);
  });
});
