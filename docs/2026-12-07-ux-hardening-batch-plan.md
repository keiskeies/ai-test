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

**落地期追加裁定（留痕而不挂待裁，业主划掉某条即翻案）**

4. 元素库页同样换键，读 `element_count`。第 2 条只写了「UI 用例页」，但缺陷是成对出现的：
   元素库页的列表只有元素，徽标却读合成数，旧 `countTip` 干脆写着「用例存在时徽标会比
   行数大」——那正是第 1 条判死的「用解释代替修好」。孪生页漏修等于只修了一半，
   按第 1 条自己的理由必须一起换。ADB 树只有一种资产，`count` 就是本页资产数，不动。
5. 归一收归共用件：`shared/moduleTree.ts` 的 `toModNode` 改为**不裁字段**（带上
   `element_count`/`case_count`），删掉 UI 用例页为此自写的那份递归 `toModNodeKeep`。
   第 3 条「不动 `shared/moduleTree.ts`」保护的是 `ownModuleIds`/`subtreeIds` 的**直属
   过滤语义**，那两函数一字未动。放页面侧写第二份归一是本卡实测踩出来的陷阱：两份归一
   并存，元素库页挑了共用那份，分项字段拿不到 ⇒ 徽标恒为 0（一条 `toBe("4")` 实测撞红
   才发现）。共用件静默丢字段是缺陷不是省改动面；`moduleTree.test.ts` 补两条钉根因
   （字段穿过整条递归、缺键方保持 `undefined` 而不是造假 0）。
   **勘误**：`c8d4c05` 提交信息里「元素库页传 element_count」当时并不成立（只有用例页换
   了键），本条追认的那次提交才兑现它。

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

### D426 性能报告列表首屏 15 列（批尾量测查出，`51c04a7`）

§4.3 的真浏览器量测把 34 个路由全扫了一遍，`/performance-reports` 撞在 §5.5 的硬顶上：
修复前该页列表是**13 根数据列 + 操作 + 勾选 = 15 根**（`git show 51c04a7~1:web/src/pages/performanceReports.tsx`
数 `title:` 即得），而量测脚本的判据正是「首屏可见列（含勾选列与操作列）≤ 8」。
它不在立项卡表里是因为立项时的量测样本只覆盖六张核心表——**同一族缺陷在未抽样页面存活**，
这正是 §4.3 要求逐页扫的理由。（当轮日志已被后续覆盖，故本节只引「源码列数」这条可重放的分母，
不转述当时的日志原文。）

裁定（本会话定，留痕不挂待裁）：

1. **默认可见 6 数据列**（用例/结果/RPS/错误率/P95/执行时间）+ 勾选 + 操作 = 8，拆分依据写在
   `PERF_REPORT_COL_CHOICES` 注释头；7 根细节列 `defaultHidden` **双写**（choices + 列定义，
   单写一处会静默失效，`caseReviews.tsx:37` 的教训）。
2. **不接整条 `ListToolbar`**：后端 `filter_registry` 没有 perf 的 view_type，硬接等于摆一颗
   没有字段的「高级搜索」假门（§13 纪律 1）。列设置不依赖 meta ⇒ 把浮层从 `ListToolbar`
   本体抽成同文件导出组件、`ListToolbar` 自己消费，实现仍只有一份，`lt-cols`/`lt-col-panel`
   一族 testid 原样随组件走。
3. `scroll.x` 现算：定宽合计 + 勾选 32（`api.tsx` 实测口径）+ 柔性列地板 220（同型名称列实测）
   = 868 ≤ 实测容器 1182/1027 ⇒ 溢出 0；窄档（<1440）再让位错误率与执行时间两根 → 618。
4. 冻结面不动：「已选 N 项」/三向空态句/testid 逐字原样；CSV 仍导出全部 15 列
   （`performanceReports.d426.test.tsx` 第 4 条钉死——**藏列是看的口径，不是导出的口径**）。

### D427 空态门的结构性失明（批尾量测查出，`647d46d`）

量测报出的「空态无把手」绝大多数是正当无把手（只读摘要卡、主从式同列常驻钮、页内根本没有
新建 handler），但顺着查出一个**门的问题**，比单个页面的问题值钱：

`emptyStateActions.contract.test.ts` 的 `sites()` 用 `indexOf("<EmptyState")` 找站点，而
`EmptyState` 只是 `StateView` 的皮——**直接手写 `<StateView` 的 30 来站从头在门外面**。
失明已经放跑一处教科书级违规：`uiCases.tsx:564` 的标题挂着「点「新建用例」」却连 action 都没有，
而同页 :483 就有现成的 `openNewCase`。

