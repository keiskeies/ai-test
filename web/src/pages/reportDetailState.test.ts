// D421 缺陷 1/2 的可达性纯函数测试（node 环境——vitest environmentMatchGlobs 只把
// *.test.tsx 送进 jsdom，本文件是 .test.ts：被测模块 reportDetailState.ts 零 React/
// DOM 依赖，纯逻辑直接在 node 里跑）。
//
// 钉的是「什么时候可点/为什么」「画布还是摘要条」这两套口径本身——DOM 面在
// reportDetail.test.tsx 里配套钉（Tooltip 弹的是不是这句话、compact 时 canvas-stub 缺席）。
// 桶的出处与可达性矩阵见 reportDetailState.ts 的 docblock，这里逐支喂数据断言。
import { describe, expect, it } from "vitest";
import {
  RERUN_RUN_STATUSES,
  RERUN_STEP_STATUSES,
  decideCanvasMode,
  defectEntryAvailability,
  rerunStepAvailability,
} from "./reportDetailState";

describe("rerunStepAvailability：可达性矩阵 a/b/c/d", () => {
  // a) 唯一可点支：row_no=0 步（非命令行）status ∈ {fail,error} 且运行 ∈ {failed,error,cancelled}。
  it("a 支：failed 运行 + 选中 fail 步 → 可点且无 reason（Tooltip 说功能不找借口）", () => {
    expect(rerunStepAvailability({
      runStatus: "failed", reportError: null, selected: { status: "fail" }, hasFailStep: true,
    })).toEqual({ disabled: false });
  });

  it("a 支其余合法组合：error 步 × cancelled 运行、error 运行 × fail 步都可点", () => {
    const sel = { status: "error" };
    expect(rerunStepAvailability({ runStatus: "cancelled", reportError: null, selected: sel, hasFailStep: true }).disabled).toBe(false);
    expect(rerunStepAvailability({ runStatus: "error", reportError: null, selected: { status: "fail" }, hasFailStep: true }).disabled).toBe(false);
  });

  it("passed 运行 + 可选步骤失败：单步钮维持 disabled（原判据不放宽），落 d 泛化句", () => {
    // 「可选步骤失败时运行仍是 passed，那种失败步照样值得重跑」是**批处理腿**的口径
    // （「只重跑失败（N）」有意不加运行终态门）；单步这颗的运行级门槛沿用 D421 之前
    // 的原判据（failed/error/cancelled），本卡不放宽可点性——这条钉的就是"没放宽"。
    const out = rerunStepAvailability({
      runStatus: "passed", reportError: null, selected: { status: "fail" }, hasFailStep: true,
    });
    expect(out.disabled).toBe(true);
    expect(out.reason).toBe("选中失败/错误步骤后可重跑");
  });

  // 步骤桶/运行桶不许放宽：pass/skip/fake_error 步、passed/queued/running 运行都不进 a。
  it("桶镜像不放宽：fake_error/skip/pass 步 × failed 运行都不可点（落 d）", () => {
    for (const st of ["pass", "skip", "fake_error", "cancelled", "running"]) {
      const out = rerunStepAvailability({
        runStatus: "failed", reportError: null, selected: { status: st }, hasFailStep: true,
      });
      expect(out.disabled).toBe(true);
      expect(out.reason).toBe("选中失败/错误步骤后可重跑");
    }
  });

  it("b 支：选中 ui_case/adb_case 下的命令行 → 不可点，理由是假红句（先于一切）", () => {
    // 即便步骤桶与运行桶都命中（fail 步 × failed 运行），命令行也先被挡——
    // 后端 run_single_step 对它只有 409 snapshot_missing，钮亮着就是让人撞墙。
    for (const pk of ["ui_case", "adb_case"]) {
      const out = rerunStepAvailability({
        runStatus: "failed", reportError: null, selected: { status: "fail" },
        selectedParentKind: pk, hasFailStep: true,
      });
      expect(out.disabled).toBe(true);
      expect(out.reason).toBe("命令行不能单步重跑：单独重放中间一条命令（前面没导航）必然假红——要重来请选「用例」节点重跑整案");
    }
  });

  it("b 支的反面：父不是用例节点的步骤不受命令行判据牵连", () => {
    expect(rerunStepAvailability({
      runStatus: "failed", reportError: null, selected: { status: "fail" },
      selectedParentKind: "loop", hasFailStep: true,
    }).disabled).toBe(false);
  });

  // c 支：全部通过的报告——D421 缺陷 1 的病根（以前也顶着「选中失败/错误步骤后可重跑」，
  // 像「你选错了步」，其实整篇没有可重跑的料）。
  it("c 支：passed 运行 + 零失败步 + 报告无 error → 专属口径句（逐字）", () => {
    const out = rerunStepAvailability({
      runStatus: "passed", reportError: null, selected: null, hasFailStep: false,
    });
    expect(out.disabled).toBe(true);
    expect(out.reason).toBe("本条报告全部通过，没有可重跑的失败步骤");
    // 选中了通过步也走 c（同一口径，不跟「选了谁」较劲）
    expect(rerunStepAvailability({
      runStatus: "passed", reportError: null, selected: { status: "pass" }, hasFailStep: false,
    }).reason).toBe("本条报告全部通过，没有可重跑的失败步骤");
  });

  it("c 支不冒充结论：passed 但报告级 error（整跑崩）→ 落 d，不说「全部通过」", () => {
    const out = rerunStepAvailability({
      runStatus: "passed", reportError: "执行进程中断", selected: null, hasFailStep: false,
    });
    expect(out.disabled).toBe(true);
    expect(out.reason).toBe("选中失败/错误步骤后可重跑");
  });

  it("c 支不替没发生的事打包票：queued/running 运行 → 落 d（说「全部通过」是撒谎）", () => {
    for (const st of ["queued", "running"]) {
      const out = rerunStepAvailability({
        runStatus: st, reportError: null, selected: null, hasFailStep: false,
      });
      expect(out.disabled).toBe(true);
      expect(out.reason).toBe("选中失败/错误步骤后可重跑");
    }
  });

  // d 支：有料但当前选择没对上。
  it("d 支：failed 运行未选中 / 选中 pass 步 / cancelled 运行选 pass 步 → 泛化句", () => {
    const base = { reportError: null, hasFailStep: true } as const;
    expect(rerunStepAvailability({ ...base, runStatus: "failed", selected: null }).reason)
      .toBe("选中失败/错误步骤后可重跑");
    expect(rerunStepAvailability({ ...base, runStatus: "failed", selected: { status: "pass" } }).reason)
      .toBe("选中失败/错误步骤后可重跑");
    expect(rerunStepAvailability({ ...base, runStatus: "cancelled", selected: { status: "pass" } }).reason)
      .toBe("选中失败/错误步骤后可重跑");
  });

  it("词表镜像与权威桶同词表（改一边这边即红，防止两端各自漂）", () => {
    // 后端 scenario/services.py:1518 _RERUN_RERUNNABLE；workbench/services.py:60 FAIL_STATUSES；
    // scene/store.ts:252 RUN_TERMINAL（passed/failed/error/cancelled）扣 passed。
    expect([...RERUN_STEP_STATUSES].sort()).toEqual(["error", "fail"]);
    expect([...RERUN_RUN_STATUSES].sort()).toEqual(["cancelled", "error", "failed"]);
    expect(RERUN_RUN_STATUSES.has("passed")).toBe(false);
    expect(RERUN_RUN_STATUSES.has("running")).toBe(false);
  });
});

