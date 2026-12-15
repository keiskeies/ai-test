# MeterSphere 完整功能复刻 · 缺口台账

> 日期 2026-12-14。这一份是**唯一口径**的复刻缺口台账：G 编号沿用
> `2026-12-08-metersphere-full-parity-plan.md` 的 G01–G17，并补 G18–G38。
> 计划里那些「NNN passed」是当时那台机器那次 venv 的实录，本台账不抄数字，只写
> **判据与文件行号** —— 判据可以被复跑，数字不能。
>
> 与两份计划的关系：`2026-12-08-*-parity-plan.md` 是**设计**（D1–D10 的裁定仍然有效），
> `2026-12-12-ux-polish-plan.md` 是**在飞的活**（R-1 正在做）。本台账是**现状与差距**，
> 每格都要能被一条命令复验。

## 0. 判定口径（先定尺子，否则每轮复核都会重新发明一遍）

一个 G 判 `DONE` 要**四条腿同时在场**，缺一条就是 `PARTIAL`：

1. `@service` 且 `name=` 存在，**且**该 `*_services.py` 登记在 `app/main.py:_SERVICE_MODULES`
   —— 没登记不报错，表现是前端 404，所以「看着有」不等于有（AGENTS.md/R64 的假绿坑）。
2. 页面挂在 `web/src/app.tsx` 哈希路由表 **且** 在 `web/src/layout/navMenu.tsx` 有入口。
   只挂路由不挂菜单 = `navRoute.contract.test.ts` 会绊红，所以真发货的两处必同时改。
3. `web/src/api/<域>.ts` 有手写请求层（生成物 `schema.d.ts` 不算，它禁止手改也不许随手重跑）。
4. 至少一条**真跑过它**的测试（`backend/tests/` 或 `web/src/**/*.test.ts*`）。

判 `MISSING` 的反面清单（这些都**不是**实现）：关键字命中、类型/枚举/常量、
有列没写入方、TODO、文档里的一句话。「表里有这一列」正是假复刻被当成进度的方式。

`裁定不做` = 计划 §5 的 D1–D10 或 §12 明确排除，带 D 号，不算缺口。

## 1. 两侧体量（2026-12-14 实测，命令附后）

| 维度 | MeterSphere v2.10 | TestPilot 现状 |
|---|---|---|
| 后端服务单元 | 176 个 `*Controller.java` | 637 个 `@service` 注册名 |
| 映射端点 | ~1508 个 mapping 注解 | 同上（五合一投影：路由+OpenAPI+Agent 工具+权限+审计） |
| 领域模块 | 8 个顶层服务 + framework | 34 个 `app/modules/*` |
| 数据表 | 未采（迁移体系不同） | 119 个 `__tablename__`，链头 `0104` |
| 前端路由 | 未采（本次无浏览器） | 73 条哈希路由，62 个菜单叶子 |
| 前端请求函数 | — | 73 个（`web/src/api/*.ts`） |

复验命令：

```bash
cd /d/item/metersphere && for m in api-test test-track ui-test performance-test project-management system-setting workstation report-stat framework; do find $m -name "*Controller.java" | wc -l; done
cd /d/item/ai-test && grep -rhoE 'name="[a-z0-9_]+"' backend/app/modules/*/*services.py backend/app/modules/*/service.py backend/app/modules/*/services/*.py | sort -u | wc -l
```

**体量结论**：端点数我们已经多于 MS 的 1/2（637 vs ~1508），但这**不能**读成「复刻了一半」——
MS 的端点里有大量同一功能的 CRUD 拆分与 xpack 桥接，我们的 `@service` 一个名字同时是
五个出口。功能面只能逐 G 判，不能按比例推。

## 2. 三个结构性事实（决定"完整复刻"这四个字能承诺到什么程度）

