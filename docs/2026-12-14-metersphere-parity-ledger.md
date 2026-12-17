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
   **「台账里凡标 `企业版` 的 G 都是这一类」同样过期，而且现在更彻底**：§3 主表里
   已经**没有任何一行**拿「企业版 / 社区没有源码」当判级理由了。企业版门只作为
   **局部注记**存在（G24 的「界面显示」页签、gap-E 与 gap-B 里逐页的 `v-xpack` 取证）。
   而 G20 / G27 / G30 这三行虽然**不再**带企业版判级，也**不等于**它们要做 ——
   它们是裁定 1 的第三方项，判「不做」的理由与收费档无关。别把这两句连读成「那就做」。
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
| G20 | 缺陷平台外部同步（Jira/禅道/TAPD/AzureDevops） | **裁定不做** | 裁定 1 点名第三方缺陷同步。**别用「企业版」当理由**（§6.5 修正③：TAPD 334 行真实现在社区树）—— 正确理由是业主裁定；判级不是 PARTIAL，我们这侧实现零腿 |
| G21 | 计划报告分享/总结/目录/有效期 | PARTIAL | 有分享与改名，缺总结编辑与有效期管理 |
| G22 | 接口引用关系图/批量运营 | PARTIAL | 有引用列表，缺关系图 |
| G23 | 评审「开始评审」流程与结果分布 | DONE | 四腿齐 |
| G24 | 系统参数：邮件/LDAP/模块/显示/认证 | PARTIAL | **要分三档**：邮件已由自有通知渠道覆盖（`/notify/channels` EMAIL + 测试发送）、模块开关是真缺口（gap-D D631·P1）、LDAP/认证源属裁定 1 不做、界面显示在企业版门后不做。「有 LDAP 登录腿」经 2026-12-15 重量为**假**（§6.5 修正①） |
| G25 | 配额管理 | PARTIAL | 需先建计量设施（见 §2.3） |
| G26 | 用户组「应用范围/成员」治理 | PARTIAL | 有角色权限，缺应用范围 |
| G27 | 插件上传/安装/授权版本 | **裁定不做** | 裁定 1 + 总纲 §2 的 D680 剔除项；本仓显式裁定写在 `platform_ops/models.py` 的 `Plugin` docstring（「登记 ≠ 装载；没有 import 入口」）。**别用「社区无装载路径」当理由**（§6.5 修正⑤：社区有真装载） |
| G28 | UI 阻塞命令 + 流程控制 + 弹窗 | PARTIAL | 24 命令中 5 个显式 BLOCKED |
| G29 | 性能报告详情（分位/TPS/趋势） | PARTIAL | 有基础指标，缺分位与趋势 |
| G30 | 报表定时邮件/企业报表 | **裁定不做（业主 2026-12-15 就本项单独裁定）** | 排除处 = 计划 §12「明确不做」表的「MS 企业版报表邮件」行（§0 认 §12 为排除权威）；计划 §5.4 那条冲突已就地作废。**注意它不是第三方项**（发往自有 `modules/notify/`），所以业主那句「第三方的都不做」盖不住它 —— 它是**独立的产品取舍**，业主已明确「继续不做」，连「发给自有渠道」的变体也不立项。**§12 的理由「非 OSS 完整能力」实测为假**，见修正④（含三处要推翻的旧说法：「整页挂 `v-xpack`」、「按 `EnterpriseTestReport` 命名 ⇒ 企业件」、「收件面属第三方」） |
| G31 | 用例版本历史（同 ref 多版本） | **裁定不做** | v2.10 整个没有（不是企业版有而社区没有），且 `version_id` 命名与 D295 已占的同名概念冲突 |
| G32 | 模板跨项目复制 | DONE | 四腿齐 |
| G33 | 密度/主题/语言 i18n 全站一致 | PARTIAL | **i18n 为零**：`package.json` 无该依赖，`app.tsx:345` 硬 `locale={zhCN}`；另有 51 处裸 `<Table>` 绕过密度 |
| G34 | 帮助/API 文档入口 | PARTIAL | 有入口壳，缺内容 |
| G35 | 全局回收站视图统一 | PARTIAL | 计划删除按设计是物理删（`_purge_plan`，注释明确拒绝「回收站」措辞） |
| G36 | 列设置/保存视图全列表统一 | PARTIAL | 75 个表格文件中 44 个没有列设置 |
| G37 | 无障碍与键盘操作 | PARTIAL | 无系统性键盘导航 |
| G38 | 大列表虚拟化/报告懒加载 | PARTIAL | **零虚拟化**；`report_get` 无界 `.all()`；perfReports 约 10 页后静默截断 |
| G39 | 删除保护：不许删掉**正在执行**的执行容器 | MISSING | 2026-12-15 新发现（并行会话核源码时提出、我复验）：`testplan/services.py:3549-3559` 的 `plan_report_delete` **零执行中判据**，直接级联删明细再删头。判据可借 `plan_run_terminal` 那侧现成的 `left` + `INFLIGHT_STATUSES`（:4201 / :2615）⇒ 执行中返 409。现状后果实测是「静默无害」（收尾全 `SET = 现算值` 的 UPDATE，命中 0 行不抛），所以这条是**把静默钉成契约**而不是修 bug：除 409 门外还要一条腿钉「容器已删而收尾迟到不炸」，否则日后有人把 UPDATE 改成 read-modify-write 就变成 MissingGreenlet |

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
| R-1 T3 报告生命周期 | 已提交 | `98b9076` `89e352f` `05bc6a3` `6d72bdd` | G03 |
| R-1 T4–T8 | 未开始 | — | G03、G21 |
| R-3 运行记录自刷新 + SSE | 未开始 | — | 纯前端 |
| R-6 执行配置层（模式/池/队列） | **全条已提交**：迁移 `6a379a0`（0109）+ 后端 `8edf45e` `5b8b746` `dd45769` `c2e07a4` + 前端 `853682f` `a64fb50` `e2296a8` `68951b7` `c0a8894` `f67750f` `fecba25` `ec71be5` `f2e0050` `53ace48` + **收尾之后单独一刀** `c557e77`（修 F-1「清除绑定后界面谎报」，是产品码，见本节末那条）（终审修复波 = `82b62f4`..`f2e0050`；其后的 `8bb3f96` `36ac5f3` `20d9e0a` `d1e74e0` 是记账与勘误，不含产品码） | 迁移 `0109`（`plan_record.resource_pool_id` 一列，可空、不回填、不建索引） | 吃 T1 预留的三列（`run_mode` / `resource_id` / `num`）而**不重造队列**：`run_mode` 这版**只承认 serial**（并行留给真调度那张卡），`resource_id` 的语义**这版没动**，写的仍是 subject_id（`services.py:4381` 实测；列名的本义是「被调度的对象」，MS 同位表 `TestPlanExecutionQueue.resourceId` 装的也是被排队的用例 id）。**草稿早期版本曾在这一格写过「`resource_id` 这版写的是资源池 id」，那是错的**，池是**投递级**事实，住在 `plan_record.resource_pool_id`（0109）+ 投递快照 `run_info`，不进这张逐行队列表。**要答的问题**：计划说不出「这次跑在哪个池」，于是坏池（已删 / 已停用 / 跨项目）能一路投出去再在执行期炸。**业主裁死的设计岔口 = 「配置层 + 校验，模式锁串行」**（另两条被否：连并行一起做会把没测过的调度器塞进同一张卡；只加列不校验等于把谎往后挪）。落地四件：① `plan_record` 记住池（0109 一列，可空 = 「不指定池」是真话，不回填沿 0092/0104/0108 先例、无索引 = 无点名读路径）；② 写入口用 **`resource_pool_set` 哨兵**区分「没带这键」与「带了且为 null」（否则「清空绑定」与「不碰这格」在 body 里同形，而 Pydantic 的 `exclude_unset` 在中间层会被抹平）；③ **投递前**校验池 —— 校验住在**建报告之前**，坏池一条都不投、报告容器也不留（`_pool_ref` 回 **400 `invalid`** 而不是仿 `_module` 的 404：它答的是「你提交的配置值合不合法」，不是「我要操作的资源在不在」；三种不合法分三种人话，跨项目与不存在**逐字同文案**以免泄漏别的项目里有这个 id）；④ 报告说得出跑在哪个池 —— `run_info` 快照带 `pool_id` + `pool_name`（**快照不是指针**：池改名不许改历史，池删了报告也得说得出当时那个名字），详情出 `resource_pool_name`。<br>**为什么界面不许挑原因**（这条是本页最容易被「顺手补全」破坏的地方）：候选清单是按 `enabled_only=true` 取的 ⇒ 「池不在清单里」同时兼容**已删除**与**已停用**两种真话，前端挑一个就是猜；同理 `PlanReportOut` **没有报告种类判别位** ⇒ `resource_pool_name` 为 null 有两条真原因（事后快照族 `plan_report_create` 从不写 `run_info`；未派发 run 的那条关联本来没有池）⇒ 空态那句只说「这一格记的是什么」+ 挡掉「—」≠「当时没有池」这个误读，**既不写「事后」也不写「未派发」**。仿的是旁边 `NO_DISPATCH_RUN` 的同一条纪律。要分原因得先有判别位，那是后话。<br>**模式那一格为什么是只读**：这版调度器只支持串行，所以弹窗把「串行」画成**读死的只读**并配一句证据 tooltip（指到 worker `--pool=solo` 那句），而不是画一颗能点、点了没用的开关 —— 界面不许承诺后端没做的事。<br>**前端**：`api/plan.ts` 手写交集 `PlanPoolField`（+ 哨兵位）与 `PlanReportPoolField`（`schema.d.ts` 是 gen:api 产物，禁改禁跑）；配置弹窗 `pages/planDetail/runConfigModal.tsx` 池**可空可清**、PATCH **先行**（先存池再执行，存失败就不执行 ⇒ 「执行时顺手带上一个没存成功的池」不可能发生）；⚠ 「可清」这句在**终审前对那一屏是假的**（终审 I-3，`f2e0050` 已修）：池清单取回为空时那一支只渲染 `EmptyState`，而清单里那枚「（已解绑/不可用）」合成选项被 `pools.length > 0` 闸掉 ⇒ **清单为空 + 计划正绑着一个不可用的池**这一屏既清不掉也改绑不了，下一次投递照样被后端硬 400，设计 §5（`:105`，那句「报错是让用户看见并去弹窗改绑的唯一出口」）在这一屏不成立。修法是在同一枚 `EmptyState` 上加 `secondary=` 把手（`plan-run-config-pool-unbind`「清除资源池绑定」），走已有那条窄 PATCH（哨兵 + null），**只保存不触发执行**（这一屏主按钮的语义是「保存并执行」，用户点的是清除），把手的闸是 `selected`（有没有东西可清）而**不是** `canCreatePool` —— 解绑只要池读位，两位不许合成一把门；棘轮复核：该站源码本来就有 `primary=`，加 `secondary=` 不进 `NO_PRIMARY_BASELINE` 那笔账（`f2e0050` 的提交信息把这一条写成「设计 §5.3」，那是我当时抄错的小节号：设计文档只有 1–7 节、无子节，该句在 §5 `:105`，以本行为准。⚠ 顺带把这笔债的**成因**改对：`:101` 在写下它的那一刻（`36ac5f3`）是**准的**（实测该版本「唯一出口」就在 `:101`），把它顶到 `:105` 的是**我下一刀 `20d9e0a` 自己** —— 那一刀的用途正是「把行号指针改回实测值」，而它在 `:105` 之前加了 4 行，于是把本台账同一件事的指针顶掉了。⇒ 教训不是「抄错了数」，而是**在同一批改动里，任何「文档跟着代码走」的修复都会顶掉别处的指针**：改完必须把*所有*指向该文件的指针一起重测，不能只测手里这一枚。）；「保存并执行」的**关窗必须排在 `executePlan()` 之前且中间不许 `await`/`.then`** —— 否则用户在这一个 tick 里能看到旧池还挂着（这条被一枚**源码门**钉住：jsdom 里 rc-motion 的 leave 永不完成 ⇒ 弹窗口关没关在 jsdom 里不可证，只能读函数体文本）。<br>**验证**：后端七文件基线 **101 passed**（每任务一 schema，不共用 `testpilot_r6`）；前端 `planDetail.test.tsx` + `runConfigModal.test.tsx` **104 passed**、报告页 **37 passed**、`tsc -b` 退出 0、`ruff` 全绿、`lint-imports` **4 kept / 0 broken** 且 `app.modules.testplan` 实测在 `pyproject.toml` 契约 1 与契约 3 **两张清单里都在**（台账 R64 那个假绿不成立）。若干条变异实测能红，其中两条**第一次红是因为错误的理由**（`await` 塞进非 async 函数是 esbuild 解析期拒、到不了源码门；桩造的 id 不在真表里 ⇒ 被禁的反查同样得 null），换成语法完整 / 真写行的版本重测才算数。<br>**终审修复波之后重测（2026-12-16，同一台机器同一 venv，一条命令一个私有 schema）**：后端**九文件**（上面那七文件 + `test_d208_plan_copy.py` + `test_d230_plan_report_export.py`，后者是修复波新增腿的两份）**115 passed**（`PYTEST_EXIT=0`，`TP_TEST_SCHEMA=testpilot_r6v4`）；另单跑那两份 = **14 passed** ⇒ 七文件本身 115 − 14 = **仍是 101**，修复波没动那七文件一根毫毛。前端 `planDetail.test.tsx` **85** + `runConfigModal.test.tsx` **23** = **108**（与上面 104 的差恰好是修复波新增的 **4** 条腿，且 `grep -c "^  it("` 两边都对得上：`84→85`（`planDetail.test.tsx` 补 ㉒b 的逐字锁）、`20→23`（`runConfigModal.test.tsx` 补 I-3 / I-3b / M-3）⇒ 没有腿被摘掉），报告页仍 **37**，`plans.test.tsx` + `plans.d424.test.tsx` **48**；三道形状门（`emptyStateActions` / `pageCopyVocab` / `product`）**47 passed** 且 `NO_PRIMARY_BASELINE` 实测仍 **57**（`emptyStateActions.contract.test.ts:279`，该文件 `git diff` 为空 ⇒ I-3 那枚 `secondary=` 把手确实不进这笔账）；`tsc -b` 退出 **0**（日志 0 行）、`eslint` 七个改动文件 **0 输出**、`ruff` All checks passed、`lint-imports` **4 kept / 0 broken**。<br>**两次「假绿」要记账（同一条坑，都是我自己踩的）**：① 把 pytest 接进 `| tail`，`$?` 取到的是 `tail` 的退出码；② 后台任务通知里那句「exit code 0」是**包装脚本最后一条命令**的，那一轮日志里只有进度点、没有 summary 行也没有 `PYTEST_EXIT` ⇒ 那次**什么都没证明**，重跑成前台 + 显式 `echo PYTEST_EXIT=$?` 才算数。<br>**开发库里看不到效果的真原因仍然不是没升库，是没数据**：`plan_record` / `plan_report` / `resource_pool` 现查全 0 行（只读探针，SELECT + rollback）。**`0109` 已升开发库 `testpilot`**（业主 2026-12-16 批准「跑，升 0109」），探针实测 `alembic_version = 0109`；
**`0109` 的 down 也在临时库真跑过**（`scripts/check_migration_down.py 0109`，它自起自删 `testpilot_downchk`、
不碰 dev 库）：upgrade → 版本 `0109`、**124 张表 / 1251 列**；downgrade -1 → 版本 `0108`、
掉表 `[]`、掉列 `['plan_record.resource_pool_id']`（**恰好那一列**）；再 upgrade → `0109`、124/1251 原样。
这条凭据是终审之后补的（迁移 docstring 先于凭据写成完成时态 ⇒ 审稿按「仓里查不到凭据」判它 I-4，
那一刻判得对；数字现记于此，`0108` 那行是三段式凭据的同款先例）；有值态（那一格真有值的版式与文案）**明确记为欠账，归 e2e 那一站** —— 写演示数据要往共享 dev 库里塞，`docs/2026-12-12-agent-rules.md`「不碰数据库」禁这件事。 |
| S-1 缺陷带执行现场 | **全条已提交**：①②③④ `026e4d0`+`e6fee0d`，⑤ 对照 `35ec17d`+`8adf975`，⑤ 标记 `3e901ef`（后端）+`03b4150`（前端）+`aa6b73b`（前端纠注释） | 迁移 `0106`（现场三列）+ `0107`（标记表） | ①②③④ 齐：三列指针 + `defect_scene` 端点 + 报告页提缺陷 + 草稿中转 + 现场卡。⑤ 的**三栏对照**：`GET /runs/{id}/step-compare`（`compare_services.py`，`perm=api:run:read`）+ 报告页「上次成功对照」弹窗（`项/上次成功/这次/差异` 四列）。⑤ 的**标记为已知问题**已按业主裁定「**新列不改口径**」落地：新建独立表 `run_step_known_issue`（0107，主键 `(run_id, step_key, row_no)`，只存 `note` + `marked_by` + `marked_at`）+ `POST`/`DELETE /runs/{id}/steps/{key}/known-issue`（`perm=api:run:update`）+ `report_get` 平铺出 `known_issues` + 报告页那颗钮/说明块/树里徽标。**一个字节都没动 `fake_error` 与 `run_record.status`** —— 原先担心的「改 6 个模块的通过率分母」因此不存在：本仓 `fake_error` 仍是 D325 由误报规则**算出来**的结论（`api_test/services.py:745`），这里只是旁边多了一句给人看的话。为什么不复用旧列、为什么权限选 `update`、为什么标过之后不重拉报告：理由全在 `web/src/pages/knownIssueState.ts` 与 `StepKnownIssue.tsx` 的表头。<br>**开发库对齐：`0106` 与 `0107` 都已应用**（`0106` 业主 2026-12-15 点头，该脚本一律升到链头，同批落了 `0105`；`0107` 业主 2026-12-16 点头「跑 0107，然后量」）。跑前先重量链头：`0107` 确为链头、开发库停在 `0106` ⇒ 正好一步。**跑完逐样对过，不是只看脚本报 OK**：`alembic_version` `['0106']`→`['0107']`，表数 123→124、新增恰好 `['run_step_known_issue']`、删除 `[]`；列类型逐一对齐声明（`varchar(36)/varchar(64)/int/text(可空)/varchar(36)/datetime`），主键 = `(run_id, step_key, row_no)`，索引只有 `PRIMARY` —— 零多余索引，与迁移里写的一致。<br>**那条「这一页整页打不开」已随之消失**：`report_get` 读路径此前恒查不到 `run_step_known_issue` （`asyncmy 1146`），演示商城 20 份报告的 `GET /reports/{run_id}` 全部 500；0107 落表后同一份报告（`40ddf0bf-…`）**200**、`known_issues=[]`。<br>**真浏览器端到端两批都点通了**：0106 那批 —— 提缺陷 → 三列指针入库 → 现场卡画出断言与截图；0107 这批 —— 四腿全用真后端走一遍（标 → 重读反映 → 改说明保留 `marked_at` → 撤销 → 再撤一次仍 200，出参四个可空字段全 null），**而且口径快照在标前 / 标后 / 撤后逐字节相同**（`status=cancelled`、`stats={fail:0,pass:0,skip:5,error:0,total:6,cancelled:1,elapsed_ms:310,rows_total:0}`、`pass_rate=0.0`）—— 这就是「新列不改口径」的实测证据，不只是代码审查结论。布局在 1680×915 上量的（vite 5173 复用，不是另起一个）：详情卡 408px、那颗钮 136×24 不截字、弹窗 480px（`sm`）内输入框 392px 不溢出视口、83 字中文备注排成 4 行、署名行 172×13@11px，**块内与卡内都没有竖排、都没有横向溢出**；左树那枚「已知」按 Token 出紫色。<br>**量完之后的那条演示标记已按业主口径「撤掉」清掉了** —— 走的是真端点那条带体 DELETE（不是 SQL 直删），撤销语义顺便再证一次幂等：连撤两次都 200、出参四个可空字段全 null。现查 `run_step_known_issue` **零条**、`report_get` 的 `known_issues=[]`、刷新后树上无徽标、说明块消失、那颗钮回来。⇒ **现在打开开发库任何一份报告都看不到已知问题效果，那是预期状态、不是功能坏了**；要看就自己标一条。<br>**量这一趟顺手抓到我自己写进代码的一句假话**：`StepKnownIssue.tsx` 原先用「antd 5.29.3 的 `.ant-alert-title` 是 flex，所以正文进 message 槽会被挤成竖排」来论证备注放 description。实测：这个类**在 antd 5.29.3 里根本不存在**（`grep -rn "alert-title" node_modules/antd/es/` 为空，`Alert.js:202` 发的是 `${prefixCls}-message`），该槽算出来是 `display:block`，把不限长的备注真挪进去是**上下堆叠**、标题仍是 64×20 横排 —— 我警告的那个挤压不存在。结论（备注进 description）仍然成立，但理由换成了真的那个：语义上标题槽不该装正文，且 `ant-alert-with-description` 负责换行与留白。教训与 §6.5 那条同源：**没量过的机制不许当论据写进注释**—— 假论据比没论据更坏，因为它让下一个想动这行的人先去「修」一个不存在的 bug。这次把它钉成了测试：`StepKnownIssue.test.tsx` 里「说明块的槽位」那组断言正文与署名落在 `.ant-alert-description`、标题槽只有那三个词（变异实测能红；版式本身仍归真浏览器，jsdom 量不了）。 |
| S-2 报告落到具体 run | **全条已提交（后端 `06d0054` + 前端 `a56b812` + 注释纠偏 `b0a507c` + 竞态修复 `5e1196b`）；迁移 `0108` 已应用到开发库（业主 2026-12-16 点头后跑 `migrate_dev.py`，`0107 → 0108`）** | 迁移 `0108`（三列纯加列） | **要答的问题**：`plan_report_item` 只存与顺序无关的结论，所以报告里一行说不出「它是哪一次执行跑出来的」。**业主裁死的设计岔口 = 「给队列表补身份」**（另两条被否：模糊行留 NULL 是把已知说成未知；给 `run_record` 加 `plan_link_id` 是给最底层执行表塞上层语义，且 `run_record` 永不删 ⇒ 指针会跨报告活成孤儿）。落地三列：`plan_execution_queue.link_id` + `.run_id`（队列行本来就是「这份报告的这条关联」，投递循环里 `item.run_id` 已经拿到手、今天用完就丢）+ `plan_report_item.dispatch_run_id`（收尾 `_finalize_report` 从队列行抄入，`run_by_link` 一个映射，读路径零 join）。**为什么含 `repeat_case` 也精确**：D292 的「允许关联重复用例」把关联↔对象打成 1:N（`uq_plan_case_link_plan_subject_seq` 含 `seq`），而 `run_record` 没有关联身份 ⇒ 按 `(report_id, subject_id)` 反查会命中两条，这正是必须给队列补身份的理由（写在迁移 §3）。**刻意不叫 `run_id`**：D183 步 3 判断 1 禁的是「按排序从多条 run 挑一条代表」（同秒无全序 ⇒ 选择规则定不出），这一列记的是投递那一刻的观察事实，不需要选择规则；名字区分开之后 `test_d183_plan_reports.py` 那条反面清单（`run_id`/`last_run_id`/`last_exec_report_id`/…）**一个字没放宽**继续挡着被禁的那种。两族报告的形状不同：容器族（`plan_execute`）值是真 run id，事后快照族（`plan_report_create`）恒 NULL（它不是任何一次投递的容器），而判别位 `run_info` 不在出参里 ⇒ 界面那句空态话**不许挑原因**（`run_by_link`/口径 ⑩）。三列都可空、不回填（沿 0092/0104 先例）、无索引（无点名读路径）、无外键（应用层级联）；指针不悬空的前提是 `run_record` 永不删（`taskcenter/services.py:472`）。**业主裁定「新列不改口径」的实测证据**：F1 那条把历史 failed run 折进报告后仍得 `failed`、`pass_rate == 0.0`，且 E1 钉住「第二次收尾不许把指针刷成别的值/刷成 NULL」（阳性对照用 `subject_name` 改名会动来证明收尾真的跑了）。验证：`pytest` 两个文件 **22 passed**、四个相关门文件 **60 passed**、链头记账七文件 **7 passed**、`check_migration_down.py 0108` 三段（upgrade → 124 表/1250 列、downgrade → 掉恰好那三列、再 upgrade 回原样；它自建 `testpilot_downchk` 临时库，没碰开发库）；`ruff` 全绿；`mypy app` **53 errors/16 files = 仓库存量红**（本域那三条在 `testplan/services.py:3758-3761`（2026-12-16 现跑 `mypy app` 实测；R-6 在同一文件里插了代码，
所以这条比 S-2 落地时又往下漂了一格，`git blame` 仍逐行归 `9b8f62d`），与本刀无关）。变异 M2/M3 实测能红，且 **M3 第一次红是因为错误的理由**（桩造的 run id 不在 `run_record` 里 ⇒ 被禁的反查同样得 NULL），补上真写 `RunRecord` 的桩 + 前置断言两条 run 真撞在同一对象上才算数。<br>**业主「验证一下改动真的能用」抓出的真缺陷（`5e1196b`）—— 上面那 10 条桩测全绿的同时，这条腿在 inline 模式下从来没盖过章**：`06d0054` 把 `run_id` 挂在 `WHERE status == "queued"` 那条 UPDATE 的 `values` 里，而 inline（pytest / e2e 的口径）下 handler 内部就把 job 跑到终态，终态桥 `plan_terminal._finalize_report` 第 ⑤ 步在**同一次 session 里**先把这行归 `done`（`services.py:4076-4082`，⑤ 的段头在 `:4058`），等盖章这句执行时 `rowcount=0` ⇒ `run_id` 永不上色 ⇒ `plan_report_item.dispatch_run_id` 恒 NULL、「本次执行」这一列永远空着。celery 模式不受影响（handler 投完即返回，回来时还是 queued），所以**只有把整条链跑起来才看得见**。修法是把两件事拆成两条 UPDATE：`run_id` 是**观察事实**、`status` 是**可变态**，把「我说没说过实话」交给「别人有没有先动过这行」去决定，本身就错。拆完那两条**仍不检查 `rowcount`**：本仓 MySQL 侧 rowcount 是**改变行数**（现查 `sqlalchemy.dialects.mysql.MySQLDialect` 无 `found_rows` 属性），幂等重投时它为 0，断言 `== 1` 会在投递已经成了的情况下 500。`models.py` 的 `run_id` 口径原来写着「与 `status` 同一条腿、同一次写」，这句现在就是假的，一并改。<br>**新腿 G1 = 全文件唯一不桩掉任何一环的一条**（真 handler + `set_debug_transport` 的 ASGITransport 打真靶子 + 真 `run_record` 行 + 真页面读路径），先取证队列行落在哪个状态再断言指针，于是上面那个竞态是**红在断言里**而不是绿在桩里。教训：**桩不碰终态桥 ⇒ 桩测对「写入条件依赖别人状态」的写零证据**。变异也复测了一遍（基线两轮 rc=0 作阳性对照）：M1 红 7（A1/A2/B1/D2/E1/F1/G1）· M2 红 7（同上）· M3 红 6（G1 不红，它不断两行同对象）· M5 红 1（C1）· **M4 与 M6 实测逃掉**（旧台账里 M6 那句「⇒ D 红」是我没跑就写下的散文）；逃掉的原因查清了，两条同源 —— `plan_execution_queue.run_id` 全仓**只有一个写入方且从不往回清空**，且没有任何 `delete(PlanExecutionQueue)`，而报告状态由 `_finalize_report` ④/⑤ 从 `run_record` 重算，两种先后都收敛到同一个结论。**但别据此删守卫**：它们挡的是 T8 那个还没写的第二个写入方（`PLAN_QUEUE_STATUSES` 上方那句注释明写 T8 要动这张表的残留行），这条纪律现在靠紧邻注释 + 已记录的逃单，**「指针不许被清空」当下没有任何测覆盖** —— 记为 T8 落地时的活。复测数字：本文件 11 passed，五个相邻报告文件另跑，前端 `planReportDetail.test.tsx` 34 passed、十个形状门 110 passed、`tsc -b` 退出 0。<br>**顺手抓到自己写进代码的一句假话**：`models.py` 里那句「MS 那个指针字段在开源仓永远为空」是错的 —— 重跑 `grep -rn -e lastReportId -e last_report_id`：MS v2.10 **根本没有这个字段**，而它明细上真正的 `reportId` **有写入方**（`TestPlanExecuteService.java:176/217/261`）。挡这类列的理由不依赖那句错话、仍然成立，但教训与 S-1 §6.5 同源且更硬一层：**「社区版是空壳/永远为空」这种话必须由一次 `grep`/`find` 产出来，不能从台账自己的散文里推**（同一文件里还修掉一处我自己引入的 `SyntaxWarning: invalid escape sequence '\|'`）。<br>**前端**：`api/plan.ts` 导出加宽后的 `PlanReportItemOut`（`PlanReportDispatchField` 手写交集，`schema.d.ts` 是 gen:api 产物禁改禁跑）；这一格**刻意给 `?`**（与旁边三个数字字段相反）：0108 之前的后端整个键都不在，画「—」是真话、画 undefined 是假话。列名「本次执行」、列宽 120 + `tp-mono tp-text-xs` 都有依据（与「对象 id」同类：uuid4 截 8 位，同一张表两个短 id 列不给两把尺子）。跳转 `#/reports/:id` 新页签（`reportHashUrl`，与缺陷草稿的现场报告入口同一个函数）。测试新增 4 条把三种形状分开钉（有值 / 值 null / 键整个缺失），三条变异 + 一条**阳性对照**实测能红 —— M1 第一版的「红」是语法错冒充的，重写成语法完整的变异后红在 3 条用例上才算数（这条写进 `.tmp/d683_fe_mutations.py` 自己的注释）。<br>**真浏览器量（复用 5173 那个 vite，没另起；开发库零计划、也不许往里塞数据 ⇒ 只在 fetch 层给这一个报告 id 造夹具，量完摘掉注入脚本并关掉标签页）**：1792/1280/1024 三档横向溢出全 0、可见列 6 列（≤ 8 上限）；短 id 文字实测 54px 不折行不截断、表头「本次执行」不截断；空态 tooltip 与脚注那句**真的 paint 出来**（静态门只看 JSX 里有没有）。并**摘掉本列重测了基线**做对照：新增那 120px 在 1280 及以上全部由唯一没有 width 的「对象」列吸收（856→736 / 344→224）；1024 档 antd 连定宽列一起缩（摘列基线的「生成时结论」144、「快照时间」141 都低于声明的 150 ⇒ 与本列无关）。<br>`b0a507c` 是 `a56b812` 注释里的一句自我纠偏：那句「摘列基线同样缩（对象列 344→127）」拿 1280 的基线去比 1024 的有列读数，是**两个不同视口**，等于没证据；论据换成量对档的那一组，列宽没动。<br>**升库后核到的形状（现查 `information_schema`，不抄脚本报的 OK）**：三列都 `varchar(36)` / `null=YES`、新列上零索引、零外键（与「无点名读路径不建索引」「本仓不建外键」两条口径一致），历史行全 NULL（开发库这两张表本来就 0 行）。**升完必须重启 8000**：常驻 dev 后端是在代码落地前起的，`--reload` 只盯 `app/`、`migrations/` 的变更不触发重启，重启前 `/api/v1/openapi.json` 里 `PlanReportItemOut` 仍**没有** `dispatch_run_id` —— 又一次「页面没变化先证明后端真的换了」。<br>**开发库看不到效果的真原因不是没升库，是没数据**：`plan_record` / `plan_case_link` / `plan_report` / `plan_report_item` / `plan_execution_queue` **全是 0 行**（`run_record` 有 63 行，都是执行域自己投的）。写演示数据要往共享 dev 库 `testpilot` 里塞，而 `docs/2026-12-12-agent-rules.md` §「不碰数据库」明写它是共享库 —— 所以本刀**没有**造数据，端到端的盖章证据在 pytest 车道（`testpilot_pytest` 每轮 alembic 升到 head ⇒ 跑的正是 0108 后的形状）。要在界面上看真效果，由业主自己在 UI 里建计划并执行。<br>`schema.d.ts` 仍缺 `dispatch_run_id`（gen:api 禁跑），下次真跑生成时可把手写交集退化掉。 |

