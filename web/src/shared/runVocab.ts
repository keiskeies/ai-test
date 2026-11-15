// 运行记录的展示词表（触发来源 / 状态）。
//
// 为什么单独一个文件而不是留在 runs.tsx 里：这两张表必须与后端的 Field(pattern=...)
// **逐字相等**，而 runs.tsx 拉了一堆 antd，node 环境的 vitest 导不动。抽成纯数据后
// vocab.test.ts 能直接从后端源码把 pattern 抠出来对一遍——这个漂移是实测出来的：
// 老 TRIGGERS 里有 `case`，后端 pattern（R46 起）根本不收，用户一选「用例」列表就 422，
// 页面演成「运行记录没取到」；反过来后端 T9 已经会写 queued/running/cancelled
// （enqueue / runner 写的），老 STATUSES 只有三终态，「运行中」既显示成生码也筛不出来。
import type { TagProps } from "antd";

export interface TriggerMeta {
  icon: string;
  label: string;
  color: TagProps["color"];
}

/** 触发来源：一眼分清「人点的」还是「Pilot 干的」（§11.4.34）。 */
export const TRIGGERS: Record<string, TriggerMeta> = {
  debug: { icon: "✎", label: "调试", color: "blue" },
  manual: { icon: "▶", label: "手动", color: "cyan" },
  schedule: { icon: "◷", label: "定时", color: "geekblue" },
  agent: { icon: "✦", label: "Pilot", color: "purple" },
  webhook: { icon: "⇢", label: "Webhook", color: "gold" },
};

/**
 * 运行状态。六态是 T9 的事实：queued/running 由 enqueue 写入，cancelled 由 runner 写入，
 * 三终态是 1A 就有的。**别按后端 pattern 的字母序排**——筛选项按生命周期排更好读。
 */
export const STATUSES: Record<string, { label: string; color: TagProps["color"] }> = {
  queued: { label: "排队中", color: "default" },
  running: { label: "运行中", color: "processing" },
  passed: { label: "通过", color: "green" },
  failed: { label: "断言失败", color: "orange" },
  error: { label: "请求失败", color: "red" },
  cancelled: { label: "已取消", color: "default" },
};

/**
 * 步骤状态：与运行状态是**两套词表**（引擎给 run 写 passed/failed，给 step 发
 * pass/fail，见 engine/events.py），别把 STATUSES 复用过来。数据源是 SSE step/*
 * 事件的类型名与 report 步骤行 status。
 */
export const STEP_STATUSES: Record<string, { label: string; color: TagProps["color"] }> = {
  running: { label: "执行中", color: "processing" },
  pass: { label: "通过", color: "green" },
  fail: { label: "断言失败", color: "orange" },
  skip: { label: "跳过", color: "default" },
  error: { label: "请求失败", color: "red" },
  cancelled: { label: "已取消", color: "default" },
};

/**
 * 运行对象类型（R112）。1A 时代 runs.tsx 写的是二值三元
 * `subject_type === "api_case" ? "用例" : "接口"`——一条 ui_case 运行会被贴成「接口」，
 * 那是**主动说错**，不是没说。查不到这个词表时**渲染原文**（比如 api_debug 裸请求
 * 写的 inline），绝不回落成「接口」：宁可生码，不可撒谎。
 * 四个词表值与后端 SUBJECT_TYPE_PATTERN（execution/services.py）同源，
 * runVocab.test.ts 从后端源码抠 pattern 对表。
 */
export const SUBJECT_TYPES: Record<string, { label: string; color: TagProps["color"] }> = {
  api_definition: { label: "接口", color: "blue" },
  api_case: { label: "用例", color: "cyan" },
  scenario: { label: "场景", color: "purple" },
  ui_case: { label: "UI 用例", color: "green" },
};