1. **MS 有一整套企业版功能，这份源码里没有实现。** `D:/item/metersphere` 里企业版只剩
   `framework/sdk-parent/xpack-interface` 这个**桥接**模块，字面的 `x-pack/` 目录 `find`
   不到（`find . -maxdepth 2 -type d -name "x-pack*"` 零命中）。
   2026-12-15 重数了这个模块的 49 个 `.java`：**12 个** 是 `interface`/注解、
   **31 个** 在 `dto/` `request/` 下是数据壳、剩下 **6 个** 带类体：
   `config/LicenseInterceptor`、`license/controller/LicenseValidateController`、
   `license/model/License`、`resourcepool/controller/ValidQuotaResourcePoolController`、
   `resourcepool/engine/provider/ClientCredential`、
   `resourcepool/service/ValidQuotaResourcePoolService`。
   ⇒ 所以「照源码复刻」覆盖不到的是**这 6 个类指向而实现缺席**的那些能力（许可校验本体、
   资源池调度引擎），以及**接口在、无实现子类**的能力（`IssuesPlatform` 只有
   `LocalAbstractPlatform` 空壳与 `TapdPlatform` 真实现 ⇒ Jira / 禅道 / AzureDevops 三个平台）。
   旧版这句还列着「企业报表/定时邮件、外部平台同步」两整项 —— 前者经 §6.5 修正④ 已证在
   社区侧（`report-stat` 整个模块 + 无许可门），后者只剩三个平台成立 ⇒ 别再照抄这句。
   「台账里凡标 `企业版` 的 G 都是这一类」同样过期：2026-12-15 之后全表只有 G20 的
   半边（Jira/禅道/AzureDevops）还带这个判级，见 §3 那行。
   **两处已核实的修正（2026-12-14 重量，别照抄旧结论）**：
   ① **配额不在其列** —— `framework/sdk-parent/sdk/…/quota/controller/QuotaController.java`
   / `quota/service/BaseQuotaService.java` / `quota/service/QuotaManagementService.java`
   全在社区侧源码里，门在 **controller** 上的 `@RequiresPermissions(SYSTEM_QUOTA_*)`
   （:33/:44/:62 等）而不是 license 门，G25 属「可读源码、可对齐语义」而非「覆盖不到」；
   配额那侧唯一沾到 xpack 的实现是 `resourcepool/service/ValidQuotaResourcePoolService`，
   而它也只是拿配额过滤资源池，不是配额管理本体。
   （旧版这行写「xpack-interface 里**唯一**的带实现类」，2026-12-15 重量为假：那个模块里
   带类体的 `class` 有一大把，`license/controller/LicenseValidateController` 也算 ——
   只是绝大多数是 `dto`/`request` 数据壳。收窄成「配额那侧唯一沾到的」才是真话。）
   （旧版还带过一个「`BaseQuotaService` 14 个 public 方法」的计数，同次重量
   复现成 13、且换一把 grep 就变 ⇒ 计数删掉，只留路径。理由见 §6.5 修正③④⑤。）
   ② **ui-test 模块不是反编译产物** —— `ui-test/` 有 597 个真 `.java`、零反编译水印
   （`Decompiled by`/`CFR` 全仓零命中）；带编译字节码的是 `ui-test-app/`（721 个 `.class`、
   零 java），那是发行包不是源码缺失。
2. **两个缺口不能靠糊代码摘掉**：G20（缺陷平台外部同步）里那个 `bug.sync` 开关被
   `web/src/layout/applicationFlags.contract.test.ts:42` 钉成「不许回来」（注释原话
   「没有 Jira/禅道 同步器，开关打开也没人读」）—— 注意它**只钉这一个键**，
   不是「把整个 G20 钉成空实现」（本行旧版那么写，经 2026-12-15 重量为夸大，见 §6.5 修正③）；
   G27（插件上传/安装）的模型注释自己写着「登记≠装载」。这两条的"完成"必须是真的接进去。
3. **两个缺口需要先建基础设施**：G25（配额）与 G38（性能与首屏）都要求**测量**——
   G38 至今没有一条虚拟化/懒加载的现网数据，计划 §8.3 的性能目标从未被量过；
   没有测量就没有"达标"可言，先建量具再谈补齐。