**两条依赖边，现在就得记下**：

1. **R-6 的现状描述在 T3 之后会失效。** R-6 写着「`plan_execute` 是同步 for 循环 + 逐条投递」，
   T3 正在把它改成「投递前建报告 + 逐条投递 + 终态收尾」。T1 建 `plan_execution_queue` 时
   已经把 `run_mode` / `resource_id` / `num` 三列**为 R-6 预留**（T3 只写
   `run_mode='serial'`、`resource_id=NULL`、`num`=投递内序号）。
   R-6 接手时不要以为这三列是空的，也不要重造队列。
2. **迁移号位：`0104`=R-1、`0105`=D675 评审评论（`ef271d2`，抢在 S-1 之前）、`0106`=S-1/D682 现场三列、
   `0107`=S-1/D682 ⑤ 已知问题标记表（`3e901ef`）、`0108`=S-2/D683 报告落到 run 的三列（`06d0054`）、`0109`=R-6 执行配置层（`6a379a0`）。**
   原来这两条写的是
   「`0105` 预留给 S-1、`0106` 给 S-2」和「下一个空号 `0107` 给 S-2」——
   那是**抄来的预留**，被 `ef271d2` 一次提交作废而无人改这行。**别在这里记号位**，
   唯一尺子是现查：`ls backend/migrations/versions/ | sed 's/_.*//' | sort -n | tail -1`。
   新增一号要同时改的地方比想象的多：`scripts/check_migration_down.py` 的 `EXPECT`（:51）**加上**
   六个认头的门（`test_schedule_models` / `test_adb_models` / `test_ui_models` /
   `test_d187_defect_models` / `test_role_services` / `test_d410_connect_plan`，最后一处两个点）。
   0105 当年只登记了前者、六个门一个没改，于是 `test_migration_0021_is_on_the_head_of_the_chain`
   **在本刀之前就已红**（S-1 顺带修绿）。跑迁移属破坏性动作、每次另问。