describe("defectEntryAvailability：失败步「提缺陷」的可达性（D682 ③）", () => {
  it("fail / error 步 → 可点，且不带 reason（可点时 Tooltip 说功能，不找借口）", () => {
    for (const status of ["fail", "error"]) {
      expect(defectEntryAvailability({ selected: { status }, detailKind: "ok" }))
        .toEqual({ disabled: false });
    }
  });

  it("运行不是终态也照样可点：提缺陷记的是已落地的事实，与「能不能重跑」无关", () => {
    // 这条是 defectEntryAvailability 与 rerunStepAvailability 的**唯一分叉点**：
    // 同一份输入（running 运行 + fail 步），重跑那颗 disabled、提缺陷这颗可点。
    expect(rerunStepAvailability({
      runStatus: "running", reportError: null, selected: { status: "fail" }, hasFailStep: true,
    }).disabled).toBe(true);
    expect(defectEntryAvailability({ selected: { status: "fail" }, detailKind: "ok" }).disabled)
      .toBe(false);
  });

  it("非失败步（pass / skip / cancelled / fake_error）与未选中 → 泛化句", () => {
    for (const status of ["pass", "skip", "cancelled", "fake_error", "running", "断言失败"]) {
      expect(defectEntryAvailability({ selected: { status }, detailKind: "ok" }))
        .toEqual({ disabled: true, reason: "选中失败/错误步骤后可提缺陷" });
    }
    expect(defectEntryAvailability({ selected: null, detailKind: "ok" }))
      .toEqual({ disabled: true, reason: "选中失败/错误步骤后可提缺陷" });
  });

  it("明细在取 → 等一下；明细取失败 → 仍可点（草稿会自己说缺了明细）", () => {
    expect(defectEntryAvailability({ selected: { status: "fail" }, detailKind: "loading" }))
      .toEqual({ disabled: true, reason: "步骤明细加载中，取到后即可提缺陷（草稿要带这一步的断言差异）" });
    expect(defectEntryAvailability({ selected: { status: "fail" }, detailKind: "error" }))
      .toEqual({ disabled: false });
    expect(defectEntryAvailability({ selected: { status: "fail" }, detailKind: "none" }))
      .toEqual({ disabled: false });
  });

  it("步骤状态桶就是 rerun 那颗用的同一个桶（不是另抄一份 fail/error）", () => {
    // 判据：把桶里的成员当唯一真相 —— 桶里有什么，提缺陷这颗就认什么。
    for (const s of ["fail", "error"]) {
      expect(RERUN_STEP_STATUSES.has(s)).toBe(true);
      expect(defectEntryAvailability({ selected: { status: s }, detailKind: "ok" }).disabled).toBe(false);
    }
    expect(defectEntryAvailability({ selected: { status: "passed" }, detailKind: "ok" }).disabled).toBe(true);
  });
});