裁定：

1. **门**：`sites()` 同时扫两种标签，按各自词汇表判定——变体在 `EmptyState` 叫 `variant`、
   在 `StateView` 叫 `kind`（缺省 `kind`＝`empty`＝`first` 同义，要把手；`error` 不扫＝裁定 L，
   `locked` 是门不是空信封）；把手在 `EmptyState` 是 `primary`/`secondary`/`children`、
   在 `StateView` **只有 `action`**（`StateView` 不渲染 `children`，把钮塞进去根本画不出来，
   所以不算把手）。`EmptyState.tsx` 内部那一次 `StateView` 渲染排除＝包装器自己。
2. **阳性对照**补 H/I/J/K 四个 `StateView` 形状：违规集从 `[3,6,22]` 变 `[3,6,22,36,45]`；
   J 专门钉住「只认 `primary=` 会把有把手的站误记成欠账」（**方向相反的对照**——
   只补「漏判」方向的对照，会把门的口径悄悄改严）。
3. **站点**：13 站按裁定 A/B/C/E 挂真把手，无权限不摆假把手；`uiCases` 用一个 `isFiltered`
   谓词同时驱动变体、口径句与主把手，CTA 复用工具栏同一个 `openNewCase` 与同一 `canCreate` 门。
4. **棘轮 42 → 46**：新增 4 站是门第一次看见的合法无把手（`PilotPanel`×2、`publicCases` 加载占位、
   `AuditTab` 普查句），逐站理由写在**站点源码注释**里，不搬进测试文件。

### D428 e2e 前端车道从 5173 搬家（批尾收口时被迫立项）

**触发**：本批要跑 ⑦，而 §4.5 第 3 条的前置「5173 没有 dev」在盘上实测不成立——5173 被
**别的工具**的 `vite dev`（PID 52516，命令行逐字 `vite.js --host 127.0.0.1 --port 5173 --strictPort`）
占着。AGENTS.md §4 规定杀不是自己起的进程要先取得业主同意，所以⑦不能照原口径跑。

**为什么这不是环境问题而是设计缺陷**：`reuseExistingServer: true` + 共享端口这两个设定叠起来，
让「⑦ 到底测了这份 dist，还是测了别人 dev 现编译的磁盘代码」在物理上不可判定。查 Playwright
文档确认过：顶层 `webServer` 的启动**排在 `globalSetup` 之前**，且 `reuseExistingServer: true`
只看「这个 url 有没有人应答」。⇒ 想靠 globalSetup 拦 stale 是拦不住的（它跑起来时那个复用的
dev 已经在服务了）。**修法只能是让 e2e 不复用任何东西**，不是加一道更晚的检查。

裁定：

1. **端口 5321**，出处与排除过程写进 `web/e2e/frontLane.mjs` 文件头（5173 被 AGENTS §2 钉给
   唯一的 dev；5175/8320/8322 已各有主；5321 与 e2e 后端 8321 成对可读，且 netstat 实测空闲）。
   允许 `TP_E2E_FRONT_PORT` 覆盖，覆盖值非 1..65535 的整数就**抛错**而不是静默回落——静默回落
   会把 CI 配错变成「测了另一个端口」。
2. **单一真相源**：16 个 spec 里 53 处 `http://127.0.0.1:5173` 出现次数改读 `APP`
   ——其中 **9 个文件原本各自写着 `const APP = "http://127.0.0.1:5173";`**（局部常量，名字已经
   叫 APP 了，只是没人收口），它们的声明行被 import 顶掉，所以新增行里 `APP` 只多 44 处；
   `playwright.config.ts` 的 `FRONT` 也读同一个模块。此前出口分散在 17 个文件，改端口要改 17 处，
   这正是「各自起一套」的老形状。
3. 前端 preview 的 `reuseExistingServer` 改 **false**：端口被占＝上一轮没清场，响亮失败比
   静默复用便宜。另在 `globalSetup` 补一道 dist mtime 门（构建输入比 `dist/index.html` 新就中止）。
   这道门是**次级**的：`pnpm e2e` 自带 build，它只兜「手敲 `npx playwright test` 吃旧 dist」这条
   本批脚本正在走的路。口径＝扩展名白名单（进 bundle 的才算输入），`*.test.*` 不算——
   改单测不该拦住 e2e。