## 6. 建议的推进顺序（三档，按「商用软件 + 一眼像不像 MS」排）

**第一档 · 收口在飞的 R-1，并摘掉两个"看着像但有假腿"的**
R-1 T3–T8（报告闭环，正在做，别开新战线）→ R-3（纯前端、高感知、零迁移）→
G36 列设置补齐（44 个文件，机械但可量化）→ G33 的密度与裸 `<Table>`（不含 i18n）。

**第二档 · 需要迁移或需要量具的，一批一批来**
S-1（**0106 + 0107**，缺陷带现场 + 已知问题标记，已全条落地）→ S-2（**0108**，报告落到 run，已全条落地，
**0108 已升到开发库**；但开发库计划/报告相关表全 0 行，界面上暂时看不到效果）→ R-6（**0109 已升开发库
`testpilot`**，业主 2026-12-16 批准；R-6 已全条落地。注意它**没有**改动 `resource_id` 的语义：
那一列写的仍是 subject_id（§6.5 修正②那句今天仍然成立，实测 `services.py:4381`），
池住在 `plan_record.resource_pool_id`（0109 那一列）+ 投递快照 `run_info`，两者不是一回事）→
G38 先建性能量具再上虚拟化 → G29 性能报告详情。

**第三档 · 裁定不做 —— 见 §6.5，不要再排期**
**第三方**：G20 缺陷同步 / G24 的认证源半边 / G27 插件装载；
**业主独立产品取舍（不是第三方）**：G30 企业报表定时邮件 —— 业主 2026-12-15 就它单独裁过
「继续不做」，连「发给自有邮箱渠道」的变体也不立项，别再当待裁项捞回来；
**上游没有 + 本仓裁撤**：G31 用例版本历史（v2.10 整个没有）、G01 工作空间治理（计划 D2 已裁撤）
→ 一律 **裁定不做**，从「还差多少」的统计里摘掉。
**别把这三类混成一句「企业版所以不做」**：第三方那三个社区都有源码（§6.5 修正①③⑤），
G30 的排除处是计划 §12 而非第三方（它发往自有通知渠道，见修正④）。
G24 只有**认证源那一半**不做：邮件（本仓自有通知渠道已覆盖）与模块开关不是第三方，
仍是要做的活（模块开关见 gap-D 台账 D631）；「界面显示」页签在企业版门后，按裁定 1 的 `v-xpack` 半句不做。
裁定要做的只有 **G25 配额** 与 **G26 用户组应用范围**（第三方无关，本就在范围内）。

