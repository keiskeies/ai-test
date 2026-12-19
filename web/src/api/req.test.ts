// req.ts 请求对象前端镜像的纯函数单测（收敛测试债①：429 行核心逻辑零直接测试）。
// 这是接口请求体的权威 TS 镜像（宽度/清洗/三态口径都对齐后端 app/shared/pairs.py 与
// schemas.py）。只钉纯函数：pair 读写往返、各 clean* 的「没填不落键」、form-data 往返、
// statusColor 分档、varRefs 占位符计数。不碰 DOM，不需要 jsdom 之外的设施。
import { describe, expect, it } from "vitest";
import {
  pairCells, writePair, pairsToRows, rowsToPairs, pairEnabled,
  cleanScripts, cleanResponse, cleanTimeouts, cleanSqlOp, cleanCount, cleanNonNeg,
  formDataRows, formDataContent, cleanRequest, statusColor, varRefs,
  type Pair,
} from "./req";

describe("pair 读写往返（宽度口径权威在后端 pairs.py）", () => {
  it("pairCells：两元行 → 缺省启用、无元信息", () => {
    expect(pairCells(["a", "b"])).toEqual({ k: "a", v: "b", required: false, description: "", enabled: true, hadMeta: false });
  });
  it("pairCells：第四位 1 = 必填", () => {
    expect(pairCells(["a", "b", "1", "d"]).required).toBe(true);
  });
  it("pairCells：第五位 0 = 关闭", () => {
    expect(pairEnabled(["a", "b", "0", "", "0"])).toBe(false);
    expect(pairEnabled(["a", "b"])).toBe(true);
  });
  it("writePair withMeta=false：hadMeta 的行照带元信息（D378 填了不被丢）", () => {
    expect(writePair({ k: "a", v: "b", required: false, description: "", enabled: true, hadMeta: true }, false)).toEqual(["a", "b", "0", ""]);
  });
  it("writePair withMeta=true：用户清空元信息收回两元", () => {
    expect(writePair({ k: "a", v: "b", required: false, description: "", enabled: true, hadMeta: true }, true)).toEqual(["a", "b"]);
  });
  it("writePair withMeta=false：有必填/描述时升级四元", () => {
    expect(writePair({ k: "a", v: "b", required: true, description: "d", enabled: true, hadMeta: false }, false)).toEqual(["a", "b", "1", "d"]);
  });
  it("writePair：关掉的行不论 withMeta 都长到五元", () => {
    expect(writePair({ k: "a", v: "b", required: false, description: "", enabled: false, hadMeta: false }, false)).toEqual(["a", "b", "0", "", "0"]);
  });
  it("pairsToRows → rowsToPairs 往返保形（withMeta=true 不丢描述）", () => {
    const src: Pair[] = [["a", "1", "1", "d"], ["b", "2"]];
    expect(rowsToPairs(pairsToRows(src), true)).toEqual(src);
  });
});

describe("clean*：没填不落键（防快照 diff 噪声）", () => {
  it("cleanScripts：两枝都空 ⇒ undefined", () => {
    expect(cleanScripts({ setup: { enabled: true, code: "  " } })).toBeUndefined();
    expect(cleanScripts(null)).toBeUndefined();
  });
  it("cleanScripts：有正文才留", () => {
    expect(cleanScripts({ setup: { enabled: true, code: "x=1" } })).toEqual({ setup: { enabled: true, code: "x=1" } });
  });
  it("cleanTimeouts：两个都填才算数，半填返回 null", () => {
    expect(cleanTimeouts({ connect_ms: 1000, response_ms: 0 })).toBeNull();
    expect(cleanTimeouts({ connect_ms: 1000, response_ms: 5000 })).toEqual({ connect_ms: 1000, response_ms: 5000 });
  });
  it("cleanSqlOp：数据源与 SQL 都非空才落键；数值档给边界", () => {
    expect(cleanSqlOp({ data_source: "", sql: "select 1" })).toBeNull();
    const op = cleanSqlOp({ data_source: "ds1", sql: "select 1", max_rows: 999999, timeout_ms: -5 });
    expect(op?.max_rows).toBe(100000);
    expect(op?.timeout_ms).toBe(1);
  });
  it("cleanCount 只认正整数；cleanNonNeg 允许 0", () => {
    expect(cleanCount(0)).toBeNull(); expect(cleanCount(3)).toBe(3);
    expect(cleanCount("3" as never)).toBeNull(); expect(cleanCount(1.5)).toBeNull();
    expect(cleanNonNeg(0)).toBe(0); expect(cleanNonNeg(-1)).toBeNull();
  });
  it("cleanResponse：全空 ⇒ null；有内容才落键", () => {
    expect(cleanResponse({ headers: [["", ""]], examples: [] })).toBeNull();
    expect(cleanResponse({ headers: [["h", "1"]], examples: [] })?.headers).toEqual([["h", "1"]]);
  });
});

describe("form-data 字段表 ↔ content 往返", () => {
  it("formDataRows：数组形解析；空/坏串返回空表不静默清", () => {
    expect(formDataRows('[["a","1"],["b","2"]]')).toEqual([["a", "1"], ["b", "2"]]);
    expect(formDataRows("")).toEqual([]);
    expect(formDataRows("not json")).toEqual([]);
  });
  it("formDataContent：空表写空串不写 []", () => {
    expect(formDataContent([])).toBe("");
    expect(formDataContent([["a", "1"]])).toBe('[["a","1"]]');
  });
});

describe("statusColor 分档 / varRefs 占位符", () => {
  it("statusColor：<300 绿 / <400 蓝 / <500 橙 / 其余红 / null 灰", () => {
    expect(statusColor(200)).toBe("green"); expect(statusColor(301)).toBe("blue");
    expect(statusColor(404)).toBe("orange"); expect(statusColor(500)).toBe("red");
    expect(statusColor(null)).toBe("default");
  });
  it("varRefs：抽 ${var} 占位符并排序去重", () => {
    expect(varRefs({ url: "${base}/x", headers: [["t", "${token}"]] })).toEqual(["base", "token"]);
    expect(varRefs({ url: "no vars" })).toEqual([]);
  });
});

describe("cleanRequest：组装请求对象（没填不落键）", () => {
  it("最小组装：method/url 缺省 + body none + 不凭空落可选键", () => {
    const out = cleanRequest({});
    expect(out.method).toBe("GET"); expect(out.url).toBe("");
    expect(out.body).toEqual({ type: "none" });
    expect(out.path_params).toBeUndefined(); expect(out.timeouts).toBeUndefined();
    expect(out.follow_redirects).toBeUndefined();
  });
  it("follow_redirects 只有 true 落键；等待 0 当没填洗掉", () => {
    expect(cleanRequest({ follow_redirects: false }).follow_redirects).toBeUndefined();
    expect(cleanRequest({ follow_redirects: true }).follow_redirects).toBe(true);
    expect(cleanRequest({ pre_delay_ms: 0 }).pre_delay_ms).toBeUndefined();
    expect(cleanRequest({ pre_delay_ms: 500 }).pre_delay_ms).toBe(500);
  });
});