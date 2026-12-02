// 误报规则库的展示词表（D325）：主体轴 + 条件轴。
//
// 单独成文而不是写在 ProjectSettingsTab.tsx 里：这两张表必须与后端
// `app/shared/fake_error.py` 的 `SUBJECT_PATTERN` / `MATCH_TYPE_PATTERN` **逐字相等**。
// 后端 schema 用 pattern 校验写入（fake-errors 的 create/update），前端词表少一个值
// 就是「设置页建不出这条规则」；多一个值就是「建出来 422」。这类漂移点一下才暴露，
// 所以 fakeErrorVocab.test.ts 直接从后端源码抠 pattern 对表（口径同 runVocab.ts）。
//
// 后端另有 SUBJECT_LABELS / MATCH_TYPE_LABELS 同一份中文文案（设置页之外的通知正文用）。
// 词表与后端文案表**谁也不以对方为准**：那条契约测试同时钉「前端键集 = 后端 pattern 键集」
// 与「后端文案表键集 = 后端 pattern 键集」，两边各自漂了就各自红。

/** 主体轴：拿响应的哪一段去比对（后端 `_subject_text`）。
 *  键写成显式联合 + Readonly Record：`keyof` 才收得拢（`Record<string, string>` 会让
 *  keyof 退化成 string，那条「后端加值前端没跟」就没人管了），而 `table[k]` 这种
 *  string 入参的查表兜底又仍要能索引——两边都靠这一行声明成立。 */
export type FakeErrorSubjectKey = "status" | "headers" | "body" | "any";
export const FAKE_ERROR_SUBJECTS: Readonly<Record<FakeErrorSubjectKey, string>> = {
  status: "响应码",
  headers: "响应头",
  body: "响应体",
  any: "任意",
};

/** 条件轴：怎么算命中（后端 `matches`）。 */
export type FakeErrorMatchTypeKey =
  | "contains" | "not_contains" | "equals" | "starts_with" | "ends_with" | "regex" | "exact";
export const FAKE_ERROR_MATCH_TYPES: Readonly<Record<FakeErrorMatchTypeKey, string>> = {
  contains: "包含",
  not_contains: "不包含",
  equals: "等于",
  starts_with: "开头是",
  ends_with: "结尾是",
  regex: "正则",
  exact: "完全相同",
};

/** 查表兜底：词表外的值渲染原文，绝不编友好标签（口径同 runVocab 的 vocabMeta）。
 *  入参收 `Partial<Record<string, string>>`：只读表要能传进来，索引签名是兼容的。 */
export function fakeErrorLabel(table: Partial<Record<string, string>>, v: string): string {
  return table[v] ?? v;
}
