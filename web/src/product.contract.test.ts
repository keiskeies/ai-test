// 产品化改版契约（2026-12-03）：把「列治理 + 行操作合并 + 品牌细节」钉成会红的门。
//
// jsdom 不排表，所以这里从源码断言（同 api.columns.contract.test.ts 的路子）：
// 读不到文件就抛错，不 skip。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(HERE, p), "utf8");

const CORE_LISTS = [
  ["pages/api.tsx", "API_DEFAULT_HIDDEN"],
  ["pages/functionalCases.tsx", "FUNCTIONAL_COL_CHOICES"],
  ["pages/scenes.tsx", "SCENARIO_COL_CHOICES"],
  ["pages/defects.tsx", "DEFECT_COL_CHOICES"],
  ["pages/runs.tsx", "RUN_COL_CHOICES"],
  ["pages/plans.tsx", "PLAN_COL_CHOICES"],
] as const;

describe("列表列治理：P2 字段默认收起（首屏 ≤8 列）", () => {
  for (const [file, marker] of CORE_LISTS) {
    it(`${file} 有默认收起集/默认隐藏列`, () => {
      const src = read(file);
      expect(src.includes(marker), `${file} 找不到 ${marker}`).toBe(true);
      // 要么列上有 defaultHidden，要么有默认隐藏白名单；两者都没有 = 首屏又回到全字段。
      const hasDefaultHidden = /defaultHidden:\s*true/.test(src);
      const hasHiddenList = /DEFAULT_HIDDEN\s*=\s*\[/.test(src);
      expect(hasDefaultHidden || hasHiddenList, `${file} 没有任何默认收起机制`).toBe(true);
    });
  }
});

describe("行操作：1 个主操作 + ⋯，不再铺一排按钮", () => {
  const ROWS: Array<[string, string]> = [
    ["pages/functionalCases.tsx", "fc-row-actions"],
    ["pages/defects.tsx", "defect-row-actions"],
    ["pages/api.tsx", "api-row-actions"],
    ["pages/scenes.tsx", "scene-row-actions"],
    ["pages/plans.tsx", "plans-row-actions"],
    ["pages/runs.tsx", "runs-row-actions"],
  ];
  for (const [file, testId] of ROWS) {
    it(`${file} 用 RowActions（${testId}）`, () => {
      const src = read(file);
      expect(src.includes("RowActions"), `${file} 没接 RowActions`).toBe(true);
      expect(src.includes(testId), `${file} 缺 testId ${testId}`).toBe(true);
    });
  }
});

describe("品牌与标题", () => {
  it("index.html 挂了 favicon，标题不再带 build 号", () => {
    const html = read("../index.html");
    expect(html).toContain('rel="icon"');
    expect(html).toContain("/favicon.svg");
    expect(html).not.toContain("build 2026");
  });

  it("PageHead 写「页面名 · TestPilot」", () => {
    expect(read("ui/PageHead.tsx")).toContain("· TestPilot");
  });
});

describe("密度与表面口径", () => {
  it("AdminTable 默认 middle（单行 40 / 双行 48）", () => {
    expect(read("ui/AdminTable.tsx")).toContain('size={size ?? "middle"}');
  });

  it("主题有三层表面 + 深色顶部高光", () => {
    const css = read("styles.css");
    expect(css).toContain("--tp-bg-layout");
    expect(css).toContain("--tp-bg-container");
    expect(css).toContain("--tp-bg-elevated");
    expect(css).toContain("--tp-shadow-inset");
  });
});

describe("交互层的产品化能力（2026-12-03 第二轮）", () => {
  it("行详情抽屉接到三个核心列表（接口/运行已有各自的抽屉）", () => {
    for (const f of ["pages/functionalCases.tsx", "pages/defects.tsx", "pages/scenes.tsx"]) {
      const src = read(f);
      expect(src, f + " 没接 RowDetailDrawer").toContain("RowDetailDrawer");
      expect(src, f + " 没有 ?detail 深链").toContain('sp.get("detail")');
    }
  });

  it("条件 chips 与列排序在共享工具栏里", () => {
    const src = read("shared/listToolbar/ListToolbar.tsx");
    expect(src).toContain('data-testid="lt-chips"');
    expect(src).toContain("lt-col-up-");
    expect(read("shared/listFilters.ts")).toContain("order?: string[]");
  });

  it("网格键盘与命令面板动作注册", () => {
    const admin = read("ui/AdminTable.tsx");
    expect(admin).toContain('"ArrowDown"');
    expect(admin).toContain("tp.listScroll.");
    for (const f of ["pages/api.tsx", "pages/functionalCases.tsx", "pages/defects.tsx", "pages/scenes.tsx", "pages/runs.tsx"]) {
      expect(read(f), f + " 没注册页面动作").toContain("registerCommandActions");
    }
  });

  it("首启三步引导在场", () => {
    expect(read("pages/workbench.tsx")).toContain("wb-onboard");
  });
});

describe("空态与批量条统一（第二轮）", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(tsx|ts)$/.test(name) && !name.includes(".test.")) out.push(p);
    }
    return out;
  }
  it("全站不再使用 antd 默认 <Empty>（统一 EmptyState）", () => {
    // PermEmpty 是权限落地页的自绘锁形插画（视觉规范点名），不是「默认灰图」，豁免。
    const bad = walk(join(HERE)).filter((f) =>
      (f.replace(/\\/g, "/").endsWith("components/PermEmpty.tsx") ? false : /<Empty[\s>]/.test(readFileSync(f, "utf8"))));

    expect(bad.map((f) => f.replace(/\\/g, "/"))).toEqual([]);
  });

  it("批量入口统一走行首竖排 ⋮ 菜单（batchMenu），不再往表上方插一条横条", () => {
    // 2026-12-11 业主裁定：批量动作收进行首竖排 ⋮ 的小弹窗，列表页不许再出现 BulkBar 那种
    // 插进 DOM 的第二层横条（勾选一变整张表被顶下去）。
    for (const f of ["pages/functionalCases.tsx", "pages/defects.tsx", "pages/scenes.tsx",
      "pages/api.tsx", "pages/plans.tsx", "pages/adbCases.tsx", "pages/uiCases.tsx"]) {
      const src = read(f);
      expect(src, f + " 没接 batchMenu").toContain("batchMenu");
      expect(src, f + " 还在用 BulkBar").not.toContain("BulkBar");
    }
  });

  it("列表内不再画范围大标题（2026-12-05 业主裁定：浪费一整行高度）", () => {
    for (const f of ["pages/api.tsx", "pages/functionalCases.tsx", "pages/defects.tsx", "pages/scenes.tsx", "pages/runs.tsx"]) {
      expect(read(f), f + " 又画了 scopeTitle").not.toContain("scopeTitle");
    }
    expect(read("shared/listToolbar/ListToolbar.tsx")).not.toContain("tp-scope-row");
  });
});

