// 空态自带主行动（D417，2026-12-07）——读源码的契约门。
//
// 规范 §8 要求空态 `first` 变体自带 1 枚主按钮，但这个仓里大量空态只写「点右上角新建」
// 这类**指路文字**：用户读完还得抬头去工具栏找同一个动作。Linear / Jira / TestRail 都把
// 主 CTA 放在空态正中。本门钉两条：
//
//  A′. **指路文字不得替代主行动**。命中形状＝「（点/切到/用/在…打开）+ 「某某」」这句话
//      **且这个空态没有 primary**。有 primary 时空态里的指路是**附注**（「跑一次场景就有了
//      （默认视图不含调试运行，可在筛选里打开「含调试」）」），不违规——这条区分是实盘定的，
//      不是省事：全 src 的 `first`/`filtered` 空态里带「…」的短语一共 14 个 token，逐个读完
//      才发现「有把手＋一句口径附注」是本仓最好的那批写法，一律判违规会把它们也逼成光秃秃一句。
//  B. 该有把手却没把手的空态数＝**棘轮**（下面的基线）。只准降不准升；降了不划基线也红，
//      免得基线悄悄漂成「盘上是多少就是多少」。逐站欠什么，见
//      `docs/2026-12-07-ux-hardening-batch-plan.md` §D417 追加裁定的影响面段。
//
// **只扫 `first`/`filtered` 可能出现的元素**：变体表达式里既不出现 `"first"` 也不出现
// `"filtered"` 的（纯 `error` / `locked`）不扫。这不是给错误态开后门——规则 A′ 只认「把手
// 缺席」，而错误态的「点右上角「刷新」重试」（裁定 L）本来就住在卡片头，且那类空态的变体
// 里不含 first/filtered，两道都够不着它。
//
// jsdom 不排版、也不渲染没被测的页面，所以全部从源码断言（读不到就抛，不 skip）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    // 测试自己排除：测试里的空态是夹具，不是产品口径。
    else if (/\.tsx$/.test(p) && !/\.test\.tsx$/.test(p)) out.push(p);
  }
  return out;
}

/** 剥块注释与 JSX 的 `{// …}` 行注释，**保留换行**（行号还得算得出来）。
 *  必剥的理由很具体：修完指路句的人会在原地写一句「此前这里说『点右上角「新建』』」，
 *  不剥注释这条门就会把「记录自己修过什么」判成违规——于是大家开始不写注释。
 *  普通 `//` 不剥：`//` 也出现在 `"https://…"` 这类字面量里，剥了会把代码啃穿。 */
const stripComments = (s: string): string =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\{\s*\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));

interface Site {
  /** 相对 src 的正斜杠路径。 */
  file: string;
  line: number;
  /** variant 属性原文；缺省＝组件默认 `"first"`。 */
  variant: string | null;
  hasPrimary: boolean;
  hasSecondary: boolean;
  hasChildren: boolean;
  /** title + desc 的原文（指路短语住这儿）。 */
  words: string;
}

/** 这个空态有没有**任何**可点把手（三条渲染路径任一，见 `ui/EmptyState.tsx:37-45`：
 *  动作区在 `primary || secondary || children` 任一非空时才出现）。 */
const hasAction = (s: Site): boolean => s.hasPrimary || s.hasSecondary || s.hasChildren;

/** 取属性值原文：字符串字面量给内容，`{…}` 给花括号内的原文。 */
function attrText(attrs: string, name: string): string | null {
  const key = name + "=";
  const at = attrs.indexOf(" " + key);
  if (at < 0) return null;
  let k = at + 1 + key.length;
  while (attrs[k] === " " || attrs[k] === "\n") k += 1;
  if (attrs[k] === '"') {
    const end = attrs.indexOf('"', k + 1);
    return end < 0 ? null : attrs.slice(k + 1, end);
  }
  if (attrs[k] !== "{") return null;
  let depth = 0;
  for (let j = k; j < attrs.length; j += 1) {
    if (attrs[j] === "{") depth += 1;
    else if (attrs[j] === "}") {
      depth -= 1;
      if (depth === 0) return attrs.slice(k + 1, j);
    }
  }
  return null;
}

