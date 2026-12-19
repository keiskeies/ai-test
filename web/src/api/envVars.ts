// 0139 环境类型化变量（config.var_defs）的前端共享解析 / 校验 / 文本导入导出。
// 与后端 backend/app/modules/env/variables.py 同源口径：
// - 类型集 constant / csv / list / counter / random；名字用 ${变量} 的同一份标识符形状
//   （与 shared/vars._PAT 捕获组一致：非数字开头的字母/数字/下划线）。
// - CSV 按 1 起行/列取值，delimiter 缺省 ","（RFC 4180）；LIST 逗号分隔，
//   mode 为 random（缺省）或 round_robin；COUNTER start/end/increment 整数且增量为 0 或
//   方向与边界矛盾都拒绝；RANDOM min/max 闭区间且 min ≤ max。
// - 批量文本导入导出两种格式：
//   JSON: {"format":"testpilot-env-vars","version":1,"variables":[...]}
//   CSV : 表头 name,type,value,config（config 是类型专属选项的 JSON 串，空 = 缺省）
//   两格式互转无损（CSV 用 RFC 4180 引号规则，value 里的逗号/换行被正确转义）。

export type EnvVarType = "constant" | "csv" | "list" | "counter" | "random";
export type EnvListMode = "random" | "round_robin";

export interface EnvVarDefBase {
  name: string;
  type: EnvVarType;
}
export interface EnvVarDefConstant extends EnvVarDefBase {
  type: "constant";
  value: string;
}
export interface EnvVarDefCsv extends EnvVarDefBase {
  type: "csv";
  value: string;
  delimiter?: string;
  row?: number;
  col?: number;
}
export interface EnvVarDefList extends EnvVarDefBase {
  type: "list";
  value: string;
  mode: EnvListMode;
}
export interface EnvVarDefCounter extends EnvVarDefBase {
  type: "counter";
  start: number;
  end: number;
  increment: number;
}
export interface EnvVarDefRandom extends EnvVarDefBase {
  type: "random";
  min: number;
  max: number;
}
export type EnvVarDef =
  | EnvVarDefConstant
  | EnvVarDefCsv
  | EnvVarDefList
  | EnvVarDefCounter
  | EnvVarDefRandom;

export const ENV_VAR_TYPES: { value: EnvVarType; label: string }[] = [
  { value: "constant", label: "常量" },
  { value: "csv", label: "CSV" },
  { value: "list", label: "LIST" },
  { value: "counter", label: "COUNTER" },
  { value: "random", label: "RANDOM" },
];
export const ENV_LIST_MODES: { value: EnvListMode; label: string }[] = [
  { value: "random", label: "随机取值" },
  { value: "round_robin", label: "轮询取值" },
];
// 与 backend env/variables.py MAX_VAR_DEFS = 200 同尺（单环境同类配置行上限）。
export const MAX_ENV_VAR_DEFS = 200;
export const ENV_CSV_DEFAULT_DELIMITER = ",";

const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const asStr = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const asIntOrNull = (v: unknown): number | null =>
  (typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) ? v : null);

/** 从 config.var_defs 读侧归一化（存量/脏行跳过，不崩；不编默认类型）。 */
export function parseVarDefs(raw: unknown): EnvVarDef[] {
  if (!Array.isArray(raw)) return [];
  const out: EnvVarDef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const name = asStr(r.name);
    const type = r.type;
    if (!name && !type) continue;
    if (type === "constant") {
      out.push({ name, type, value: asStr(r.value) });
    } else if (type === "csv") {
      const one: EnvVarDefCsv = { name, type, value: asStr(r.value) };
      if (typeof r.delimiter === "string" && r.delimiter !== "") one.delimiter = r.delimiter;
      const row = asIntOrNull(r.row);
      if (row !== null) one.row = row;
      const col = asIntOrNull(r.col);
      if (col !== null) one.col = col;
      out.push(one);
    } else if (type === "list") {
      out.push({ name, type, value: asStr(r.value),
        mode: r.mode === "round_robin" ? "round_robin" : "random" });
    } else if (type === "counter") {
      // 缺失/脏数值不编默认（NaN 会被 validateVarDefs 拦下，而不是悄悄用 1 顶替）
      out.push({ name, type, start: asIntOrNull(r.start) ?? NaN,
        end: asIntOrNull(r.end) ?? NaN, increment: asIntOrNull(r.increment) ?? NaN });
    } else if (type === "random") {
      out.push({ name, type, min: asIntOrNull(r.min) ?? NaN, max: asIntOrNull(r.max) ?? NaN });
    }
  }
  return out;
}

