// G08「取样器错误后的动作」中文标签与一句话说明（JMeter 的 ThreadGroup.on_sample_error）。
//
// **词表（有哪五个值）的真值在后端**：`backend/app/modules/performance/jmx_schemas.py`
// 的 `ON_SAMPLE_ERRORS` 元组——解析（jmx.py）、执行（executor_map.py / services.run_load）、
// 入库校验（schemas.py 的 Literal）全读那一处。前端这侧的**类型**镜像住在 api/performance.ts
// 的 `OnSampleError`（那个文件是 wire 形状的唯一手镜像处，字段注释也在那儿），本文件只加
// 后端没有的两件东西：① 下拉标签 ② 每值一句话行为说明。
//
// 标签与说明不许在这里另立口径——它们逐句对着 `executor_map.execute_plan` 与
// `services.run_load` 的注释写，改那边必须改这边，由 onSampleError.contract.test.ts 当场
// 对源文本，防止两边各自漂移。
//
// 为什么不画六值、也不砍成三值：五值与 JMeter 线程组 UI 逐字一致（MeterSphere v2.10 同词表，
// 只核对语义未抄代码），砍值 = 替用户决定"另外两种不要"；而第六值无处可寻。台账 L9。
import type { OnSampleError } from "../../api/performance";

export type { OnSampleError };

/** 词表顺序 = 后端 ON_SAMPLE_ERRORS 元组顺序（parity 门钉同序同值）。 */
export const ON_SAMPLE_ERRORS: readonly OnSampleError[] = [
  "continue",
  "startnextloop",
  "stopthread",
  "stoptest",
  "stoptestnow",
];

/** 下拉标签：前缀是 JMeter 线程组 UI 的英文原名——用户手写的 JMX 里就是这个字面量，
 *  只给中文会让"我在 JMX 里看到的 stopthread 对应下拉哪一项"变成猜。
 *  写成 Record 是刻意的：后端加第六值时这里先编译报错，而不是运行时漏一项。 */
export const ON_SAMPLE_ERROR_LABELS: Record<OnSampleError, string> = {
  continue: "继续（continue）",
  startnextloop: "开始下一轮循环（startnextloop）",
  stopthread: "停止当前线程（stopthread）",
  stoptest: "停止测试（stoptest）",
  stoptestnow: "立即停止测试（stoptestnow）",
};

/** 一句话行为说明（下拉行副标题）。单请求形态下 startnextloop 与 continue 行为等价、
 *  且后端注释明写"不编造可观测差异"（services.py:159-164），这里照实说，不假称有区别。 */
export const ON_SAMPLE_ERROR_HINTS: Record<OnSampleError, string> = {
  continue: "记下这次失败，该线程下一轮照发（默认）",
  startnextloop: "放弃本轮剩余请求，直接开下一轮；单请求压测里与「继续」等价",
  stopthread: "只收掉出错这条线程，其他线程跑到时间窗结束",
  stoptest: "整场收场：不再发新请求，已在途的请求跑完并计入报表",
  stoptestnow: "整场立刻收场：已在途的请求跑完但不进报表",
};

export const ON_SAMPLE_ERROR_DEFAULT: OnSampleError = "continue";

/** 词表外的值不猜、不吞：原样显示出来。执行侧把脏值兜底成 continue 是**执行**口径
 *  （jmx 解析的 ose_shift 会明说偏移），展示侧跟着兜底就变成把偏移演没。 */
export function onSampleErrorLabel(value: string): string {
  return (ON_SAMPLE_ERRORS as readonly string[]).includes(value)
    ? ON_SAMPLE_ERROR_LABELS[value as OnSampleError]
    : `未知策略（${value}）`;
}

/** 一句话说明，词表外/未选返回空串（未知值已经有 label 那一路负责喊，不在这再编一句解释；
 *  未选是表单还没落值，也不该编一句"默认如何"占位）。 */
export function onSampleErrorHint(value: string | undefined): string {
  return value !== undefined && (ON_SAMPLE_ERRORS as readonly string[]).includes(value)
    ? ON_SAMPLE_ERROR_HINTS[value as OnSampleError]
    : "";
}

/** 下拉 options。searchText 带上英文原词与中文关键词（仓内 Select 检索口径同
 *  adb/DeviceSelect.tsx:33-35）：敲 "stop" 或 "线程" 都该命中 stopthread。 */
export const ON_SAMPLE_ERROR_OPTIONS = ON_SAMPLE_ERRORS.map((v) => ({
  value: v,
  label: ON_SAMPLE_ERROR_LABELS[v],
  searchText: `${v} ${ON_SAMPLE_ERROR_LABELS[v]} ${ON_SAMPLE_ERROR_HINTS[v]}`,
}));