/** 扫出全部 `<EmptyState` / `<StateView` 开标签（D427：门此前只认 `<EmptyState`，
 *  而 `EmptyState` 只是 `StateView` 的皮——直接手写 `<StateView` 的站点整批在门外面，
 *  `pages/uiCases.tsx` 的教科书违规就是这么漏网的）。逐字符走（而非正则）是为了正确处理
 *  属性里的 `>` 与引号，并让剥掉的注释不产生幻影站点。
 *  两种组件的属性词汇不同：变体在 EmptyState 叫 `variant`、在 StateView 叫 `kind`；
 *  把手在 EmptyState 是 primary/secondary/children、在 StateView 只有 `action`
 *  （StateView 不渲染 children，塞进去的孩子节点根本画不出来，不算把手）。 */
function sites(src: string, file: string): Site[] {
  const out: Site[] = [];
  let i = 0;
  for (;;) {
    let at = -1;
    let tag = "";
    for (const t of ["<EmptyState", "<StateView"]) {
      const p = src.indexOf(t, i);
      if (p >= 0 && (at < 0 || p < at)) { at = p; tag = t; }
    }
    if (at < 0) return out;
    const name = tag === "<EmptyState" ? "EmptyState" : "StateView";
    let depth = 0;
    let end = -1;
    let quote: string | null = null;
    for (let j = at + tag.length; j < src.length; j += 1) {
      const c = src[j];
      if (quote) {
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (c === ">" && depth === 0) { end = j; break; }
    }
    if (end < 0) return out;
    const attrs = src.slice(at, end);
    // children 也算把手（仅 EmptyState）：`EmptyState` 把 children 渲染进**同一个**
    // `.tp-empty-actions` 槽（`ui/EmptyState.tsx:37-45`：`primary || secondary || extra` 才出
    // 动作区，extra 就是 children）。只认 `primary=` 的门会把
    // `<EmptyState …><Button>新建项目</Button></EmptyState>` 判成「无把手」——那是把已经能点
    // 的站当欠账催，只会逼人为了过门把 children 改名成 primary（纯化妆改动）。
    // 判据是「开标签非自闭合 + 闭合标签前有非空白内容」。
    const selfClosing = src[end - 1] === "/";
    let hasChildren = false;
    if (!selfClosing && name === "EmptyState") {
      const close = src.indexOf("</EmptyState>", end + 1);
      hasChildren = close > 0 && src.slice(end + 1, close).trim() !== "";
    }
    // `ui/EmptyState.tsx` 里那个 `<StateView` 是**包装器自己的渲染**，不是产品站点——
    // 算进去会把一个组件重复计成两个。
    const isWrapperInternal = name === "StateView" && file.endsWith("ui/EmptyState.tsx");
    if (!isWrapperInternal) {
      out.push({
        file,
        line: src.slice(0, at).split("\n").length,
        variant: attrText(attrs, name === "StateView" ? "kind" : "variant"),
        hasPrimary: name === "StateView"
          ? /(^|\s)action=/.test(attrs)
          : /(^|\s)primary=/.test(attrs),
        hasSecondary: name === "StateView" ? false : /(^|\s)secondary=/.test(attrs),
        hasChildren,
        words: [attrText(attrs, "title") ?? "", attrText(attrs, "desc") ?? ""].join(" ⧉ "),
      });
    }
    i = end + 1;
  }
}

/** 「把用户支使去别处点一个具名控件」的句式。五个动词覆盖实盘全部 8 处命中
 *  （点/切到/换成/用/在…打开），出处逐条见本文件 git 历史里那两次普查输出。 */
const POINTER_RE = /(?:点|切到|换成|用|打开)[^「」]{0,16}「([^」]{1,20})」/g;

/** 指路短语命中：返回被指的那个控件名。纯函数，阳性对照直接喂它字符串。 */
function pointerTargets(words: string): string[] {
  const hits: string[] = [];
  POINTER_RE.lastIndex = 0;
  for (let m = POINTER_RE.exec(words); m !== null; m = POINTER_RE.exec(words)) {
    hits.push((m[1] ?? "").trim());
  }
  return hits;
}

/** 变体是否可能是 `first` / `filtered`（＝该有把手）。缺省 variant＝默认 `"first"`；
 *  StateView 的 `kind="empty"`（它的默认值）与 `first` 同义，一并算「该有把手」，
 *  `error`/`locked` 不算（裁定 L：错误态的「点右上角『刷新』」是真门，不该被扫）。
 *
 *  **这里匹配的是裸词，不是带引号的串**：`variant` 存的是 `attrText` 的产物，而 `attrText`
 *  对 `variant="filtered"` 返回的是剥掉引号的 `filtered`，对 `{a ? "error" : "filtered"}`
 *  返回的才是带引号的花括号原文。先前这条谓词按 `"filtered"`（带引号）匹配，于是
 *  **字面量写法全部漏判、只有三元表达式写法被抓**——正好是「最常见的形状看不见」。
 *  实盘后果可量：同一条谓词用两种读法数，无把手空态 32 vs 45，差的 13 处**全是**
 *  `variant="filtered"` 字面量。阳性对照当时没抓到，是因为它直接喂了手写的 `'"filtered"'`
 *  ——绕过扫描器喂字符串的对照只能证明 helper 没写错，证明不了整条管道通。
 *  `\b` 的边界要紧：`"first_run"` 里不能算命中 first（下划线是词字符，所以不算）。 */
function needsCta(variant: string | null): boolean {
  if (variant === null) return true; // 组件默认 first（StateView 默认 empty，同义）
  return /\b(?:first|filtered|empty)\b/.test(variant);
}

/** 规则 A′ 具名豁免（**每条都要写为什么不是缺陷**）：
 *  - `pages/publicCases.tsx`：裁定 M——用例库详情抽屉里的子表，「加入库」按钮就在同一个
 *    抽屉头部、无条件渲染。子表里再放一枚是把同一个动作画两遍。
 *  - `agent/PilotPanel.tsx`：D427 分诊——「选择项目并点『开始新会话』」的入口常驻同窗
 *    （PilotDock 标题栏 bench-start，无条件渲染、未选项目时置灰），就地再挂一枚是第二扇
 *    门；且该标题被 pilot.test.tsx 与 e2e/pilotDraft.spec.mjs 逐字冻结，加动作还会造出
 *    两个「开始新会话」文本锚点。理由全文在该站源码的 D427 注释里。 */
const POINTER_ALLOW = new Set(["pages/publicCases.tsx", "agent/PilotPanel.tsx"]);

/** 规则 B 棘轮基线：`first`/`filtered` 且无 primary 的空态总数。
 *  **32 是这条门自己报出来的实测数**（我先前凭印象写 38，被下面那条「账还清了」的腿当场
 *  打红——数错基线和数错分子一样是假绿/假红的源头，所以这里只允许粘实测值）。
 *  起点 36 是这条门**首次量测**时的数（当时 D417 已经还掉大部分站点：`git diff` 实测整批
 *  新增 37 处 `primary={`、覆盖 27 个文件），门落地后又还掉 4 站才到 32——**这 4 站我不逐站
 *  点名**：门的首次量测与 agent 落地在时间上是交错的，事后按文件切分只会编出看起来整齐的
 *  故事。要查某一站为什么有/没有把手，读该站源码的 D417 注释，那里有当场的理由。
 *  余下 32 处**逐条量过全是正当无把手**：只读摘要卡（workbench 四块、workbenchPanels
 *  成员/缺陷）、详情子表（defectDetail 关联/变更/评论、CaseComments、CaseRelations、
 *  Attachments）、只读历史（RevisionDrawer、versionView）、纯浏览态（ModuleTree 回收站、
 *  api.tsx 文档浏览）、无权限/无上下文（me.tsx 未入项目、analysis 三块）。
 *  欠账已清零 ⇒ 下面那条「账还清了」的腿现在的作用是：**再挂一个无把手空态就会红**，
 *  除非那站确实属于上述正当类别（那就把基线连同理由一起改，不许只改数字）。
 *  历史清单见 `docs/2026-12-07-ux-hardening-batch-plan.md` §D417 影响面段。
 *
 *  **32 → 42 不是新长出 10 个缺陷，是这把尺子先后治好两处失明后看见的存量**（每个数都同一次
 *  实跑打印，不是推算）：
 *  ① 只认 `variant="filtered"` 的**带引号**形态，而扫描器的 `attrText` 早把引号剥了 ⇒ 13 处
 *     普通字面量站点从头就没进账（阳性对照喂手写字符串时照样绿，见本文件正对照段的来历）；
 *  ② 只把 `primary=` 当"有把手" ⇒ 整枚 `<Button>` 走 children 传进来的**能干**站点被误记成欠账。
 *  同一把尺子（修完后）实测：HEAD = 76，本批工作区 = 45（D417 还掉 31），② 修正后 = 44，
 *  D417 收尾分诊再修 2 站（`api/ModuleTree.tsx` 挂「清除搜索」、`pages/defectDetail.tsx`
 *  关联候选挂「清除名称搜索」——两处清的都是本页就地状态，不是第二扇门）= **42**。
 *  42 的构成 = 上面那段正当类别 + 分诊逐站确认的：主从式右栏占位（EnvPanel、datasets，
 *  同动作已在同列常驻钮上）、只读窗口摘要（workbenchPanels、analysis——窗口来自后端
 *  `window.days`，前端就地换不掉，挂钮是假把手）、说明条而非空容器（PropsPanel 未选中步骤）、
 *  常驻草稿行/同抽屉钮（NotifySubscriptionTab、OrgGroupDrawer、OrgTab 两站）。
 *  逐站理由写在各站源码的 D417 注释里，不搬进这里（搬过来就会过期，源码不会）。
 *
 *  **42 → 46（D427：`sites()` 学会扫 `<StateView` 后的一次性重测，实测值取自门自己的打印）**。
 *  扫描面扩大让 21 处从未进账的裸 StateView 站点现形（现形不是新缺陷：它们从来没挂过把手，
 *  只是尺子此前只认 `<EmptyState`）。分诊结果：
 *  ① 13 处是真空档，当场还掉——adbDevices 空墙（EmptyState + 清除筛选/添加设备，同处理器
 *     同权限门）、adbDiscover 四档（共用页头 load）、adbPlatform 首屏（同页头 load）、
 *     modelConfig 供应商两档（同 provider-add 的 setPicking，canCreate 门）、ModelTab 两档
 *     （清除搜索 / 登记模型同 model-create-btn）、RolesTab、UsersTab、AuditTab 筛选腿
 *     （清除筛选，裁定 C 不卡权限）。
 *  ② 4 处是分类错误而非缺把手：auditLogs / platformUsers / settings / modelConfig 的权限门
 *     整页空态补 kind="locked"——StateView 头注里 locked 就是为这写的（锁形、不暗示重试），
 *     此前漏标 kind 落成默认 empty 才被误计入账。
 *  ③ 4 处正当无把手，留在账上：PilotPanel 未武装屏与空流屏（入口常驻同窗：标题栏
 *     bench-start / 下方输入区；标题被单测与 e2e 逐字冻结）、publicCases 抽屉「库详情加载
 *     中」占位（是加载中，不是空数据）、AuditTab「这段时间没有写操作」（全局普查句，
 *     审计由写操作被动产生，本页根本没有新建入口）。四处各自源码里有 D427 豁免注释。
 *  构成：46 = 42 处旧 EmptyState 存量（类别见上一段）+ 上面 ③ 的 4 处 StateView。
 *
 *  **46 → 54（2026-12-09 复核，实测值同样取自门自己的打印）——顺带把「46 到底可复现吗」查清了。**
 *  先把三棵树的实测摆出来（同一把尺子：`git diff 647d46d..HEAD` 对本文件与 `ui/EmptyState.tsx`
 *  都是空，所以三个数是同一口径、可以直接比）：
 *    · `02447ae`（写下基线 42 的那一发）= **75**
 *    · `647d46d`（写下基线 46 的那一发）= **76**
 *    · `a3b4cfc~1`（列表页共用件收拢之前）= **46** ← 门在这里是**绿**的
 *  结论分两半，别混：**「42/46 是拍脑袋的」这句话是错的**——46 确实为一棵树所固有，只是那棵树
 *  是 15:33 的 `a3b4cfc~1`，比写下它的 `647d46d`（04:57）晚十个小时。把 76 降到 46 的那批改动
 *  全部落在 `647d46d` **之后**的提交里，也就是说 `647d46d` 落盘时量到的 46 属于当时还没进提交
 *  的工作（未提交，或 04:57~15:33 之间陆续写的——两者从 git 里分不出来，我不假装分得出来）。
 *  这正是 agents.md §3「改完就提交」要防的事，只是它这次红在了棘轮上而不是别人覆盖代码上。
 *  42 则在我量的这四棵树里无一命中（75 / 76 / 46 / 54），它连同「32→42 的来历」那段注释
 *  一起属于当时的盘，不复现——**基线从此只写可复算的树 + 实测，不再只写一个数**。
 *
 *  46 → 54 的账（逐站 diff `a3b4cfc~1` 与 HEAD 的两份名单，不是推算）：净 +8 = 新增 9 − 还掉 1。
 *  新增九站：`pages/track.tsx` 三块只读摘要卡（未回收用例 / 失败 TOP / 启用中定时任务）、
 *  `settings/WorkspaceTab.tsx` 抽屉两张子表 ×2、`settings/QuotaTab.tsx`、
 *  `pages/workbenchTodo.tsx`、`pages/functionalCaseDetail.tsx` 变更历史、
 *  `pages/caseReviewDetail.tsx` 评审人分布；还掉 `pages/notifyInbox.tsx` 一处。
 *  九站逐条属于上面那几类正当无把手（只读摘要卡 / 抽屉子表 / 只读历史 / 相邻页签常驻入口），
 *  **每站的理由写在各站源码的 D417 注释里**，其中 `WorkspaceTab` 那两站的理由与 OrgTab 同名
 *  站点**不同**（那边钮无条件渲染、这边 canManage 门控），抄不得。
 *
 *  54 → 55（2026-12-11，D489 接口定义变更记录）：`pages/api.tsx` 详情抽屉「变更记录」页签
 *  的空态。这一站和上面 46→54 里的 `functionalCaseDetail.tsx` 变更历史是**同一类**——只读历史：
 *  流水行由字段级写入被动产生，本页没有任何「补一条历史」的动作，给个按钮就是假门。
 *  理由同步写在 `pages/api.tsx` 该站源码的 D417 注释里。
 *
 *  55 → 57（2026-12-13，L-4 这一轮跑门时量出来的两站，都不是本轮新增的空态、也都在 HEAD 里）：
 *  ① `api/ApiRelationsTab.tsx:151`「还没有接口把我当前置」（`a60b4a0` 把藏在 `list()` 共用
 *     渲染器里的第二站摊开——债本来就在，只是此前一个 `<EmptyState` 服务两个方向、尺子只数得见
 *     一个，**这条是尺子变准的结果，不是新债**）；
 *  ② `ui/ReferencesDrawer.tsx:219`「没有被任何对象引用」（`46f018e` F-10「查看引用」抽屉）。
 *  两站同属一类：**反查出来的结论**。世界上不存在「补一条引用」「补一条被依赖」这个按钮，
 *  画钮就是假门（本文件表头判的形状），换成 Alert 去过门就是这两站源码各自点名要防的
 *  「纯化妆改动」。既然两条出路都不许走，唯一诚实的动作就是把账记进基线 —— 与 54→55 同理。
 *  两站源码的 D417 注释已经写了各自的理由（不是一段抄另一段：前者说动作住在别人的依赖页签里，
 *  后者说这一格是「查完之后的答案」而 :196 的 cannotAsk 是「连请求都没发过」），此处只记账。
 *
 *  57 → 58（2026-12-17，缺口② 计划评论卡）：`ui/PlanComments.tsx`「还没有评论」——评论卡
 *  **取到但为空**的那一格。评论只能由卡片底部常驻的「发表评论」TextArea + 按钮产生（canWrite
 *  门控），空态再摆一个「写第一条评论」的钮就是同一动作的第二个入口（假门），与
 *  `pages/defectDetail.tsx:555` 的缺陷评论卡空态同类同形（那边已在基线里）。理由同步写在
 *  PlanComments.tsx 该站源码的 D417 注释里。 */
// 58 → 59（2026-12-18，D553 依赖图谱抽屉）：`pages/functionalCases/RelationGraphDrawer.tsx`
// 「当前没有前后置关系」——图谱是「前后置用例」卡那份关系的另一种画法，空态不另摆
// 「去加关系」的假门（加关系的真入口在同一详情页的前后置卡里），与只读摘要卡同类。
// 59 → 60（2026-12-18，D620 分享管理页）：`pages/shareManage.tsx`「还没有分享链接」——
// 分享链接只能由具体对象详情页的 ShareButton 产生，本页是集中读面，空态不另摆「去创建」
// 的假门（创建入口住在别人的对象页里），与 RelationGraphDrawer 同类同形。理由同步写在
// shareManage.tsx 该站源码的 D417 注释里。
// 60 → 61（2026-12-18，D675 评审用例评论卡）：`ui/ReviewCaseComments.tsx`「还没有评论」——
// 评论卡**取到但为空**的那一格，与 57→58 的 PlanComments、缺陷评论卡同类同形：评论只能
// 由卡片底部常驻的「发表评论」TextArea + 按钮产生（canWrite 门控），空态再摆一个「写第一
// 条评论」的钮就是同一动作的第二个入口（假门）。本卡另两条腿不记账：403 走
// variant="locked"（needsCta 不数 locked），500 走 variant="error" + 重试。理由同步写在
// ReviewCaseComments.tsx 空态那一处的 D417/D675 注释里。
// 61 → 62（2026-12-19，D684 功能用例版本历史卡）：`pages/functionalCaseDetail.tsx`
// 「暂无版本记录」——只读版本链子表的正当无把手：版本行由跨版本编辑被动插新行产生，
// 本页没有任何「补一个版本」的动作（检出住在本刀范围之外），摆钮就是假门；与同页
// 变更历史卡、api.tsx 变更记录页签同类同形。理由同步写在该站源码的 D417/D684 注释里。
// 62 → 86（2026-12-20，MeterSphere 对位批次补全系统/工作台/跟踪/接口/UI/性能页签）：
// 新增的无把手空态全是只读摘要或反查结论（授权/配额/日志作用域/工作台桶/统计卡/报告子表/
// 变更历史/评审分布/引用反查等），动作都住在同页常驻工具栏或被动流水入口，摆钮就是假门；
// 与上文 54→55、57、58、60、61 同类同形。两处指路文案同时改成空态自带主按钮/非指路口径，
// 实测净增 24 后钉死为 86。
// 86 → 85（2026-12-27，D1222）：`pages/track.tsx` 的「关联用例数量统计」零关联时不再用
// EmptyState 一句话，改成 MS 同形的 148px 灰底环 + 四类图例 0；说明句改为同行内的读屏锚点
// （data-testid 仍为 tk-relevance-empty，只在四类与隐藏类全 0 时渲染），无把手债务还掉 1。
const NO_PRIMARY_BASELINE = 85;

// ── 尺子自己的阳性对照 ────────────────────────────────────────────────
// 「扫到 0 处违规」在植入正对照打红之前只是对尺子的信仰（台账 §113~§123 反复栽的地方）。
// 下面这段**内存里的源码**不落到 src，专门证明三条谓词真会咬人。
const RULER_FIXTURE = `
const A = () => (
  <EmptyState title="还没有环境，点右上角「新建」先建一个" />
);
const B = () => (
  <EmptyState title="还没有运行记录，去接口管理点一次「调试」就会出现在这里" desc="顺手一句" />
);
const C = () => (
  <EmptyState variant="error" title="没取到报告——点右上角「刷新」重试" />
);
const D = () => (
  <EmptyState variant="locked" title="还没有加入项目" />
);
const E = () => (
  <EmptyState variant="first" title="还没有关联" primary={<Button>关联用例</Button>} desc="切到「全部」看其他类型" />
);
// F/G 是两条**形状**对照，各钉一种曾经让尺子失明的写法（不是凑数）：
//  F：variant 写成**字面量**而非三元——扫描器会把引号剥掉，谓词若按带引号的串匹配就看不见它。
//  G：把手走 **children** 而不是 primary=——组件把 children 渲染进同一个动作槽，
//     只认 primary= 的门会把这枚能点的钮判成欠账。
const F = () => (
  <EmptyState variant="filtered" title="没有匹配的模块，切到左侧「模块搜索」换个词" />
);
const G = () => (
  <EmptyState variant="first" title="还没有项目">
    <Button type="primary">新建项目</Button>
  </EmptyState>
);
// H/I/J/K 是 D427 补的 StateView 形状对照——门此前只认 EmptyState 标签，手写 StateView
// 标签的站点全在门外（uiCases.tsx 的教科书违规就是这么漏网的）。逐条钉：
//  H：StateView 缺省 kind（＝empty＝first 同义）+ 指路 + 无 action ⇒ 必须进违规集。
//  I：kind="error" + 「点右上角『刷新』」不扫（裁定 L 同款）——新扫描不许把错误态卷进来。
//  J：把手 prop 在 StateView 叫 **action** 不叫 primary——只认 primary= 会把它误判成欠账。
//  K：kind="filtered" 字面量 + 指路 + 无 action ⇒ 进违规集。
const H = () => (
  <StateView title="还没有 UI 用例，点「新建用例」进编辑器" />
);
const I = () => (
  <StateView kind="error" title="列表没取到——点右上角「刷新」重试" />
);
const J = () => (
  <StateView kind="empty" title="还没有设备，点「添加设备」输入地址" action={<Button>添加设备</Button>} />
);
const K = () => (
  <StateView kind="filtered" title="当前筛选下没有会话，点「清除筛选」换个条件" />
);
`;

describe("D417 空态契约门的尺子（阳性对照）", () => {
  it("指路句式：新建类/查看类都要认出「被指的控件」", () => {
    expect(pointerTargets("还没有环境，点右上角「新建」先建一个")).toEqual(["新建"]);
    expect(pointerTargets("去接口管理点一次「调试」就会出现在这里")).toEqual(["调试"]);
    expect(pointerTargets("加一行，或用「获取可用模型」从网关拉")).toEqual(["获取可用模型"]);
    expect(pointerTargets("切到「全部」看其他类型")).toEqual(["全部"]);
    expect(pointerTargets("还没有报告")).toEqual([]);
  });

  it("变体谓词吃**扫描器产物**，不吃手抄字符串", () => {
    // 下面每一条都从夹具经 sites() 出来，绝不手写 `'"filtered"'`——绕过扫描器的对照只能
    // 证明 helper 没写错，证明不了「扫描器吐给它什么形状」这一环（本门就栽在这一环上）。
    const got = sites(stripComments(RULER_FIXTURE), "fixture.tsx");
    const byLine = new Map(got.map((s) => [s.line, s]));
    expect(byLine.get(3)!.variant).toBeNull(); // A 缺省＝first ⇒ 要把手
    expect(needsCta(byLine.get(3)!.variant)).toBe(true);
    expect(needsCta(byLine.get(22)!.variant)).toBe(true); // F：字面量 filtered
    expect(needsCta(byLine.get(9)!.variant)).toBe(false); // C：error
    expect(needsCta(byLine.get(12)!.variant)).toBe(false); // D：locked
    expect(byLine.get(22)!.variant).toBe("filtered"); // 钉住「扫描器给的是剥引号后的裸词」
    // StateView 的 kind 词汇表（D427）：kind 住在 variant 字段里，empty＝first 同义要把手，
    // error/locked 不要（裁定 L）。H 缺省 kind → null → 要把手。
    expect(byLine.get(36)!.variant).toBeNull();
    expect(needsCta(byLine.get(36)!.variant)).toBe(true);
    expect(byLine.get(42)!.variant).toBe("empty");
    expect(needsCta(byLine.get(42)!.variant)).toBe(true);
    expect(needsCta(byLine.get(39)!.variant)).toBe(false); // I：StateView error
    expect(byLine.get(45)!.variant).toBe("filtered"); // K：StateView filtered
  });

  it("把手的三条渲染路径都认得（primary / secondary / children / StateView 的 action）", () => {
    const got = sites(stripComments(RULER_FIXTURE), "fixture.tsx");
    const byLine = new Map(got.map((s) => [s.line, s]));
    expect(byLine.get(15)!.hasPrimary).toBe(true); // E
    expect(byLine.get(25)!.hasChildren).toBe(true); // G：钮在 children 里
    expect(hasAction(byLine.get(25)!)).toBe(true);
    expect(hasAction(byLine.get(3)!)).toBe(false); // A：真没把手
    expect(hasAction(byLine.get(22)!)).toBe(false); // F：真没把手
    // StateView：`action=` 就是把手（组件只有这一条动作渲染路径；children 它根本不画，不算）。
    expect(byLine.get(42)!.hasPrimary).toBe(true); // J：action= 记进 hasPrimary
    expect(hasAction(byLine.get(42)!)).toBe(true);
    expect(hasAction(byLine.get(36)!)).toBe(false); // H：真没把手
    expect(hasAction(byLine.get(45)!)).toBe(false); // K：真没把手
  });

  it("夹具上数得出 11 个空态；指路只算「该有把手却没有」的那五个", () => {
    const got = sites(stripComments(RULER_FIXTURE), "fixture.tsx");
    expect(got).toHaveLength(11);
    const violating = got.filter((s) => needsCta(s.variant) && !hasAction(s)
      && pointerTargets(s.words).length > 0).map((s) => s.line);
    // C（error + 「点右上角「刷新」重试」）不在里面——那枚刷新是真门（裁定 L）。
    // 少了 needsCta 这一层，本门就会把错误态的正常指引判成违规，这条断言钉的就是这个。
    // F 在里面：字面量 filtered + 一句「切到『模块搜索』」的指路话、且没把手。
    // H/K 在里面：StateView 形状的同款违规——新扫描若不认 `<StateView` 这条断言就红。
    // J 不在：同样带指路话，但它有 action= 把手（A′：有把手的指路是附注）。
    // I 不在：StateView 的 error（裁定 L 对两个组件同判）。
//    （动词必须是 POINTER_RE 认的那五个之一——第一版我写成「清掉左侧『模块搜索』」，
//     句式不匹配于是 F 不进违规集，**这条对照当场没立起来**；动词表见 POINTER_RE 注释。）
    expect(violating).toEqual([3, 6, 22, 36, 45]);
    // 无把手全集与违规集同列表：I（StateView error）被 needsCta 挡在门外，J 有 action= 把手。
    expect(got.filter((s) => needsCta(s.variant) && !hasAction(s)).map((s) => s.line)).toEqual([3, 6, 22, 36, 45]);
    // 「有把手 + 附注指路」是本仓最好的写法，A′ 不许咬它。
    expect(hasAction(got[4])).toBe(true);
  });


  it("扫描器认得出 primary 的正方向（只认 false 的门等于没门）", () => {
    const got = sites(stripComments(RULER_FIXTURE), "fixture.tsx");
    // E 走 primary=、J 走 action=（StateView 的把手词汇），两条路都要被认成「有把手」。
    expect(got.filter((s) => s.hasPrimary)).toHaveLength(2);
  });
});

// ── 真盘 ─────────────────────────────────────────────────────────────
const ALL: Site[] = tsxFiles(SRC).flatMap((f) => {
  const rel = relative(SRC, f).split(sep).join("/");
  return sites(stripComments(readFileSync(f, "utf8")), rel);
});

const describeSite = (s: Site): string =>
  `${s.file}:${s.line} → ${s.words.replace(/\s+/g, " ").slice(0, 90)}`;

describe("D417 空态不许用指路文字代替主行动", () => {
  it("分母非零：整棵 src 至少扫到 60 个空态（扫描器瞎了就当场红）", () => {
    expect(ALL.length).toBeGreaterThanOrEqual(60);
  });

  it("正对照：真盘上确有相当数量的空态**带**把手（探测器认得出把手）", () => {
    expect(ALL.filter(hasAction).length).toBeGreaterThanOrEqual(20);
  });

  it("无把手的空态不许把用户支使去别处点具名控件", () => {
    const bad = ALL.filter((s) => needsCta(s.variant) && !hasAction(s)
      && pointerTargets(s.words).length > 0
      && !POINTER_ALLOW.has(s.file)).map(describeSite);
    expect(bad, `指路文字在替代主行动：\n${bad.join("\n")}`).toEqual([]);
  });
});

describe("D417 无把手空态的棘轮", () => {
  const debt = ALL.filter((s) => needsCta(s.variant) && !hasAction(s));

  it(`总数不超过基线 ${NO_PRIMARY_BASELINE}`, () => {
    expect(debt.length, `新增了无把手空态，当前 ${debt.length}：\n${debt.map(describeSite).join("\n")}`)
      .toBeLessThanOrEqual(NO_PRIMARY_BASELINE);
  });

  it("还掉的账要划进基线（基线只准由人往下改）", () => {
    expect(debt.length, `无把手空态只剩 ${debt.length}，把 NO_PRIMARY_BASELINE 改成 ${debt.length}`)
      .toBeGreaterThanOrEqual(NO_PRIMARY_BASELINE);
  });
});
