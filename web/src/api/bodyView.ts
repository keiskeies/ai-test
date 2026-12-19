// 调试响应体呈现的纯函数（0127 / P0-4）：格式识别 / JSON 美化 / XML/HTML 原文 /
// 表格化（JSON 数组对象或二维数组）/ 图片识别 / 字节大小格式化。
// 页面与单测共用同一份判断，不在 JSX 里各写一套。

export type BodyFormat = "auto" | "text" | "json" | "xml" | "html" | "table" | "picture";

export const BODY_FORMATS: { value: BodyFormat; label: string }[] = [
  { value: "auto", label: "自动" },
  { value: "text", label: "文本" },
  { value: "json", label: "JSON" },
  { value: "xml", label: "XML" },
  { value: "html", label: "HTML" },
  { value: "table", label: "表格" },
  { value: "picture", label: "图片" },
];

export function contentTypeKind(contentType?: string | null): "json" | "xml" | "html" | "image" | "text" {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("json")) return "json";
  if (ct.includes("xml")) return "xml";
  if (ct.includes("html")) return "html";
  if (ct.startsWith("image/")) return "image";
  return "text";
}

export function parseJsonLoose(body: string | null | undefined): unknown | undefined {
  if (body == null) return undefined;
  const t = body.trim();
  if (!t) return undefined;
  if (!(t.startsWith("{") || t.startsWith("["))) return undefined;
  try { return JSON.parse(t) as unknown; } catch { return undefined; }
}

/** 自动识别：content-type 优先，其次内容启发（JSON 解析成功 → json；<html → html；<?xml/< → xml）。 */
export function detectBodyFormat(body: string | null | undefined, contentType?: string | null): BodyFormat {
  const kind = contentTypeKind(contentType);
  if (kind === "image") return "picture";
  if (kind === "json") return "json";
  if (kind === "html") return "html";
  if (kind === "xml") return "xml";
  const t = (body ?? "").trim();
  if (!t) return "text";
  if (parseJsonLoose(t) !== undefined) return "json";
  const lower = t.slice(0, 200).toLowerCase();
  if (lower.startsWith("<!doctype html") || lower.startsWith("<html")) return "html";
  if (t.startsWith("<")) return "xml";
  return "text";
}

/** 响应体文本呈现：json 尽力缩进、其余原样（text 不美化，保留空白证据）。 */
export function formatBodyText(body: string | null | undefined, format: BodyFormat,
  contentType?: string | null): string {
  const raw = body ?? "";
  if (!raw) return "";
  const eff = format === "auto" ? detectBodyFormat(raw, contentType) : format;
  if (eff === "json") {
    const v = parseJsonLoose(raw);
    if (v !== undefined) return JSON.stringify(v, null, 2);
  }
  return raw;
}

export type TableData = { columns: string[]; rows: string[][] };

/** 表格化：JSON 数组（对象取并集列；数组元素按列序 index 0..n）→ 结构化表格；否则 null。 */
export function toTable(body: string | null | undefined, contentType?: string | null): TableData | null {
  const v = parseJsonLoose(body);
  if (v === undefined) return null;
  if (Array.isArray(v)) {
    if (v.length === 0) return { columns: [], rows: [] };
    if (v.every((x) => x !== null && typeof x === "object" && !Array.isArray(x))) {
      const cols: string[] = [];
      for (const row of v as Record<string, unknown>[]) {
        for (const k of Object.keys(row)) if (!cols.includes(k)) cols.push(k);
      }
      const cell = (x: unknown): string => {
        if (x === null || x === undefined) return "";
        if (typeof x === "object") return JSON.stringify(x);
        return String(x);
      };
      return {
        columns: cols,
        rows: (v as Record<string, unknown>[]).map((r) => cols.map((c) => cell(r[c]))),
      };
    }
    if (v.every((x) => Array.isArray(x) || typeof x !== "object")) {
      const width = Math.max(...(v as unknown[][]).map((r) =>
        Array.isArray(r) ? r.length : 1), 0);
      return {
        columns: Array.from({ length: width }, (_, i) => "c" + (i + 1)),
        rows: (v as unknown[]).map((r) =>
          Array.isArray(r) ? r.map((x) => String(x ?? ""))
            : [String(r ?? "")]),
      };
    }
    return null;
  }
  if (v !== null && typeof v === "object") {
    // 单对象 → 两列表格（key / value），表格模式对它也有可读落点
    const entries = Object.entries(v as Record<string, unknown>);
    return {
      columns: ["key", "value"],
      rows: entries.map(([k, val]) => [k,
        val !== null && typeof val === "object" ? JSON.stringify(val) : String(val ?? "")]),
    };
  }
  void contentType;
  return null;
}

/** 图片预览源：data:image/... 或 http(s) 图片地址（否则 null，不把任意文本当 URL 拉图）。 */
export function imageSrc(body: string | null | undefined): string | null {
  const t = (body ?? "").trim();
  if (!t) return null;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(t)) return t;
  if (/^https?:\/\//i.test(t) && /\.(png|jpe?g|gif|webp|svg|bmp)(\?|#|$)/i.test(t)) return t;
  return null;
}

/** 字节大小：B / KB / MB（1 位小数；负值/非数按 0）。 */
export function formatBytes(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}
