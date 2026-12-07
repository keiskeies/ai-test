# UX 硬化批次计划：D417–D425（2026-12-07）

> 承 `docs/2026-12-03-testpilot-product-redesign-spec.md`（视觉版式 v1）与
> `docs/2026-12-03-dense-grid-interaction-spec.md`（交互 v1）。这两份规范的「实施进度」表
> 已把 S0–S4 标完，但**规范与落地之间还剩一批可实测的缺口**；本批就是把那批缺口按卡关掉，
> 外加两条规范尚未覆盖、市面同类工具已验证的产品能力（D422 失败可解释性、D425 上下文联动）。
>
> 号段：D400–D416 已被 `2026-12-06-adb-device-access-plan.md` 用满（台账 §210.62 记「下一张新卡从 D417 起」），
> 本批从 **D417** 连续取号。**号与卡一经登记不复用、不改号**；翻案另留痕。
>
> 口径裁定归本会话定（2026-11-19 业主下放），本文件**留痕而不挂待裁**——业主划掉某条即翻案，
> 影响面写在每条的「影响面」里。

## 0. 取证口径（每条缺陷都要能重放）

真浏览器实测：dev 5173 存活、KBook 书评社区项目、深色主题、视口 **1285×805**
（宿主窗口锁死，`resize_page(1440×900)` 后 `innerWidth` 仍是 1285——所以本批所有几何结论的
分母都是 1285，不是 1440；1440 档必须由收尾批的真浏览器验收补量）。

**已排除的伪缺陷**（写下来免得下轮重新推导）：

| 猜测 | 实测 | 结论 |
|---|---|---|
| 命令面板左侧文字被裁 | 面板 `x=323 right=963 w=640`（vw 1285）居中无越界 | 非缺陷 |
| 接口工具栏「齿轮换到第二行」 | 工具栏全部按钮 `top=93`；`y=239` 那个是表格行内按钮 | 未证实，不立项 |
| UI 用例树「全部 3」vs 子节点「12」是渲染 bug | 读码：子行 `count`=元素+用例合计（`ui_test/module_services.py:98-113`），根行 `totalCount`=纯用例数（`uiCases.tsx:423`） | **是真缺陷**（口径混用）→ D423 |

## 1. 卡表

| 卡 | 内容 | 层 | 主要落点 | 依据 |
|---|---|---|---|---|
| **D417** | 空态自带主行动（`first` 变体的 primary 落地） | web | `pages/*.tsx` 十余处 + 新契约门 | 规范 §8 |
| **D418** | Pilot 浮窗视口钳制 + 全站浮层层级表 | web | `agent/float/useDragWindow.ts`、`styles.css` | 实测越界 199px / 21px |
| **D419** | 工作台窄容器编排 + 趋势 0–1 天不画坐标系 | web | `pages/workbench.tsx`、`workbenchTrend.tsx` | 规范 §7.1/§7.2 |
| **D420** | 数字↔单位单一真源 + 保留期表单语义 | web | 新 `shared/numfmt.ts`、`pages/taskCenter.tsx` | 规范 P4/§7.3、I2 |
| **D421** | 报告详情：失败态动作可达性 + 单节点画布不占 1/3 屏 | web | `pages/reportDetail.tsx` | 规范「空态也是设计」 |
| **D422** | 失败可解释性：失败类型词表 + flaky 判定 + 分布聚合 | backend | `execution/` + 迁移 **0092** | 规范未覆盖，市面已验证 |
| **D423** | 模块树计数口径统一 + 元素库 P0 列宽 | web | `api/ModuleTree.tsx`、`uiCases.tsx`、`uiElements.tsx` | 规范 A11、§5.1 |
| D424 | 空表横向溢出 + 页脚口径入 tooltip + 运行记录行 ⋯ | web | `pages/plans.tsx`、`runs.tsx` | A2、§5.8、§3.5 |
| D425 | Pilot 与 run/report 上下文联动（「解释这次失败」带上下文开窗） | web+backend | `agent/` | 规范未覆盖 |

D424 排在 D417 之后（同文件 `plans.tsx`，避免并发改同一文件）；D425 依赖 D422 的字段。

## 2. 设计裁定（本会话定，附理由）

### D417 空态自带主行动

规范 §8 写 `first` = 96px 插画 + 16px 标题 + 12px 说明 + **1 主按钮 + 1 次链接**，实现里大量
`first` 空态只写「点右上角新建」的**指路文字**。Linear / Jira / TestRail 的空白态一律把主 CTA
放在空态正中——读完还要抬头去工具栏找同一个动作，是把「指路」当成「代办」。