4. **不新增「仓库里不许出现 5173」的守卫**：凭据扫描的阳性对照表里本来就存着一行 5173 字面量，
   那种门会恒假。

代价与残留：本卡只搬前端车道，8321/9999 仍 `reuseExistingServer: true`（后端复用是好事，
它没有「吃快照」问题）；`web/e2e/globalSetup.mjs` 的 mtime 门只保证「构建后没人动过输入」，
不保证「这份构建对应某个 commit」——后者仍是调用方 build 步骤的职责。

### D429 ③ 的覆盖分母从手工名单改成自动判（批尾收口自查查出）

触发：收口 §4.3 时逐条核对自己写的规范，撞上那条常驻要求——「**每批做完把自己那一站的空态
testid 加进 `CTA_SITES`**」。查盘结果：本批在 `web/src` 新增了 **26 个** `*-empty` 把手
testid（`git diff` 实测：adb-case / api / case / defect / ds / env-group / fc / file-upload /
mcp-add / member-add / mock-rule / mock-service / notify-channel-create / org-create /
org-group-create / perf / plan-link-create / plan-report-generate / plans-create / review /
runs / scene / schedule-create / ui-element / version 等），而 `CTA_SITES` 里只有 2 条。
**没有任何门判「加没加」**——这条纪律的执行方式就是「下一个人记得」，而这正是本文件 §2 开头
反复在治的那个形状。

为什么不只是「把 26 条补进去」：补完之后下一批照样会漏，而且**没人能发现**（漏了不红）。
手工名单当分母必然随批次落后，落后了不响——恒真空的 ③ 比没有 ③ 更贵，因为它印「判定全通过」。

裁定（从产品设计/可维护性角度自行定的）：

1. **覆盖分母改成自动取**：新增纯函数 `primaryRule(tag, empties)`，对**本轮真的画出、且带可见
   按钮**的空态一律要求 primary（`ui/EmptyState` 的渲染契约：动作区仅在
   `primary || secondary || children` 非空时才出现，故「有可见按钮 ⇒ 有动作区」成立）。
   逐页自动跑 ⇒ 分母只取决于代码真实画出了什么，不取决于有没有人记得登记。本轮实盘分母＝
   **68 个**（34 页 × 2 视口 × 2 主题里真画出带按钮的空态），0 违规。
2. **「零可见按钮」明确不归本判据**：那是 `emptyStateActions` 棘轮的职责（基线 46，逐站有理由）。
   两处都判会造出两套会分叉的口径——同一个空态静态门说「正当无把手」、浏览器说「缺陷」。
3. `CTA_SITES` **保留但换职责**：只管「该画没画」。空态压根没渲染时 blanket 判据静默跳过
   （无对象可判），只有点名式 `mustNotPaint` 能发现「把手按下去没长出来」。这两件事不同源，
   合并成一条就会有一件被漏掉。名单前置自证（两站列表必须为空）原样保留。
4. **三条纯函数尺子自证**（植入即测、不等浏览器，任一没红就抛）：
   「无 primary 必须报」「有 primary 不许报」「零按钮不许报」。第二条防的是判据过严把最好的
   写法（有把手＋一句口径附注）判成缺陷；第三条防的是把棘轮的活抢过来。
5. **分母自己也要打印**：`primaryJudged === 0` 落成恒真提示。分母是 0 和全绿是两回事
   （本文件 §4.3 自己写的口径，现在轮到这条判据兑现它）。

变异自证（两次，都不靠 `git checkout --`：改动前先 `cp` 到自己名下的 `.tmp` 备份，改完用备份覆盖）：
① `!e.primary` → `e.primary === undefined` ⇒ 对照 1 当场抛「该报…实得 false」；
② 删掉 `visibleButtons > 0` 前置 ⇒ 对照 3 当场抛「不该报：零可见按钮…实得 true」。
两次都**死在浏览器启动之前**（脚本 rc=1，没有任何页面被打开），这正是把尺子自证做成纯函数的收益。

### D430 `web/scripts/*.py` 补一道 lint 门（批尾入库那枚 `.py` 查出的口径缺口）

**怎么查出来的**：本批把提交树 import 检查器从 gitignore 的 `.tmp/` 入库成
`web/scripts/commit_tree_import_check.py`（§210.63 十二）。入库后顺手想「CI 会替我 lint 它吗」，
一量发现**谁都不管它**：

