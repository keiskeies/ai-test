// 资源池 kind 的展示名（资源池登记表 + 计划执行配置弹窗共用）。
//
// 为什么单独一个文件：这份词表是**跨页共享的后端枚举**——`resource_pool.kind` 列由
// backend/app/modules/platform_ops/models.py:21 的 `POOL_KINDS = ("api", "ui", "adb", "local")`
// 定义，PlatformOpsTab 的资源池表格（kind 列与新建弹窗的 kind 下拉）和 runConfigModal 的
// 池下拉都消费它。CLAUDE.md 口径纪律：「词表/枚举进 web/src/shared/，不在页面里各写一份」
// —— 后端加第 5 档时只改这一处，两页一起跟上，别像以前那样「后端加档 → 弹窗安静地把
// 英文原码摆给用户」。
//
// 与 runVocab.ts / failureVocab.ts 同族。**刻意不新建契约测试**（task-5-fix-1 裁定：
// 别再起一把尺子；kind 的权威源就是上面那行后端元组，漂移风险低、门已够多）。
//
// 查不到的值渲染原文（`?? v`）：宁可生码不可撒谎，同 runVocab SUBJECT_TYPES 对未知值的
// 降级口径（「查不到就原样输出原码」，`?? p.kind` 那层兜底不能丢）。
export const POOL_KIND_LABEL: Record<string, string> = {
  api: "接口", ui: "UI", adb: "ADB", local: "本地",
};
