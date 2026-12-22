// 满高链的源码契约。jsdom 没有布局引擎：flex 链断了、表头不钉了、rc-table 的行内
// overflow 把数据挡死了，测试全都照样绿——而这些都是这一轮实测踩到的真缺陷（20 行时
// 第 11–20 行既看不见也滚不到；行内 style="overflow: auto hidden;" 压不过特异性）。
// 所以对着 styles.css 的文本抠选择器，路子同 theme.drift.test.ts：读不到就抛错，不 skip。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const CSS = join(dirname(fileURLToPath(import.meta.url)), "styles.css");
const raw = (() => {
  try {
    return readFileSync(CSS, "utf8");
  } catch {
    throw new Error("读不到 styles.css：" + CSS + "（满高链契约测试不能跳过）");
  }
})();
// 注释里写选择器不算声明过（本文件的说明就引用了 .ant-table-content）。
const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/** 把样式表拆成 [选择器, 规则体]：逗号选择器组拆成一条一个选择器——否则
 *  `.a,\n.b { … }` 只有 .b 能被前缀匹配捞到，.a 会假红（第一版就栽在这）。 */
const rules: Array<[string, string]> = (() => {
  const out: Array<[string, string]> = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = m[2];
    for (const sel of m[1].split(",")) {
      const s = sel.replace(/\s+/g, " ").trim();
      if (s && !s.endsWith("*/")) out.push([s, body]);
    }
  }
  return out;
})();

/** 该选择器的所有规则体（同一选择器可能带 !important 单列一条）。 */
function bodiesFor(selector: string): string[] {
  return rules.filter(([s]) => s === selector).map(([, b]) => b);
}

/** 断言某选择器存在且规则体命中 pattern。 */
function assertRule(selector: string, pattern: RegExp, why: string): void {
  const hit = bodiesFor(selector).some((b) => pattern.test(b));
  expect(hit, why + "：styles.css 里 " + selector + " 缺 " + pattern).toBe(true);
}

const FILL_STACK = ".tp-fill-stack";
const FILL_BODY = ".tp-fill-body .tp-tablecard";
const TABLE_CONTENT = FILL_BODY + " .ant-table-content";