- 门禁 ② 是 `ruff check app tests migrations scripts`，跑在 `working-directory: backend`
  （`.github/workflows/ci.yml:32,44`）——四条路径**全是后端相对**，`web/` 下一枚 `.py` 都不在读集里。
- 门禁 ⑤ 是 `pnpm lint`＝`eslint .`。它**确实**给 `scripts/**/*.{mjs,js}` 配了 rules 块
  （`web/eslint.config.js:66,76`；我第一版写「rules 只挂 `**/*.{ts,tsx}`」不准确，已按原文改），
  但 eslint 只认 JS/TS，`.py` 压根不进它的文件集。

⇒ 那枚 `.py` 是**版本库里第一枚落在所有静态门之外的 Python 源文件**。按本仓「护栏本身没人钉 = 装饰」
的口径，入库当天就得有门，否则它是第一枚、也只会是唯一一枚被注意到的。

**裁定（留痕而不挂待裁，业主划掉即翻案）**：

1. **不改 `.github/workflows/ci.yml`**。那是多个工具共享的流水线，AGENTS.md §4 把「改 CI/CD 管道」
   列进动手前要先问的那一类；而且加一步 CI 会让门在**推之后**才红。
2. **改成在 pytest 车道补 `backend/tests/test_d430_web_scripts_ruff.py`**。本地与 CI 的 ① 都会跑到它，
   零共享面改动，且比 CI 步骤更早（提交前就红）。
3. **规则集按引用传给 ruff**：`--config <backend/pyproject.toml 的绝对路径>`，不在测试里读出来
   再逐条翻译成 `--config 'lint.select = [...]'`。这条是**被实测打回来重写的**——叠多个
   `--config KEY = VALUE` 只有**一条**生效（现象：植入的超长行被判 `E501`，而 `E501` 明明在
   `ignore` 里），于是门会比团队真正约定的口径**更严**，四项测试全绿也是假绿。传路径连
   「抄漏一个键」这种错都不可能出现，且 `per-file-ignores` 之类将来新增的键自动一并生效。
4. **不带 `--isolated`**（我第一版写了它，两个理由都是错的，在此留痕）：其一，`--isolated` 与
   `--config <路径>` **互斥**，ruff 直接报错；其二，它会把规则集换成 ruff 默认 + 默认
   `line-length = 88`，恰好把本门要复用的项目口径替掉。至于「规则集随 cwd 变」——那是
   `E501` 恒假探针喂出来的**错觉**（我拿一条被 `ignore` 的规则当判据，两侧当然都"没命中"），
   换用 `F401`/`B006` 做判据后重测：绝对路径配置从仓库根与从 `web/` 跑，命中集合完全一致。

**DoD**：一主判据 + 三对照——① 版本库里每枚 `web/scripts/*.py` 过 ruff（一枚都没扫到就当场红，
不许静默绿）；② 植入未用导入判 `F401`（只证明 ruff 会响，是地基不是判据）；③ 植入可变默认参数
判 `B006`（`B` 不在 ruff 默认集 ⇒ 证明 `select` 真从权威进了命令行）；④ 植入「默认参数是函数调用」
**不判** `B008`（`B` 含 `B008` 但项目 `ignore` 豁免它 ⇒ 证明 `ignore` 也进了命令行；
上面那个叠配置的 bug 正是被这条抓回来的）。命令行里出现任何规则字面量也算红——那说明有人又把
权威抄成了第二真源。

**落位口径（别踩 ① 的 taint）**：`backend/tests/` 的新文件会被在飞的 ① 收集，
但收集完成后才落的文件**不在**那一轮的统计行里 ⇒ 那一轮的绿证是给旧树发的牌。
所以顺序固定为：① 落地 → 落该测试 + 两次提交 → **重跑一次全量 ①** 作为证书。

### D431 证书 ⑦ 红查出的一条：Pilot 浮窗默认位压住回收站操作钮（批尾收口时被迫立项；**2026-12-08 勘**——首版标题写「D418 的新夹取让浮窗压住按钮」，机制是假的，见本卡「能钉死的事实」段）

