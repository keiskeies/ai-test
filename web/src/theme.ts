// §11.6 视觉 Token 唯一真相（浅色 + 深色两套映射；深色于 2026-11-21 设计系统改版落地）。
//
// 结构改动（相对旧版）：① 每个色组在浅/深两套里同名同形，只换值——「深色只换映射不改名」
// 从口号变成类型（tpDark 与 tp 同形）；② 新增 tag / radius / fontSize 三组，把「圆角 2/4/6/8/10
// 并存」「内联 fontSize: 12 ×292 处」「antd 预设 Tag 色 #f6ffed 撞灰绿底」三件粗糙事收进 Token；
// ③ 结构尺寸（顶栏 56 / 侧栏 208 / 页边距 24）不在这里——它们只在 styles.css 的 --tp-metric-*
// 声明一次，TS 侧不再抄第二份（漂移由 theme.drift.test.ts 对着本文件的 metrics 对表）。
//
// 手抄棘轮（theme.tokens.test.ts）的计数口径不变：本文件里的 hex 都是「已被 sanction 的值」，
// 别处再写一份就计入手抄。新增 tag 组会让此前算「野色」的几个值（如 #D6E4FF）变成 Token——
// 那些字面量随本轮改版逐处改引 Token，棘轮基线按改版后的实测值重钉（只减不增仍然成立）。
import type { ThemeMode } from "./ui/themeMode";