describe("decideCanvasMode：阈值 = 1（≤1 步 compact 摘要条，≥2 步画布）", () => {  const node = (key: string, kind = "http_direct") => ({ key, kind, name: key, config: {}, children: [] });

  it("null / 整图畸形 / 空图 → 0 步 → compact（画布反正也是空的）", () => {
    for (const g of [null, undefined, 42, "x", { nodes: "not-an-array" }, { version: 1, nodes: [] }]) {
      const d = decideCanvasMode(g);
      expect(d.mode).toBe("compact");
      expect(d.stepCount).toBe(0);
      expect(d.rejectedCount).toBe(0);
      expect(d.topNodes).toHaveLength(0);
    }
  });

  it("1 个节点 → compact；topNodes 保留原始引用（result.status 读得到，摘要条着色用）", () => {
    const raw = { key: "post", kind: "http_direct", name: "下单", config: {}, children: [], result: { status: "fail" } };
    const d = decideCanvasMode({ version: 1, nodes: [raw] });
    expect(d).toMatchObject({ mode: "compact", stepCount: 1, rejectedCount: 0 });
    expect(d.topNodes[0]).toBe(raw); // D147 引用语义：不改造、不复制
    expect((d.topNodes[0] as { result?: { status?: string } }).result?.status).toBe("fail");
  });

  it("2 个顶层节点 → flow（画布 + minimap）", () => {
    const d = decideCanvasMode({ version: 1, nodes: [node("a"), node("b")] });
    expect(d).toMatchObject({ mode: "flow", stepCount: 2, rejectedCount: 0 });
  });

  it("嵌套计数与画布同源（countSteps=walk）：容器带 1 子 = 2 步 → flow；空容器 = 1 步 → compact", () => {
    const loopWith1 = { key: "L", kind: "loop", children: [node("c1")] };
    expect(decideCanvasMode({ version: 1, nodes: [loopWith1] })).toMatchObject({ mode: "flow", stepCount: 2 });
    const emptyLoop = { key: "L", kind: "loop", children: [] };
    expect(decideCanvasMode({ version: 1, nodes: [emptyLoop] })).toMatchObject({ mode: "compact", stepCount: 1 });
  });

  it("rejected 逐字计数不凑数：1 合法 + 2 非法条目 → compact（1 步）但 rejectedCount=2", () => {
    const d = decideCanvasMode({ version: 1, nodes: [node("ok"), "junk", { name: "没有 key 和 kind" }] });
    expect(d.mode).toBe("compact");
    expect(d.stepCount).toBe(1);
    expect(d.rejectedCount).toBe(2);
    // rejected 语义住在 fromGraphV1（逐字原样），这里至少保证「数量如实上抛」
  });
});