1. `first` 且**有新建权限**才画 primary 按钮；无权限分支的「还没有 X（你没有新建权限）」**逐字保留**，
   `primary` 传 `undefined`。诚实权限文案是既有契约，不许为了「统一」画一个点不动的按钮。
2. 按钮必须复用页面**既有**的新建入口（同一权限门、同一 handler），不许新造一套状态。
3. 只替换「点右上角新建 / 点「新建 X」」这类**指路短语**；「共 N 条」「回收站是空的」「当前筛选下没有 X」
   这类**数据口径句**与全部 `data-testid` 一字不动（`agents.md` §6）。
4. `filtered` 变体的主行动是「清除筛选」，不是新建——两态不许混用同一个 CTA。
5. 顺手修 `functionalCases.tsx:1229`：无筛选条件时也说「当前筛选下还没有用例」，属把无筛选说成有筛选，
   按真实筛选态分支。

**影响面**：十余个列表页 + 三处测试文件（`plans.test.tsx:838`、`api.test.tsx:1773+`、
`caseReviews.test.tsx:478`）。那些测试的真实意图是「空态指的路必须是真门」，按意图改断言，
不许把按钮藏进 title 文字里让旧断言变绿。

#### D417 落地期追加裁定（A–O）

以下都是开工后逐页撞出来的分支，不是原表遗漏。**均已裁定并照此实现，留痕而不挂待裁**；
业主划掉某条即翻案，不需要我再问一遍。

| 号 | 裁定 | 理由 |
|---|---|---|
| A | 每页**只有一个** `isFiltered` 谓词，读的就是该页 `load()`/`buildListQuery` 真拿去编 WHERE 的那几把尺子，且只看**已提交**值（绝不读 `kwDraft` 这类草稿）。它同时驱动 `variant`、口径句、primary 三样 | 两处各写一遍三元早晚分叉——分叉的样子就是「嘴上说被筛了，手却递给你一枚新建」 |
| B | 回收站不是筛选：`variant={!shownRecycled && isFiltered ? "filtered" : "first"}` | 回收站是另一个数据集，说「当前筛选下没有」是错的口径 |
| C | 「清除筛选」不看新建权限 | 清筛选是读动作；只有新建 CTA 才归 `canCreate` 管 |
| D | `clearAllFilters()` 必须清掉 `isFiltered` 读过的一切轴（快捷件 + 模块树 + 高级搜索条件组） | 按钮说「清除筛选」就得真清干净，留一条就是按钮说假话 |
| E | 无权限句「还没有 X（你没有新建权限）」**逐字保留**，指路短语只从 canCreate 分支里删 | 见上文第 1 条；诚实权限文案是既有契约 |
| F | 场景页 CTA = 「新建空白场景」→ `onNewMenuPick("blank")` | 场景的新建是分类型的下拉菜单，空态只递「新建」二字等于把菜单的选择题推回给用户 |
| G | Mock 服务列表表体恒 `first` | 它是「选一个服务」的主从选择页，不是被筛空的列表 |
| H | `publicCases` 详情抽屉里的空态不动 | 抽屉内的动作归抽屉，本卡只管页面级空态 |
| I | `files.tsx` 的当前文件夹是**位置**不是筛选 | 面包屑已经在说位置，空态再说「当前筛选下」是两套真值 |
| J | `api.tsx` 的 e2e 断言走例外（不改成按钮文案断言） | 该 spec 的真实意图是「指的路必须是真门」，按钮落地后由 DOM 腿自证 |
| K | `planDetail/linksTab` 的 filtered 分支不给「清除筛选」 | 该页的链接类型切换是视图不是筛选条件，清了没东西可回来 |
| L | `error` 变体的「点右上角「刷新」重试」**保留**，新契约门不许扫 `error` | 刷新确实住卡片头，那枚指路是真的；门扫它会造出假红 |
| M | 抽屉/详情内、且入口在同视图无条件渲染的子表空态排除：`OrgTab.tsx:350/385`、`OrgGroupDrawer.tsx:244`、`publicCases.tsx:194`、`datasets.tsx:268` | 用户在同一屏就看得见新建钮，再在子表里放一枚是重复 |
| N | `McpTab` 工具列表给一枚真的「重新探测」，**不看** `canManage` | 探测是读；没管理权限的人也该能刷新工具清单 |
| O | 页面头的**说明句**同罪：它指向的控件搬走之后，指路即失效（`reports.tsx` 的「含调试」2026-12-05 起住进高级搜索浮层）；且**被筛出的空表不得替一根没拉过的拉杆解释后果** | 「右上角「含调试」可看」现在是死指路；只开高级搜索筛出的空表说「调试运行默认不显示」，那一次请求根本没带 `include_debug` |