export const tp = {
  primary: {
    // 2026-12-22 D700：主色对齐 MeterSphere 紫（在线站点实测 #783887，Element/Pro 紫）。
    // 九档同色相（h≈289）；100/300/400/500/600/700 直接取 MS 应用 CSS 的 hover-bg /
    // hover-border / disabled / hover-text / 常态 / 按下值，其余按同相补齐。
    // 500 只做图形底、不做字色（白底 4.76:1，选中底 4.2:1）——字色口径从 600 起。
    50: "#F5EEF6", 100: "#F2EBF3", 200: "#E4D7E7", 300: "#D7C3DB", 400: "#BC9CC3",
    500: "#93609F", 600: "#783887", 700: "#6C327A", 800: "#5A2765", 900: "#401B48",
  },
  func: {
    success: "#1D7257", successBg: "#EAF6F1",
    // success 自己的一套绿梯（与主色紫无关，改主色不许把它带成紫）：悬停/按下比常态更深。
    successHover: "#175A45", successActive: "#124636",
    processing: "#4C86E8", processingBg: "#EDF3FE",
    // warning/error 与 tag 组同值原则：浅底徽标文字要 ≥4.5，#D48806/#D3564F 在
    // 各自浅底上只有 2.6/3.5，字色一并下沉（bg 不变，色相不变）。
    warning: "#9A6404", warningBg: "#FDF4E3",
    error: "#B03A33", errorBg: "#FBEBEA",
    skip: "#8B8E94", skipBg: "#F2F3F4",
    notRun: "#C0C6CC",
    // 按下态字色（antd 的 colorXxxActive 一族）。浅色这三档是 antd 由浅色色板反推、
    // 实测过线的现值，写下来只为与深色成对（两套都必须有值，见 tpDark 的 func）：
    // antdTheme 直接引 token，就不必在主题文件里手抄 hex。
    infoActive: "#3665C2", warningActive: "#734500", errorActive: "#8A2321",
    // 悬停态字色（colorXxxTextHover / 文本按钮的 hover 字色）。antd 不钉就往**浅**走
    // （errorTextHover=#bd5e55 选中底 3.87、infoTextHover=#78aaf5 只有 2.14），
    // 浅底上「悬停即模糊」。浅色这一族现场重取：同相、比基色深一档、
    // 六张浅色表面上最差值仍 ≥4.5（error 6.22 / warning 5.80 / info 5.94）。
    // success 的悬停/按下用自己一套绿梯（func.successHover / successActive）——主色改紫
    // 之后 success 仍是绿，不再借 primary 梯度。
    // 深色方向相反（往亮走，error 7.60 / warning 9.47 / info 8.42）。
    infoHover: "#2E5AAE", warningHover: "#855402", errorHover: "#A3322B",
    // 实心 danger 按钮（Popconfirm「回收」那类 okButtonProps.danger）的字色：
    // 浅色白字压 #B03A33 = 6.0；深色底是提亮红 #F08B84，白字只有 2.41 → 换深墨红 7.30。
    onDanger: "#FFFFFF",
  },
  /**
   * 实心主按钮的底色（2026-12-22 D700：品牌紫，深浅两套同色相）。
   *
   * 2026-12-02 曾改中性深墨（#1C2B26），理由是不想让按钮像营销页 CTA。代价是：
   * 浅色主按钮近黑、深色主按钮薄荷绿，**同一个动作在切换主题时换了身份**，
   * 全站最大的一块颜色也不再属于产品。业主 2026-12-03 判定这读起来像 demo。
   * 现改为"品牌绿 + 一屏只用一次"：识别度回来了，克制感由使用频次保证，不靠去色。
   *
   * 对比度：浅色 #783887 压白字 7.74:1（AA 正文口径），hover 8.84、active 10.98；
   * 深色用提亮紫 #B685C0 + 深字 #08201A（5.77:1），hover 8.90、active 7.26。
   * 只覆盖 Button 组件 token，全局 colorPrimary（链接/选中）走 primary 梯度。
   */
  action: {
    primaryBg: "#783887", primaryBgHover: "#6C327A", primaryBgActive: "#5A2765",
  },
  // 功能域色（§11.6.3）：画布左边条/域标签都从这里取。
  // logic 与 skip 同值（#8B8E94）但**语义不同**——一个是「这是逻辑控件」，一个是「这步没跑」，
  // 所以分两个键而不是互相引用；改一个不该悄悄改掉另一个。
  domain: { api: "#5B8FF9", ui: "#9270CA", adb: "#47A861", logic: "#8B8E94", pilot: "#13A8A8" },
  code: { bg: "#151C24", border: "#2A343E", text: "#E7EBEE", subtle: "#94A2AE" },
  // text-3 两轮加深（#8A949E → #6B7680 → 现值）：表头/分组标题/描述都吃这个 token，
  // 原值在浅底只有 2.9:1。现值是按**最暗的常用底**反解的——layout #F1F4F6 与选中底
  // #F7F2F8 上都约 5.2，全 surface 过 4.5。
  // text-4 保持「禁用/极弱提示」不参与正文对比，但按 3:1 下限取值（#8B959F）。
  // 2026-12-03 产品化改版：2 压深（正文辅助）、3 退到元信息位、1 加深（标题更实），
  // 四档在浅底分别是 15.6 / 7.1 / 5.2 / 3.1，1↔2↔3 的间距肉眼可辨且都过 WCAG AA。
  text: { 1: "#1A222C", 2: "#47525E", 3: "#5C6772", 4: "#8B959F" },
  bg: {
    // 2026-12-04：layout 从 #F4F6F7 压到 #F1F4F6（对白 1.11）。压更狠会破一条硬约束：
    // func.warning(#9A6404) 在页面上要 ≥4.5，而 #EFF2F4 只有 4.45——页面底能压多深，
    // 是被状态色的对比度预算顶住的，不是审美。剩余的分离度由 borderStrong 与卡头带承担。
    // 2026-12-05：tableHead 从 #FAFBFB 提到 #F3F5F7。原值对白卡只有 1.04——表头带
    // 「画了但看不见」，28 个列表页的表头全靠一条 1.10 的线撑着（业主第二次指着环境页
    // 说「没个边框」时一并量到）。现在 1.09：够当一条带，又不至于把表头做成第二张卡。
    layout: "#F1F4F6", container: "#FFFFFF", elevated: "#FFFFFF", tableHead: "#F3F5F7",
    hover: "#F6F3F8", selected: "#F7F2F8",
    // 卡内分区底：比容器暗一档、与页面底几乎同亮度（对白 1.09 / 对页面底 1.01）。
    // 用在「一张卡里的一组指标 / 一组步骤 / 列表里的未选中占位」——替代那里的嵌套边框：
    // 卡内再画一圈 1px，一屏看过去就是双层相框（2026-12-04 在测试跟踪页实测到两组）。
    inset: "#F3F5F7",
  },
  /**
   * 模块树（2026-12-02 对齐 MeterSphere）：计数紫 + 行内动作蓝。
   *
   * 这两个色是「照 MS 复刻」的指定件：计数 #783887 是 MS 的报数色（D700 后恰与
   * primary[600] 同值），动作 #409EFF 是它的 Element 主蓝。计数虽同值仍单开一组
   * 语义 Token——它是模块树报数专用，不随主色梯度走——深色各提亮一档保证暗底对比。
   */
  tree: { count: "#783887", action: "#409EFF", rowBg: "#F5F7FA" },
  // 中性线按底反解：边框在**最深的容器底**（hover/selected 紫相底）上也 ≥1.3。
  // 2026-12-03：边框回到辅助角色（卡片靠表面差 + s1 阴影分层），线色整体收亮一档。
  // 2026-12-04 模块分隔审计：上面那句只对了一半。`border` 同时被卡片外框和输入框共用，
  // 收亮之后卡片压页面底（#F4F6F7）只有 1.11，一屏十几张卡读成一张纸——「很多地方没有边框」
  // 的真实成因不是没画线，是线看不见。于是拆成两级：
  //   · border      控件边（输入/按钮/下拉）：贴着字，够用即止；
  //   · borderStrong 模块边（卡片外框、左右分栏、卡头带）：对白 1.36、对页面底 1.21，
  //                 1px 就能读出来，不必再加阴影或加粗。
  // 卡内的分隔仍走 split（对白 1.09，只做「同一张卡里的一句话分隔」）。
  split: "#EDF1F3", border: "#E2E7EB", borderStrong: "#D6DEE4", borderHover: "#C9D2D9",
  mask: "rgba(31,40,51,.45)",
  /**
   * 状态徽标「浅底 + 深字 + 同相描边」（§11.6.2 的落地形态）。
   * 键名对齐 antd Tag 的预设色名：既有 35 处 `color="green"` 之类的调用点**不改**，
   * 由 styles.css 把 .ant-tag-<preset> 映射到这些值——改色相不再是全站扫一遍的机械改动。
   */
  tag: {
    green: { fg: "#1D7257", bg: "#EAF6F1", bd: "#C5DCD4" },
    cyan: { fg: "#0F7C7C", bg: "#E6F7F7", bd: "#BFDDDD" },
    blue: { fg: "#3568C9", bg: "#EDF3FE", bd: "#CAD7EF" },
    geekblue: { fg: "#3F5FD0", bg: "#EEF1FD", bd: "#CED4ED" },
    purple: { fg: "#7A55B5", bg: "#F3EEFB", bd: "#D9D0E9" },
    magenta: { fg: "#B03B8F", bg: "#FBEFF7", bd: "#E9CEE1" },
    gold: { fg: "#9A6404", bg: "#FDF4E3", bd: "#E9D6B5" },
    orange: { fg: "#9A4B00", bg: "#FDF0E3", bd: "#EBD1B9" },
    volcano: { fg: "#98362F", bg: "#FBEBEA", bd: "#EACCC9" },
    red: { fg: "#B03A33", bg: "#FBEBEA", bd: "#ECCBCA" },
    default: { fg: "#5F6B76", bg: "#F2F3F4", bd: "#D4D7D9" },
  },
  chart: ["#93609F", "#5B8FF9", "#9270CA", "#D48806", "#47A861", "#13A8A8", "#D3564F", "#8B8E94"],
  // 2026-12-02：把 system-ui / Segoe UI 提到最前。Windows 上原来的栈直接落到雅黑，
  // 英文与数字（IP、耗时、ID 全是它们）在 12–13px 下笔画糊成一团；Segoe UI 的数字
  // 更挺拔，中文仍由 PingFang / 鸿蒙 / 雅黑逐级回退，跨平台观感不变。
  font: "Inter, system-ui, -apple-system, Segoe UI, PingFang SC, HarmonyOS Sans SC, Microsoft YaHei, sans-serif",
  mono: "JetBrains Mono, Consolas, monospace",
  /** 图表图片导出的画布底：固定白底，不随深浅主题（导出物要能在任意文档底上读）。 */
  exportCanvasBg: "#ffffff",
  /** 圆角角色表（§11.6.6）：2 微标 / 4 标签 / 5 控件 / 6 卡片 / 8 浮层 / 10 大面 / 999 胶囊。
   *  2026-12-03 产品化改版：三档口径——控件 6 / 卡片 10 / 浮层 12。
   *  6px 是 Linear / Vercel 一类工具型产品的常见控件半径；卡片与浮层各抬一档拉开层次。 */
  radius: { xs: 2, sm: 4, md: 5, lg: 6, xl: 10, xxl: 12, pill: 999 },
  /** 字号阶梯（§11.6.6）：11 角标 / 12 辅助 / 13 表格控件 / 14 正文 / 16 区块 / 20 页标题 / 24 数值。
   *  2026-12-03：display 抬到 36（全站唯一锚点），新增 displaySm 28（主指标/详情关键数字）。
   *  原梯度到 24 为止，最高一档被卡片标题（16）与数字（20）挤在一起，整页没有"主锚点"。 */
  fontSize: { xs: 11, sm: 12, md: 13, base: 14, lg: 16, xl: 20, xxl: 24, displaySm: 28, display: 36 },
  /**
   * 间距阶梯：4 的倍数，只有四档。
   *
   * 为什么单独设一组：改版前同屏能凑齐 0/4/6/10/12/14/16/28 八种间距（Tabs 内 0、
   * antd content-holder 自带 12、Paragraph 默认 1em≈14、壳层 padding 4），
   * 观感就是「哪儿都在差一点点」。12 是唯一的「非 16 的常规档」——它服务
   * 筛选条/表单这类中等密度的行内间距；再细的 6/10 一律并进 8 或 12。
   */
  gap: { xs: 8, sm: 12, md: 16, lg: 24, xl: 32, xxl: 40, xxxl: 48 },
  shadow: {
    s1: "0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.04)",
    s2: "0 8px 24px rgba(16,24,40,.10), 0 2px 6px rgba(16,24,40,.05)",
    s3: "0 16px 40px rgba(16,24,40,.16)",
    // 深色卡片的顶部高光；浅色下为全透明（同一形状，深浅只换值）。
    inset: "inset 0 1px 0 rgba(255,255,255,0)",
  },
};