describe("满高链：高度必须逐层传递，断一环就整页滚", () => {
  it(".tp-fill-stack 从 metrics 反解视口，不手写像素减法", () => {
    assertRule(FILL_STACK, /height:\s*calc\(100dvh/, "没从视口算高");
    assertRule(FILL_STACK, /var\(--tp-metric-topbar-h\)/, "顶栏高没走 metrics");
    assertRule(FILL_STACK, /var\(--tp-metric-page-pad\)/, "页边距没走 metrics");
  });

  it("stack 的裸子项不吃高，只有 .tp-fill 吃剩下", () => {
    // ProjectGate 把只读横幅作为兄弟节点插进来，不压住就会和正文抢高度。
    assertRule(FILL_STACK + " > *", /flex:\s*0 0 auto/, "兄弟节点（只读横幅/页头）在抢高度");
    assertRule(FILL_STACK + " > .tp-fill", /flex:\s*1 1 auto/, "正文没吃剩余高度");
  });

  it("卡片到表体之间的每一层都声明 grow——漏一层就断链", () => {
    // 实测教训：`.ant-table-wrapper > * { flex: 0 0 auto }` 会把 .ant-spin-nested-loading
    // 一起压平，卡 564 / 表 259，看着「有 flex」却完全不吃高。
    const layers = [
      ".ant-table-wrapper", ".ant-spin-nested-loading", ".ant-spin-container",
      ".ant-pro-card", ".ant-table", ".ant-table-container",
    ];
    const missing = layers
      .map((l) => FILL_BODY + " " + l)
      .filter((sel) => !bodiesFor(sel).some((b) => /flex:\s*1 1 auto/.test(b)));
    expect(missing, "这些中间层没在满高卡里 grow").toEqual([]);
  });

  it("表体自己滚：rc-table 的行内 overflow 只能用 !important 压", () => {
    // rc-table 在给了 scroll.x 时写行内 style="overflow: auto hidden;"，纵向交回页面；
    // 满高页没有「交回页面」这条路，多出的行会被剪到看不见也滚不到。
    assertRule(TABLE_CONTENT, /flex:\s*1 1 auto/, ".ant-table-content 没 grow");
    assertRule(TABLE_CONTENT, /overflow-y:\s*auto\s*!important/, "行内样式压不过，必须 !important");
    // 给了 scroll.y 时 antd 用 .ant-table-body 而不是 .ant-table-content：另一条也要在，
    // 否则以后谁给这页加 scroll.y，满高就静默失效。
    assertRule(FILL_BODY + " .ant-table-body", /flex:\s*1 1 auto/, ".ant-table-body 没 grow");
  });

  it("表头钉在 thead 上，不是 th", () => {
    // th sticky 的 containing block 是它自己那一行，实测滚 528 时表头卷到 −528，等于没钉。
    assertRule(FILL_BODY + " .ant-table-thead", /position:\s*sticky/, "thead 没 sticky");
    const onTh = rules.some(([s, b]) => /ant-table-thead\s*>\s*tr\s*>\s*th/.test(s) && /position:\s*sticky/.test(b));
    expect(onTh, "sticky 挂回 th 就不生效，必须挂 thead").toBe(false);
  });

  it("拉满高的 height:100% 只许出现在空表选择器里", () => {
    // 给有数据的表写 table{height:100%}：3 行 66px 会被撑成 203px 摊满整屏。
    const bad = rules
      .filter(([s, b]) => s.includes(".ant-table") && /height:\s*100%/.test(b) && !s.includes(".ant-table-empty"))
      .map(([s]) => s);
    expect(bad, "这些非空表选择器把 table 拉到满高了").toEqual([]);
  });

  it("左栏卡片封顶在行高内（wrap={false} 后唯一的溢出出口）", () => {
    assertRule(".tp-fill .ant-col > .ant-card", /max-height:\s*100%/, "展开的树会把整页顶滚");
  });

  it("折叠轨的 56px 不被滚动槽/内边距/菜单项 margin 吃掉", () => {
    // 2026-11-25 截图实测：children 8px×2 + scrollbar-gutter 10px + li margin 8px×2
    // 叠加后 56px 轨里 li 只剩 13px，17 枚图标全被裁成竖排碎片。三处都要收：
    // ① 折叠态滚动槽关掉（留 auto，展开态仍 stable）；
    // ② children 左右 padding 归零；
    // ③ li 取消左右 margin 且撑满轨宽。缺一条图标就又被裁。
    assertRule(".ant-pro-layout .ant-pro-sider.ant-layout-sider-collapsed .ant-layout-sider-children > div",
      /scrollbar-gutter:\s*auto/, "折叠轨还留着滚动槽，10px 被白吃");
    assertRule(".ant-pro-layout .ant-pro-sider.ant-layout-sider-collapsed .ant-layout-sider-children",
      /padding-inline:\s*0/, "折叠轨 children 的 8px×2 内边距没清");
    assertRule(".ant-pro-layout .ant-pro-sider.ant-layout-sider-collapsed .ant-menu .ant-menu-item",
      /margin-inline:\s*0/, "折叠态 li 的 8px×2 margin 没清，图标又被挤窄");
    assertRule(".ant-pro-layout .ant-pro-sider.ant-layout-sider-collapsed .ant-menu .ant-menu-item",
      /width:\s*100%/, "折叠态 li 没撑满轨宽");
    // 2026-11-26 业主：只藏滚动条视觉，菜单本身不动。滚动容器上
    // scrollbar-width:none + ::-webkit-scrollbar{display:none} 让 thumb 不画，
    // gutter:stable 也必须改 auto 把 10px 槽还回来（否则藏了条还白占宽度）。
    // 折叠态与展开态共用同一选择器，所以两条都收口到这一个规则体。
    assertRule(".ant-pro-layout .ant-pro-sider .ant-layout-sider-children > div",
      /scrollbar-width:\s*none/, "侧栏滚动条没藏（Firefox/标准属性）");
    assertRule(".ant-pro-layout .ant-pro-sider .ant-layout-sider-children > div",
      /scrollbar-gutter:\s*auto/, "滚动条藏了但 10px 槽还占着");
    assertRule(".ant-pro-layout .ant-pro-sider .ant-layout-sider-children > div::-webkit-scrollbar",
      /display:\s*none/, "WebKit 滚动条没藏");
    // 展开/收起态「首枚可见图标」与品牌区的留白必须相等（业主 2026-11-26：切换时空白不能跳）。
    // 展开：滚动容器 padding-top=12px → 图标 y=67.9（图标在 30px group-title 内居中）。
    // 收起：若同样补 padding，36px submenu-title 内部 title 把图标居中到 y=78.9。
    // 正解是整行上移：容器 padding=0 + 菜单根 margin-top=-3px → 图标 y=67.9。
    // 严禁只给图标加 transform——那会让图标脱离点击框中心，视觉上很歪。
    // 2026-12-10：品牌区搬进侧栏、成了 children 的第一个 div，这条留白必须排除它，
    // 否则 logo 区白白多出 12px 高（业主实拍点名的那处）。
    // 同批的 `704b7b5` 又把**底部用户区**也排了出去（它在 children 末尾，靠分隔线定位就够，
    // 再顶 12px 会让线和下面的人名挤成一坨 —— styles.css:269-274 自己写了这条理由）。
    // 选择器是**逐字比对**的（bodiesFor 用 `s === selector`，见本文件 :36），那次只改了
    // styles.css 而没改这里，于是这条门从那天起一直红着：两边任一边被「简化」掉一个
    // `:not(...)`，另一边就假红/假绿。改动样式时两边一起改。
    assertRule(
      ".ant-pro-layout .ant-pro-sider:not(.ant-layout-sider-collapsed) .ant-layout-sider-children > div:not(.ant-pro-sider-logo):not(.ant-pro-sider-footer)",
      /padding-top:\s*var\(--tp-gap-sm\)/, "展开态首组没留顶部呼吸位");
    assertRule(".ant-pro-layout .ant-pro-sider.ant-layout-sider-collapsed .ant-layout-sider-children > div",
      /padding-top:\s*0/, "收起态滚动容器不该再加 padding，图标会被推低");
    assertRule(".ant-pro-layout .ant-pro-sider.ant-layout-sider-collapsed .ant-menu-root",
      /margin-top:\s*-3px/, "收起态菜单根没整块上移，首枚图标与展开态不齐");
    const badIconHack = rules.some(([s, b]) => s.includes("ant-pro-base-menu-vertical-item-icon") && /translateY/.test(b));
    expect(badIconHack, "禁止用 transform 挪单个图标，图标必须留在点击框中心").toBe(false);
  });

  it("菜单图标两态同尺寸：展开与折叠都 22px（D709 对齐 MeterSphere 3.2.9 rail 图标实采）", () => {
    // 2026-11-26 业主问「为何一级比二级小」：旧设计把一级当「不可点击的分组标签」，
    // 刻意压到 12px/text-3；当时把一级图标抬到 18px 与二级拉开层级。
    // 2026-12-10 侧栏只剩**一级**（二级搬进页签条），层级差异不存在了，两态却差了一档：
    // 展开走 inline-icon（16px），折叠走 vertical-icon（1em=14px），业主实拍一眼看出
    // 「展开收起的图标大小不一致」。现在两态统一 22×22（D709：MS 3.2.9 rail 图标实采 22px，见 docs/ms-3.2.9-live-evidence/AUDIT-SHELL.md），容器与 svg 一起定尺寸。
    const L1_EXPANDED = ".ant-pro-layout .ant-pro-sider .ant-menu .ant-menu-item-group-title";
    const L1_COLLAPSED = ".ant-pro-layout .ant-pro-sider .ant-menu-submenu-title";
    assertRule(L1_EXPANDED, /font-size:\s*var\(--tp-fs-base\)/, "展开态一级标题退回 12px");
    assertRule(L1_COLLAPSED, /font-size:\s*var\(--tp-fs-base\)/, "折叠态一级标题退回 12px");
    assertRule(L1_EXPANDED, /color:\s*var\(--tp-text-2\)/, "一级标题退回 text-3 弱化");
    assertRule(L1_COLLAPSED, /color:\s*var\(--tp-text-2\)/, "折叠一级标题退回 text-3 弱化");
    // 两种图标的 svg 必须同尺寸（Lucide 的 width=1em 会跟着字号缩，不显式定 px 就缩成 1em）。D709 起 22px。
    assertRule(".ant-pro-layout .ant-pro-sider .ant-pro-base-menu-inline-item-icon svg",
      /width:\s*22px/, "展开态图标不是 22px");
    assertRule(".ant-pro-layout .ant-pro-sider .ant-pro-base-menu-vertical-item-icon svg",
      /width:\s*22px/, "折叠态图标不是 22px——两态尺寸不一致");
    // 容器也要定尺寸：vertical 容器默认 16px、svg 若更大就会被挤变形
    assertRule(".ant-pro-layout .ant-pro-sider .ant-pro-base-menu-vertical-item-icon",
      /width:\s*22px/, "折叠态图标容器尺寸没定");
  });

  it("页框定高：内容区自己截断，页根一律吃掉页框", () => {
    // 2026-12-04 业主：「整体高度固定一下，每个界面都要固定高度，不要一会高一会矮」。
    // 改前量到 7 个不同的文档高度（工作台 2767 / 审计 1492 / 系统参数 1070 / 我的 1016 /
    // 分析 989 / 环境 977 / 列表页 900）——换页时滚动条忽有忽无，滚动条本身还占 10px，
    // 纵向横向一起抖。这几条规则一旦被谁删掉，页面会静默退回「内容撑多高页面就多高」。
    assertRule(".tp-content", /height:\s*calc\(100dvh/, "内容区没从视口反解高度");
    assertRule(".tp-content", /overflow:\s*hidden/, "内容区没截断，页面又能把文档撑高");
    assertRule(".tp-content", /display:\s*flex/, "内容区不是 flex 列，页根没有可解的确定高度");
    // 页根一律吃满页框。2026-12-10 起多页签栏搬进顶栏（业主「顶部不要面包屑，换成 tab」），
    // 页框里不再有壳层 chrome，所以这里回到裸 `.tp-content > *`——原来的 :not() 例外
    // 与「栏铺满页框四边」那条断言随之删除（它们守的是已经不存在的形状）。
    const PAGE_ROOT = ".tp-content > *";
    assertRule(PAGE_ROOT, /flex:\s*1 1 auto/, "页根没吃满页框");
    assertRule(PAGE_ROOT, /min-height:\s*0/, "页根不放开最小高度就收不到页框里");
    assertRule(PAGE_ROOT, /scrollbar-gutter:\s*stable/, "滚动条槽不常驻，换页时宽度会跳 10px");
    // 槽常驻但不能露在正文右缘：负 margin 把它推回 .tp-content 的 padding，
    // 否则无滚动条的页右侧白吃 10px，左右 padding 变 24/34（业主截图实测）。
    assertRule(PAGE_ROOT, /margin-right:\s*calc\(-1 \* var\(--tp-metric-scrollbar-w\)\)/,
      "滚动槽露在正文右缘，左右页边距不对称");
    // 满高页自己的 calc 必须交回 flex：两套高度算法在缩放/窄窗下会差 1~2px，
    // 表现是「明明没内容却有一根假滚动条」。
    assertRule(".tp-content > .tp-fill-stack", /height:\s*auto/, "满高页还在自己算高度");
    assertRule(".tp-content > .tp-fill", /height:\s*auto/, "满高页还在自己算高度");
  });

  it("单卡页的卡吃满页框（环境管理 / 审计日志）", () => {
    // 这两页整页只有一张卡：卡按内容高时（897 / 1412）整页比页框高一截，
    // 就成了业主截图里「这张页明显比别人高一截」的样子。
    assertRule(".tp-fill-stack > .tp-pagecard", /flex:\s*1 1 auto/, "单卡页的卡没吃满页框");
    assertRule(".tp-fill-stack > .tp-pagecard", /overflow:\s*hidden/, "卡不吃高就会把页根撑出滚动条");
  });

  it("左右两栏是同一种容器：都吃满列高，卡体也是 flex 列", () => {
    // 只有 max-height（封顶）时短树实测左卡 112 / 右卡 677 对列高 765：两条不齐的底边
    // 与「卡里再套一张带框的卡」是这轮被点名的版式缺陷。
    assertRule(".tp-fill-side", /display:\s*flex/, "列不是 flex 列，卡没有可解的确定高度");
    assertRule(".tp-fill-side", /min-height:\s*0/, "列不放开最小高度就吃不到行高");
    assertRule(".tp-fill-side > .ant-card", /flex:\s*1 1 auto/, "卡没吃满列高，底边对不齐另一栏");
    assertRule(".tp-fill-side > .ant-card", /min-height:\s*0/, "内容顶穿列高，整页又竖滚");
    assertRule(".tp-fill-side > .ant-card", /flex-direction:\s*column/, "卡体不是纵向 flex，右侧三段没顺序");
    assertRule(".tp-fill-side > .ant-card > .ant-card-body", /flex:\s*1 1 auto/, "卡体不吃卡高，表就长不满");
    assertRule(".tp-fill-side > .ant-card > .ant-card-body", /min-height:\s*0/, "同上一条：漏一环就断链");
    // 溢出出口在上一轮那条 max-height 规则里（overflow:auto），这里不重复钉。
  });
});