**同批追加的门**：`web/src/emptyStateActions.contract.test.ts` —— ① 任一 `first` 分支的标题不许
含指路短语（`点右上角`/`点右上「`/`点「新建`/`先点「`/`右上角「`），② `first`/`filtered` 无 primary
的站点走**具名豁免表**（表在债务还清时会因「豁免未命中」变红）。正对照是植入的假站点，
不是「扫到 0 条」就算过。

### D418 浮窗钳制 + 层级表

1. `resolveGeo` 两条轴只夹锚点（`x ≤ vw-KEEP_VISIBLE`）、从不夹对边，与文件头注释
   「每次渲染都把窗口夹回视口」不符。改成：**正常情形整窗入屏**（`EDGE ≤ x ∧ x+w ≤ vw-EDGE`）；
   **仅当视口放不下 `MIN_W`/`MIN_H`** 才降级为「至少保住 `KEEP_VISIBLE` 可抓区」。
   `KEEP_VISIBLE=80` 的唯一存在理由是降级态还能拖回来，不许删，也不许在正常态当出屏许可证。
2. `defaultGeo` 的 `-88`（给悬浮球让一格）是裸魔数，必须由 `BALL_SIZE=46` + `BALL_GAP=22` 推导
   （`useDragBall.ts:19-21` 已声明与 `.tpf-ball` 同源）。
3. **层级表**：`.tpf-ball` 现在 `z-index:1190` > antd dropdown 1050，实测球压在行 `⋯` 菜单项上，
   点击被吃（`intercepts pointer events`）到超时——`web/e2e/notifyChannel.spec.mjs` 的
   `parkBallAway()` 就是这个缺陷的 e2e 规避。定一张**具名层级表**（CSS 变量，数值来自实查读数），
   球落在「内容之上、任何弹层之下」，并保留既有两条让位规则（抽屉/弹窗打开降 900、开窗藏球）。
4. 本批**不改 e2e**：修好后 `parkBallAway()` 变无害冗余，收尾批再清。

### D419 工作台编排与趋势阈值

1. §7.1 原文「主卡 2/3 + 副卡 1/3」已被实现进度表「工作台 4 卡同排」✅ 的落地裁定覆盖，
   **保持 4 卡同排**，不回退主副卡结构。要做的是**按容器宽度**编排（4 / 2×2 / 1），
   且卡数由 `tp_workbench_cards` 偏好可变（2–6 张都不得出现孤行带大片空白）。
2. 列宽下限按「36px 锚点数字 + 12px 标签 + 内距」实算并把推导写注释。
3. §7.2 的 **0–1 天不画坐标系** 严格执行（实测只有 1 天数据仍画了柱+虚线）；口径句子**原样搬进
   tooltip**，不改写不删。§7.3：0 显示 `0`，`—` 只表示没取到。

### D420 数字呈现与保留期表单

1. 新建 `web/src/shared/numfmt.ts` 为「数字 ↔ 单位」唯一真源（实测 antd `Statistic suffix="%"`
   渲染成「50.00 %」，`taskCenter.tsx:53` 又自己拼 `" s"`；全仓 10 个文件手写 `toFixed`）。
   分段阈值与精度必须推导（照 `shared/timefmt.ts` 的组织与注释密度）。
2. 「没取到」与 `0` 严格区分，沿用既有 `NO_DATA = "-"` 约定，不改约定。
3. 通过率**必须带分母**，且分母只能取后端真有的字段；后端缺字段就登记需求，**不许前端造**。
4. 保留期：单位（天）、范围界做成**单一真源 + 与后端对表**（照 `shared/runVocab.ts` /
   `shared/fakeErrorVocab.ts` 的「契约测试直接从后端源码抠常量」模式），不再两份手抄。
5. 「执行清理」是破坏性动作，与 `InputNumber` 并排躺在 KPI 卡里违反 I2「危险后置」；
   移入明确的保留期设置区 + 二次确认，确认文案里的 N 必须是用户当下填的值。
6. 其余 9 个 `toFixed` 文件**不在本批**（避免与并行卡撞车），登记为下一批。

### D421 报告详情的失败态可达性

1. 全通过报告仍显示「失败步骤重跑」= 永远无效的动作。**禁用 + 说明，不隐藏**（隐藏会让动作位抖动、
   并让用户以为功能不存在）。可达性做成纯函数（状态 → `{disabled, reason}`），状态词表复用既有权威桶。
2. 节点数 ≤1 时画布收成紧凑摘要条、**不渲染小地图**（1 个节点配小地图=纯装饰）；未选中步骤时
   不预留 1/3 宽空白右栏。阈值依据「一屏内能否一眼看全」写注释。