/** 校验一条类型化变量；返回人话错误（null = 通过）。口径与后端 validate_var_defs 对齐。 */
export function varDefError(def: EnvVarDef): string | null {
  const name = (def.name ?? "").trim();
  if (!name) return "变量名不能为空";
  if (!VAR_NAME_RE.test(name)) {
    return `变量名「${name}」只能是非数字开头的字母/数字/下划线（要与 \${变量} 的写法一致）`;
  }
  if (def.type === "constant") {
    if (typeof def.value !== "string") return `常量「${name}」的 value 必须是字符串`;
    return null;
  }
  if (def.type === "csv") {
    if (!def.value.trim()) return `CSV 变量「${name}」的 CSV 文本不能为空`;
    const delimiter = def.delimiter ?? ENV_CSV_DEFAULT_DELIMITER;
    if (typeof delimiter !== "string" || delimiter.length !== 1 || delimiter === "\r" || delimiter === "\n") {
      return `CSV 变量「${name}」的分隔符必须是单个非换行字符`;
    }
    if (def.row !== undefined && (!Number.isInteger(def.row) || def.row < 1)) {
      return `CSV 变量「${name}」的 row 必须是 ≥1 的整数`;
    }
    if (def.col !== undefined && (!Number.isInteger(def.col) || def.col < 1)) {
      return `CSV 变量「${name}」的 col 必须是 ≥1 的整数`;
    }
    return null;
  }
  if (def.type === "list") {
    const items = (def.value ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "");
    if (!items.length) return `LIST 变量「${name}」至少给一个候选项（逗号分隔）`;
    if (def.mode !== "random" && def.mode !== "round_robin") {
      return `LIST 变量「${name}」的取值方式只支持 随机/轮询`;
    }
    return null;
  }
  if (def.type === "counter") {
    for (const [k, v] of [["start", def.start], ["end", def.end], ["increment", def.increment]] as const) {
      if (!Number.isInteger(v)) return `COUNTER 变量「${name}」的 ${k} 必须是整数`;
    }
    if (def.increment === 0) return `COUNTER 变量「${name}」的增量不能为 0（否则计数器不会变）`;
    if (def.increment > 0 && def.start > def.end) {
      return `COUNTER 变量「${name}」递增时 start 不能大于 end`;
    }
    if (def.increment < 0 && def.start < def.end) {
      return `COUNTER 变量「${name}」递减时 start 不能小于 end`;
    }
    return null;
  }
  if (def.type === "random") {
    if (!Number.isInteger(def.min) || !Number.isInteger(def.max)) {
      return `RANDOM 变量「${name}」的 min/max 必须是整数`;
    }
    if (def.min > def.max) return `RANDOM 变量「${name}」的 min 不能大于 max`;
    return null;
  }
  return `变量「${name}」的类型不支持`;
}

/** 整表校验：含重名与上限；返回逐行问题（空数组 = 全过）。 */
export function validateVarDefs(defs: EnvVarDef[]): { index: number; msg: string }[] {
  const issues: { index: number; msg: string }[] = [];
  if (defs.length > MAX_ENV_VAR_DEFS) {
    issues.push({ index: MAX_ENV_VAR_DEFS, msg: `类型化变量最多 ${MAX_ENV_VAR_DEFS} 条` });
  }
  const seen = new Set<string>();
  defs.forEach((d, i) => {
    const msg = varDefError(d);
    if (msg) { issues.push({ index: i, msg }); return; }
    const name = d.name.trim();
    if (seen.has(name)) { issues.push({ index: i, msg: `变量名「${name}」重复` }); return; }
    seen.add(name);
  });
  return issues;
}

/** 规范化成发给后端的最小形态：名字去空白、csv 默认值不写键（后端按同一缺省解析）。 */
export function cleanVarDefs(defs: EnvVarDef[]): Record<string, unknown>[] {
  return defs.map((d) => {
    const name = d.name.trim();
    if (d.type === "constant") return { name, type: d.type, value: d.value };
    if (d.type === "csv") {
      const out: Record<string, unknown> = { name, type: d.type, value: d.value };
      if (d.delimiter && d.delimiter !== ENV_CSV_DEFAULT_DELIMITER) out.delimiter = d.delimiter;
      if (d.row !== undefined && d.row !== 1) out.row = d.row;
      if (d.col !== undefined && d.col !== 1) out.col = d.col;
      return out;
    }
    if (d.type === "list") return { name, type: d.type, value: d.value, mode: d.mode };
    if (d.type === "counter") {
      return { name, type: d.type, start: d.start, end: d.end, increment: d.increment };
    }
    return { name, type: d.type, min: d.min, max: d.max };
  });
}

/** 同名导入覆盖、其余保持原序追加（批量导入不悄悄丢已有的）。 */
export function mergeVarDefs(current: EnvVarDef[], incoming: EnvVarDef[]): EnvVarDef[] {
  const out = [...current];
  const idx = new Map(out.map((d, i) => [d.name.trim(), i]));
  for (const d of incoming) {
    const name = d.name.trim();
    const at = idx.get(name);
    if (at !== undefined) out[at] = { ...d, name };
    else { idx.set(name, out.length); out.push({ ...d, name }); }
  }
  return out;
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v;
}