/**
 * 深色映射。与 tp **同形**：键一个不多一个不少（type 钉住），值按「深底浅字」重取。
 * 主色不动色相（MeterSphere 紫），只把可点击态提亮到 300/400 一档——深底上低序号对比不足。
 * 状态色同相提亮，保证与浅色主题「同一个绿/橙/红」的辨识不断档。
 */
// `typeof tp` 是刻意的同形约束：漏一个键/多一个键在这里编译不过，
// 不必等两套主题各自漂（值都比 as const 宽，字面量精度在这里没有用处）。
export const tpDark: typeof tp = {
  ...tp,
  // 主色梯度深色下整体反向：50–200 是**底**（选中/hover/浅面），300–700 是**前景**（链接/文字/描边）。
  // 不重映射的代价实测过两次：① styles.css 深色块里 --tp-primary-* 早已是反向梯度，TS 侧没跟着换
  // → 同一个 primary[50] 在 CSS 里是深墨绿、在 React 内联里是浅米绿；② antdTheme 里任何
  // colorPrimaryXxx: t.primary[n] 都把浅色底写回深色主题。值与 styles.css 深色块逐一对齐
  // （改一处必须同步另一处）；800/900 仍继承浅色——深色没有「更深的紫」可表达，梯度到 700 为止。
  primary: {
    ...tp.primary,
    50: "#2A1930", 100: "#3A2340", 200: "#4C2D55", 300: "#D2B0DA", 400: "#B685C0",
    500: "#C79ACE", 600: "#D5B0DC", 700: "#E5C8E9",
  },
  func: {
    success: "#5BC49C", successBg: "rgba(91,196,156,.14)",
    successHover: "#6FD3AC", successActive: "#8ADBB9",
    processing: "#7FA8F5", processingBg: "rgba(127,168,245,.14)",
    warning: "#E8B44A", warningBg: "rgba(232,180,74,.14)",
    error: "#F08B84", errorBg: "rgba(240,139,132,.14)",
    skip: "#9AA6AF", skipBg: "rgba(154,166,175,.12)",
    notRun: "#5A646C",
    // 按下态往**更亮**走（浅色往更深）：深底上降对比就是消失。antd 反推来的
    // #3A8C72/#C96865/#6184CF 在选中底 #2A1930 只有 3.75/4.09/4.13，不及 4.5。
    infoActive: "#6E97EE", warningActive: "#D9A63E", errorActive: "#E07A73",
    // 悬停同方向（往亮走，但不能盖过按下态）：antd 推来的 #FCBBB3/#FFE7A3/#D6E7FF
    // 虽然亮，却比按下态更浅——悬停比按下更强调，鼠标一按反而变暗，方向是反的。
    // 这三档卡在基色与按下态之间（选中底 7.60 / 9.47 / 8.42）。
    infoHover: "#A3C2F8", warningHover: "#F0C768", errorHover: "#F4A29C",
    // 深底的 danger 实心按钮是**亮红底**，白字只有 2.41：换深墨红才是实心按钮该有的读法。
    onDanger: "#2B1210",
  },
  domain: { api: "#7FA8F5", ui: "#BBA3E8", adb: "#6FC98A", logic: "#9AA6AF", pilot: "#4FC9C9" },
  // 深底上中性深墨（#1C2B26）与背景几乎同色，主按钮会「消失」：深色用提亮品牌紫。
  // 三档与全局 colorPrimary/Hover/Active 同值（深色梯度反向，300–500 是前景档）。
  action: {
    primaryBg: "#B685C0", primaryBgHover: "#D2B0DA", primaryBgActive: "#C79ACE",
  },
  code: { bg: "#0A0F13", border: "#1E282F", text: "#E7EBEE", subtle: "#8A98A3" },
  // 深色同理整体上提一档：原 text-2/3 在 #161C21 上只有 6.4 / 5.0，且 4 几乎不可见；
  // 深底上的灰字比浅底更容易「发虚」，这里统一往亮的一侧挪（3 与 2 拉开约 20 级）。
  text: { 1: "#E9EEF2", 2: "#B9C3CB", 3: "#97A3AE", 4: "#6B767F" },
  // 2026-12-02：底与卡原来只差 1.07（#0F1418 vs #161C21），卡片完全靠 1px 边框立起来，
  // 一屏十几张卡就是「一堆描边方块」。底再压一档、卡再抬一档，靠**底色差**分层，
  // 边框退回辅助角色——这是深色后台去塑料感最有效的一刀。
  bg: {
    // 2026-12-05：tableHead #182026 → #1B242B。原值对卡只有 1.05——浅色那边同一个角色是
    // 1.09，于是深色下「表头带 / 卡头带」两张皮：浅色看得出是一条带，深色看不出是带。
    // 1.10 是这条线在夜间的最低读数（与浅色对齐）。
    layout: "#0B0F13", container: "#141B21", elevated: "#1A232B", tableHead: "#1B242B",
    hover: "#1D262D", selected: "#2A1930",
    // 深色的卡内分区要**压暗**（浅色是压灰）：底 → 卡 → 卡内分区，一档比一档暗回页面底附近，
    // 于是「卡里的一组」既不属于页面底、也不像另一张卡。
    // 2026-12-05：#10161B 对卡只有 1.048，环境管理左栏那条「导航轨」在夜间几乎不存在，
    // 压到 #0C1216（对卡 1.085，与浅色 1.09 对齐）。
    inset: "#0C1216",
  },
  // 深色的 borderStrong 比 border 亮一档（对卡 1.72，对页面底 1.91）：深底上细线本来就吸光，
  // 与浅色同值等于模块边在夜间消失。
  split: "#232C34", border: "#2B353E", borderStrong: "#39434D", borderHover: "#3E4A54",
  mask: "rgba(4,8,10,.62)",
  // 模块树：MS 的计数紫/动作蓝在暗底上原值只有 2.3/2.9，提亮到与 Tag 紫同档。
  tree: { count: "#C9A6D8", action: "#7FA8F5", rowBg: "#212A31" },
  tag: {
    green: { fg: "#6FD3AC", bg: "#112A22", bd: "#1C3F33" },
    cyan: { fg: "#59D3D3", bg: "#0E2A2A", bd: "#173F3F" },
    blue: { fg: "#8AB0F2", bg: "#15233A", bd: "#253753" },
    geekblue: { fg: "#93A8F0", bg: "#1A2140", bd: "#2B3459" },
    purple: { fg: "#BBA3E8", bg: "#231B33", bd: "#382E4C" },
    magenta: { fg: "#E58FC8", bg: "#2B1626", bd: "#46283D" },
    gold: { fg: "#E8B44A", bg: "#2A2110", bd: "#423417" },
    orange: { fg: "#EE9A55", bg: "#2B1C10", bd: "#462E1A" },
    volcano: { fg: "#EF7F72", bg: "#2D1817", bd: "#4C2825" },
    red: { fg: "#F08B84", bg: "#2C1716", bd: "#492826" },
    default: { fg: "#9AA6AF", bg: "#1E262C", bd: "#30393F" },
  },
  shadow: {
    s1: "0 1px 3px rgba(0,0,0,.40)",
    s2: "0 12px 32px rgba(0,0,0,.55)",
    s3: "0 20px 48px rgba(0,0,0,.60)",
    inset: "inset 0 1px 0 rgba(255,255,255,.05)",
  },
  exportCanvasBg: "#ffffff",
};

