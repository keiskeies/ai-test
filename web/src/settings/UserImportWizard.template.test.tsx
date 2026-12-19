// 0130 用户导入模板：后端解析器只认 CSV/TSV 文本（user_importers），不给假 .xlsx 上传；
// 模板是带 UTF-8 BOM 的 CSV（Excel 可直接打开），列头与解析器认的「账号,姓名,邮箱」逐字一致。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UserImportWizard from "./UserImportWizard";
import {
  USER_IMPORT_TEMPLATE_FILENAME, userImportTemplateText,
} from "../api/userImport";

beforeEach(() => cleanup());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("0130 用户导入模板", () => {
  it("模板文本：UTF-8 BOM + 列头「账号,姓名,邮箱」+ 示例行（CRLF）", () => {
    const t = userImportTemplateText();
    expect(t.startsWith("\ufeff")).toBe(true);
    const lines = t.replace("\ufeff", "").split("\r\n");
    expect(lines[0]).toBe("账号,姓名,邮箱");
    expect(lines[1]).toBe("example,示例,example@example.com");
    expect(USER_IMPORT_TEMPLATE_FILENAME).toBe("用户导入模板.csv");
  });

  it("第①步有「下载模板」按钮：点击落盘 CSV（Excel 可直接打开），不触发任何后端请求", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const blobs: Blob[] = [];
    const downloads: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return "blob:mock"; });
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    };
    try {
      render(<UserImportWizard open onClose={() => undefined} onImported={() => undefined} />);
      const btn = screen.getByTestId("uiw-template");
      expect(btn.textContent).toContain("下载模板");
      expect(btn.textContent).toContain("Excel 可直接打开");
      fireEvent.click(btn);
      expect(downloads).toEqual(["用户导入模板.csv"]);
      expect(blobs).toHaveLength(1);
      expect(blobs[0].type).toContain("text/csv");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      HTMLAnchorElement.prototype.click = origClick;
    }
  });
});