**怎么查出来的**：批尾全量 ⑦ 首跑（`.tmp/g7_e2e_2026_12_08_d429.r1.exit`，`e2e_rc=1`，
1 failed / 132 passed / 2 skipped）红在 `pilotDraft` ④「ADB 设备卡点让 Pilot 排查」，而它在基线 ⑦
（`.tmp/g7_e2e_2026_12_07_d416.exit`，133 passed）里是 `ok`。定向隔离重跑必红 ⇒ **不是抖动**。
**2026-12-08 勘**：本卡首版写的是「红在本批 D425 自己写的那条腿」，那是叙事不是归属——④ 这条腿自仓库重开基线
`7fc85c6`（2026-11-22）就在，D425 那枚 `3dba674` 的 `--name-only` 里一个 e2e 文件都没有，批期内唯一动过这份 spec 的
是 D428 `3d8fb0d`（端口搬家）。取证见台账 §210.63 §二十三。

**定位方法（留形，下批撞见同类不必再猜）**：`--trace=on` 跑那一腿，把 `trace.zip` 里的 `2-trace.trace`
按 JSONL 解：pending action = 有 `before` 无 `after` 的那一条，它的 `log` 事件（按 `callId` 归组）逐行写着重试理由。
本轮唯一 pending 的 `click` 目标是 `adb-device-restore`，理由每行都是
「`bench-stream` from `pilot-window` subtree intercepts pointer events」；后端日志同时**一条
`POST /adb-devices/<id>/restore` 都没收到** ⇒ 点击从未派发，不是断言写错、也不是服务端慢。

**能钉死的事实**：`DEFAULT_GEO` 480×620 在 e2e 的 1440×900（`web/playwright.config.ts:24`）默认位实算成
`x∈[952,1432]`、`y∈[204,824]`（`defaultGeo`，`web/src/agent/float/useDragWindow.ts:38-43`），回收站那张卡的操作钮
正落在这块地方里；关掉窗才点得到。**基线 ⑦ 跑在这段区间落盘的改动之前**，所以这一腿没在那个末态几何下跑过。
**2026-12-08 勘（本卡首版把机制写错了）**：首版写「D418 把夹取改成整窗入屏 ⇒ 默认位压住按钮」。现量对不上——
默认位由 `defaultGeo` 产、不经夹取；D418 只把纵轴让位从裸 `88` 改成 `BALL_CLEARANCE`（46+22+8=76），窗脚 812→824，
横轴 `clampX(952,480,1440)` 新旧同值、`.tpf-win` 的 z 仍是 1200 ⇒ D418 带来的唯一新覆盖是 `y∈(812,824]` 那 12px。
同一区间 `web/src/pages/adbDevices.tsx` 被 `5df4baa`／`647d46d` 重写过标记（按钮位置随布局走）。
**归因因此降到「基线 ⑦ 之后落盘的 `web/src` 改动」这一族，不指名哪一枚**——二分的证据（那份 trace）已被
自己的重跑覆盖。判别句：**「我算出来的是「现在的矩形」，而句子里写的是「什么动了」——这两个命题要的是同一份证据吗？」**
全量取证见台账 §210.63 §二十三。

**裁定（留痕而不挂待裁，业主划掉即翻案）**：**产品侧不改，改测试**。非模态、可拖、可缩、可关的浮层
压住底下内容时，真人的动作就是关掉或拖开；关闭键的原话「关闭 Pilot（会话继续运行）」说的正是这个用途
（`web/src/agent/float/PilotDock.tsx:90`）。所以 `web/e2e/pilotDraft.spec.mjs:430` 在回收站那三段之前
按真人做法关窗，并断言球回来（窗开时球让位成 `display:none`）。同族先例＝`parkBallAway`（`8306557`：
悬浮球默认停在右下、压在行 `⋯` 菜单项上，测试先把球挪到左上角）。
**不采用的两种弱化**：给 `click` 加 `force` 或 `pointer-events: none` —— 那等于把「浮层压住按钮」这个
真实可用性缺陷从测试里抹掉，而不是处理它。

**顺带记一笔存量（不修）**：`cancelled` 被 `backend/app/modules/functional/schemas.py:553` 的 `status`
pattern 拒掉，异常又被 `backend/app/core/automation_sync.py:63` 的 `except Exception` 吞成 warning
⇒ 基线绿证里同样有这一发，与本批无关；要不要让 pattern 接受 `cancelled` 属下一批口径。