## 3. G18–G39 判定（2026-12-14，逐条带判据的明细在 `.tmp/sdd/p1p2-parity-G*.md`）

明细文件在 gitignored 的 `backend/.tmp/sdd/` 下，**故意**不放仓库（它们是取证过程，
含大量行号快照，会腐烂）；本表是结论。明细丢了可以按 §0 的尺子重量。

| G | 缺口 | 判定 | 一句话判据 |
|---|---|---|---|
| G18 | 工作台「我的关注/我创建的」独立页 | DONE | 服务+页面+api+测试四腿齐 |
| G19 | 通知中心/消息设置细化 | PARTIAL | 缺事件轴与工作空间级模板 |
| G20 | 缺陷平台外部同步（Jira/禅道/TAPD） | PARTIAL | **拆开判**（§6.5 修正③）：社区侧真有 TAPD 实现，Jira/禅道/AzureDevops 无 ⇒ 那三个才是企业版 |
| G21 | 计划报告分享/总结/目录/有效期 | PARTIAL | 有分享与改名，缺总结编辑与有效期管理 |
| G22 | 接口引用关系图/批量运营 | PARTIAL | 有引用列表，缺关系图 |
| G23 | 评审「开始评审」流程与结果分布 | DONE | 四腿齐 |
| G24 | 系统参数：邮件/LDAP/模块/显示/认证 | PARTIAL | **一个凭据类页签都没有**（原写「有 LDAP 登录腿」经 2026-12-15 重量为假，见 §6.5 修正①） |
| G25 | 配额管理 | PARTIAL | 需先建计量设施（见 §2.3） |
| G26 | 用户组「应用范围/成员」治理 | PARTIAL | 有角色权限，缺应用范围 |
| G27 | 插件上传/安装/授权版本 | PARTIAL | **原判「社区无装载路径」是假的**（§6.5 修正⑤）：社区源码有真装载（`PluginManagerUtil.loadPlugin` → `PluginManager.loadJar`）+ 开机监听器；缺的是我们这侧的装载 |
| G28 | UI 阻塞命令 + 流程控制 + 弹窗 | PARTIAL | 24 命令中 5 个显式 BLOCKED |
| G29 | 性能报告详情（分位/TPS/趋势） | PARTIAL | 有基础指标，缺分位与趋势 |
| G30 | 报表定时邮件/企业报表 | PARTIAL | **判错了方向**（§6.5 修正④）：`report-stat` 在社区源码里、且被 docker-compose 装了；我们这边调度腿也已有（`app/beat.py` + `modules/schedule`）⇒ 缺的是「报表模板 + 收件人 + 发送」这条业务腿 |
| G31 | 用例版本历史（同 ref 多版本） | MISSING | 且 `version_id` 命名与 D295 已占的同名概念冲突 |
| G32 | 模板跨项目复制 | DONE | 四腿齐 |
| G33 | 密度/主题/语言 i18n 全站一致 | PARTIAL | **i18n 为零**：`package.json` 无该依赖，`app.tsx:345` 硬 `locale={zhCN}`；另有 51 处裸 `<Table>` 绕过密度 |
| G34 | 帮助/API 文档入口 | PARTIAL | 有入口壳，缺内容 |
| G35 | 全局回收站视图统一 | PARTIAL | 计划删除按设计是物理删（`_purge_plan`，注释明确拒绝「回收站」措辞） |
| G36 | 列设置/保存视图全列表统一 | PARTIAL | 75 个表格文件中 44 个没有列设置 |
| G37 | 无障碍与键盘操作 | PARTIAL | 无系统性键盘导航 |
| G38 | 大列表虚拟化/报告懒加载 | PARTIAL | **零虚拟化**；`report_get` 无界 `.all()`；perfReports 约 10 页后静默截断 |
| G39 | 删除保护：不许删掉**正在执行**的执行容器 | MISSING | 2026-12-15 新发现（并行会话核源码时提出、我复验）：`testplan/services.py:3435-3443` 的 `plan_report_delete` **零执行中判据**，直接级联删明细再删头。判据可借 `plan_run_terminal` 那侧现成的 `left` + `INFLIGHT_STATUSES`（:4035 / :2524）⇒ 执行中返 409。现状后果实测是「静默无害」（收尾全 `SET = 现算值` 的 UPDATE，命中 0 行不抛），所以这条是**把静默钉成契约**而不是修 bug：除 409 门外还要一条腿钉「容器已删而收尾迟到不炸」，否则日后有人把 UPDATE 改成 read-modify-write 就变成 MissingGreenlet |