## 6.5 企业版与第三方范围的裁定（业主口径原话：**「第三方的都不做」**）

业主 2026-12-15 重申：**按原口径，第三方还是不做。** 点名列表见总纲
`2026-12-15-ms-parity-gap-ledger.md` §1 裁定 1（缺陷双向同步 Jira/禅道/Tapd/azure-devops/飞书项目、
代码库同步 GitLab/SVN、认证源 LDAP/CAS/OAuth2/网关、第三方通知渠道钉钉/企微/飞书机器人、
Jenkins 集成）。同一条裁定还带着半句「**`v-xpack` 企业版特性同样不做**」（MS 前端 `removeChild`，
社区版本就不显示）—— 注意**这半句不是独立的「裁定 2」**：总纲 §1 的裁定 2 是「对齐交互全集」、
裁定 3 是「报告对齐、脚本用自有格式」，别把企业版那条编号成裁定 2 去引用（本台账上一版就这么错过）。
落到台账上就是下面两张清单。**标了「裁定不做」的 G 不再是缺口** —— 它们是我们主动
不做的产品决策，出现在任何「还差多少」的统计里都是错的口径。要翻案得由业主改这条。

> **这一节 2026-12-15 被走过一次弯路，记下来防止重踩。** 曾有一轮把判据换成
> 「做社区版能对齐的」，据「社区源码里有实现」把 G20 的 TAPD、G24 的 LDAP、G27 的插件装载、
> G30 的报表定时邮件改判成「要做」。**那个判据本身不是业主说的** —— 它是由「社区版有源码」
> 反推出来的口径，而业主的原话一直是「第三方的都不做」，点名列里就有 Tapd 与 LDAP。
> 后果是四个已裁掉的项目被重新排期。教训：`find` 出来的**模块归属**只回答
> 「MS 的实现在不在社区树」，永远不回答「我们要不要做」；后者只有业主的原话能给。
> 下面修正①③④⑤ 的**事实层保留** —— 它们查的是「社区有没有源码」，那部分取证是对的；
> 被推翻的是从事实跳到范围的那一步。（④ 自己也被重量过一轮：它的三个「所以不做」理由都站不住，
> G30 真正的排除处在计划 §12，见 ④ 正文。）