/**
 * 结构尺寸（单数真相）。CSS 侧以 `--tp-metric-*` 声明（kebab-case），
 * theme.drift.test.ts 逐项对表——改顶栏高度只改这里，样式表跟着走。
 */
// D709（2026-12-22）：壳层对齐 MeterSphere 3.2.9 实采（AUDIT-SHELL.md §1）——
// 顶栏 44px、侧栏展开 150 / 折叠 44。三处同源：这里、styles.css 的 --tp-metric-*、
// theme.drift.test.ts 的断言，改哪一处都要一起改。
export const metrics = {
  topbarH: 44,
  siderW: 150,
  siderCollapsedW: 44,
  // 2026-12-08 业主：宽屏两侧空白太多 → 页边距 24 收回 16（原 2026-12-03 曾 16→24）。
  pagePad: 16,
  // 32 是工具型后台的通行控件高（原 30 与 13px 表格正文成比例，但按钮偏薄、点按框太小）。
  controlH: 32,
  // 细滚动条的轨道宽：scrollbar-gutter:stable 常驻的槽等宽。页根用负 margin 把槽推回
  // .tp-content 的 padding 区，正文左右仍是同一个 pagePad，右缘不再多出一条空白。
  scrollbarW: 10,
  /**
   * 主从页的左栏宽与列间距（2026-12-04 模块分隔审计）。
   *
   * 审计实测：接口/场景/元素库/UI 用例/ADB 用例 288、测试计划 288+12、功能用例 240+12、
   * 用例评审 288+16、数据集 440。同一个「左树 + 右表」长出了三种列宽两种间距，换页时
   * 表格的起始 x 会跳 24~48px——这是"排版歪"里最容易被归因成"没对齐"的一类。
   * 现在只留一个值：**列宽 288 / 间距 16**（288 是能放下「模块名 + 计数 + 展开箭头」的
   * 最小宽度，再窄长模块名就要省略三次）。数据集那种更宽的主列表另算，它不是树。
   */
  asideW: 288,
  colGap: 16,
};