> **G38 不是「没人做」，是有一处真实张力**：全仓 `virtual` 只出现在 5 个地方，
> 且**全是 `virtual={false}`**（`pages/schedules.tsx:622/625/635/638` 的 Select、
> `settings/RolesTab.tsx:236` 的 Tree），`RolesTab.tsx:232` 的注释写明理由：
> 「全量挂载…也让测试能点到叶子」。也就是说打开 antd 的 `virtual` 会让现有测试点不到叶子节点 ——
> 上虚拟化要连带改测试策略（jsdom 下虚拟列表只渲染视窗内的行），
> 这条工作量不在「加个属性」上。别把它记成一行改动。

小计（G18–G38）：3 DONE / 14 PARTIAL / 4 MISSING。

## 4. G01–G17 复核：**8 条已出结论，9 条待补**

计划 §4.1 那 17 条的判定日期是 2026-12-08，此后落了约 200 个提交，
其中 R-1（执行报告对象）、F-10、D295、D340、D410 等都直接改了这些 G 涉及的域。
逐条按 §0 的尺子重量，明细在 gitignored 的 `backend/.tmp/sdd/g01-g17/verify-Gxx.md`。

**本轮只出了 8 条**：17 个复核 agent 里 9 个在上游额度耗尽时死掉（429），
未回件的不给判定 —— 按本节开头那句话的纪律，宁缺不抄。

| G | 缺口 | 判定 | 一句话判据 |
|---|---|---|---|
| G01 | 工作空间层（成员/项目归属/配额/隔离） | **PARTIAL** | 管理面四腿齐（12 个 `@service` + 路由 + 菜单 + 测试，成员/归属/配额三子能力 DONE）；行级租户隔离按计划 D2 主动裁撤（不算缺口）。**成因在第四子能力**：「登录返回 workspace / 可切换」缺场 —— `workspaceApi.mine()` 零消费者、无 `WorkspaceSwitcher`、`auth/store.ts` 无工作空间态 |
| G02 | 计划详情按类型分 Tab | DONE | `GET /plans/{id}/cases`（五值词表）驱动五个懒挂类型页签，前后端测试俱在 |
| G05 | UI 命令面板分类 + 阻塞命令 | DONE | `BLOCKED_1C` 已清空、命令 24→29、`ui_core` 真实现；债见下方 B-1 |
| G07 | 性能 JMX 场景导入 | DONE | `perf_case_import_preview/commit` + `parse_jmx` 落线程组/CSV 快照；债见 B-2 |
| G09 | 报表统计报告构建器 | DONE | 13 个 `@service`（含 preview/export/快照比对）+ `/analysis` 路由菜单 + 请求层 + 测试；债：抽屉宽度 70% 非字面全屏、数据集广度小于计划 §6.5 |
| G13 | 测试跟踪首页完整面板 | DONE | 11 块卡由 11 个 `@service` 驱动，覆盖计划七项，前后端测试俱在 |
| G14 | 接口首页 + CASE 视图 + 单接口 MOCK Tab | DONE | `/api-home` + `/api-case-view` + MOCK 六个绑定端点，前端三页各一套组件测试、后端 `test_d459`；债见 B-3（含一条**幻影测试引用**） |
| G15 | 接口导入格式矩阵 + URL 定时同步 | DONE | 六源白名单 + `_PARSERS` 分派 + 同步源 CRUD + `openapi_sync` 定时任务；债见 B-4 |

小计（已出结论的 8 条）：7 DONE / 1 PARTIAL。