### D422 失败可解释性（规范未覆盖的第一优先能力）

实测失败只显示「请求失败 14055ms」，理解失败必须逐条点进报告看步骤。对标 ReportPortal / Allure /
Sentry：**列表层给失败一个归一化类型**（超时 / 断言不符 / 网络不可达 / 选择器未找到 / HTTP 4xx-5xx /
脚本异常 / 环境不可用），并支持按类型聚合与 flaky 检测。QA 复盘要的是「本周失败 60% 是元素找不到」。

1. 词表**单一真源**、显式枚举、每键配中文标签 + 一句「下一步该做什么」；归因是纯函数，
   **信号不足返回 `None`，不许硬猜**；每键的判定信号写注释（商用可审计）。
2. `run_record` 加可空列 + 索引；迁移 `0092`（当前链头 `0091_adb_transport.py`，91 个迁移文件实测）。
   **同批更新链头 pin**：实测是 6 个文件 14 行断言（`grep -rn '"0091"' backend/tests`），
   不是「5 处」——`test_d410_connect_plan.py` 还钉回溯起点与 EXPECT 表，见 §4.5。漏则全量必红，历史踩过。
3. 存量行 NULL 表示「未判定」，不是「无失败」，迁移注释里写清（诚实口径）。
4. flaky 是**推断**：UI 用「疑似不稳定」语气，响应带样本数/通过数/失败数，不许只回布尔；
   窗口 N 的默认值必须给推导依据（不许拍一个 10）。
5. 聚合端点走既有权限位与项目隔离；列表投影带失败类型但**不得 N+1**；flaky 代价高就单独端点。
6. 写入点唯一：在「运行状态被定论」的那一处写，多处写=口径分叉。
7. 跨模块读数据走既有 `REGISTRY.get(...)`，守 import-linter 四条独立性契约。

8. **补裁（2026-12-07 收盘）：本卡没画 UI 消费端，卡尾未结**。卡表把 D422 标成 `backend`，
   但本卡开头那句动机——「QA 复盘要的是本周失败 60% 是元素找不到」——是**聚合可见性**要求。
   词表与两个端点落了盘、`grep -rn "failure-distribution\|flaky" web/src` 零命中 ⇒
   这正是本仓门禁第十三道点名的「能力被派发」孤儿。**三个消费端，按证据面各归其位**：

   1. `runs.tsx` 加**失败类型列 + 该列筛选轴**。列用 `shared/failureVocab` 的中文标签，
      NULL 行走 `failureKindLabel(null)` 的未分类话术（不得画空、不得画「—」暗示无失败）；
      筛选轴**零后端改动**——`RUN_LIST_FILTER` 已注册 `failure_kind` 的 `FieldDecl(enum)`。
      色值不新造：词表文件头注明「色值归调用方按 theme token 走」，本列不指定色（标签即结论）。
   2. 「失败类型分布」墙落 `reports.tsx`（报告中心），**不新开路由**——一个只装一张图的
      独立页面是假门。图表与数字一律复用同批落地的 `shared/statsWall.ts` + `shared/numfmt.ts`，
      不新造第二套；桶序用 `FAILURE_KIND_ORDER`（后端 docstring：枚举序即展示序，前端不排序），
      未分类桶在场就排最后并如实标「未分类（存量未判定或信号不足）」。
   3. flaky 只在 `reportDetail.tsx` 出现，**且只在 `suspect=true` 时渲染徽章**
      （文案取响应自带 `label`，证据面取 `samples`/`passes`/`fails`）。
      `suspect=false` **不渲染「稳定」徽章**：样本 < `FLAKY_MIN_SAMPLES`(5) 时后端恒回 false，
      前端据此画「稳定」就是把「证据不足」演成结论（§4 同条禁令的读侧镜像）。
      前端不重算 suspect。

### D425 Pilot 与 run/report 上下文联动

> 排位说明：紧接 D422 而不是排在 D424 之后——它就是 D422 那套词表/端点的**消费端**，按依赖读才顺。

已落盘的半件（本会话对盘核实）：`web/src/agent/runPilotContext.ts`（纯函数，注入 `seedDraft`，
不引 antd/router/store，故 node 环境可测）+ `web/src/shared/failureVocab.ts`（后端词表的前端投影，
契约测试 `failureVocab.test.ts` 读后端源码当场对表）。**两者在生产代码里零消费者，
`runPilotContext` 还零测试**——本卡因此未结。裁定：

