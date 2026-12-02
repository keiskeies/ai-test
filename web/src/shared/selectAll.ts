// 「选择所有数据」的公共口径（D395）。
// 批量接口只收 id 数组，所以跨页全选由前端按当前筛选翻页拉全量 id；
// 后端各域 batch schema 的上限都是 500（D395 起同尺），前端以此为界：
// 超过就**禁用**「选择所有数据」入口并说明原因，不静默只选前 N 条。
export const MAX_SELECT_ALL = 500;

/** 游标分页（接口用例列表：响应只有 next_cursor、没有 total）拉全部 id。
 *  上限同 MAX_SELECT_ALL；超出时 truncated=true，由调用方提示先筛选。 */
export async function fetchAllIdsByCursor<T>(
  fetchPage: (cursor: string | null) => Promise<{ items: T[]; next_cursor: string | null }>,
  getId: (row: T) => string,
  max = MAX_SELECT_ALL,
): Promise<{ ids: string[]; truncated: boolean }> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await fetchPage(cursor);
    ids.push(...page.items.map(getId));
    if (ids.length >= max) {
      // 到上限时只看「还有没有下一页」：没有 = 刚好拿满，不是截断
      return { ids: [...new Set(ids)].slice(0, max), truncated: page.next_cursor !== null };
    }
    if (page.next_cursor === null) return { ids: [...new Set(ids)], truncated: false };
    cursor = page.next_cursor;
  }
}

/** 按 200/页翻页拉当前筛选下的全部 id。
 *  truncated=true 表示结果超过 max（调用方本应已禁用入口，这里是兜底）。 */
export async function fetchAllIds<T>(
  fetchPage: (current: number) => Promise<{ items: T[]; total: number | null }>,
  getId: (row: T) => string,
  max = MAX_SELECT_ALL,
): Promise<{ ids: string[]; truncated: boolean }> {
  const ids: string[] = [];
  for (let cur = 1; ; cur += 1) {
    const page = await fetchPage(cur);
    ids.push(...page.items.map(getId));
    const total = page.total;
    // 最后一页（不足 200）或已拿满服务端总数
    if (page.items.length < 200) return { ids: [...new Set(ids)], truncated: false };
    if (total !== null && ids.length >= total) return { ids: [...new Set(ids)], truncated: false };
    if (ids.length >= max) {
      return {
        ids: [...new Set(ids)].slice(0, max),
        truncated: total === null || total > ids.length,
      };
    }
  }
}