### 裁定不做（四类理由要分开看）

**这一版把 2026-12-15 那一轮挪走的四行挪回来了**，但**只有前三行是靠业主这句原话挪回来的**：
G30 不是第三方项，它的排除处是计划 §12（见该行与修正④）。下面按理由分档 ——
「社区有源码」只否证「MS 是收费件」，**不改变**第三方这一档的裁定：

| 编号 | 内容 | 不做的理由属于 |
| --- | --- | --- |
| G20 | 缺陷平台外部同步（Jira / 禅道 / **Tapd** / AzureDevops） | **裁定 1 第三方**。注意：`TapdPlatform.java` 334 行真实现**确实在社区树**（修正③），所以「它是企业版」是假的 —— 但「有源码」不等于「要做」，业主点名 Tapd 不做 |
| G24（认证源半边） | **LDAP 登录** | **裁定 1 认证源**。同上一条：`framework/gateway/…/LdapController.java` + `LdapService.java` 确在社区树（修正①），且我们这侧**一条 LDAP 腿都没有**（`grep -ril ldap backend/app/` 零命中），所以「已有」也是假的。两半都假，裁定不变 |
| G27 | 插件包上传 / jar 装载 | **裁定 1 + 本仓显式裁定**。`PluginManagerUtil.loadPlugin` → `PluginManager.loadJar` 在社区树（修正⑤），但我们这侧「登记 ≠ 装载」是写死的设计（`platform_ops/models.py` 的 `Plugin` docstring + `schemas.py` 恒 `False` 的 `loadable`）；总纲 §2 已把 **D680** 划入剔除清单 |
| G30 | 企业报表 / 报表定时邮件 | **独立产品取舍，业主 2026-12-15 裁定「继续不做」**（计划 §12「明确不做」表那一行；§5.4 的冲突已作废）。**它不是第三方项** —— 报表发往本仓自有 `modules/notify/` 的 EMAIL 渠道，不引入外部系统，所以业主这句「第三方的都不做」**盖不住它**，不要拿这句去解释它；业主是不想要这个功能本身。**§12 写的理由「非 OSS 完整能力」已被实测推翻**（修正④：`report-stat` 在社区树、后端 `xpack|license` 零命中），引用裁定别连带引用那句理由 |
| G31 | 用例版本历史（同 ref 多版本） | **上游没有**：社区侧 `版本历史` / `version_history` / `CaseVersionDTO` 在 `.java` 与 `.properties` 里**零命中** ⇒ 不是企业版有而社区没有，是 v2.10 整个没有；且 `version_id` 已被 D295 的「资产版本」占用同名 |
| G01 | 工作空间**治理**（多租户配额隔离 / 跨空间审计） | **本仓主动裁撤**：按计划 D2 行级租户隔离已撤；剩下那半截是企业版治理面 |

**这条改判只动「做/不做」，不动 §2 与修正①③④⑤ 里那些源码事实** —— 但注意其中
**「所以它要做」的那半句结论已删**（④ 尤其：它的事实层站得住，三个「不做」理由被重新量过，
见 ④ 正文）。那四条取证现在更要紧：它们是**防止下一个 agent 重判**的证据 ——
谁再拿「社区版有源码」提议放宽，正确回答是「对，有源码，业主仍然裁定不做」，不是「原来没有源码」。
`*SystemPlugin*` 类名零命中、`jira` 命中的 17 个文件只是 DTO 与枚举 —— 这些别当「没有这个功能」的证据用。

**G24 不是整条不做。** MS 那页实测 **6 个 `el-tab-pane`**（`SystemParameterSetting.vue:5/8/11/14/17/20`，
别按旧说法写成四个），逐档判：

| 页签 | 判 |
| --- | --- |
| 基本配置 `:5` | 已有（TP 还多一层保存前预览） |
| 邮箱服务 `:8` | 已有，走**自有**通知渠道（`modules/notify/`），不是第三方 |
| LDAP `:11` | **不做** —— 裁定 1 点名认证源 |
| 模块开关 `:14` | **要做** —— 平台自己的开关，不接外部系统，缺口 = gap-D **D631**（P1） |
| 界面显示 `:17` `v-if="hasLicense()"` | **不做** —— 社区版连页签都不渲染（裁定 1 的 `v-xpack` 半句） |
| 认证源 `:20` `v-if="hasLicense()"` | **不做** —— 企业版门 + 第三方认证源，双重 |

### 裁定要做（第三方无关，本来就在范围内）

| 编号 | 内容 | 依据 |
| --- | --- | --- |
| G25 | 配额管理 | 三个类全在社区侧：`framework/sdk-parent/sdk/…/quota/controller/QuotaController.java` + `quota/service/BaseQuotaService.java` + `quota/service/QuotaManagementService.java`；门是 `QuotaController` 上的 `@RequiresPermissions(PermissionConstants.SYSTEM_QUOTA_*)`（:33/:44/:62 等）而非 license 门。旧版这行写「`BaseQuotaService` 14 个 public 方法」，2026-12-15 重量为 13 且**那个数没有可复现的量法**（换一把 grep 就变），已删：要证据就给路径，别给数不过来的计数 |
| G26 | 用户组的应用范围 | 社区侧 `UserGroupService` 有完整实现 |
| G24（非认证源那两半） | 系统参数的**模块开关**（平台级六档，gap-D D631·P1） | 平台自己的开关，不接任何外部系统。**邮件**这一半 TP 已有（`modules/notify/`：`models.py:28` `CHANNEL_TYPES` 含 `EMAIL` + `senders.py` 真发 SMTP） |

**这张表 2026-12-15 曾塞进四行**（G20 的 TAPD、G24 的 LDAP 登录、G27 的插件装载、
G30 的报表定时邮件），理由都是「社区源码里有实现」—— 四行都已移出：
前三行按业主重申的原口径回到「裁定不做」，G30 按**计划 §12**回到那里（它不是第三方项）。
**注意这四行的「社区有没有源码」这一层事实都没有被推翻**，取证见修正①③④⑤，别当没有这回事。

### 本次重量出的五处事实修正（2026-12-15）

