// batchRun 的三条硬契约（30 处列表批量动作共用，记账错了用户会以为整批成了）：
//   ① runEach 串行跑、单条失败不中断、逐条记账（ok 数 + failed 明细带 id/label/reason）；
//   ② announceBatch 全成播 success、有失败播 warning 且只报第一条原因（不刷屏）；
//   ③ exportRowsCsv 只取有 dataIndex 的列、按 CSV 规则转义（逗号/引号/换行加引号、内嵌引号双写）、
//      带 BOM 头、文件名含条数；空行不下载。
// 用 .tsx：exportRowsCsv 要动 document/Blob，而 vitest 只让 *.test.tsx 进 jsdom。
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { MockInstance } from "vitest";
import { runEach, announceBatch, exportRowsCsv } from "./batchRun";

type Item = { id: string; name: string };

describe("runEach", () => {
  it("全成：ok 计满、failed 为空", async () => {
    const items: Item[] = [{ id: "1", name: "a" }, { id: "2", name: "b" }];
    const res = await runEach(items, async () => {}, (i) => i.id, (i) => i.name);
    expect(res.ok).toBe(2);
    expect(res.failed).toEqual([]);
  });

  it("单条失败不中断，逐条记账带 id/label/reason", async () => {
    const items: Item[] = [{ id: "1", name: "a" }, { id: "2", name: "b" }, { id: "3", name: "c" }];
    let seen = 0;
    const res = await runEach(items, async (i) => {
      seen += 1;
      if (i.id === "2") throw new Error("409 冲突");
    }, (i) => i.id, (i) => i.name);
    expect(seen).toBe(3); // 失败后继续跑完
    expect(res.ok).toBe(2);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0]).toEqual({ id: "2", label: "b", reason: "409 冲突" });
  });

  it("非 Error 抛出也记成 reason 字符串", async () => {
    const res = await runEach([{ id: "1", name: "a" }], async () => { throw "boom"; }, (i) => i.id, (i) => i.name);
    expect(res.failed[0].reason).toBe("boom");
  });
});

describe("announceBatch", () => {
  // antd 的 message.success/warning 是带 callable 属性的对象方法，vitest 2.1.9 的
  // spyOn 对这种形状推不出 Mock<Procedure>（TS2322）。spyOn 运行时行为不变，
  // 这里只把变量类型写成 vitest 自己导出的 MockInstance（spyOn 的实际返回类型）。
  let success: MockInstance<(...args: string[]) => void>;
  let warning: MockInstance<(...args: string[]) => void>;
  beforeEach(async () => {
    const antd = await import("antd");
    success = vi.spyOn(antd.message, "success") as unknown as MockInstance<(...args: string[]) => void>;
    warning = vi.spyOn(antd.message, "warning") as unknown as MockInstance<(...args: string[]) => void>;
  });
  afterEach(() => vi.restoreAllMocks());

  it("全成播 success，带条数与动词", () => {
    announceBatch({ ok: 3, failed: [] }, "已删除");
    expect(success).toHaveBeenCalledWith("已删除 3 条");
    expect(warning).not.toHaveBeenCalled();
  });

  it("有失败播 warning，只报第一条原因", () => {
    announceBatch({ ok: 1, failed: [{ id: "2", label: "b", reason: "409" }, { id: "3", label: "c", reason: "500" }] }, "已删除");
    expect(warning).toHaveBeenCalledTimes(1);
    const arg = warning.mock.calls[0][0] as string;
    expect(arg).toContain("成功 1 条");
    expect(arg).toContain("失败 2 条");
    expect(arg).toContain("b");
    expect(arg).toContain("409");
    expect(arg).not.toContain("500"); // 只报第一条，不刷屏
  });
});

describe("exportRowsCsv", () => {
  let clicked = "";
  let blobText = "";
  beforeEach(() => {
    clicked = "";
    blobText = "";
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
    // 捕获 Blob 内容，才能断言 CSV 转义（实现里 new Blob(["\ufeff" + lines.join("\r\n")])）
    vi.stubGlobal("Blob", class { constructor(parts: string[]) { blobText = parts.join(""); } });
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = origCreate(tag as "a");
      if (tag === "a") el.click = () => { clicked = (el as HTMLAnchorElement).download; };
      return el;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("只取有 dataIndex 的列，CSV 转义，带 BOM，文件名含条数", () => {
    const cols = [
      { title: "名称", dataIndex: "name" },
      { title: "备注", dataIndex: "note" },
      { title: "操作" }, // 无 dataIndex，剔除
    ] as any;
    exportRowsCsv([{ name: 'a,"b"', note: "x\ny" }], cols, "导出");
    expect(clicked).toBe("导出-1条.csv");
    expect(blobText.startsWith("\ufeff")).toBe(true); // BOM 头
    // 表头只含前两列；数据行：逗号/引号值整体加引号且内嵌引号双写，换行值加引号
    expect(blobText).toContain('"a,""b""","x\ny"');
    expect(blobText).not.toContain("操作");
  });

  it("空行不触发下载", () => {
    exportRowsCsv([], [{ title: "名称", dataIndex: "name" }] as any, "导出");
    expect(clicked).toBe("");
  });
});