**落位**：`web/e2e/pilotDraft.spec.mjs` +15 行（提交 `f4fdca8`）。**2026-12-08 勘（首版的谓词是假的）**：
首版写「`web/e2e/**` 不在 ① 的读集里（现量 `backend/tests` 无任何测试读 `web/e2e/`）」——现量正相反，
`backend/tests/test_no_hardcoded_credentials.py:50` 就把 `web/e2e/` 列在 `_CODE_DIRS` 里，且
`_tracked_files()` 走 `git ls-files`（`:82`），所以门禁 ① **确实读这份 spec**。结论不变但理由要换：
新增的 15 行拿同一把尺子扫（形状规则 `_SHAPE` + 已知串规则）零命中，凭证门当场重跑
`pytest tests/test_no_hardcoded_credentials.py -q` rc=0（`.tmp/d456_cred_gate.log`）⇒
**被读 ≠ 被改变判定**。判别句：**「我说的是「没人读它」还是「读了但结论不变」？这两个谓词的验证方式完全不同。」**

**DoD**：定向 `pilotDraft -g "④"` 绿（`.tmp/d455_fix_pilot4.log` 的汇总行 `1 passed`——**这份日志没有
`*_rc=` 字段**，按本批 §二十 立的口径它只算"正文证据"，不算证书；当时没带 rc 是因为修法要抢在 ⑦ 重跑前自证，
而 ⑦ 一在飞就独占 5321/8321/9999，没法再补跑一次带字段的定向跑）；⑥ 在含本改动的树上复量
（`tsc_rc=0` 见 `.tmp/d455_tsc.log`，`vitest_rc=0` 见 `.tmp/d455_vitest.log`，两份都有字段）；全量 ⑦ 重跑落
`.tmp/g7_e2e_2026_12_08_d429.exit` 且 `e2e_rc=0`，分母与基线 133 passed / 2 skipped 对齐。

**2026-12-08 补（引证书要钉 `end=`，见台账 §210.63 §二十五）**：上面那句只写了证书**路径**，而 `.exit`
会被启动器覆写——该路径下今天有过三枚读数（红证 `.r1`、收盘那枚绿证 `.r2`、以及为覆盖本勘误而重跑的
第三枚）。本卡引用的这一枚是 **`end=2026-12-08T04:37:49Z`**（`e2e_rc=0`，`133 passed / 2 skipped`，
skip 的是 `mixedScene.spec.mjs:172`／`:243` 两条假设备腿，与基线同档）。
覆盖面不靠"`end` 晚于全部提交"来保证——那份 bundle 是脚本**开头**的 `pnpm build:e2e` 产的
（`.build.log` mtime `04:33:20Z`），早于本勘误的提交，所以判据换成两条现量：构建后落盘的提交
`git show --name-only` 命中 `^web/` 的行数为 0；`git diff --stat 5d4675d..HEAD -- . ':(exclude)docs/'`
输出为空 ⇒ 除 `docs/` 外整棵树一个字节没变，被测 bundle 与 HEAD 的 `web/` 同源。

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
   **① 的那一枚必须是 D430 落盘之后跑的**：pytest 在会话开头一次性收集，收集结束后新落的
   `backend/tests/*.py` 不进那一轮统计行 ⇒ 先落证书、后落门，那张绿证证明的是**没有这道门**的树
   （判据同「改的时间 < ① 收集的时间」那条 taint 口径）。落 D430 后重跑，**新增 6 条**，
   分母以**上一轮自己的 `N passed` 读数**为基线加 6 —— 不要拿 §4.2 开头那个 3641 当被加数：
   那是 D416 那轮（更早的树）的读数，本批的 D422 后端测试文件是它之后才落的盘。
3. 真浏览器量测：1440 与 1285 两档 × 日夜两主题，逐页复核——
   浮窗入屏、工作台无孤行、元素库表达式列可读、空表 0 横滚、空态有主按钮。
   **这是规范 §13 A1–A12 的正式复验，不能只靠测试绿。**
   **落盘为可重跑的工具：`web/scripts/ux-geom-sweep.mjs`**（本批收口时从 `.tmp/` 提进版本库，
   读数落 `web/.tmp/ux-geom-sweep/measures.json` 供复核（**2026-12-08 勘**：原文写的是 `.tmp/ux-geom-sweep/measures.json`，那是死指针——`ux-geom-sweep.mjs` 的 `OUT` 是相对路径，而脚本按本条用法从 `web/` 起跑，所以文件落在 `web/.tmp/…`；照原文在仓根找不到，且脚本 stdout 打印的也是它自己那份相对路径，**连 stdout 都会指错地方**。已登记下一批：让脚本打印绝对路径，别让人靠猜 cwd 复核）。它自带三条**浏览器内**阳性对照，另有
   三条**纯函数**尺子自证（D429 补，植入即测、不等浏览器），
   并把「本轮没跑到的判定」当**恒真提示**单独打印（分母缺失与全绿是两回事）。
   **每批做完把自己那一站的空态 testid 加进 `CTA_SITES`**——不加，③ 对新一批就是恒真空。
   （**D429 已作废这条**：③ 的覆盖分母改成自动取「本轮真的画出且带可见按钮的空态」，
   见 §D429；`CTA_SITES` 只保留「该画没画」那一半。）
   **补一页：系统设置 → 审计日志**（本批把它的 `scroll.x` 从写死 860 改成现算，
   且它没有勾选列、有一列无宽）——jsdom 无排版引擎，改动的真实效果只在浏览器里可判：
   默认列下横向溢出应为 0，藏掉「操作人」后表宽必须跟着缩（不缩＝改错了地方）。