**先记一条方法教训**：①③④⑤ 四条全是同一件事 —— 依据抄自本台账上一轮 prose 或我的印象，
没有自己 `find` / `grep` 过 MS 源码。四条里三条把「社区有源码」写成了「社区没有」。
以后这张表里任何一行的依据，只认**当场跑出来的命令 + 命中文件名**；
「企业版」不是一个可以引用的属性，是要 `find` 出来的模块归属。
**再记一条更贵的（同一轮踩的）**：把「社区有源码」直接当成「该做的活」。
模块归属只回答 MS 的实现在哪个收费档，**不回答我们要不要做** —— 后者由业主裁定 1 决定。
用前者去翻后者，就是把四个已裁掉的第三方项重新排了期。

① **G24「有 LDAP 登录腿」这句是假的。** `grep -ril ldap backend/app/` **零命中**；
`web/src/` 只有 2 处命中，且都是**注释在解释为什么不画这个页签**
（`api/systemParams.ts:4`、`pages/systemParameters.tsx:3/149`）。
前端那段注释说得对（「不造后端没有的表单」），坏的是台账把「MS 有 LDAP」记成了「我们有 LDAP 腿」。
对照 MS 侧：`framework/gateway/…/LdapController.java` + `LdapService.java` +
`UserLoginService.java` —— **在 gateway 模块，属社区版而不是 xpack**。
但这**不改变**裁定：业主裁定 1 点名「认证源（LDAP/CAS/OAuth2/网关）」不做，
gap-B 台账 §4 第 1 条已把这条理由写死（「别因为 gateway 里有实现就以为它是社区免费功能」）。
G24 的判级由 PARTIAL 保持 PARTIAL，但缺的那一半要说准是
「LDAP / 界面显示 / 认证源三个页签」，不是「缺其余页签」，也不是四个全缺 ——
邮件那一半 TP 用自有通知渠道覆盖（`modules/notify/`：`models.py:28` 的
`CHANNEL_TYPES` 含 `EMAIL`，`senders.py:207-224` 真发 SMTP）。
「界面显示 / 认证源」两页签的门也当场量了：
`system-setting/frontend/src/business/system/setting/SystemParameterSetting.vue:17` 与 `:20`
两个 `<el-tab-pane v-if="hasLicense()">`（分别 `display.title` / `auth_source.title`）
⇒ 社区版连页签都不渲染，按裁定 1 的 `v-xpack` 半句不做，且**不是**「我们有但没做」。

② **R-1 T3 已落地（98b9076 / 89e352f / 05bc6a3 / 6d72bdd），§5 的两条旧结论过期**：
- §5 第 1 条说的「T3 只写 `resource_id=NULL`」不成立 —— 实际写的是
  `resource_id=lk.subject_id`（写这行时在 `testplan/services.py:4199`；**R-6 在这一列之上插了代码，现 `:4381`**）。R-6 接手时按这个读，
  别以为这一列是预留空位。
- §5 第 2 条的号位已经走了一位：链头是 **0105**（`0105_review_case_comment.py`，
  D675 评审评论区，别的会话用的），不是那里写的「0104 已用、0105 预留 S-1」。
  **S-1 请用 0106，S-2 用 0107**。查号位的唯一尺子是
  `ls backend/migrations/versions/ | sed 's/_.*//' | sort -n | tail`，别照抄本文档。
  （**这句建议本身也过期了**，记在这里只为留痕：S-1 实际用掉 0106 **和** 0107，
  于是 S-2 落到了 0108。又一次印证「别照抄本文档」。）

③ **G20「社区只有接口、无实现」是假的，而且我连类名都写错了。** 我写的
`PlatformService` 在 `D:\item\metersphere` 里 `find` 不到（真名是接口
`xpack/track/issue/IssuesPlatform` + 社区侧两个 `PlatformPluginService`）。
重量结果：**社区版有 TAPD 的完整实现** —— `test-track/…/issue/platform/TapdPlatform.java`
334 行，`syncIssues` 在 :190 起是真逻辑（不是空壳），并由 `IssueFactory:18` 接线；
`AbstractIssuePlatform` 是抽象基类，`LocalAbstractPlatform` 那批才是空实现。
平台词表 `IssuesManagePlatform` = `{Tapd, Jira, Local, Zentao, AzureDevops}` 五个，
其中 **Jira / 禅道 / AzureDevops 无子类**（`jira` 关键字命中的 17 个文件是 DTO 与枚举，
不是同步器）。**但这不推出「TAPD 要做」** —— 业主裁定 1 点名 Tapd 不做，G20 整条
裁定不做（上面的表）。这条修正的价值只剩下：别再拿「TAPD 是企业版所以做不了」当理由，
正确理由是「第三方，业主裁定不做」。**判级按「裁定不做」记，不是 PARTIAL**：
`grep -rniE "jira|zentao|tapd|azure.?devops" backend/app/ web/src/` 只有 **3 处命中，
全是解释为什么不做的注释**（`project_settings/models.py:22` 记 D318 删掉了 `bug.sync` 开关、
`layout/applicationFlags.contract.test.ts:41` 把「没有同步器就不许把这个假开关放回来」钉成契约），
实现一条腿都没有。§2 第 2 条那句「被 flag 契约钉成空实现」同时收窄：
契约（`applicationFlags.contract.test.ts:42`）只钉 `bug.sync` **一个键**不许回来。

④ **G30「社区 `x-pack/services/*` 一个都不在」是假的，「我们无调度腿」也是假的。**
`report-stat` 是根 `pom.xml` 聚合的十个模块之一，`docker-compose.yml:79` 还给它单独起了
`ms-report-stat` 容器 —— 定时邮件在社区源码里就是能跑的：
`reportstatistics/job/SendReportJob.java`（Quartz `Job` → `sendEmail(resourceId, true)`）
+ `EnterpriseTestReportService` 555 行 + `ScheduleUtil`，且 `report-stat` 下
`xpack|license` 关键字**零命中**（没有许可闸门）。
我们这侧也不是从零：`app/beat.py` + `app/modules/schedule/`（cron/models/service）已在。
⇒ 事实层结论不变（**「社区没有」和「我们没有调度腿」两句都是假的**）；
但 **G30 仍裁定不做** —— 排除处是**计划 §12「明确不做」表**那一行
「MS 企业版报表邮件/授权强校验｜非 OSS 完整能力｜商业版需求确认」，而 §0 写的是
「`裁定不做` = 计划 §5 的 D1–D10 **或 §12** 明确排除」。这一条不用重新找理由，它是设计文件里
写着的既有裁定。**同时如实记下这次推翻的三个理由，都不许再用：**
- ❌「整页挂 `v-xpack`」——量了，不成立：`report-stat/frontend/src/` 下 `v-xpack|hasLicense`
  只 **8 处**命中，且 `business/enterprisereport/`（企业报表页本体）**零命中**；
  唯一整体关门的是 `business/compnent/schedule/ScheduleNotification.vue:21`
  的 `<mx-notice-template v-xpack>`（+ `:226`），门只罩住「收件通知模板」这一小块。
- ❌「按 `EnterpriseTestReport` / `PROJECT_ENTERPRISE_REPORT` 命名 ⇒ 企业件」——表模型与
  权限常量（`commons/constants/PermissionConstants.java:213-215`）都在**社区侧** sdk/domain，
  命名只能说明 MS 怎么叫它，**不是**许可门（gap-E §5 那行犯的正是这个错）。
- ❌「收件面属第三方通知渠道，落裁定 1」——**因果是反的**：本仓发信走自有
  `modules/notify/`（`models.py:28` `CHANNEL_TYPES` 含 `EMAIL`，`senders.py:207-224` 真发 SMTP），
  把报表发给自有邮箱渠道不引入任何外部系统，裁定 1 盖不住它。
  所以 G30 的成立依据**只有计划 §12 + 那条局部 `v-xpack`**，与第三方无关。
**并且记一条自纠**：总纲 §2 把 **D674** 划入剔除清单，判的是「报表**定义复制**」
（`PROJECT_ENTERPRISE_REPORT:COPY` 那 4 个端点），**不是** G30 的「定时生成 + 发送 + 预览」——
两件事不同对象。我上一轮（以及 gap-E `:198`、`:633` 那两行）拿 D674 当 G30 的排除处，
是把一条剔除项扩大了射程。**G30 的排除处只有计划 §12 那一行**，别再引 D674。
**那处设计文件自相矛盾已由业主裁定关闭（2026-12-15）**：计划 §5.4 曾把「企业报表/邮件
（定时生成 + 邮件发送 + 预览）」列为**可选 P1**，与 §12 的「明确不做」直接冲突。
业主裁定：**继续不做** —— 连「发给**自有**渠道」这一变体也不立项（它确实不是第三方项，
但业主不要这个功能，与第三方无关）。落点：计划里那一节已就地作废（找 `**5.4 企业报表/邮件`
开头的标题行；**别引行号，本台账与计划都被这类改判动过多次，行号必腐烂**），
计划 §4.2 表头也加了「本表是估算不是待办」的总说明，G20 / G24 认证源 / G30 / G31 四行
不再计入「还差多少」。**要恢复得由业主重新开口，本节到此为止，别再当待裁项捞回来。**