**未出结论的 9 条**：G03（计划报告统计预览）、G04（UI 场景层）、G06（UI 报告列表/详情）、
G08（性能压力/高级配置 + 资源池）、G10（项目治理 10 子页）、G11（系统设置缺口）、
G12（全局多页签路由）、G16（功能用例脑图工作视图）、G17（个人设置补齐）。
重量方法不变（§0 的尺子 + 该 G 的计划原话），补齐前不要把计划 §4.1 的旧判定搬进来。

### 四条已核实的测试债（都不翻转上面的 DONE，但都是真活）

这四条来自完整性批判者的点名，**每条我都自己复跑过 grep 确认**，不是转述：

- **B-1 · G05**：新解锁的 8 条命令里只有 `upload`/`switch_frame` 有执行级 `run_ui` 测试
  （`test_ui_core.py:279` 那条还只测错误路径），`if`/`loop` 靠 `test_g04_scene_exec`。
  `download` / `switch_window` / `dialog_accept` / `dialog_dismiss` / `rightclick` / `drag`
  六条全仓只出现在 `validate_commands`（保存期校验）与 `test_ui_case.py:184-187` 的建案测试里 ——
  **执行行为没被量过**，处理器在场不等于跑得对。
- **B-2 · G07**：`jmx.py` 的 CSV 列回填（`csv_columns` / `_csv_dataset`）在 `backend/tests` 下零命中；
  多线程组 JMX 夹具也只喂给翻译层测，没喂进 `parse_jmx`。这两个是执行期取数的入口。
- **B-3 · G14**：`/api-home` 聚合与 `/mock-rules-by-definition` 六个绑定端点在后端**零测试**
  （`grep -rln "api_home_summary\|mock_rules_by_definition" backend/tests` 为空），
  前端覆盖全在 client 层 mock。而 `app/modules/api_test/home_services.py:10` 的 docstring
  引用了 `tests/test_c1_api_home.py` —— 该文件**在工作区与全量 git 历史里都不存在**。
  这条最该被钉的「首页数字与列表默认视图同源」红线目前无人守，且注释会误导下一个人去跑它。
  D459 正是同类事故（反射漏列 → 端点 500 → 前端 `silent:true` 咽成空表）。
- **B-4 · G15**：`importer_jmeter` / `importer_metersphere` 两源在 `IMPORT_SOURCES` 白名单与
  `_PARSERS` 分派里（`import_services.py:41-42`）但零 pytest（六源提交自己承认）；
  同步任务的 `_fire_openapi_sync` 支路 `fire_task` 出现次数为 0。

## 5. 在飞的活（别与 G 台账重复计账）

| 卡 | 状态 | 提交 | 与 G 的重叠 |
|---|---|---|---|
| R-1 T1 报告表结构 | 已提交、迁移已应用 | `57433c9`（0104） | G02/G03 的前置 |
| R-1 T2 report_id 透传 | 已提交 | `7257ea1` | — |
| R-1 T3 报告生命周期 | 进行中 | — | G03 |
| R-1 T4–T8 | 未开始 | — | G03、G21 |
| R-3 运行记录自刷新 + SSE | 未开始 | — | 纯前端 |
| R-6 执行配置层（模式/池/队列） | 未开始 | — | 见下方依赖边 |
| S-1 缺陷带执行现场 | 未开始 | — | 要迁移 → 号位 `0105`（仍空） |
| S-2 报告落到具体 run | 未开始 | — | `plan_report_item.run_id`，要迁移 |

**两条依赖边，现在就得记下**：

1. **R-6 的现状描述在 T3 之后会失效。** R-6 写着「`plan_execute` 是同步 for 循环 + 逐条投递」，
   T3 正在把它改成「投递前建报告 + 逐条投递 + 终态收尾」。T1 建 `plan_execution_queue` 时
   已经把 `run_mode` / `resource_id` / `num` 三列**为 R-6 预留**（T3 只写
   `run_mode='serial'`、`resource_id=NULL`、`num`=投递内序号）。
   R-6 接手时不要以为这三列是空的，也不要重造队列。