4. 台账纯追加一节（`§210.63`）：前缀行数与 md5 先抓后证，只追加不改写历史。
   **锚已抓（2026-12-07 16:22Z 实测）**：`wc -l` = 23206 行，
   `head -23206 … | md5sum` = `b619af78754ae99914de4147143ad45d`；追加后必须仍以此前缀摘要为前缀。
   **✅ 已兑现（2026-12-08）**：`head -23206` 复算仍是 `b619af78…`，
   `grep -c '^### 210\.63 '` = 1，全文件 U+FFFD = 0、行尾全 CRLF（字节级判，不信 `grep \r`）。
5. 迁移链头推进到 `0092`。**✅ 已兑现（2026-12-08，逐条核过工作区）**：`0092_failure_kind.py` 在盘，
   6 个 model 测试的 `heads == {"0092"}` + `parents["0092"] == "0091"` 全同步；本条原本警告的
   「链头绿、链路红」半修没发生——`test_d410_connect_plan.py:928` 的回溯起点已是 `"0092"`、
   `:944` 的 EXPECT 断言已是 `'"0092": []'`，`check_migration_down.py` 的表也认得链尾。
   （开工前盘上实测是链头 `0091` / 92 项目录，那两句是**当时的现状**，不是目标值，别照抄。）
6. **接线的收口断言（防孤儿能力，逐条 grep 才算数）**：批尾在工作区跑
   `grep -rn "failure-distribution\|flaky\|buildRunPilotDraft\|askPilotAboutRun" web/src --include=*.tsx --include=*.ts | grep -v "\.test\."`
   ——四者都必须有**生产代码**命中（不是只有词表/纯函数自己）。D422 那一刀就是栽在
   「后端 + 纯函数齐备、页面一个没接」，本批若仍以「纯函数有单测」交卡，等于把一个孤儿
   留进商用代码。为避并发（两 agent 同改 `runs.tsx` 会互毁），**失败类型列接进 `runs.tsx`
   这一条被显式后置**：单元格渲染器与标签逻辑先落在独立模块并自带单测，接进列数组是两行活——
   批尾必须补完再跑 ①/⑦，否则本条判红。
7. **写死表宽归零（D424 溢出那一族的类门）**：`web/src/scrollX.contract.test.ts`。
   它扫 `src/**.tsx`（排除测试）里所有 `scroll={{ x: … }}`，x 是字面量数字即判违规。
   调用点全部现算：`api.tsx`（`apiScrollX`）、`reports.tsx`（下限 200）、
   `settings/AuditTab.tsx`（下限 220，推导在源注释）、`runs.tsx`（下限 0）、
   `performanceReports.tsx`（走 `columnsScrollX`，立门之后新长出来的一处）。
   **调用点的个数与行号都不写在这里**（2026-12-08 勘：原文写「四处调用点」并带
   `reports.tsx:317` / `runs.tsx:441` 两个行号，实测已多出 `performanceReports.tsx` 且行号全漂移——
   那句话是立门当时的现状，第 5 条早就警告过「现状当目标值」会自己变假，而**勘误段自己写下的
   新个数与行号同样会变假**，所以这里一个数都不留）。现量（阳性对照，同域不限值）：
   `grep -rn "scroll={{ *x:" web/src --include=*.tsx | grep -v "\.test\."`；
   其中「值为裸数字」那条腿判全部为空（阴性——必须有前面那条阳性才引得住）。
   **✅ 已收口（2026-12-08，原「批尾必须清空棘轮表」这条已兑现）**：D424① 把
   `runs.tsx` 的 `x: 980` 改成现算后实测写死数＝0 处，于是删掉 `DEAD_SCROLLX_ALLOWED`
   与下界腿，上界腿直接判 `toEqual([])`（判全部）。两腿棘轮的口径沿革留在测试文件头注，
   别把它当成「本来就这么严」——没还清的债（如 `emptyStateActions` 的 NO_PRIMARY_BASELINE）
   仍用两腿。
   **这条门盖不住的两处，说清楚免得当成盖住了**：① 它只判「数字是谁写的」，不判
   「现算的账算得对不对」——账的语义（百分比宽不计入、空列集也得是勾选列+下限）
   由 `shared/listFilters.mirror.test.ts:249` 钉；② 某一列漏写 `width` 会让现算合计
   **静默少算**（`runs.tsx` 现给 `flexibleFloor=0`，靠的正是「9 列全带数字宽」这个前提，
   前提破了门照样绿）。静态侧不补：要判「这页有没有无宽列」得在运行时抛（商用页面
   为口径问题崩给终端用户看＝不可接受）或写一份 TSX 列数组解析器（本仓唯一先例
   `test_d348` 解析的是普通 `.py`，而 antd 列数组嵌在 JSX 属性里带三元与展开，
   新解析器自己就是缺陷面）。**改由上面第 3 条的真浏览器扫描兜**：默认列与藏列两种
   状态下横向溢出都必须为 0——少算的那一截正是从溢出量里读得出来的。

