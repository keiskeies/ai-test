// D415/D408-b 手抄类型的**跨语言漂移门**（排错抽屉 + CVE 黄条的出参）。
//
// 跑在 node 环境（vitest.config.ts:18 只把 *.test.tsx 丢进 jsdom）——故意用 .ts：
// 本文件一条断言都不碰排版，全部是「读盘抠字面量再对集合」，与 src/adb/authState.test.ts、
// src/api/assertionTypes.contract.test.ts 同一类契约。
//
// 为什么必须有：这个窗口禁止跑 `gen:api`（会抢业主演示用的 :8321），所以排错抽屉的出参
// 类型是 `web/src/api/adb.ts` 里**手写**的第二份表。后端改字段名而前端没跟上时，症状不是崩：
// TS 只挡「编译期看到的形状」，运行时 JSON 里的键没人核对——于是抽屉那一格永远 `undefined`，
// 画出来是「没有原文」，而真相是「原文换了名字」。这比编译报错安静得多，e2e 也不会去读语义。
//
// 手法红线（沿用 authState.test.ts 与规则 121 的学费）：读不到文件就抛、抠出的集合小得可疑就抛，
// **绝不静默跳过**——跳过的契约测试等于没有契约；每条阴性断言都配一条**同命名空间**的阳性对照，
// 否则「两边都抠成空集合」是绿的。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
// 层级数别再手数：src/pages →（1）src →（2）web →（3）仓库根，三级 dirname 才落到 backend/。
const ROOT = join(HERE, "..", "..", "..");
const BACKEND_SCHEMAS = join(ROOT, "backend", "app", "modules", "adb_test", "schemas.py");
const BACKEND_ERRORS = join(ROOT, "backend", "app", "shared", "adb_errors.py");
const BACKEND_RISK = join(ROOT, "backend", "app", "shared", "adb_risk.py");
const FRONT_API = join(HERE, "..", "api", "adb.ts");
const FRONT_PAGE = join(HERE, "adbDevices.tsx");

/** 读盘并把 CRLF 归一成 LF。当前这几份 working tree 实测是纯 LF，但 `core.autocrlf=true`
 *  且仓里没有 `.gitattributes`（D375 还没落地），换个工具重新检出就可能拿到 CRLF——
 *  不归一的话 `/^\)/\n/` 这类锚点会在 Windows 上永远不命中，门就变成恒真的解析失败。 */
function read(path: string, what: string): string {
  try {
    return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
  } catch {
    throw new Error(`读不到${what}：${path}（跨语言漂移门不许静默跳过）`);
  }
}

const backendSchemas = read(BACKEND_SCHEMAS, "后端 adb_test/schemas.py");
const frontendApi = read(FRONT_API, "前端 api/adb.ts");
const frontendPage = read(FRONT_PAGE, "前端 pages/adbDevices.tsx");

/** 去掉行尾注释，免得注释里的 `xxx:` 被当字段（两份源文件都按各自语言切）。 */
function stripComments(text: string, mark: "#" | "//"): string {
  return text.split("\n").map((line) => {
    const cut = line.indexOf(mark);
    return cut >= 0 ? line.slice(0, cut) : line;
  }).join("\n");
}

/** 抠后端 pydantic 类的字段名：`class NAME(BaseModel):` 之后同缩进层的 `name: type`。 */
function backendFields(cls: string): string[] {
  const src = stripComments(backendSchemas, "#");
  const start = new RegExp(`^class ${cls}\\(BaseModel\\):`, "m").exec(src);
  if (!start) throw new Error(`后端 schemas.py 里找不到 class ${cls}(BaseModel)，前端手抄类型该跟谁对？`);
  const fields: string[] = [];
  for (const line of src.slice(start.index + start[0].length).split("\n")) {
    if (/^\S/.test(line)) break;               // 缩进退回 0 = 类结束
    const m = /^ {4}([a-z_][a-z0-9_]*)\s*:/.exec(line);
    if (m) fields.push(m[1]);
  }
  if (fields.length < 3) {
    throw new Error(`从后端 class ${cls} 只抠出 ${fields.length} 个字段：${JSON.stringify(fields)}（解析器坏了，不是「后端没字段」）`);
  }
  return fields;
}