2. **迁移号位**：`0104` 已用于 R-1；`0105` 预留给 S-1、`0106` 给 S-2
   （裁定在派发台账）。R-1 的 T3–T8 都不需要迁移 —— 若要，先停下来问业主，
   跑迁移属破坏性动作、每次另问。

## 6. 建议的推进顺序（三档，按「商用软件 + 一眼像不像 MS」排）

**第一档 · 收口在飞的 R-1，并摘掉两个"看着像但有假腿"的**
R-1 T3–T8（报告闭环，正在做，别开新战线）→ R-3（纯前端、高感知、零迁移）→
G36 列设置补齐（44 个文件，机械但可量化）→ G33 的密度与裸 `<Table>`（不含 i18n）。

**第二档 · 需要迁移或需要量具的，一批一批来**
S-1（**0106**，缺陷带现场）→ S-2（**0107**，报告落到 run）→ R-6（吃 T1 预留的三列，
其中 `resource_id` 现在写的是 subject_id，见 §6.5 修正②）→
G38 先建性能量具再上虚拟化 → G29 性能报告详情。

**第三档 · 企业版语义 —— 已于 2026-12-15 裁定，见 §6.5，不要再排期**
只剩 **G31 用例版本历史**（v2.10 整个没有）与 **G01 工作空间治理**（计划 D2 已裁撤）
→ **裁定不做**，从「还差多少」的统计里摘掉。
**裁定要做**（社区版源码里就有实现，属可对齐语义）：G25 配额、G26 用户组应用范围、
G24 系统参数页签**含 LDAP 登录**（LDAP 过去被记成「已有」是错的，见修正①）、
G20 的 TAPD 半边（见修正③）、G30 报表定时邮件（见修正④）、G27 插件装载（见修正⑤）。

## 6.5 企业版范围的裁定（2026-12-15 业主口径，别再重新讨论）

业主口径原话：**「做社区版能对齐的，其余明确裁定不做。」**
落到台账上就是下面两张清单。**标了「裁定不做」的 G 不再是缺口** —— 它们是我们主动
不做的产品决策，出现在任何「还差多少」的统计里都是错的口径。要翻案得由业主改这条。

### 裁定不做（社区版确实没有的东西）

**这张表 2026-12-15 被推翻过三行**（原写五行，其中 G20 / G27 / G30 的依据都是错的），
现在只剩两行成立。教训与逐条取证见下面的修正③④⑤ —— 别再照抄任何一行的依据而不自己
`find` 一遍 MS 源码。

| 编号 | 内容 | 判「不做」的依据 |
| --- | --- | --- |
| G31 | 用例版本历史（同 ref 多版本） | 社区侧 `版本历史` / `version_history` / `CaseVersionDTO` 在 `.java` 与 `.properties` 里**零命中**（中文包里连这句话都没有）⇒ 不是企业版有而社区没有，是 v2.10 整个没有；且 `version_id` 已被 D295 的「资产版本」占用同名，硬做要先改一套已有语义 |
| G01 | 工作空间**治理**（多租户配额隔离 / 跨空间审计） | 按计划 D2 行级租户隔离已主动裁撤；剩下那半截是企业版治理面 |

**从这张表里移出去的三行**（按业主口径「社区版能对齐的」就做，它们社区版都有实现）：
G20 的 **TAPD** 同步、G30 的 **报表定时邮件**、G27 的 **插件装载** ——
见修正③④⑤，三行都改判 PARTIAL 并回到 §3 主表排队。
G20 的 Jira / 禅道 / AzureDevops 三个平台**仍算企业版**（社区无实现），所以 G20 是
「拆半做」而不是「全做」。

### 裁定要做（社区版源码里就有，属「可读源码、可对齐语义」）