⑤ **G27「社区侧无装载路径」是假的。** `system-setting/…/utils/PluginManagerUtil.java`
有 `uploadPlugin`（存 minio）与 `loadPlugin`（→ `PluginManager.loadJar`，真装载），
调用链是通的：`ApiPluginService:87` 装载，`PlatformPluginListener`（system-setting 与
test-track 各一份）在开机时 `loadPlugin(pluginId)`。我先前只读到 `project-management`
下那个只做字节转发的 `remote/service/PlatformPluginService` 就下了结论 ——
`system-setting` 下还有一个同名的真实现，**同名类要按包名逐个读完**。
我们这侧的「登记 ≠ 装载」注释（`platform_ops/models.py` 的 `Plugin` 类 docstring、
`schemas.py:202-204` 那条恒 `False` 的 `loadable`）本身是真的、别改，它只是说明**我们的**
边界，不是社区的边界。⇒ **G27 仍裁定不做**：装载第三方 jar 属裁定 1，且总纲 §2 已把
**D680** 划入剔除清单，本仓的显式裁定就写在那两处注释里。这条修正只留下一条方法教训：
**同名类要按包名逐个读完**（`system-setting` 下还有个同名的真实现，别只读 `project-management`
下那个字节转发壳就下结论）。
（`*SystemPlugin*` 这个类名模式确实零命中 —— 别拿它当「没有这个功能」的证据，
社区这套叫 `PlatformPlugin*` / `ApiPlugin*`。）

⑥ **「标记为已知问题会同时改 6 个模块的通过率分母口径」这句是我自己吓自己，已作废。**
⑤ 上一轮交业主时写的是「要做得加操作人列，且它会动通过率分母 ⇒ 属产品裁定」。业主裁定
「**新列不改口径**」之后重读了一遍代码，那条因果不成立：分母的算法读的是
`run_step_result.status` 与 `run_record.status`（`fake_error` 由 D325 的误报规则算出来），
而**新增一张独立表根本不进任何一条 SQL 的分母**。真正会改口径的做法是往 `status` 或
`fake_error` 上写人手值 —— 那才是把「人认了」冒充成「机器判的误报」，没做，也不该做。
留下的方法教训和 ② 同源：**「要做 X 就必须动 Y」这种论断，得先去看 Y 的算法到底读哪几列，
不能从「X 与 Y 在同一张表里」推出来。** 落地形状（0107 / `perm=api:run:update` /
`report_get.known_issues` 为什么平铺而不塞进 `ReportStepSummary`）写在 §5 的 S-1 行与
`web/src/pages/knownIssueState.ts` 表头。

⑦ **「antd 5.29.3 的 `.ant-alert-title` 是 flex，正文进 message 槽会被挤成竖排」是我编的机制，已作废。**
这句写在 `03b4150` 的代码注释**和提交信息**里，用来论证「备注放 description」。
业主让「跑 0107，然后量」之后在真浏览器里量：这个类在 antd 5.29.3 里**不存在**
（`grep -rn "alert-title" node_modules/antd/es/` 零命中，`alert/Alert.js:202` 发的是
`${prefixCls}-message`），`.ant-alert-message` 算出来是 `display:block; align-items:normal`，
把那条不限长的备注真挪进 message 槽是**上下堆叠**、标题仍是 64×20 横排 —— 我警告的挤压不存在。
放置结论（备注进 description）不变，理由换成真的那个（标题槽不装正文的语义 + 块级换行占满卡宽），
并钉成测试（`StepKnownIssue.test.tsx`「说明块的槽位」那组；变异实测能红）。
提交信息没改 —— `03b4150` 已在共享分支 `main` 上（未 push，但别的会话可能已基于它工作），
重写历史比留个错更坏，纠偏写在新提交的正文里。
教训比 ⑥ 更硬一层：**没量过的机制不许当论据写进注释。** ⑥ 是推错了因果，这条是给一个
不存在的 bug 写了解释；假论据的代价是下一个想动这行的人先去「修」那个不存在的 bug。
（同一条纪律在 §前端「布局类改动必须在真浏览器里量」里已经写了 —— 我这次是把**别人组件的
排版行为**当成了不用量的常识，而它照样是排版。）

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
- **R-6 交了「配置层 + 投递前校验 + 报告说得出池」，没交并行调度**：`run_mode` 这版恒 `serial`，
  弹窗里那颗「串行」是读死的只读 + 证据 tooltip（指向 worker `--pool=solo`）。真调度（并行度、
  队列消费顺序、`num` 的语义）是**另一张卡**，它落地时要一并处理 `plan_execution_queue.run_id`
  「只有一个写入方、从不往回清空」这条当下无测覆盖的纪律（S-2 那行末尾记的 T8 活）。
- **R-6 那一格池名字的「有值态」与「空态」都没在真浏览器里量过（同一个原因）**：dev 库 `plan_report` /
  `plan_record` / `resource_pool` 现查全 0 行（只读探针 `backend/.tmp/r6_dev_rowcount_probe.py`，
  SELECT + rollback），且禁写该库。⚠ **本行早先写的是「界面只量得到空态」，那是错的**（勘误由提交
  `fecba25` 的正文给出，此前只活在提交信息里、没回到本行）：`web/src/pages/planReportDetail.tsx:293`
  的 `if (!report)` 早退**在身份 `Descriptions`（`:385`）之前**，而那一格池名在 `:402`（身份组里）⇒
  零报告时那一格**连空态都画不出来**，页面先出「加载失败/没有报告」那一屏。
  所以两种态都量不到、判据同一条：落在 e2e 那一站（业主口径「留到 e2e」）。
  兑现这条欠账有个前置：`web/e2e/` 现查 **5** 个 spec（`find web/e2e -name "*.spec.mjs"`；本行早先写
  「6 个」，那是当时的读数）里**没有任何计划投递链的 e2e**，得先新增一条
  （造项目 → 建池 → 计划绑池 → 投递 → 开报告看那一格）；好消息是那条车道自带数据与 schema
  （`globalSetup` 换 `testpilot_e2e` 库、webServer 先 `alembic upgrade head` ⇒ 0109 自动到位）。
  ⚠ 「没有任何计划投递链」这句在 5 个里唯一碰计划的 `layoutParity.spec.mjs` 上也要看准：它确实
  HTTP 建了 plan 并挂上功能用例（`:248` 起），但**从不打 `plans/{id}/execute`**（现查五个 spec
  `grep plan_execute` 零命中）⇒ 「建得出计划」≠「投得出执行」，那一格两种态仍然没有入口。
- **「编辑计划的其他字段会不会顺手清掉资源池」—— 已还，前后端各一条腿（`f2e0050`）**：`plans.tsx` 的
  PATCH body 只带 stage / planned_start / planned_end / actual_start / actual_end / owner 六枚
  `*_set`，从不带 `resource_pool*`（实测 `:216-217`；`:211` 那句注释写的就是「六列全部带 `*_set` 哨兵」）。
  这一条**早先是「前端零断言」**，只靠后端 `test_r6_plan_exec_config.py` 的 F2 腿（「整单 PATCH 不带
  `resource_pool_set` ⇒ 池原样还在」）单独守着 —— 后端契约一旦放宽成「不带这键 = 不动这格」，那一腿会
  绿着让前端静默退化。现在 `plans.test.tsx:721-722` 显式断 `Object.keys(body)` 里既无
  `resource_pool_set` 也无 `resource_pool_id`，并把「为什么必须有这一条」写成紧邻注释（本表单没有这一栏，
  「不发」=「这次不改」；顺手带 `null` 会让后端把那个计划的池清空并回 200 —— 用户只是改了个名字，
  他的计划就不跑在原来那个池上了）。
  为什么用逐键 `not.toContain` 而不是靠同文件那条「编辑：预填原样回传」腿：它用全键 `toEqual`，多塞一个键
  **会**红但失败信息只说「对象不等」、不说是这一条；而该文件里逐键断言那一族则**完全挡不住**。
  两边都钉才闭合：只钉后端 = 前端哪天补一个键就静默失效，只钉前端 = 后端哨兵退化也没人知道。
- **R-6 往 `testplan/services.py` 里插了 147 行，把本台账别的行引用的 `file:line` 指针顶掉了 —— 本次逐枚
  现查并改成实测值，但只改数字、没改成符号锚点**（下次同一文件再插代码还会漂）。实测账目（文件行数
  `4400 → 4547`）：`plan_report_delete` `:3435-3443`→`:3549-3559`、它的判据 `left`/`INFLIGHT_STATUSES`
  `:4035 / :2524`→`:4201 / :2615`、终态桥 ⑤ `:3945-3951`→`:4076-4082`（段头 `:4058`）、
  `resource_id=lk.subject_id` `:4199`→`:4234`→`:4381`（`:4199` 是 S-2 写那行时的位置，R-6 之前就已漂到
  `:4234`）、mypy 那三条 `:3644-3647`→`:3758-3761`（`git blame` 现查逐行仍归 `9b8f62d`，
  「与本刀无关」的裁定不受漂移影响）。同一批指针在设计文档里也改了四枚（`plan_execute` 内部四枚、
  `PlanExecuteIn` docstring、别名 `:259`/`:288`、`resource_id` 那枚）。
  **没做的事**：把这类指针统一换成「函数名 + 一句可 grep 的锚文本」（本仓 `commitClosure` 那类门读的正是
  符号而不是行号），那才是根治；现在只是把读数刷新到本次这一刻。