export function tokensFor(mode: ThemeMode): typeof tp {
  return mode === "dark" ? tpDark : tp;
}

/**
 * DOM 内联样式用的**变量形态**：键与 tp 完全一致，值是 `var(--tp-…)`。
 *
 * 为什么需要两份：tp 是具体 hex，深色下不会变——组件把它写进 `style` 就永远显示
 * 浅色主题的颜色（暗底黑字、白卡片）。而 ECharts / 画布导出这类要把颜色交给
 * 第三方渲染器的地方又必须拿到**具体值**（canvas 不认 CSS 变量）。
 * 于是约定：
 *   · React 的 style/className 场景 → `tpv.*`（跟随主题切换）
 *   · 图表配置、需要算术的颜色 → `tp.*` / `tokensFor(mode).*`（具体值）
 * 代码块（tp.code）是刻意的深底，浅色主题下也深，不参与此约定。
 */
export const tpv = {
  primary: {
    50: "var(--tp-primary-50)", 100: "var(--tp-primary-100)", 200: "var(--tp-primary-200)",
    300: "var(--tp-primary-300)", 400: "var(--tp-primary-400)", 500: "var(--tp-primary-500)",
    600: "var(--tp-primary-600)", 700: "var(--tp-primary-700)", 800: "var(--tp-primary-800)",
    900: "var(--tp-primary-900)",
  },
  func: {
    success: "var(--tp-func-success)", successBg: "var(--tp-tag-green-bg)",
    successHover: "var(--tp-func-success-hover)", successActive: "var(--tp-func-success-active)",
    processing: "var(--tp-func-processing)", processingBg: "var(--tp-tag-blue-bg)",
    warning: "var(--tp-func-warning)", warningBg: "var(--tp-tag-gold-bg)",
    error: "var(--tp-func-error)", errorBg: "var(--tp-tag-red-bg)",
    skip: "var(--tp-text-3)", skipBg: "var(--tp-bg-hover)",
    notRun: "var(--tp-text-4)",
  },
  domain: {
    api: "var(--tp-domain-api)", ui: "var(--tp-domain-ui)", adb: "var(--tp-domain-adb)",
    logic: "var(--tp-domain-logic)", pilot: "var(--tp-domain-pilot)",
  },
  text: { 1: "var(--tp-text-1)", 2: "var(--tp-text-2)", 3: "var(--tp-text-3)", 4: "var(--tp-text-4)" },
  bg: {
    layout: "var(--tp-bg-layout)", container: "var(--tp-bg-container)", elevated: "var(--tp-bg-elevated)",
    tableHead: "var(--tp-bg-table-head)", hover: "var(--tp-bg-hover)", selected: "var(--tp-bg-selected)",
    inset: "var(--tp-bg-inset)",
  },
  // Tag 三段色的变量形态：键与 tp.tag 完全一致（11 预设 × fg/bg/bd）。
  // 缺这一组时想用 Tag 色的地方只能引 tp.tag.*——那是浅色的具体值，深色下浅粉底压近白字。
  tag: {
    green: { fg: "var(--tp-tag-green-fg)", bg: "var(--tp-tag-green-bg)", bd: "var(--tp-tag-green-bd)" },
    cyan: { fg: "var(--tp-tag-cyan-fg)", bg: "var(--tp-tag-cyan-bg)", bd: "var(--tp-tag-cyan-bd)" },
    blue: { fg: "var(--tp-tag-blue-fg)", bg: "var(--tp-tag-blue-bg)", bd: "var(--tp-tag-blue-bd)" },
    geekblue: { fg: "var(--tp-tag-geekblue-fg)", bg: "var(--tp-tag-geekblue-bg)", bd: "var(--tp-tag-geekblue-bd)" },
    purple: { fg: "var(--tp-tag-purple-fg)", bg: "var(--tp-tag-purple-bg)", bd: "var(--tp-tag-purple-bd)" },
    magenta: { fg: "var(--tp-tag-magenta-fg)", bg: "var(--tp-tag-magenta-bg)", bd: "var(--tp-tag-magenta-bd)" },
    gold: { fg: "var(--tp-tag-gold-fg)", bg: "var(--tp-tag-gold-bg)", bd: "var(--tp-tag-gold-bd)" },
    orange: { fg: "var(--tp-tag-orange-fg)", bg: "var(--tp-tag-orange-bg)", bd: "var(--tp-tag-orange-bd)" },
    volcano: { fg: "var(--tp-tag-volcano-fg)", bg: "var(--tp-tag-volcano-bg)", bd: "var(--tp-tag-volcano-bd)" },
    red: { fg: "var(--tp-tag-red-fg)", bg: "var(--tp-tag-red-bg)", bd: "var(--tp-tag-red-bd)" },
    default: { fg: "var(--tp-tag-default-fg)", bg: "var(--tp-tag-default-bg)", bd: "var(--tp-tag-default-bd)" },
  },
  split: "var(--tp-split)", border: "var(--tp-border)", borderStrong: "var(--tp-border-strong)",
  borderHover: "var(--tp-border-hover)", mask: "var(--tp-mask)",
  radius: tp.radius,
  fontSize: tp.fontSize,
  gap: tp.gap,
  shadow: {
    s1: "var(--tp-shadow-s1)", s2: "var(--tp-shadow-s2)", s3: "var(--tp-shadow-s3)",
  },
} as const;

/**
 * HTTP 方法徽标色（§11.6.3「HTTP 方法」行）——唯一一份，`api.tsx` 与 `ImportWizard.tsx`
 * 此前各抄一份一模一样的表。值是 antd Tag 预设色名而不是 hex：换成 hex 属于观感改动，
 * 已登记为 1G 计划 D48-c 待业主裁——**这里只做去重，不改色相**（色相现由 tag 组统一校准）。
 */
export const METHOD_TAG: Record<string, string> = {
  GET: "green", POST: "blue", PUT: "orange", DELETE: "red", PATCH: "purple",
};