| 编号 | 内容 | 依据 |
| --- | --- | --- |
| G25 | 配额管理 | 三个类全在社区侧：`framework/sdk-parent/sdk/…/quota/controller/QuotaController.java` + `quota/service/BaseQuotaService.java` + `quota/service/QuotaManagementService.java`；门是 `QuotaController` 上的 `@RequiresPermissions(PermissionConstants.SYSTEM_QUOTA_*)`（:33/:44/:62 等）而非 license 门 —— 即「可读源码、可对齐语义」，不是「企业版覆盖不到」。旧版这行写「`BaseQuotaService` 14 个 public 方法」，2026-12-15 重量为 13 且**那个数没有可复现的量法**（换一把 grep 就变），已删：要证据就给路径，别给数不过来的计数 |
| G26 | 用户组的应用范围 | 社区侧 `UserGroupService` 有完整实现 |
| G24 | 系统参数**中社区有的那些页签** | 见下面的 LDAP 修正 |
| G20（半边） | **TAPD** 缺陷同步（Jira/禅道/AzureDevops 仍不做） | 修正③：`TapdPlatform.java` 334 行真实现 + `IssueFactory:18` 接线 |
| G30 | **报表定时邮件** | 修正④：`report-stat` 在社区侧且无许可门；我们已有 `app/beat.py` + `modules/schedule` |
| G27 | **插件装载** | 修正⑤：`PluginManagerUtil.loadPlugin` → `PluginManager.loadJar` + 开机监听器 |
| **新增** | **LDAP 登录（G24 的一项子能力）** | 见下面的 LDAP 修正 —— 它过去被记成「有一条登录腿」，那是错的 |

### 本次重量出的五处事实修正（2026-12-15）

**先记一条方法教训**：①③④⑤ 四条全是同一件事 —— 依据抄自本台账上一轮 prose 或我的印象，
没有自己 `find` / `grep` 过 MS 源码。四条里三条方向反了（把「社区有」写成「社区没有」，
于是把该做的活判成了不做）。以后这张表里任何一行的依据，只认**当场跑出来的命令 + 命中文件名**；
「企业版」不是一个可以引用的属性，是要 `find` 出来的模块归属。

① **G24「有 LDAP 登录腿」这句是假的。** `grep -ril ldap backend/app/` **零命中**；
`web/src/` 只有 2 处命中，且都是**注释在解释为什么不画这个页签**
（`api/systemParams.ts:4`、`pages/systemParameters.tsx:3/149`）。
前端那段注释说得对（「不造后端没有的表单」），坏的是台账把「MS 有 LDAP」记成了「我们有 LDAP 腿」。
对照 MS 侧：`framework/gateway/…/LdapController.java` + `LdapService.java` +
`UserLoginService.java` —— **在 gateway 模块，属社区版而不是 xpack**，
所以按上面的口径它落进「要做」清单（`ldap.enable` / `ldap.url` / 绑定 / 映射那一套是
可对齐语义，不是企业版能力）。G24 的判级由 PARTIAL 保持 PARTIAL，
但缺的那一半要说清是「邮件 / LDAP / 显示 / 认证四个页签全缺」，不是「缺其余页签」。

② **R-1 T3 已落地（98b9076 / 89e352f / 05bc6a3 / 6d72bdd），§5 的两条旧结论过期**：
- §5 第 1 条说的「T3 只写 `resource_id=NULL`」不成立 —— 实际写的是
  `resource_id=lk.subject_id`（`testplan/services.py:4199`）。R-6 接手时按这个读，
  别以为这一列是预留空位。
- §5 第 2 条的号位已经走了一位：链头是 **0105**（`0105_review_case_comment.py`，
  D675 评审评论区，别的会话用的），不是那里写的「0104 已用、0105 预留 S-1」。
  **S-1 请用 0106，S-2 用 0107**。查号位的唯一尺子是
  `ls backend/migrations/versions/ | sed 's/_.*//' | sort -n | tail`，别照抄本文档。

