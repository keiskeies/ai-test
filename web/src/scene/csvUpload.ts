// 场景变量弹窗的 CSV 文件解析（0133，对齐 MS CsvFileUpload/EditCsv 的分隔符/引号/预览）。
//
// 与 api/csv.ts 的 parseTabular 的分工：那一份是「从 Excel 粘贴 TSV/逗号」的既有入口，
// 按行 split（不支持引号包裹的逗号）；本份是文件上传场景，必须处理 RFC 4180 引号：
// - 字段可用 quote 包裹，包裹内的 delimiter / 换行 / 双写 quote 都是字面量；
// - 未包裹的字段不做内部空白裁剪之外的改写（保留用户文件原样）；
// - 首行 = 列头；空白列头补「列N」；行宽不齐按 parseTabular 同口径补齐/截断并回报行号；
// - 超上限行丢弃并置 capped（不许静默截断）。
// 纯函数、零依赖，单测可直接证伪。

export interface CsvParseResult {
  columns: string[];
  rows: string[][];
  /** 补齐到列头宽度的数据行号（1 起） */
  padded: number[];
  /** 超出列头宽度被截断的数据行号（1 起） */
  overflow: number[];
  /** 重复列名（后端不允许重复列名，调用方须拦截） */
  duplicates: string[];
  /** 丢弃的整行空白行数 */
  droppedBlank: number;
  /** 是否因超过上限截断 */
  capped: boolean;
  /** 引号未闭合等结构问题（非空 = 解析结果不可信，不要落库） */
  error: string | null;
}

/** 行数上限：与 api/csv.ts MAX_ROWS 同量级（同一份后端数据集契约的天花板）。 */
export const CSV_MAX_ROWS = 2000;

/**
 * 解析 CSV/TSV 文本为列头 + 行。空文本返回空结果（不报错——尚未选文件）。
 * delimiter 必须是单字符；quote 可为空串表示不识别引号。
 */
export function parseCsv(
  text: string,
  opts: { delimiter?: string; quote?: string } = {},
): CsvParseResult {
  const delimiter = (opts.delimiter ?? ",").slice(0, 1) || ",";
  const quote = opts.quote === undefined ? '"' : opts.quote.slice(0, 1);
  const empty: CsvParseResult = {
    columns: [], rows: [], padded: [], overflow: [], duplicates: [],
    droppedBlank: 0, capped: false, error: null,
  };
  if (!text || text.trim() === "") return empty;

  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let fieldWasQuoted = false;
  let quoteClosed = false;
  let i = 0;
  const pushCell = () => {
    row.push(fieldWasQuoted ? cell : cell.trim());
    cell = "";
    fieldWasQuoted = false;
    quoteClosed = false;
  };
  const pushRow = () => {
    pushCell();
    records.push(row);
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (quote && ch === quote) {
        if (i + 1 < text.length && text[i + 1] === quote) {
          cell += quote;
          i += 2;
          continue;
        }
        inQuotes = false;
        quoteClosed = true;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (quote && ch === quote && cell === "" && !quoteClosed) {
      inQuotes = true;
      fieldWasQuoted = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      pushCell();
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      pushRow();
      i += 1;
      continue;
    }
    // 引号闭合后到分隔符之间只允许空白（宽容处理：忽略尾部空白）
    if (!quoteClosed) cell += ch;
    i += 1;
  }
  if (inQuotes) {
    return { ...empty, error: "CSV 引号未闭合：请检查引号成对出现（含引号内的换行）" };
  }
  if (cell !== "" || row.length > 0) pushRow();

  // 丢掉整行空白（所有单元格 trim 后为空）；记录被丢行数用于如实回报。
  const nonBlank: string[][] = [];
  let droppedBlank = 0;
  for (const r of records) {
    if (r.every((c) => c.trim() === "")) droppedBlank += 1;
    else nonBlank.push(r);
  }
  if (nonBlank.length === 0) return { ...empty, droppedBlank };
  const header = nonBlank[0].map((c, idx) => (c.trim() === "" ? "列" + (idx + 1) : c));
  const padded: number[] = [];
  const overflow: number[] = [];
  let dataRows = nonBlank.slice(1).map((r, idx) => {
    if (r.length < header.length) {
      padded.push(idx + 1);
      return r.concat(new Array(header.length - r.length).fill(""));
    }
    if (r.length > header.length) {
      overflow.push(idx + 1);
      return r.slice(0, header.length);
    }
    return r;
  });
  let capped = false;
  if (dataRows.length > CSV_MAX_ROWS) {
    capped = true;
    dataRows = dataRows.slice(0, CSV_MAX_ROWS);
    while (padded.length && padded[padded.length - 1] > CSV_MAX_ROWS) padded.pop();
    while (overflow.length && overflow[overflow.length - 1] > CSV_MAX_ROWS) overflow.pop();
  }
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const c of header) {
    if (seen.has(c) && !duplicates.includes(c)) duplicates.push(c);
    seen.add(c);
  }
  return { columns: header, rows: dataRows, padded, overflow, duplicates, droppedBlank, capped, error: null };
}
