// 批量动作的公共跑法（2026-12-11 全站列表加勾选时统一）。
//
// 这些列表（文件/数据集/通知渠道/定时任务/设置页各表）后端只有单行入口，
// 前端按勾选顺序串行调用，并逐条记账：成功几条、失败几条、第一条失败为什么。
// 不吞失败、不假装整批成功——「已删除 12 条」里混着一条 409 的，用户会以为全成了。
import { message } from "antd";
import type { ColumnsType } from "antd/es/table";

export interface BatchFailure { id: string; label: string; reason: string }
export interface BatchResult { ok: number; failed: BatchFailure[] }

/** 串行执行；失败继续跑完剩下的（部分成功比「一条失败就全停」更符合用户预期，
 *  但结果必须逐条说清）。 */
export async function runEach<T>(
  items: T[], run: (item: T) => Promise<void>, idOf: (item: T) => string, labelOf: (item: T) => string,
): Promise<BatchResult> {
  const failed: BatchFailure[] = [];
  let ok = 0;
  for (const it of items) {
    try { await run(it); ok += 1; }
    catch (e) {
      failed.push({
        id: idOf(it), label: labelOf(it),
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return { ok, failed };
}

/** 结果播报：全成 -> success；有失败 -> warning + 第一条原因（不刷屏）。 */
export function announceBatch(result: BatchResult, doneVerb: string): void {
  if (!result.failed.length) {
    message.success(doneVerb + " " + result.ok + " 条");
    return;
  }
  const first = result.failed[0];
  message.warning(
    "成功 " + result.ok + " 条，失败 " + result.failed.length + " 条"
    + "（如「" + first.label + "」：" + first.reason + "）",
  );
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(cellText).join("；");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function csvEscape(s: string): string {
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** 导出所选行（只读列表的批量动作：审计日志、配额这类没有删除语义的表）。
 *  列取表格自己的 dataIndex，表头文案取列 title 的纯文本；渲染壳（Tag/链接）不参与导出。 */
export function exportRowsCsv<T extends object>(
  rows: T[], columns: ColumnsType<T>, filename: string,
): void {
  const usable = columns.filter((c) => {
    const di = (c as { dataIndex?: unknown }).dataIndex;
    return typeof di === "string" || Array.isArray(di);
  });
  const head = usable.map((c) => csvEscape(cellText((c as { title?: unknown }).title)));
  const lines = [head.join(",")];
  for (const r of rows) {
    lines.push(usable.map((c) => {
      const di = (c as { dataIndex?: string | string[] }).dataIndex;
      const path = Array.isArray(di) ? di : [di as string];
      const v = path.reduce<unknown>((acc, k) => (acc == null ? undefined : (acc as Record<string, unknown>)[k]), r);
      return csvEscape(cellText(v));
    }).join(","));
  }
  if (!rows.length) return;
  // 与 api/ImportWizard.tsx 的 downloadBlob 同一套动作；这里抄六行是为了不让 shared
  // 反向依赖页面组件模块（那条依赖会绕出 ImportWizard -> AdminTable -> shared 的环）。
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename + "-" + rows.length + "条.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