// 操作列宽度是「一排按钮」最诚实的指纹：合并成「1 主 + ⋯」后 96px 就够，
// 一旦有人把动作摊回行内，宽度必然涨到 140–400（2026-12-03 实测 21 处）。
// 单条宽度阈值比「必须 import RowActions」更好守：只有一个动作的行本来就不该包进菜单。
describe("行操作宽度预算：操作列不给一排按钮留位", () => {
  function walkTsx(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walkTsx(p, out);
      else if (/\.tsx$/.test(name) && !name.includes(".test.")) out.push(p);
    }
    return out;
  }
  it("任何 key:\"ops\" 列宽 ≤120", () => {
    const bad: string[] = [];
    for (const f of walkTsx(HERE)) {
      const src = readFileSync(f, "utf8");
      const re = /key:\s*"ops"/g;
      let m: RegExpExecArray | null = re.exec(src);
      while (m) {
        const win = src.slice(m.index, m.index + 160);
        const w = /width:\s*(\d+)/.exec(win);
        if (w && Number(w[1]) > 120) bad.push(`${f.replace(HERE + "/", "")} width=${w[1]}`);
        m = re.exec(src);
      }
    }
    expect(bad).toEqual([]);
  });

  // 只认 key:"ops" 会漏：动作列也写成 title:"操作" / key:"op" / dataIndex:"op"
  // （2026-12-03 就是靠这条抓到 notifyInbox.tsx 的 150px 两钮列）。
  // 判据直接盯反模式本体——动作列里一个 <Space> 装了 ≥2 个 <Button>；
  // 单个动作（哪怕带 Popconfirm）不算，规范 §3 本来也不许把它包进菜单。
  it("动作列不铺一排按钮（<Space> 里 ≥2 个 <Button>）", () => {
    const bad: string[] = [];
    for (const f of walkTsx(HERE)) {
      const src = readFileSync(f, "utf8");
      const re = /key:\s*"(?:ops?|action)"|title:\s*"操作"|dataIndex:\s*"op"/g;
      let m: RegExpExecArray | null = re.exec(src);
      while (m) {
        const seg = src.slice(m.index, m.index + 900);
        const space = seg.indexOf("<Space");
        const end = space < 0 ? -1 : seg.indexOf("</Space>", space);
        if (end > 0) {
          const buttons = (seg.slice(space, end).match(/<Button[\s\n>]/g) ?? []).length;
          if (buttons >= 2) {
            bad.push(`${f.replace(HERE + "/", "")} L${src.slice(0, m.index).split("\n").length} buttons=${buttons}`);
          }
        }
        m = re.exec(src);
      }
    }
    expect(bad).toEqual([]);
  });
});
