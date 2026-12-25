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
  // F-14 / 台账 D16：五站资产列表里 UI 用例 / 设备用例 / 性能用例**原先都不在这道门里**
  // （D16 原话：「F-14 若只靠跑门来验收『五站首屏 ≤8』，三站根本不会被检查」）。
  // 本次只把**性能用例**纳进来：它是唯一一个原先连 ColumnChoice 都没有、由 F-14 现场
  // 把列设置建起来的站（C-3②），也是最需要这道门看着的一站。
  // 另两站（uiCases / adbCases）本次**不加** —— 简报第 4 项只点名性能页。
  // 加这一行不会让下面几段 describe 开始扫本页：它们各自维护自己的文件清单，
  // 而真正全仓扫描的那三条（antd `<Empty>`、`key:"ops"` ≤120、动作列一排按钮）
  // 本来就在扫所有 .tsx，本页早就在面里。
  ["pages/performanceCases.tsx", "PERF_COL_CHOICES"],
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

  // F-14 / C-3② 的性能页专用一条。上面那条通用断言只问「整个文件里出现过 defaultHidden: true」，
  // 而本站的真假红点在于**它写在哪儿**：`applyColumnPrefs(cols, null)`（用户从没设过列偏好时）
  // 读的是**列对象上**的 defaultHidden（`shared/listFilters.ts:298-300`），清单里那一条只是给
  // 列设置面板看的。只标清单 = 面板上显示「已收起」、表头照画，首屏仍是 9 列，而通用那条照样绿。
  // 本次真踩过这个形状（只标了清单 ⇒ performanceCases.test.tsx 26 条全绿），所以两边**分别**钉。
  it("性能用例页：C-3 点名的两列在清单与列对象上都是默认收起", () => {
    const src = read("pages/performanceCases.tsx");
    const cut = src.indexOf("const allCols");
    if (cut < 0) throw new Error("performanceCases.tsx 找不到列数组（const allCols）——本例抠法需同步改");
    const choicesRegion = src.slice(0, cut);
    const colRegion = src.slice(cut);
    // 逐边各一条：清单那边管「面板说的」，列对象那边管「首屏画的」。
    for (const key of ["duration", "creator"]) {
      const re = new RegExp(`key: "${key}"[^}]*defaultHidden: true`);
      expect(choicesRegion, `清单里 ${key} 没标 defaultHidden ⇒ 列设置面板说它在显示`).toMatch(re);
      expect(colRegion, `列对象 ${key} 没标 defaultHidden ⇒ 首屏仍按 9 列画（见本例注释）`).toMatch(re);
    }
  });

  // F-14 第 3 项的口径门：「收哪几列要和 defaultHidden 口径一致，别出现『桌面靠列设置收起、
  // 窄屏靠代码收起、两套各收各的』（简报原话）。
  // 为什么这条必须是门而不是口头约定：两套清单分散在同一个文件的两个位置（清单常量在文件头、
  // 窄屏 filter 在列数组之后），中间隔着上百行，改一边不会让另一边红。本次给三站各写了这样一对，
  // 日后谁往 defaultHidden 里加一列而忘了窄屏（或反之），症状是「窄屏比桌面多收/少收一列」——
  // 而 jsdom 的 matchMedia 桩恒 false（shared/useNarrowColumns.ts 在测试里永远返回宽屏），
  // 任何渲染断言都看不见窄档。所以只剩静态对账这一条路，且逐站对（三站收的列本就不同）。
  const NARROW_PAIRS: Array<[string, string]> = [
    ["pages/uiCases.tsx", "UI_CASE_COL_CHOICES"],
    ["pages/adbCases.tsx", "ADB_COL_CHOICES"],
    ["pages/performanceCases.tsx", "PERF_COL_CHOICES"],
  ];
  /** 清单里带 `defaultHidden: true` 的 key = 桌面默认收起集（列设置面板不勾的那些）。 */
  function choicesHidden(src: string, marker: string): string[] {
    const at = src.indexOf(`const ${marker}`);
    if (at < 0) throw new Error(`找不到 ${marker}——清单改名了，本例要同步`);
    const body = src.slice(at, src.indexOf("];", at));
    return [...body.matchAll(/\{\s*key:\s*"([\w-]+)"[^}]*defaultHidden:\s*true/g)].map((m) => m[1]);
  }
  /** 窄屏那个 filter 里 `c.key !== "…"` 排除掉的 key = 代码硬收的集合。 */
  function narrowDropped(src: string): string[] {
    // 三站的三元都换行写成 `const x = narrowCols\n  ? cols.filter(...)`，锚点必须吃空白。
    const m = /\bnarrowCols\s*\?/.exec(src);
    if (!m) throw new Error("找不到 narrowCols 的收列表达式——本页不收列了？那本例该一起删");
    const keys = [...src.slice(m.index, m.index + 400).matchAll(/c\.key !== "([\w-]+)"/g)].map((x) => x[1]);
    if (keys.length === 0) throw new Error("narrowCols 之后没抠到 c.key !== ——抠法脱钩，不许假绿");
    return keys;
  }
  // D788 / 2026-12-25：口径放宽（业主批准）。旧口径是「窄屏收的列 == 桌面 defaultHidden 集」，
  // 只对 adbCases 仍成立。uiCases 桌面默认列集 8 列按 MS 首屏对齐、不再收缩；
  // 但真浏览器实测 1280 容器（侧栏展开）仅 782、1152 仅 822，桌面 8 列定宽合计 934（折叠侧栏
  // 888/928）——只靠桌面 defaultHidden 五列（本就已收起、不贡献宽度）装不下，窄屏必须**额外**
  // 收 env(110)+suite(130)=240。所以 uiCases 改为「窄屏收 ⊇ 桌面 defaultHidden」：只许窄屏多收，
  // 漏收任何一列仍会红（旧门的主要失败面保留）。
  // D812 / 2026-12-25：performanceCases 同理放宽为 ⊇。真浏览器实测（web/.tmp/lead-perf-
  // threshold.mjs）桌面默认 1018：1152 展开态容器 958 差 60、1024 折叠 936 差 82、1024 展开
  // 830 差 188；只收 defaultHidden 五列（本就在桌面已收）一像素也减不下来 ⇒ ≤1439 额外收
  // 「创建时间」160 ⇒ 858（1152 两态与 1024 折叠都过），≤1200 再收「并发」80 ⇒ 778（1024 展开
  // 也过）。旧「==」门在这三档零溢出上无解，故随 uiCases 先例一起放宽，漏收 defaultHidden 仍红。
  // D837 / 2026-12-25：adbCases 同理放宽为 ⊇。真浏览器实测 1024 展开态表体 cw=694、
  // 桌面默认列集（名称地板 180 + 优先级 80 + 默认设备 150 + 启用 78 + 最近结果 110 + 操作 96 + 勾选 88）
  // = 782 ⇒ 溢 88；≤1200 再收「最近结果」110 ⇒ 672，1024 展开/折叠（694/800）与 1280/1152 两态均零溢。
  const NARROW_SUPERSET = new Set(["pages/uiCases.tsx", "pages/performanceCases.tsx", "pages/adbCases.tsx"]);
  for (const [file, marker] of NARROW_PAIRS) {
    const superset = NARROW_SUPERSET.has(file);
    it(`${file}：窄屏收的列 ${superset ? "⊇" : "=="} 清单的 defaultHidden 集（两套不许各收各的）`, () => {
      const src = read(file);
      const desktop = choicesHidden(src, marker).slice().sort();
      expect(desktop.length, `${marker} 抠出来是空的——正则失效`).toBeGreaterThan(0);
      // 比的是**集合**，不是书写顺序：清单按表上顺序写、filter 按顺手顺序写，
      // 顺序不同不是口径分裂（真·列顺序另有 ListToolbar 的 order 偏好管，不归这条）。
      const dropped = narrowDropped(src).slice().sort();
      if (superset) {
        // ⊇：桌面 defaultHidden 的每一列都必须被窄屏收掉（漏收 = 红）。
        for (const key of desktop) {
          expect(dropped, `${file} 窄屏漏收桌面 defaultHidden 列 ${key}（窄屏只能多收，不能漏收）`).toContain(key);
        }
        // 额外收的 key 必须真是本页的列 key（拼错 key 的「假收列」要能红）：
        // 取列对象区（清单之后）里出现过的 key: "…"。
        const colKeys = new Set([...src.slice(src.indexOf(`const ${marker}`)).matchAll(/key:\s*"([\w-]+)"/g)].map((m) => m[1]));
        for (const key of dropped) expect(colKeys.has(key), `${file} 窄屏收的列 ${key} 不是本页的列 key（拼错？）`).toBe(true);
      } else {
        expect(dropped,
          `${file} 窄屏收的列与桌面 defaultHidden 不一致（简报第 3 项点名禁止的形状）`).toEqual(desktop);
      }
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
  it("任何 key:\"ops\" 列宽 ≤120（接口定义页按 MeterSphere 原版 op 列 200px 例外）", () => {
    // pages/api.tsx 例外：业主 2026-12-19 要求对位 MeterSphere 接口定义列表操作列——
    // MS operator-width="200px"，行内四枚 28px 圆形图标（执行/编辑/删除/复制）+ ⋯，
    // 收进「详情 + ⋯」会把四个功能入口藏掉。其余页面仍守 120 预算。
    // MeterSphere 对应列表 operator-width（MsTable 默认 150px，页面可按源码覆盖）：
    //  api 200 / 功能用例 180 / 缺陷 150 / 计划 220 / 场景 200 / 接口用例 190 / Mock 170
    //  / 性能用例 150 / 性能报告 130 / UI 场景 200 / UI 用例 200 / UI 元素 150 / UI 套件 200
    //  / 评审 220 / 计划报告 110。
    const MS_OPS_WIDTH: Record<string, number> = {
      "api.tsx": 200, "ApiCaseView.tsx": 190, "CaseList.tsx": 190, "ApiMockTab.tsx": 170,
      "functionalCases.tsx": 180, "defects.tsx": 150, "plans.tsx": 220, "scenes.tsx": 200,
      "performanceCases.tsx": 150, "performanceReports.tsx": 130,
      "uiScenarios.tsx": 200, "uiCases.tsx": 200, "uiElements.tsx": 150, "uiSuites.tsx": 200,
      "caseReviews.tsx": 220, "planReports.tsx": 110,
    };
    const bad: string[] = [];
    for (const f of walkTsx(HERE)) {
      const src = readFileSync(f, "utf8");
      const rel = f.split(/[\\/]/).pop() ?? f;
      const re = /key:\s*"ops"/g;
      let m: RegExpExecArray | null = re.exec(src);
      while (m) {
        const win = src.slice(m.index, m.index + 160);
        const w = /width:\s*(\d+)/.exec(win);
        if (w && Number(w[1]) > (MS_OPS_WIDTH[rel] ?? 120)) bad.push(`${rel} width=${w[1]}`);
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