1. **先拆一句假话**：`reportDetail.tsx` askPilot 上方注释写「不给 sessions 加 context 字段
   （**协议变更待业主裁**）」。这句与事实不符：预填草稿是纯客户端字符串，不碰 sessions 协议、
   不建会话、不发消息，D84 那条触点早已落地。把没做的事写成「等业主裁」正是本批要清的病，
   改成如实的话（不挂待裁）。
2. **接线只接一处，不造第二份草稿口径**：`reportDetail.tsx` 的 askPilot **保留**它独有的
   步骤树富上下文（顶层 `row_no===0` 的失败步 + 按需取单步 detail 的报错原文——报告页才有步骤树），
   但把与 run 行同名的那段（对象/状态/失败类型+建议/稳定性/ID/环境/报错）改为消费
   `buildRunPilotDraft` 的输出。两稿重叠的字段由此一处定义。
   归因段与 flaky 段是 reportDetail 相对 D84 旧草稿的**净新增**（旧稿只列步骤，不说类型、不给建议）。
3. **`runs.tsx` 行 ⋯ 加「请解释这次失败」**（挂在 D424 的 `items` 里）：
   调 `askPilotAboutRun(row, null, seedDraft)`。不加权限位——`seedDraft` 纯客户端，
   不引新权限面（新权限位是口径决定，不该由 UX 卡顺手加）。
   未失败的行**照样渲染**：`buildRunPilotDraft` 已有中性问法分支（「请帮我解读这次运行的结果」），
   把「失败才给入口」做成条件渲染反而让人无法问「为什么这次是误报」。
4. **列表行不拉 flaky**：`flaky` 传 `null` ⇒ 草稿整段省略（宁缺不编，不写「稳定性未知」占位）。
   理由：⋯ 是每行一个的常驻把手，点击代价应与请求代价相称；且该端点统计的是
   **同 subject 的时间窗**，不是这一行——在列表里逐行拉它既贵又容易被读成「这一行的稳定性」。
   flaky 归 reportDetail（单份报告、一次点击一次请求、语义也对得上）。
5. **不做的**：不给 sessions 加 `context` 字段；不建会话、不自动发送（D29/D84 口径维持，
   「预填不偷发」）；不做「把分布图一键发给 Pilot」这类无写路径的入口。
6. **落地判据**：`runPilotContext.test.ts` 必须存在并钉——NULL 归因行出现「未分类」字样
   （正向：不得演成没失败）、词表外键渲染原文（不回落友好标签）、`flaky=null` 整段省略、
   `suspect=true` 用后端 `label` 原文、超限腿（正对照：草稿不超限时提示句**不出现**）。
   接线腿：两处 DOM 测试点把手 → `seedDraft` spy 收到的串含「失败类型：」，
   且 `store` 的消息数不变（钉「预填不偷发」）。

### D423 树计数口径

1. 一棵树上父行（`totalCount`=纯用例数）与子行（`count`=元素+用例合计）**两套口径**——
   现状用 `countTip` 解释矛盾。**解释不等于修好**：父比子小反直觉，用户不会为它读 tooltip。
2. 给 `ModuleTree` 加**可选**的徽标取值键，默认 `count`（未改动的调用方一字不改），UI 用例页选
   「只算用例」（后端 `UiModuleNode` 已分开返回 `element_count`/`case_count`，前端拿得到就不动后端）。
3. 三处必须同批动：根行求和的 `sumCount`、`countTip` 文案（新口径下旧解释变成假话）、
   以及**不动** `shared/moduleTree.ts` 的直属过滤语义（单边动就出事）。

### D424 空表横向溢出 + 页脚口径入 tooltip + 运行记录行 ⋯

本卡登记时只有卡表一行，没有裁定节；下面三条是本会话补的裁定（留痕而不挂待裁）。

**① 横向溢出（A2、§5.9）——两处，各有独立病灶，不是一处。**

1. `runs.tsx:333` 的 `scroll={{ x: 980 }}` 是**不随藏列收缩的死数**，正是 `columnsScrollX`
   docstring 点名的病灶（「写死的 x 在藏列后不会缩……横向滚动条也还在，藏列等于白藏」）。
   实测分母：默认可见列宽合计 = 132+300+80+88+88+96(执行人)+96(操作) = **880**，
   死数 980 比它大 100——**藏掉执行人（窄屏）后仍保证 100px 横滚**，A2 的「收 2 列后 0 溢出」
   被这一行直接否决。改法不新造机制：`columnsScrollX(shownCols, 0, 0)`——runs 无勾选列
   （selectWidth=0）且**每一列都有数值 width**（无弹性列，floor=0），调用点自己推得出这两个 0。
   入参必须是 `applyColumnPrefs` 之后的那套列（reports.tsx:317 已是同族正确用法）。
