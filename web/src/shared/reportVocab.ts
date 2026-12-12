// 报告类型的**短词**词表（F-7 报告列模板的读侧原料）。
//
// 为什么单独一份、不复用 `runVocab.ts` 的 `SUBJECT_TYPES`（那份里也有 `scenario → 场景`）：
// 报告类型 ≠ 被测主体类型。`api_case` 的主体类型叫「接口用例」（`runVocab.ts:95-101`），
// 它的报告却叫「接口用例报告」，而 `api_definition` / `inline` 的报告叫「接口调试报告」——
// 两份词表不是一对一，拿主体类型词表顶替报告类型词表就是把两件事说成一件事。
//
// 键为什么是**全名**而不是 `scenario` 这种码位：后端列表发下来的 `report_type` 就是全名
// （`backend/app/modules/execution/report_services.py:66-68` 的 `report_type()` 把
// `subject_type` 翻成 `REPORT_TYPES` 的**值**再返回，`:106` 的出参字段类型是 `str`）。
// 前端手里只有全名，查表必须按全名查；按码位建表等于要前端再猜一次码位。
//
// 查不到**原样返回**，不编短词：口径同 `runVocab.ts:148-171` 的 `vocabMeta`
// ——「宁可生码，不可撒谎」。宁可列里出现一格「接口测试报告」（长一点、丑一点），
// 也不能出现一个后端从没发过的短词。
//
// 与后端的同源关系由 `reportVocab.test.ts` 钉：它 `readFileSync` 后端源码把
// `REPORT_TYPES` 现抠出来对表（手法照 `runVocab.test.ts:26-37`），后端加一个报告类型
// 而这里没跟，那条测试当场红。

/**
 * 报告类型全名 → 列表列用的短词。
 *
 * 逐条抄自 `backend/app/modules/execution/report_services.py:54-62` 的 `REPORT_TYPES`
 * 的**值**（后端那 8 个键 `api_definition` 与 `inline` 都发「接口调试报告」，
 * 所以 8 个键塌成 7 个不同的全名——这张表 7 条不是漏抄，`reportVocab.test.ts` 把这条
 * 「键比名字多」的事实也钉住了）。
 *
 * 短词怎么定的：把全名里的「测试 / 报告」这类**体裁词**去掉，留下读者用来分类的那部分——
 * 「场景 3」要说的是「这是场景的 3 条」，不是「有一份叫场景测试报告的东西」。
 * 「接口用例」「接口调试」不合并成「接口」：这两类在同一张列表里并存，合并就是两种
 * 不同的报告共用一个标签（`report_services.py:57-58` 是两个键同一个值，界面上也一样，
 * 那是后端的事实；但短词表不许把**值不同**的两类再合并一次）。
 */
export const REPORT_TYPE_SHORT: Record<string, string> = {
  "场景测试报告": "场景",
  "接口用例报告": "接口用例",
  "接口调试报告": "接口调试",
  "UI 测试报告": "UI",
  "ADB 测试报告": "ADB",
  "功能用例报告": "功能用例",
  "性能测试报告": "性能",
};

/**
 * 全名 → 短词；查不到就原样返回全名（不返回 `undefined`、不回落成「其他」）。
 *
 * `typeof === "string"` 这一眼不是洁癖：`Record<string, string>` 的索引签名在类型上
 * 承诺「一定有 string」，实际 `raw` 是外部数据，撞上 `constructor` / `toString` 这类
 * `Object.prototype` 成员时拿到的是函数——直接渲染进单元格就是一段函数源码。
 */
export function reportTypeShort(raw: string): string {
  const short = REPORT_TYPE_SHORT[raw];
  return typeof short === "string" ? short : raw;
}
