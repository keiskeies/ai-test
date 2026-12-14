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
   `framework/sdk-parent/xpack-interface` 这个**桥接**模块（49 个 java，几乎全是纯接口），
   `x-pack/services/*` 一个都不在。所以「照源码复刻」物理上覆盖不到工作空间治理、
   企业报表/定时邮件、外部平台同步这些**由桥接接口指向**的能力 ——
   要做只能是**按产品语义自研**，不是抄实现。台账里凡标 `企业版` 的 G 都是这一类。
   **两处已核实的修正（2026-12-14 重量，别照抄旧结论）**：
   ① **配额不在其列** —— `QuotaController` / `BaseQuotaService`（14 个 public 方法）/
   `QuotaManagementService` 全在社区侧源码里，走 `@RequiresPermissions(SYSTEM_QUOTA_*)`
   权限门而不是 license 门，G25 属「可读源码、可对齐语义」而非「覆盖不到」；
   xpack-interface 里唯一的带实现类 `ValidQuotaResourcePoolService` 也只是拿配额过滤资源池。
   ② **ui-test 模块不是反编译产物** —— `ui-test/` 有 597 个真 `.java`、零反编译水印
   （`Decompiled by`/`CFR` 全仓零命中）；带编译字节码的是 `ui-test-app/`（721 个 `.class`、
   零 java），那是发行包不是源码缺失。
2. **两个缺口不能靠糊代码摘掉**：G20（缺陷平台外部同步）被
   `web/src/layout/applicationFlags.contract.test.ts:41` 钉成空实现 —— 造假页面会绊红；
   G27（插件上传/安装）的模型注释自己写着「登记≠装载」。这两条的"完成"必须是真的接进去。
3. **两个缺口需要先建基础设施**：G25（配额）与 G38（性能与首屏）都要求**测量**——
   G38 至今没有一条虚拟化/懒加载的现网数据，计划 §8.3 的性能目标从未被量过；
   没有测量就没有"达标"可言，先建量具再谈补齐。

## 3. G18–G38 判定（2026-12-14，逐条带判据的明细在 `.tmp/sdd/p1p2-parity-G*.md`）

明细文件在 gitignored 的 `backend/.tmp/sdd/` 下，**故意**不放仓库（它们是取证过程，
含大量行号快照，会腐烂）；本表是结论。明细丢了可以按 §0 的尺子重量。

| G | 缺口 | 判定 | 一句话判据 |
|---|---|---|---|
| G18 | 工作台「我的关注/我创建的」独立页 | DONE | 服务+页面+api+测试四腿齐 |
| G19 | 通知中心/消息设置细化 | PARTIAL | 缺事件轴与工作空间级模板 |
| G20 | 缺陷平台外部同步（Jira/禅道/TAPD） | MISSING | 企业版；且被前端 flag 契约钉成空实现 |
| G21 | 计划报告分享/总结/目录/有效期 | PARTIAL | 有分享与改名，缺总结编辑与有效期管理 |
| G22 | 接口引用关系图/批量运营 | PARTIAL | 有引用列表，缺关系图 |
| G23 | 评审「开始评审」流程与结果分布 | DONE | 四腿齐 |
| G24 | 系统参数：邮件/LDAP/模块/显示/认证 | PARTIAL | 有 LDAP 登录腿，缺其余页签 |
| G25 | 配额管理 | PARTIAL | 需先建计量设施（见 §2.3） |
| G26 | 用户组「应用范围/成员」治理 | PARTIAL | 有角色权限，缺应用范围 |
| G27 | 插件上传/安装/授权版本 | MISSING | 模型注释自陈「登记≠装载」，无装载路径 |
| G28 | UI 阻塞命令 + 流程控制 + 弹窗 | PARTIAL | 24 命令中 5 个显式 BLOCKED |
| G29 | 性能报告详情（分位/TPS/趋势） | PARTIAL | 有基础指标，缺分位与趋势 |
| G30 | 报表定时邮件/企业报表 | MISSING | 企业版；无调度腿 |
| G31 | 用例版本历史（同 ref 多版本） | MISSING | 且 `version_id` 命名与 D295 已占的同名概念冲突 |
| G32 | 模板跨项目复制 | DONE | 四腿齐 |
| G33 | 密度/主题/语言 i18n 全站一致 | PARTIAL | **i18n 为零**：`package.json` 无该依赖，`app.tsx:345` 硬 `locale={zhCN}`；另有 51 处裸 `<Table>` 绕过密度 |
| G34 | 帮助/API 文档入口 | PARTIAL | 有入口壳，缺内容 |
| G35 | 全局回收站视图统一 | PARTIAL | 计划删除按设计是物理删（`_purge_plan`，注释明确拒绝「回收站」措辞） |
| G36 | 列设置/保存视图全列表统一 | PARTIAL | 75 个表格文件中 44 个没有列设置 |
| G37 | 无障碍与键盘操作 | PARTIAL | 无系统性键盘导航 |
| G38 | 大列表虚拟化/报告懒加载 | PARTIAL | **零虚拟化**；`report_get` 无界 `.all()`；perfReports 约 10 页后静默截断 |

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
S-1（0105，缺陷带现场）→ S-2（0106，报告落到 run）→ R-6（吃 T1 预留的三列）→
G38 先建性能量具再上虚拟化 → G29 性能报告详情。

**第三档 · 企业版语义（G25 除外），要按产品决策自研，先问要不要做**
G01 工作空间治理、G20 外部平台同步、G27 插件装载、G30 企业报表、
G31 用例版本历史 —— 这一档要改的是判定口径：MS 社区版没有实现、只有桥接接口。
**G25（配额）不属于这一档**（见 §2.1 修正①）：配额语义在社区版源码里就有
（`BaseQuotaService` + `@RequiresPermissions` 门），做不做是**要不要引入配额这个产品概念**，
不是拿不拿得到实现。这一档的每一条都不是"复刻"而是"决定我们的版本长什么样"，
开工前要有产品判断，不是排期问题。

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