## 4.5 批前基线与门禁运行陷阱（先钉死，否则批尾红无法归因）

**批前基线（2026-12-07 16:23–16:25Z 实测，当时工作区＝HEAD＋仅本计划文档）**：
`tsc -b` rc=0；`vitest run` **203 files / 2994 passed**（85.29s，日志 `.tmp/prebatch_web_vitest.log`）。
**后端 mypy 基线已漂移，批尾别拿台账的 31/6 对**（2026-12-08 02:52Z 实测
`.venv/Scripts/mypy.exe app` = **9 errors in 5 files（checked 283 source files）**，
九条全在 beat/defect/functional/schedule/scenario，D422 实现文件 0 条）：台账末段反复记录的
是 `31 errors in 6 files (checked 255 source files)`（`grep -oE "[0-9]+ errors in [0-9]+ files" 台账`
实测：229/238/239/240/252/255 六档源文件数都出现过，最近一档 255），而盘上已到 283 个源文件、
错误反而少了 22 条——期间别的工具修掉一批。**本批的判据是「相对 9/5 零新增」，不是「相对 31/6」**；
沿用旧数会把「存量已被别人修掉」误读成「我修好了 22 条」，反过来也会让归因失真。
①/⑦ 的上一枚绿证（基线，非本批）：`.tmp/g1_full_2026_12_07_d416.exit` `pytest_rc=0`
3641 passed/12 skipped（1:54:21）、`.tmp/g7_e2e_2026_12_07_d416.exit` `e2e_rc=0` 133 passed/2 skipped。
批尾任何红先与这四个数对照，才能区分「本批引入」与「存量」。

**运行陷阱（照 `.tmp/g1_full_2026_12_07_d416.sh` / `g7_…d416.sh` 头部注释执行，别重写口径）**：
1. ① 在飞期间**任何连库 pytest 都不许起**（含单文件）——`conftest` 会话级 DROP+CREATE 会把
   `testpilot_pytest` 从在飞的 ① 脚下抽走，43% 起级联 E/F。d415 那枚就是这么作废的
   （留档 `.tmp/g1_full_2026_12_06_d415_TAINTED_manual-db-drop.log`）。
2. 两枚脚本一律 `unset TP_DB_URL TP_REDIS_URL TP_E2E_DB_URL TP_E2E_REDIS_URL TP_BACKEND TP_TEST_SCHEMA`
   ——继承到这些 env 会把测试打到 dev 库/错 Redis（queued-stall 陷阱）；退出码一律不经管道。
3. ~~⑦ 要求 **5173 没有 dev**~~ —— **D428 作废这条**：e2e 前端车道搬到专属端口（默认 5321，
   出处与推导见 `web/e2e/frontLane.mjs` 文件头），且 preview 的 `reuseExistingServer: false`
   ⇒ 既不复用别人的 dev，也不接受端口被占。**新的前置改成两条**：a) 5321 空闲（被占＝上一轮
   preview 没清场，响亮失败）；b) `dist` 必须来自 `pnpm build:e2e`（`probe.html` 夹具只在 e2e
   mode 进构建入口）——b 现在除了脚本自带 build 外，还有 `globalSetup` 的 mtime 门兜一道。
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