/** 抠前端 `export interface NAME { … }` 的字段名（手抄那份）。 */
function frontendFields(iface: string): string[] {
  const src = stripComments(frontendApi, "//");
  const m = new RegExp(`export interface ${iface} \\{([\\s\\S]*?)\\n\\}`).exec(src);
  if (!m) throw new Error(`前端 api/adb.ts 里找不到 export interface ${iface}，漂移门失去比较对象`);
  const fields: string[] = [];
  for (const line of m[1].split("\n")) {
    const f = /^ {2}([a-z_][a-z0-9_]*)\??:/.exec(line);
    if (f) fields.push(f[1]);
  }
  if (fields.length < 3) throw new Error(`从前端 interface ${iface} 只抠出 ${fields.length} 个字段：${JSON.stringify(fields)}`);
  return fields;
}

/** 抠 `export type X = Raw & { … }` 叠加块的键（AdbDeviceOut 是交集不是 interface）。 */
function supplementKeys(typeName: string): string[] {
  const src = stripComments(frontendApi, "//");
  const m = new RegExp(`export type ${typeName} = \\w+ & \\{([\\s\\S]*?)\\n\\};`).exec(src);
  if (!m) throw new Error(`前端 api/adb.ts 里找不到 export type ${typeName} = Raw & {…} 的叠加块`);
  const keys: string[] = [];
  for (const line of m[1].split("\n")) {
    const f = /^ {2}([a-z_][a-z0-9_]*)\??:/.exec(line);
    if (f) keys.push(f[1]);
  }
  if (keys.length < 3) throw new Error(`从 ${typeName} 叠加块只抠出 ${keys.length} 枚：${JSON.stringify(keys)}`);
  return keys;
}

/**
 * 两份表逐字段全等。方向要说清：后端多字段＝前端**读不到**（TS 不报错，运行时 undefined）；
 * 前端多字段＝渲染一个后端不发的键（同样是 undefined）。两个方向都必须红，所以用 toEqual
 * 而不是「前端 ⊆ 后端」。
 */
function compare(cls: string, iface: string): void {
  expect(frontendFields(iface).slice().sort()).toEqual(backendFields(cls).slice().sort());
}

describe("排错抽屉出参：手抄 interface 与后端 pydantic 逐字段同集合", () => {
  it("AdbDeviceRiskOut ↔ risk 出参（卡片黄条与抽屉共用那一格）", () => {
    compare("AdbDeviceRiskOut", "AdbDeviceRiskOut");
  });
  it("AdbTroubleshootErrorOut ↔ adb 原文分诊结果", () => {
    compare("AdbTroubleshootErrorOut", "AdbTroubleshootErrorOut");
  });
  it("AdbTroubleshootPlanOut ↔ 通路计划复算", () => {
    compare("AdbTroubleshootPlanOut", "AdbTroubleshootPlanOut");
  });
  it("AdbDeviceTroubleshootOut ↔ 抽屉整屏出参", () => {
    compare("AdbDeviceTroubleshootOut", "AdbDeviceTroubleshootOut");
  });

  it("行上的 risk（D408-b）：卡片叠加块里有它，且后端行出参真有这一格", () => {
    // 卡片墙吃列表端点，黄条必须在行上。这一格是**可选**的（`risk?`）：D408-b 之前的历史响应
    // 里没有它，前端按「缺键 = 什么都不画」处理，所以不能要求整份 AdbDeviceOut 全等。
    // 但「可选」不等于「可以不核」：叠加块里每一枚都必须在后端行出参上找得到同名字段，
    // 否则就是渲染一个后端不发的键——静默 undefined，画出来和「没风险」长得一模一样。
    const supplement = supplementKeys("AdbDeviceOut");
    const backendRow = backendFields("AdbDeviceOut");
    expect(supplement).toContain("risk");
    expect(supplement.filter((k) => !backendRow.includes(k))).toEqual([]);
    // 阳性对照（同命名空间）：后端行出参确实有 risk——少了它上一条 filter 是空转的绿
    expect(backendRow).toContain("risk");
  });
});

