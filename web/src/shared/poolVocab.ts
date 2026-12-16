// 资源池 kind 的展示名（资源池登记表 + 计划执行配置弹窗共用）。
//
// 为什么单独一个文件：这份词表是**跨页共享的后端枚举**——`resource_pool.kind` 列由
// backend/app/modules/platform_ops/models.py:21 的 `POOL_KINDS = ("api", "ui", "adb", "local")`
// 定义，PlatformOpsTab 的资源池表格（kind 列与新建弹窗的 kind 下拉）和 runConfigModal 的
// 池下拉都消费它。CLAUDE.md 口径纪律：「词表/枚举进 web/src/shared/，不在页面里各写一份」
// —— 后端加第 5 档时只改这一处，两页一起跟上，别像以前那样「后端加档 → 弹窗安静地把
// 英文原码摆给用户」。
//
// 与 runVocab.ts / failureVocab.ts 同族。**刻意不新建契约测试**，理由是三条一起成立的，
// 不是「懒得写」：① kind 的权威源是 `backend/app/modules/platform_ops/models.py` 的
// `POOL_KINDS` 元组（四档），本文件是它唯一的展示名镜像，没有第二份前端副本可漂；
// ② 漂移风险低 —— 后端加第 5 档时那一档在界面上直接以英文原码上屏（下面的 `?? v`
// 兜底），是**看得见**的生码而不是静默撒谎，等于自带报警器；
// ③ 这类「枚举镜像」形状已经有门在管同族的东西（`api/assertionTypes` /
// `bodyTypes` / `extractSources`、`shared/subjectVocab`、`ui/commandsParity`），
// 为四档池类型再起一把尺子只会稀释那几把（CLAUDE.md 数过 32 个形状门）。
// 后端加 kind 时要动的位置就是上面那一行元组 + 本文件的 `POOL_KIND_LABEL`。
//
// 查不到的值渲染原文（`?? v`）：宁可生码不可撒谎，同 runVocab SUBJECT_TYPES 对未知值的
// 降级口径（「查不到就原样输出原码」，`?? p.kind` 那层兜底不能丢）。
export const POOL_KIND_LABEL: Record<string, string> = {
  api: "接口", ui: "UI", adb: "ADB", local: "本地",
};
