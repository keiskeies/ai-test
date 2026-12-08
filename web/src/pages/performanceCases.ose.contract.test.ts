import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
// 本文件在 src/pages/，到仓根上三层（src/pages/performance/ 下的文件要上四层，别照抄）。
const PAGE_SRC = join(HERE, "performanceCases.tsx");
const CREATE_SRC = join(HERE, "performance/PerfCreateTabs.tsx");
const JMX_SRC = join(HERE, "performance/JmxImport.tsx");
const LABEL_SRC = join(HERE, "performance/onSampleError.ts");
const BACKEND_SERVICES = join(HERE, "../../../backend/app/modules/performance/services.py");

function src(p: string): string {
  return readFileSync(p, "utf8");
}

// D10「不许撒谎 UI」的门：失败样本策略这一栏**只在执行侧真读它的时候**才可编辑。
// services.py:323 只在 source == "request" 分支读 perf_case.on_sample_error 列；
// source 为 jmx/scenario 时读的是 thread_groups[].on_sample_error 快照。
// 给非 request 来源开一个写进死列的输入框 = 把"我改过了"演成"生效了"，与 pool_id 同罪。
describe("失败样本策略的可编辑性跟着 source 走（不撒谎 UI）", () => {
  const page = src(PAGE_SRC);

  it("编辑弹窗的策略栏由 source === request 把关，不是无条件渲染", () => {
    expect(page, "策略下拉必须挂在 request 分支里").toMatch(
      /\(editing\.source \|\| "request"\) === "request"[\s\S]{0,400}name="on_sample_error"/,
    );
  });

  it("发 PATCH 时非 request 来源整键不发（白名单里有它，发过去就写进没人读的列）", () => {
    expect(page).toMatch(/const editablePolicy = \(editing\.source \|\| "request"\) === "request";/);
    expect(page).toMatch(/\.\.\.\(editablePolicy \? \{ on_sample_error: d\.on_sample_error \} : \{\}\)/);
  });

  it("非 request 来源给只读快照回显，而不是替旧快照伪装成用户选过 continue", () => {
    expect(page).toMatch(/data-testid="perf-ose-source-note"/);
    expect(page).toMatch(/快照未记录（按「继续」执行）/);
  });

  it("执行侧确实只在 request 分支读用例列（对照后端，别把门做反）", () => {
    const backend = readFileSync(BACKEND_SERVICES, "utf8");
    // 注：`c.on_sample_error` 在序列化器里也出现（那是**展示**读点），所以这里锚的是
    // "把列交给引擎"这一句——它必须只有一处，且在 request 分支里。
    expect(backend.match(/run_load\(c, on_sample_error=c\.on_sample_error/g) ?? []).toHaveLength(1);
    // 非 request 分支把快照交给 build_run_plan，签名上根本接不到用例列。
    expect(backend).toMatch(/plan = _build_run_plan\(list\(c\.thread_groups or \[\]\)/);
  });
});

// 词表只有一份：前端 label/hint 从 api 层的 OnSampleError 取，页面上不许再抄一遍字面量。
describe("失败样本策略词表不复制第二份", () => {
  it("三个消费页都从 performance/onSampleError 引选项，没有就地写死五值", () => {
    for (const [name, code] of [["performanceCases", src(PAGE_SRC)],
      ["PerfCreateTabs", src(CREATE_SRC)], ["JmxImport", src(JMX_SRC)]] as const) {
      // 同目录的引法是 "./onSampleError"，父目录引法是 "../performance/onSampleError"，
      // 所以中间段不钉死，钉"从这个词表模块引了选项数组"。
      expect(code, name + " 没引共用词表").toMatch(
        /import \{[^}]*ON_SAMPLE_ERROR_OPTIONS[^}]*\} from "[^"]*onSampleError"/,
      );
      for (const v of ["startnextloop", "stopthread", "stoptestnow"]) {
        expect(code, `${name} 里出现了第二份词面量 ${v}`).not.toContain(`"${v}"`);
      }
    }
  });

  it("词表模块自己只从 api 层取类型，不重新声明联合", () => {
    const label = src(LABEL_SRC);
    expect(label).toMatch(/import type \{ OnSampleError \} from "\.\.\/\.\.\/api\/performance"/);
    expect(label).not.toMatch(/type OnSampleError =/);
  });
});