2. `plans.tsx` 是六张核心表里**唯一没接 `useNarrowColumns` 的**（api/defects/functionalCases/
   runs/scenes 五张都接了）。1280–1439 档它不自动收列，§5.9 那一档直接不成立。
   裁定：接入既有 hook，窄档收起**首屏可见列里优先级最低的两列**——`progress`（132）与
   `planned_end`（150），合计让出 282px。选这两列的理由：优先级按 `PLAN_COL_CHOICES`
   的数组序（页面自己写下的优先级表达），两者都在「结论轴」（名称/状态/通过率）之外，
   且详情页各自有独立呈现；收 `status`/`pass_rate` 是把结论收走，不许。
   与 runs 同族：jsdom 里 matchMedia 桩恒 false ⇒ 列集与 1440 一致，单测不受影响，
   **0 溢出结论仍以批尾真浏览器量测为准**（jsdom 无排版引擎）。
3. `plans.tsx` 刻意不写 `scroll.x` 的既有裁定**维持**（:687 注释：卡内 `.ant-table-content`
   自滚 + AdminTable CSS 保底随列集现算）——它不是病灶，不在本卡翻案。

**② 页脚口径入 tooltip（§5.8）——plans.tsx 的静态口径长句进图标，错误态小字不许进。**

§5.8：页脚一行 `共 N 条` + 分页，「表下口径小字」收进 tooltip 图标，不得占两行正文。

1. plans 卡底那句「『归档』是终态列（无反归档）……0/0 画「—」而非 0%）」是**静态口径解释**，
   移进 `QuestionCircleOutlined` 的 Tooltip title。**句子逐字搬家**——它是
   `pageLayout.contract.test.ts` 诚实口径名单里钉着的串（[:285](web/src/pageLayout.contract.test.ts)），
   搬家后仍在 plans.tsx 源文件内、`toContain` 照常绿。动的是位置，不是口径。
2. **反向红线**：`loadError ? "本次列表加载失败，本行计数不作数"` 这类**条件式错误声明**
   不许跟着搬进 tooltip——错误态藏在 hover 之后等于把真话做成第二等公民。
   本页没有这种小字，此条是给后续把同族小字搬进 tooltip 的人立的规矩。
3. `共 N 条 · 当前筛选 M 项` 的 M 段：**只做 runs.tsx**（它有真 FilterDoc）。M 的算术落在
   `shared/listFilters.ts:appliedFilterCount(doc, quickCount)`（**本会话已落盘 + 4 条腿，
   含与 `isFilterEmpty` 的恒等式阳性对照**）——原先这里写的「`isFilterEmpty` 已现成」是错的：
   它是个布尔，数不出 M；各页自己 `.conditions.length` 相加又会与「清空筛选」的可见性分叉。
   函数名**刻意避开** `ListToolbar` 已有的同名 prop `activeFilterCount`（那个只收快捷筛选数），
   同名两义必然被读成一个数。M=0 时整段不渲染（不演「当前筛选 0 项」）。后缀是 ListPager
   **旁边**的独立 span，不改 ListPager 本体（「共 N 条」算术是 20+ 个页面共用的冻结行为）。
   plans 的「筛选」是左树选中模块，不是条件集，M 无从诚实计算 ⇒ 不做。

**③ 运行记录行 ⋯（§3.5）——矩阵三格里只有两格有真写路径，第三格裁不做。**

`:246-248` 的原注释说「重跑/复制链接/导出都还没有对应写路径」——**本会话逐条对盘后翻半句**：

| 矩阵格 | 现状取证 | 裁定 |
|---|---|---|
| 重跑 | `POST /runs/{id}/rerun-failed` 在场（scenario/services.py:1572），仅场景、无失败步 409 `nothing_to_rerun`、非场景 422 `rerun_unsupported` | **只给 `subject_type==="scenario"` 且非 queued/running 的行**渲染「重跑失败步骤」，权限位 `scenario:run`（与 reportDetail:331 同位）。标签不叫矩阵里的光「重跑」——它实际是**每失败步各出一份新报告**（D336 语义），叫「重跑失败步骤」才是诚实名字。整 run 级重跑无写路径，不演。 |
| 复制链接 | 深链真实存在：runs.tsx:162 吃 `?run=<id>`，`siteOrigin()` 已处理反向代理 origin | 做。目标 `siteOrigin() + /#/runs?run=<id>`（createHashRouter，hash 段必须带上）。剪贴板逻辑照 `components/PermEmpty.tsx:58-70` 的谨慎形状（内网 HTTP 下 `navigator.clipboard` 是 undefined，失败要有 fallback 话术），提一份 `shared/clipboard.ts` 供两处复用，**不新造第二套**。 |
| 导出报告 | 全仓无 run 报告导出端点（仅 testplan 有 `plan_report_export`；execution/report_services 无 export） | **裁不做**（留痕）。§13 纪律 1 假门禁令优先于 §3.5 矩阵：摆了必 404 的菜单项就是假门。要做的前提是后端导出写路径，属独立卡，不塞进本 UX 卡。 |
| 删除（仅管理员） | 无 `DELETE /runs` 端点（execution/scenario 两模块 grep 零命中） | 同上，裁不做留痕。 |