- **R-6 终审复评抓到的那处真行为缺陷「清除资源池绑定之后界面谎报」已修（`c557e77`，业主指定在收尾之后
  单独修；挂账期间记为 F-1，`f2e0050` 引入，复评定 Minor）**。机制三环，本回合逐环自己实读复核过
  （不是转述复评）：① `clearBinding()` 成功后只 `setSelected(null)`，**不动** `initialPool`、也不通知父级
  （旧 `runConfigModal.tsx:254-274`；「不动 `initialPool`」是当时**写明在注释里的有意选择**，理由站得住 ——
  它是 submit 判「这格改过没有」的基准，一起改会把「已清除」从本打开沿的记忆里抹掉）；② 页面在投递之后
  **故意不重取计划**（`planDetail.tsx` 那条注释写的就是这件事：保存已成功、执行已投出去之后再打一发
  GET，一次抖动会把好端端的详情翻成「加载失败」空态）⇒ `plan.resource_pool_id` 还是旧值；③ 重开弹窗时
  `props.open` 那个 effect 从 `openPlanRef.current?.resource_pool_id` 回填 ⇒ **刚清掉的池又预选回来了**，
  且 `selected === initialPool` 把「已经解绑」这件事盖掉。
  更坏的一支：此时按「保存并执行」，`submit()` 因 `selected !== initialPool` 为假而**跳过 PATCH**，
  直接 `onRun("pool-x")` ⇒ 页面把那条已删除的绑定 merge 回本地 state，
  于是一句「保存并执行」里屏幕说了两次假话（说还绑着、说保存过了）。
  **执行本身是安全的**：`plan_execute` 自己重取计划，所以跑不跑在池上只取决于库里的值
  （清掉了就是不带池跑，正是用户要的那件事），坏池该 400 仍然 400 ⇒ 缺陷在**界面的谎**，不在数据。
  新那两条腿（I-3 / I-3b）都止于 PATCH，所以抓不到它；简报也没要求这一半 ⇒ 这是**我裁定的缺口**，
  不是实现者的偏离。
  **当时为什么没在收尾补**：按 SDD 的流程，一轮修复波 + 一次限定范围复评之后只允许裁定、不再开第二轮
  修复；而这条要动的是三个文件的接线路径，是一次真的接线改动，不是顺手两行。
  **实际怎么修的**（与挂账时定的修法一致，且比它多补了半边）：新增
  `onPoolStored?: (poolId: string | null) => void` —— 只报「这一格刚写进库里了」、**不带执行**；
  `clearBinding` 成功后通知 `null`，`submit()` 里**真发过 PATCH** 的那一支通知 `selected`
  （局部量 `stored`：清除那条路会把 `initialPool` 重置，try 之后再比 `selected !== initialPool` 恒为假）；
  页面 `poolStored()` 用与 `runFromConfig` 逐字同一套的 merge 改口本地 plan，**仍然不 `loadPlan()`**
  （挂账时定的那条约束原样保留）。`initialPool` 在清除成功后**一起**置 null，旧注释那条理由作废并重写。
  两处与 `onRun` 刻意的不对称，别照着 C-2「顺手统一」：① 它**不判 `aliveRef`**（窗关了也得把真值交回去，
  否则谎留到刷新；`onRun` 之后有真投递要拦，这条没有副作用可拦）；② 它只在真写库的那一支响。
  **验证**：先写红的腿再实现（cor. 26：红的文件不能给后面的断言作证，所以变异跑在绿基线上）。
  弹窗 +6 腿（F-1 / F-1b…F-1f）、页面 +2 腿（F-1a / F-1b）。四刀变异各咬到对应的腿：撤 `setInitialPool`
  → F-1d 红；撤 `stored` 守卫 → F-1e 红；撤清除那一发的通知 → F-1/F-1c + 页级 F-1a/F-1b 全红；
  把通知塞进 `aliveRef` 守卫 → F-1f 红。门禁（本机实测）：`planDetail` 87 passed、`runConfigModal`
  29 passed、四文件合跑 198 passed、五道形状门 60 passed、`commitClosure`+`emptyStateActions`（读 HEAD，
  故提交后重跑）15 passed、`tsc -b` 与 `eslint` 退出码 0。
  **顺带修掉的一处测试基建坑**（不是 F-1 的一部分，但会让新写的腿假绿/假红）：antd v5 的 `message`
  门户挂在 `document.body` 上、**活过** RTL 的 `cleanup()`，而 `src/test.setup.ts` 又关掉了它的定时器
  ⇒ 一声 `已清除` 会留在 DOM 里直到整个文件跑完。于是 `waitForCondition(toastText().includes("已清除"))`
  会因**上一腿**那声立刻放行（假绿），而 `not.toContain("已清除")` 会因同一声恒红。改法是动作前拍
  `toastSnap()`、动作后比多重集差集（`newToasts`），正反对称。
- **修完整枝那一刀之后那次「限定范围复评」没留下可复查的原件**：复审者的报告只到了我的通知里 ——
  收尾时 `ls` 实测，草稿区里只有 `task-5-rereview.md` `task-5-rereview-2.md` `task-6-rereview.md`
  三枚**任务级**复评，**没有波级那一份**；而我当时也没在账本里给它记一行结论。
  ⇒ 现在能查的只有**处置**：`d1e74e0` 正文写着「复评 F-2/F-3 实测后落地」、`53ace48` 正文写着
  「复评 F-3 / F-4」、上面那条缺陷当时是按波级复评的编号记成 **F-1** 的（现已由 `c557e77` 修掉）。
  注意两件事：① **`F-3` 同时出现在两枚正文里** —— 要么一条裁定跨两刀落地（docs 一刀 + 前端一刀，
  形状上确实如此），要么我自己把编号记岔了；② **`F-1` 这个号在本仓至少指过两处**：
  [`2026-12-16-r6-execution-config-debt.md`:216](2026-12-16-r6-execution-config-debt.md) 那句
  「F-1 把渲染串和锚点一起换掉」说的是 `planReportDetail.test.tsx` 里的改动（实测由 `f2e0050` 做的），
  与上面那条「清除绑定谎报」毫无关系（`c557e77` 只动 4 个文件，不含这一枚 —— 现测 `git show --stat`）。
  **没有原件就分不开这些读法**，所以这四枚 `F-*` 只能当「复评提过四件事，各自有没有落地要按提交正文
  与代码现测，不能按编号推」读，**绝不能当「编号 ↔ 提交」的对应表读**
  （`docs/` 里 `2026-12-12-ux-polish-*` 与 `2026-12-13-e2e-consolidation` 还各自另有一套 F-*，
  跨文档也不通用）。
  而它**逐条判了什么、凭什么判**已经不可重验。
  这道门只剩我口头转述 —— 记在这儿，是为了让下一个人知道这一处证据是缺的，别把「复评过了」当成有原件。
- **R-6 的两份「删掉工作区之后仍然可查」的记录在版本库里**（SDD 的草稿区 `.superpowers/sdd/<plan>/`
  被 `.gitignore` 忽略，**已于 2026-12-17 整目录删除**；删前实测 3.2 MB / **65** 个文件 —— 我先前几处写的
  「64」是 `ls -1` 的条目数，漏了点开头的 `.tmp-progress.bak`（181 KB 的旧账本快照；删前比对过它
  的形状命中条目「只在 bak 里 0 条」，故不必留）。其中**只有两类是知识**，
  已经各自搬进仓库；其余是各任务的简报、报告、评审原文与 review diff —— 那些的结论都已折进台账与
  下面两份，原文本身是过程件，不入库）：
  · [`2026-12-16-r6-execution-config-rulings.md`](2026-12-16-r6-execution-config-rulings.md) —— 全程 **46 条裁定原文**
    （控制器 45 + **业主 1**），每条带「错了的成本」；上面那些「我裁的」「业主裁的」若要说清是谁定的、
    凭什么定的，查这份，别从本台账的省略式括注里猜。
  · [`2026-12-16-r6-execution-config-debt.md`](2026-12-16-r6-execution-config-debt.md) —— **27 条 deferred Minor 原文**
    + 收尾时逐条现测的状态（已清 7 / 未清 5 / 未复核 9 / 其余 6）。**`未复核` 那一栏是刻意的**：
    它不等于已好，也不等于还开着，只等于我没量过 —— 接手的人据此知道自己要从哪儿重新量起。
    这两份的行号指针指的是**删除前**的草稿区，**现在按行号已经查不到了** —— 请按「原话文本 + testid」找。
    另记：那次波级复评没有落盘原件（见上面一条），所以草稿区这一删，那四枚 `F-*` 连「编号 ↔ 提交」
    的对应关系都无从重建；能查的只有两份耐久记录与本台账 §7 的处置。
