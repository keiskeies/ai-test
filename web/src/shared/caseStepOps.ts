// D1065：功能用例步骤行的「插入 / 复制 / 删除」内核（详情页与新建/编辑抽屉共用）。
// 对齐 MeterSphere 的 CaseStepItem / TestCaseStepItem 两个组件里逐字一致的语义：
//   - 插入 / 复制都落在**当前行之后**（splice(index + 1, 0, …)），不是追加到末尾；
//   - 复制把原行的两列内容原样带来，插入是一行空白；
//   - 删除只在「第 1 行且全表只剩这一行」时禁用——不是「首行不许删」。
// 序号是行在数组里的位置（渲染时 index + 1），所以插删后自动重排，不需要维护 num 字段。

export type CaseStepLike = { desc: string; expected: string };

/** 首行且唯一行：删除按钮此时禁用（MS: scope.$index == 0 && form.steps.length <= 1）。 */
export function isFirstAndOnlyStep(index: number, length: number): boolean {
  return index === 0 && length <= 1;
}

/** 在第 index 行之后插入 next；index 非法时返回等值新数组（不抛、不原地改）。 */
export function insertStepAfter<T extends CaseStepLike>(rows: readonly T[], index: number, next: T): T[] {
  if (index < 0 || index >= rows.length) return rows.slice();
  const out = rows.slice();
  out.splice(index + 1, 0, next);
  return out;
}

/** 删除第 index 行；首行且唯一行同样拒绝（UI 已禁用，这里守住同一条规则）。 */
export function removeStepAt<T extends CaseStepLike>(rows: readonly T[], index: number): T[] {
  if (index < 0 || index >= rows.length) return rows.slice();
  if (isFirstAndOnlyStep(index, rows.length)) return rows.slice();
  const out = rows.slice();
  out.splice(index, 1);
  return out;
}