describe("前端硬编码的词表值仍在后端词表里（改名的静默断裂）", () => {
  it("抽屉那句「状态词也没认出来」挂的 state_error_kind === \"other\" 仍是后端四值之一", () => {
    // 后端 adb_state.py:40 是 `from app.shared.adb_errors import STATE_ERROR_KINDS as ERROR_KINDS`，
    // 所以词表在 adb_errors.py 里抠——去 adb_state 抠会抠不到，然后把「解析失败」演成「前端条件不成立」。
    const src = stripComments(read(BACKEND_ERRORS, "后端 shared/adb_errors.py"), "#");
    const m = /STATE_ERROR_KINDS\s*=\s*\(([^)]*)\)/.exec(src);
    if (!m) throw new Error("读不到 adb_errors 的 STATE_ERROR_KINDS 词表（它改名了？抽屉那句条件要跟进）");
    const words = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
    expect(words, `error_kind 词表只剩 ${JSON.stringify(words)}`).toHaveLength(4);
    expect(words).toContain("other");
    // 阳性对照：前端真的拿 "other" 当字面量用（不然上面那条对表是空转）
    expect(frontendPage).toMatch(/state_error_kind === "other"/);
  });

  it("通路闸门与重连策略只做原样渲染，前端没长出第四份手抄表", () => {
    // 抽屉里 `闸门 {gate}` 与 `{reconnect_via}` 直出后端词。若有人在这里加一张
    // 「gate → 中文」映射，后端加一档 gate 就会静默画成空白——这一条先把形状钉住。
    expect(frontendPage).not.toMatch(/const GATE_[A-Z_]+\s*[:=]/);
    expect(frontendPage).toMatch(/闸门 \{data\.plan\.gate\}/);
    // 阳性对照：reconnect_via 也是直出，不是被某个映射表接走
    expect(frontendPage).toMatch(/\{data\.plan\.reconnect_via\}/);
  });
});

describe("CVE-2026-0073 那句话全仓只有一份", () => {
  /** 后端那句常量的**运行时值**（相邻字面量隐式拼接，所以要按段抠出来再 join）。 */
  function backendCveText(): string {
    const src = read(BACKEND_RISK, "后端 shared/adb_risk.py");
    const m = /CVE_2026_0073_TEXT\s*=\s*\(([\s\S]*?)\n\)/.exec(src);
    if (!m) throw new Error("读不到 CVE_2026_0073_TEXT 常量（改名或换了写法，本门要跟进）");
    const parts = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
    // 阳性对照：拼接后必须是像样的一句话，否则下面的「前端不含它」只是因为抠空了
    if (parts.length < 2 || parts.join("").length < 40) {
      throw new Error(`CVE 句子只抠出 ${parts.length} 段 / ${parts.join("").length} 字，解析器坏了`);
    }
    return parts.join("");
  }

  it("前端两个文件都不出现后端那句原文（前端只渲染，不另抄一份）", () => {
    const text = backendCveText();
    const head = text.slice(0, 24);   // 取前 24 字：足够唯一，又不必把整句抄进测试源码
    expect(text).toContain("CVE-2026-0073");
    expect(frontendApi).not.toContain(head);
    expect(frontendPage).not.toContain(head);
    // 反向对照：前端确实走「渲染后端那一句」这条路——负向断言不是整段代码消失造成的
    expect(frontendPage).toMatch(/risk\.text/);
    expect(frontendApi).toMatch(/text: string \| null;/);
  });
});