function typeConfig(d: EnvVarDef): Record<string, unknown> {
  if (d.type === "csv") {
    const c: Record<string, unknown> = {};
    if (d.delimiter && d.delimiter !== ENV_CSV_DEFAULT_DELIMITER) c.delimiter = d.delimiter;
    if (d.row !== undefined) c.row = d.row;
    if (d.col !== undefined) c.col = d.col;
    return c;
  }
  if (d.type === "list") return { mode: d.mode };
  if (d.type === "counter") return { start: d.start, end: d.end, increment: d.increment };
  if (d.type === "random") return { min: d.min, max: d.max };
  return {};
}

/** 导出变量文本（CSV / JSON 两格式；UTF-8 文本直接交给调用方落文件或复制）。 */
export function exportVarDefsText(defs: EnvVarDef[], format: "csv" | "json"): string {
  if (format === "json") {
    return JSON.stringify({
      format: "testpilot-env-vars", version: 1, variables: cleanVarDefs(defs),
    }, null, 2);
  }
  const lines = ["name,type,value,config"];
  for (const d of defs) {
    const cfg = typeConfig(d);
    const value = d.type === "constant" || d.type === "csv" || d.type === "list" ? d.value : "";
    lines.push([
      csvCell(d.name.trim()), csvCell(d.type), csvCell(String(value)),
      csvCell(Object.keys(cfg).length ? JSON.stringify(cfg) : ""),
    ].join(","));
  }
  return lines.join("\n") + "\n";
}

/** RFC 4180 CSV 解析（支持引号内逗号/换行、双引号转义）。 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cur); cur = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(cur); cur = ""; rows.push(row); row = [];
    } else if (ch === "\n") {
      row.push(cur); cur = ""; rows.push(row); row = [];
    } else cur += ch;
  }
  if (cur !== "" || row.length > 0) { row.push(cur); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function defFromCells(cells: string[], i: number): EnvVarDef {
  const [rawName = "", rawType = "", value = "", rawCfg = ""] = cells;
  let cfg: Record<string, unknown> = {};
  if (rawCfg.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawCfg);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("config 列必须是 JSON 对象");
      }
      cfg = parsed as Record<string, unknown>;
    } catch (e) {
      throw new Error(`第 ${i + 1} 行 config 不是合法 JSON 对象：` +
        (e instanceof Error ? e.message : String(e)));
    }
  }
  const name = rawName.trim();
  if (rawType === "constant") return { name, type: "constant", value };
  if (rawType === "csv") {
    const def: EnvVarDefCsv = { name, type: "csv", value };
    if (typeof cfg.delimiter === "string") def.delimiter = cfg.delimiter;
    const row = asIntOrNull(cfg.row); if (row !== null) def.row = row;
    const col = asIntOrNull(cfg.col); if (col !== null) def.col = col;
    return def;
  }
  if (rawType === "list") {
    return { name, type: "list", value, mode: cfg.mode === "round_robin" ? "round_robin" : "random" };
  }
  if (rawType === "counter") {
    return { name, type: "counter", start: asIntOrNull(cfg.start) ?? NaN,
      end: asIntOrNull(cfg.end) ?? NaN, increment: asIntOrNull(cfg.increment) ?? NaN };
  }
  if (rawType === "random") {
    return { name, type: "random", min: asIntOrNull(cfg.min) ?? NaN, max: asIntOrNull(cfg.max) ?? NaN };
  }
  throw new Error(`第 ${i + 1} 行类型「${rawType}」不支持（支持 constant/csv/list/counter/random）`);
}

/** 解析导入文本：自动识别 JSON / CSV；坏格式抛人话错误（由调用方回显，不静默丢）。 */
export function parseVarDefsText(text: string): EnvVarDef[] {
  const trimmed = (text ?? "").trim();
  if (!trimmed) throw new Error("导入文本为空");
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { throw new Error("不是合法 JSON"); }
    const list = Array.isArray(parsed)
      ? parsed : (parsed as { variables?: unknown }).variables;
    if (!Array.isArray(list)) throw new Error("JSON 需要 variables 数组（或直接给变量数组）");
    const defs = parseVarDefs(list);
    if (!defs.length) throw new Error("JSON 里没有可导入的变量");
    const issues = validateVarDefs(defs);
    if (issues.length) throw new Error(issues[0].msg);
    return defs;
  }
  const rows = parseCsvRows(trimmed);
  if (!rows.length) throw new Error("CSV 导入文本为空");
  const header = rows[0].map((c) => c.trim().toLowerCase());
  if (header[0] !== "name" || header[1] !== "type") {
    throw new Error("CSV 首行表头必须是 name,type,value,config");
  }
  const defs = rows.slice(1).map((cells, i) => defFromCells(cells, i));
  if (!defs.length) throw new Error("CSV 里没有可导入的变量");
  const issues = validateVarDefs(defs);
  if (issues.length) throw new Error(issues[0].msg);
  return defs;
}
