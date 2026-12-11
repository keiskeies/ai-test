// Body 类型档位「前后端同源」的哨兵（D400）。
//
// 手法照 assertionTypes.contract.test.ts / extractSources.contract.test.ts：readFileSync 后端
// 源码抠集合，读不到就抛。这一对值得单独钉，因为两个方向的错都不可见：
// - 前端多列一档（比如有人加回 form-data）= 用户选了、存 422，错误报在存的时候还算好的，
//   执行核 `_build_kwargs` 那句「multipart 1A 不做」说明它压根没有落点；
// - 后端多一档（比如再加 raw）而前端不列 = 导入/别处建的数据在界面上显示成一个空档。
//
// 后端这份不是集合常量而是 pydantic 的 `Literal[...]`——**那才是真的闸**：
// 原先 schemas.py 里还抄过一份 `BODY_TYPES = {...}`，无人 import 且已经和 Literal 对不上，
// D489 已删。拿一份没在生效的表对表等于判绿，所以这里只抠 Literal。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { BODY_TYPES } from "./req";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_SCHEMAS = join(HERE, "../../../backend/app/modules/api_test/schemas.py");
const EXEC_CORE = join(HERE, "../../../backend/app/modules/execution/core.py");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_SCHEMAS, "utf8");
  } catch {
    throw new Error("读不到后端 api_test/schemas.py：" + BACKEND_SCHEMAS + "（Body 类型契约测试不能跳过）");
  }
})();

const execSrc = (() => {
  try {
    return readFileSync(EXEC_CORE, "utf8");
  } catch {
    throw new Error("读不到后端 execution/core.py（Body 类型契约测试不能跳过）");
  }
})();

/** 抠 `class RequestBody` 里那行 `type: Literal["none", "json", …]`。 */
function backendBodyTypes(): string[] {
  const cls = backendSrc.match(/class RequestBody\b[\s\S]*?\n(?=class |@|def |[A-Z_]+ =)/);
  if (!cls) throw new Error("后端 schemas.py 里抠不出 class RequestBody，测试需跟进");
  const m = cls[0].match(/type:\s*Literal\[([^\]]*)\]/);
  if (!m) throw new Error("RequestBody.type 不再是 Literal 字面量，测试需跟进");
  const got = [...m[1].matchAll(/"([a-z_-]+)"/g)].map((x) => x[1]);
  if (got.length === 0) throw new Error("抠出空集合：空词表会让对表恒绿");
  return got;
}

const backendValues = backendBodyTypes();
const frontendValues = BODY_TYPES.map((t) => t.value);

describe("Body 类型档位前后端同源（D400 哨兵）", () => {
  it("req.ts 的 BODY_TYPES == RequestBody.type 的 Literal", () => {
    expect(frontendValues.slice().sort()).toEqual(backendValues.slice().sort());
    expect(new Set(frontendValues).size).toBe(frontendValues.length);
    for (const t of BODY_TYPES) expect(t.label.trim().length, t.value + " 缺标签").toBeGreaterThan(0);
  });

  it("`form-data` 两侧同时有，且执行核真发得出 multipart", () => {
    // D489 前这一条钉的是「两侧同时不许有」（执行核明写 multipart 1A 不做）。
    // 执行核补上 `_multipart_fields` 后把它反过来钉：词表收了却没有落点，就是
    // 「存进去跑不了」的假门——那正是原先这条门要拦的东西，方向没变，事实变了。
    expect(backendValues).toContain("form-data");
    expect(frontendValues).toContain("form-data");
    // 落点必须是 httpx 的 `files=`：`data=` 永远编成 urlencoded，multipart 压根不会发生。
    expect(execSrc).toMatch(/kw\["files"\]\s*=/);
  });

  it("每一档在执行核里都有落点：存得下也必须跑得起", () => {
    // `none` 没有 Content-Type 分支、也不写 content，它是「不发正文」而不是「发个空正文」，
    // 所以由 _build_kwargs 的 if 链整体跳过——这里只核对真要发出去的那几档。
    // 两种写法都认：`bt == "json"` 与 `bt in ("text", "raw")`（text 与 raw 同一落点）。
    for (const t of backendValues.filter((x) => x !== "none")) {
      const hit = new RegExp('bt\\s*==\\s*"' + t + '"|bt\\s+in\\s*\\([^)]*"' + t + '"').test(execSrc);
      expect(hit, "Literal 收了 " + t + " 但执行核的 if 链没这一档").toBe(true);
    }
    // xml 与 text 的**唯一**差别就是这条头：少了它 xml 这档没有存在价值（前端照样列着它）。
    expect(execSrc).toContain('kw.setdefault("headers", []).append(("Content-Type", "application/xml"))');
  });

  it("正对照：后端 Literal 加一档时本门必须红", () => {
    const mutated = backendSrc.replace(/type:\s*Literal\[/, 'type: Literal["zzz_probe", ');
    const m = mutated.match(/type:\s*Literal\[([^\]]*)\]/);
    if (!m) throw new Error("正对照植入失败：改完抠不出 Literal——本门是恒绿的");
    const got = [...m[1].matchAll(/"([a-z_-]+)"/g)].map((x) => x[1]);
    expect(got[0]).toBe("zzz_probe");
    expect(got.slice().sort()).not.toEqual(frontendValues.slice().sort());
    expect(backendValues.slice().sort()).toEqual(frontendValues.slice().sort());
  });
});