矩阵首格「无（双击打开）」：runs 主操作「详情」已满足「打开」；**补 `onRow` 双击 = openDetail**
（5 行，纯增量，键盘 Enter 路径 AdminTable 已有）。`run-detail` testid 与 12+ 条既有断言
（runs.test.tsx、e2e/runs.spec.mjs:138）逐字不动——⋯ 是 `items`，主按钮仍是 primary。

## 3. 每卡 DoD

沿用 `2026-12-05-multiprotocol-rollout-plan.md` §6 的严格度，本批统一要求：

- 新增/改动的判定逻辑（钳制、可达性、编排、归因、格式化）**必须是可单测的纯函数**，不许埋在 JSX 三元里。
- 新增门一律**带阳性对照**（台账 §113~§123 反复强调：「0 发现」在植入正对照打红之前只是对尺子的假设），
  并说明计数分母是整文件还是剥行注释后。
- 新常量必须有推导注释（业主口径：魔数要有设计依据，不是为了演示）。
- 颜色/尺寸走 token（`web/src/theme.ts`、`--tp-*`），不许新造硬编码色值/px。
- 诚实口径句子与 `data-testid` 一字不动（`agents.md` §6）；口径**变了**的句子必须改成新口径并留理由。
- 中文文件写后 `grep -c $'\ufffd' <文件>` = 0。
- 开发期只跑定向单测；**全量 ① pytest + ⑦ e2e 与真浏览器视觉验收在批尾统一做**。
  jsdom 无排版引擎，列宽/编排类结论 jsdom 绿不算数。

## 4. 收口判据（本批）

1. 卡表 D417–D423 逐条落地，各自定向单测绿；本批新增契约门全部在场且带阳性对照。
2. 门禁 ① 全量 `pytest -q` 与 ⑦ 全量 e2e 两枚 `.tmp/*.exit` 落盘且 `rc=0`
   （① 实测基线 3641 passed/12 skipped、约 1h54m；⑦ 133 passed/2 skipped、约 4.6m）。
3. 真浏览器量测：1440 与 1285 两档 × 日夜两主题，逐页复核——
   浮窗入屏、工作台无孤行、元素库表达式列可读、空表 0 横滚、空态有主按钮。
   **这是规范 §13 A1–A12 的正式复验，不能只靠测试绿。**
4. 台账纯追加一节（`§210.63`）：前缀行数与 md5 先抓后证，只追加不改写历史。
   **锚已抓（2026-12-07 16:22Z 实测）**：`wc -l` = 23206 行，
   `head -23206 … | md5sum` = `b619af78754ae99914de4147143ad45d`；追加后必须仍以此前缀摘要为前缀。
5. 迁移链头推进到 `0092`，5 处 pin 已同步。**盘上实测：`ls backend/migrations/versions/*.py` = 92 项**
   （含 `__init__.py`，真迁移 91 个），链头 `0091_adb_transport.py`，`parents["0091"] == "0090"`。
   要同步的不止 5 个文件而是 6 个共 14 行断言（`grep -rn '"0091"' backend/tests` 逐条），
   其中 `test_d410_connect_plan.py` 最重：除 `parents`/`heads` 外还有 `:928` 的**回溯walk起点**
   `seen, cur = set(), "0091"` 与 `:944` 的 `'"0091": []' in src`（EXPECT 表必须补 `"0092": [...]` 一行）——
   漏掉这两处会得到「链头绿、链路红」的半修即绿。
6. **接线的收口断言（防孤儿能力，逐条 grep 才算数）**：批尾在工作区跑
   `grep -rn "failure-distribution\|flaky\|buildRunPilotDraft\|askPilotAboutRun" web/src --include=*.tsx --include=*.ts | grep -v "\.test\."`
   ——四者都必须有**生产代码**命中（不是只有词表/纯函数自己）。D422 那一刀就是栽在
   「后端 + 纯函数齐备、页面一个没接」，本批若仍以「纯函数有单测」交卡，等于把一个孤儿
   留进商用代码。为避并发（两 agent 同改 `runs.tsx` 会互毁），**失败类型列接进 `runs.tsx`
   这一条被显式后置**：单元格渲染器与标签逻辑先落在独立模块并自带单测，接进列数组是两行活——
   批尾必须补完再跑 ①/⑦，否则本条判红。