③ **G20「社区只有接口、无实现」是假的，而且我连类名都写错了。** 我写的
`PlatformService` 在 `D:\item\metersphere` 里 `find` 不到（真名是接口
`xpack/track/issue/IssuesPlatform` + 社区侧两个 `PlatformPluginService`）。
重量结果：**社区版有 TAPD 的完整实现** —— `test-track/…/issue/platform/TapdPlatform.java`
334 行，`syncIssues` 在 :190 起是真逻辑（不是空壳），并由 `IssueFactory:18` 接线；
`AbstractIssuePlatform` 是抽象基类，`LocalAbstractPlatform` 那批才是空实现。
平台词表 `IssuesManagePlatform` = `{Tapd, Jira, Local, Zentao, AzureDevops}` 五个，
其中 **Jira / 禅道 / AzureDevops 无子类** ⇒ 这三个才是企业版（`jira` 关键字命中的
17 个文件是 DTO 与枚举，不是同步器）。所以 G20 判 **PARTIAL · 拆半做**：
TAPD 可对齐，那三个裁定不做。§2 第 2 条那句「被 flag 契约钉成空实现」同时收窄：
契约（`applicationFlags.contract.test.ts:42`）只钉 `bug.sync` **一个键**不许回来。

④ **G30「社区 `x-pack/services/*` 一个都不在」是假的，「我们无调度腿」也是假的。**
`report-stat` 是根 `pom.xml` 聚合的十个模块之一，`docker-compose.yml:79` 还给它单独起了
`ms-report-stat` 容器 —— 定时邮件在社区源码里就是能跑的：
`reportstatistics/job/SendReportJob.java`（Quartz `Job` → `sendEmail(resourceId, true)`）
+ `EnterpriseTestReportService` 555 行 + `ScheduleUtil`，且 `report-stat` 下
`xpack|license` 关键字**零命中**（没有许可闸门）。
我们这侧也不是从零：`app/beat.py` + `app/modules/schedule/`（cron/models/service）已在。
⇒ G30 判 **PARTIAL · 裁定要做**，真正缺的只有「报表模板 + 收件人 + 发送」这条业务腿。

⑤ **G27「社区侧无装载路径」是假的。** `system-setting/…/utils/PluginManagerUtil.java`
有 `uploadPlugin`（存 minio）与 `loadPlugin`（→ `PluginManager.loadJar`，真装载），
调用链是通的：`ApiPluginService:87` 装载，`PlatformPluginListener`（system-setting 与
test-track 各一份）在开机时 `loadPlugin(pluginId)`。我先前只读到 `project-management`
下那个只做字节转发的 `remote/service/PlatformPluginService` 就下了结论 ——
`system-setting` 下还有一个同名的真实现，**同名类要按包名逐个读完**。
我们这侧的「登记 ≠ 装载」注释（`platform_ops/models.py:66`、`schemas.py:202`）本身是真的、
别改，它只是说明**我们的**边界，不是社区的边界。⇒ G27 判 **PARTIAL · 裁定要做**。
（`*SystemPlugin*` 这个类名模式确实零命中 —— 别拿它当「没有这个功能」的证据，
社区这套叫 `PlatformPlugin*` / `ApiPlugin*`。）

## 7. 本次没做的事（如实记）

- **没有登录真站点走过一遍。** `http://192.168.1.5:18000` 返回 HTTP 200（服务活着），
  但本会话三个浏览器口都被占：chrome-devtools 的 profile 被一个 2026-12-13 21:58 起的
  Chrome 实例锁着（无法确认是不是我自己起的，故**没有**去杀它），
  另一个浏览器 MCP 报 `fetch failed`，应用自带预览未启用。
  所以 §1 里 MS 的前端侧留「未采」，§4 的复核**只按源码与我们的代码判**，不含 MS 实机交互。
  下一步能开浏览器时，优先补 MS 实机的页面清单（计划附录 A 那份）与 G33/G36/G37 的实机对照。
- **MS 的 OpenAPI 不是可用捷径**：它的网关 `/v3/api-docs` **免鉴权**返回 200，
  但只有 14 条路径（login/ldap）—— 各服务的文档没挂在网关后面。别把它当完整端点表用。
- G01–G17 的复核结果待补（§4）。