7. **写死表宽归零（D424 溢出那一族的类门）**：`web/src/scrollX.contract.test.ts`。
   它扫 `src/**.tsx`（排除测试）里所有 `scroll={{ x: … }}`，x 是字面量数字即判欠债。
   盘上现存四处调用点：`api.tsx`（`apiScrollX`，本就现算）、`reports.tsx:317`
   （`columnsScrollX(cols, 0, 200)`）、`settings/AuditTab.tsx`（原 `x: 860`，本批改现算，
   下限 220 的推导写在源注释里）、`runs.tsx`（原 `x: 980`，D424 主刀）。
   **门是两腿棘轮，登记项是「文件=数字」而非行号**（行号随邻居漂移会把红误读成锚坏了；
   只数个数则允许把 runs 的 980 换成别页一个写死数照样绿）。2026-12-07 18:39Z 立门时
   `DEAD_SCROLLX_ALLOWED = ["pages/runs.tsx=980"]`——那是 D424 在飞的调用点，
   既不能写成永久豁免，也不能提交一条红门（红门＝教人忽略红）。
   **批尾收口必须把这张表清空**并把上界腿改成 `toEqual([])` 判全部，否则本条判红。

## 4.5 批前基线与门禁运行陷阱（先钉死，否则批尾红无法归因）

**批前基线（2026-12-07 16:23–16:25Z 实测，当时工作区＝HEAD＋仅本计划文档）**：
`tsc -b` rc=0；`vitest run` **203 files / 2994 passed**（85.29s，日志 `.tmp/prebatch_web_vitest.log`）。
①/⑦ 的上一枚绿证（基线，非本批）：`.tmp/g1_full_2026_12_07_d416.exit` `pytest_rc=0`
3641 passed/12 skipped（1:54:21）、`.tmp/g7_e2e_2026_12_07_d416.exit` `e2e_rc=0` 133 passed/2 skipped。
批尾任何红先与这四个数对照，才能区分「本批引入」与「存量」。

**运行陷阱（照 `.tmp/g1_full_2026_12_07_d416.sh` / `g7_…d416.sh` 头部注释执行，别重写口径）**：
1. ① 在飞期间**任何连库 pytest 都不许起**（含单文件）——`conftest` 会话级 DROP+CREATE 会把
   `testpilot_pytest` 从在飞的 ① 脚下抽走，43% 起级联 E/F。d415 那枚就是这么作废的
   （留档 `.tmp/g1_full_2026_12_06_d415_TAINTED_manual-db-drop.log`）。
2. 两枚脚本一律 `unset TP_DB_URL TP_REDIS_URL TP_E2E_DB_URL TP_E2E_REDIS_URL TP_BACKEND TP_TEST_SCHEMA`
   ——继承到这些 env 会把测试打到 dev 库/错 Redis（queued-stall 陷阱）；退出码一律不经管道。
3. ⑦ 要求 **5173 没有 dev**（playwright webServer 自起 `vite preview` 吃 `dist/`），
   且 `dist` 必须来自 `pnpm build:e2e`（`probe.html` 夹具只在 e2e mode 进构建入口）。
   ①/⑦ 不并跑。
4. 新卡若加迁移，链头 pin 与 `test_d410` 的 walk 起点/EXPECT 表必须同批改（见 §4 第 5 条）。
5. **变异自证绝不用 `git checkout --` / `git restore`**（本批实际踩过一次）：工作区里
   **未提交**的卡片改动会被打回 HEAD，只能靠人肉复原，而"复原后测试全绿"证明不了复原完整——
   少一行不会自己报错。要植入违规再回滚，只允许两种形状：① 改动写进 `tmp_path` 的临时副本；
   ② 改动只在内存字符串里（扫描器读的是传进去的路径/内容）。已发生的代价：
   `execution/services.py` 的 6 处 D422 改动被打回、按子代理会话记录逐字重放 Edit 复原。

## 5. 不做的事

- 不改 `parkBallAway()` 等 e2e 规避（批尾单独一刀清理，避免与实现同批改 spec）。
- 不动 `DrawerShell` 档位表（规范 §5.7 的 480/640/800/1000 是冻结的；接口详情用 `xl` 属既有裁定）。
- 不引入新前端框架/状态库；不新造与 `AdminTable`/`listToolbar`/`useNarrowColumns` 并行的第二套机制。
- 不在 `backend/` 之外的卡里改后端；跨域读一律 `REGISTRY`。
