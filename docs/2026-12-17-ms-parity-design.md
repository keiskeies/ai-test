# MeterSphere 全功能复刻 — 综合设计与开发计划

> 基线：MeterSphere v2.10 源码（D:\item\metersphere，只读参照 GPLv3）。目标：D:\item\ai-test（TestPilot）。
> 本文是复刻的唯一蓝图，由 4 份源码级对账（api/track/perf-ui/sys）综合而来，不参考旧文档。

## 一、总原则（商用级，不可妥协）

1. **不省事、冗余设计**：数据模型/权限位/组件抽象要为未来扩展留余地。新增实体必须带 project_id 隔离、软删（回收站）、版本绑定、审计入口。
2. **无魔数**：每个数值/字符串必须有设计依据（紧邻注释写清为什么、量纲、谁定的）。词表/枚举进 shared/ 词表模块，不在页面各写一份。
3. **产品/UX 优先自行判断**：设计或战略问题从产品与体验角度裁定，不阻塞等待。
4. **每步只做代码 review + 界面查看 + 单元测试**，不做 e2e。全部完成后统一做精简组合的 e2e。
5. **GPLv3 边界**：MeterSphere 源码只作功能面/字段/文案对齐参照，**实现必须自己写**，不复制其代码。

## 二、范围裁定（产品决策，已自行拍板）

| 争议项 | MeterSphere | 本仓裁定 | 理由 |
|---|---|---|---|
| UI 测试 | 商业版(xpack+license) | **继续自建，不引入 license 机制** | 本仓已有 ui_test 模块；商用授权走本仓自己的配额/开关体系，不背 GPL 商业版的 license 包袱 |
| 企业邮件报告 | 企业版特性 | **做**（notify EMAIL 渠道已存在，补报告编排+预览+定时发送） | 商用周报/月报是真实需求；邮件合规由部署方 SMTP 配置承担 |
| 分布式压测 | 独立 node-controller 服务 | **分期：一期单机增强，二期分布式执行器**（见 §四.1） | 分布式是架构级工程，不能阻塞其余复刻；先用 Celery 多 worker 把执行异步化+可停止 |
| 第三方缺陷平台(Tapd/禅道/Jira) | 有完整同步链路 | **做适配层框架 + Jira/Tapd 两个适配器**，其余留扩展位 | 商用必需；用适配器模式避免写死，新平台可插拔 |
| 版本回退 | 支持回退 | **做**（在不可变版本链上加'检出为新版本'，不改历史） | 用户要回退的本质是'以旧版本为新起点'，检出语义比改写历史安全 |
| 操作日志(读操作) | OperatingLog 全量含读 | **维持只记 write**，但补一个'登录/访问'轻量审计事件 | 全量读审计对性能与隐私是负担；商用需要的是可追责的写操作+敏感读 |

### 2.1 与旧台账裁定的关系（2026-12-17 补记，重要）

旧台账 `docs/2026-12-14-metersphere-parity-ledger.md` 记录过业主对四项的「不做」裁定：
G20 第三方缺陷平台、G24 LDAP/SSO 认证源、G30 企业邮件报告、G31 用例版本历史。
**本设计（12-17）把这四项全部列为要做**，依据是业主在 12-17 之后给出的当前总纲指令
「复刻 MeterSphere v2.10 **全部功能**、商用级、每个页面每个按钮每个功能完整」。该指令
比 12-14/15 的历史裁定更新、更明确，构成对历史「不做」裁定的覆盖。逐项说明：

- **G31 用例版本历史**：台账「不做」的事实理由是「上游 v2.10 整个没有」——**该理由已被证伪**。
  dev-track 在 W1 用 MS 源码证实 `test-track/.../TestCaseService.java:555-586` 的
  `createNewVersionOrNot` 确有「跨版本编辑插新行 + ref_id 血缘 + latest 标记」的用例版本链。
  事实前提不成立，裁定随总纲翻案：**做**（W1 已落迁移 0115）。
- **G20 第三方缺陷平台 / G24 LDAP/SSO 认证源**：台账「裁定 1 第三方/认证源不做」。
  商用级「全部功能」复刻要求含这两类；**做**（G20 W1 已落迁移 0114 适配层框架）。
- **G30 企业邮件报告**：台账措辞最强（「业主 12-15 单独裁继续不做，连发给自有邮箱渠道的
  变体也不立项，别再当待裁项捞回来」）。本设计按「复刻全部」总纲**恢复做**，但**特别标注**：
  此项业主曾单独明确裁定不做，若业主重申不做则立即回退（W2 dev-report 的编排/预览/定时
  发送以 stub 形态落地，真实 SMTP 发送可一键关闭）。

> 给后续 agent 的规矩：这四项**不要再当待裁项捞回台账**，也不要再被台账旧裁定绊住。
> 若发现本表与台账冲突，以本表（12-17 + 业主「复刻全部」总纲）为准；唯一例外是 G30，
> 业主若重申不做则回退该项。

## 三、缺口矩阵（按模块，P0→P2）

### 3.1 API 测试（audit-api）
- **P0**：①场景事务控制器 ②场景自定义请求 ③接口版本 Diff ④场景版本 Diff
- **P1**：场景 JDBC/JSR223 前后置、场景批量编辑、运行模式弹窗(串行/并行/资源池/报告归属/失败停止)、CSV 变量、变量导入导出、报告重命名、报告模板导出、接口 JMX/MS 导出、场景 MS/JMeter 导出、用例批量编辑、测试数据生成器、接口文档公开分享、场景执行接入资源池
- **覆盖良好**：导入六源、多协议环境、环境组、定时任务、Mock 主体、协议词表、变更历史

### 3.2 测试跟踪（audit-track）— 无 P0
- **P1**：①计划模块树前端接线 ②计划评论 ③计划报告列表页(跨计划中心) ④公共用例就地编辑/从库移除 ⑤用例关联性能用例 ⑥用例版本历史/对比/检出 ⑦评审结束状态流 ⑧第三方缺陷平台集成
- **P2**：批量移动模块、批量关联需求、生成依赖图、富文本步骤、上/下一条导航、评审评论线程、列表状态内联切换、报告模板、报告统计图表、缺陷看板、缺陷关联需求、公共用例版本、模块树拖拽、环境组

### 3.3 性能 + UI + 报告（audit-perf-ui）
- **P0**：①性能全页三 Tab 编辑器+多线程组 ②性能报告 4 缺失 Tab ③运行中停止压测 ④资源池/分布式+资源监控 ⑤UI 元素库导入导出 ⑥UI 场景实体(多步骤合一执行) ⑦UI 定时执行 ⑧企业邮件报告
- **P1**：性能 RPS 限制/压力预测图/聚合粒度/域名绑定/监控/JMX 导出/同步场景/多报告对比卡/实时指标/版本历史/计划关联压测；UI 批量编辑复制/场景环境映射校验/场景版本/报告重命名删除/计划关联/专属分享

### 3.4 系统设置 + 项目设置 + 工作台（audit-sys）
- **P0**：①LDAP 认证 ②SSO(CAS/OIDC/OAuth2) ③邮件服务配置 ④缺陷平台集成(TAPD/AzureDevops/Jira) ⑤项目创建模板+平台绑定 ⑥文件 git pull+版本历史+文件↔用例引用
- **P1**：模块级开关、显示定制、用户 source+phone、用户组作用域+菜单树权限、资源池 K8S/NODE+JMeter 参数、配额扩展格、Excel 导入+模板、应用管理审核人/定时项/用例编号、公共脚本 tags+调试、通知订阅对象扩展(api/ui/performance)
- **P2**：模板管理 ISSUE 场景、SyncSettings、用例维护卡、运行中任务列表

## 四、架构级设计决策

### 4.1 分布式压测（分期）
- **一期（本期做）**：性能执行从'进程内协程同步'改为 **Celery 异步任务**（复用现有 scenario.run 模式），落地：多线程组编排、RPS 限制、压力预测图、**运行中停止**（任务可取消+状态轮询）、报告完整 Tab。资源池表已存在（PoolsSection），先做'登记+绑定+配额校验'，执行仍单机。
- **二期（本期不做，留扩展位）**：独立 node-controller 式执行器（JMeter 引擎 + 分布式节点 + 资源监控采集）。数据模型预留 executor 字段，不写死。
- **设计依据**：MeterSphere 用独立 node-controller 是因 JMeter 是 Java 进程需隔离；本仓是 asyncio 引擎，Celery 多 worker 即分布式雏形，无需引入 JVM。

### 4.2 资源池 / 执行器
- 本仓 PoolsSection 已有 name/kind/capacity。补齐：K8S/NODE 节点参数、JMeter 参数（HEAP/GC/image/backendListener）、绑定到性能用例/场景执行。
- 执行器数据模型预留 `executor_kind`（local/remote_node/k8s），一期只实现 local，二期接 remote。

### 4.3 认证（LDAP/SSO）
- iam User 模型补 `source`（LOCAL/LDAP/CAS/OIDC/OAUTH2）、`external_id`、`phone`、`ldap_dn` 字段。
- 新增 `app/modules/iam/auth_providers.py`：认证提供者适配器（LDAP/CAS/OIDC/OAuth2），登录入口按系统参数选择提供者。
- 系统参数补：ldap.*、sso.*、email_service.* 键组。

### 4.4 第三方缺陷平台集成
- 适配器模式：`app/modules/defect/platforms/` 下每个平台一个适配器（jira/tapd/azure_devops/zentao），统一接口 `sync_issues/pull/push/transitions`。
- 缺陷模型补 `platform`、`external_key`、`platform_status` 字段。
- 一期实现 Jira + Tapd 适配器，其余留注册位。

### 4.5 版本 Diff / 回退
- 复用现有 versioning 模块（已登记 api_def/scenario/functional_case 等）。
- 新增 `version_diff` 服务：取两个版本的快照，结构化并排对比（请求/响应/参数/步骤）。
- 回退 = '以旧版本快照检出为新最新版本'，不改历史链。

### 4.6 场景编辑器扩展
- stepTypes.ts KINDS 增加：`transaction`（事务控制器）、`customize`（自定义请求）、`jdbc_pre`/`jdbc_post`、`jsr223_pre`/`jsr223_post`。
- 后端 scenario/graph.py 同步增加对应 kind 与 handler。
- 运行模式弹窗：串行/并行、资源池、报告归属、失败停止（ScenarioRunIn 扩展）。

### 4.7 UI 场景实体
- 新增 `ui_scenario`（多步骤组合+环境+变量，一次执行一份报告），区别于现有 ui_case（命令列表）与 ui_suite（纯分组）。
- 场景级环境映射/校验、批量改环境、保存前静态校验、版本管理。

## 五、并行开发波次（文件所有权划分）

共享文件（**仅 lead 改**，agent 只读+提 NEEDS SHARED）：`web/src/app.tsx`（路由表）、`web/src/layout/navMenu.tsx`（菜单）、`web/src/shared/projectApps.ts`（应用开关）、后端 `app/main.py`（_SERVICE_MODULES）、`backend/migrations/versions/`（迁移号段分配）。

| 波次 | Agent | 域 | 拥有的文件/目录 | 依赖 |
|---|---|---|---|---|
| W1 | dev-scene | API·场景编辑器扩展 | web/src/scene/**, web/src/api/scene.ts, web/src/pages/scenes.tsx, backend/app/modules/scenario/** | 无 |
| W1 | dev-perf | 性能测试 | web/src/pages/performance*.tsx, web/src/api/performance.ts, backend/app/modules/performance/** | 无 |
| W1 | dev-ui | UI 测试 | web/src/pages/ui*.tsx, web/src/api/ui*.ts, backend/app/modules/ui_test/** | 无 |
| W1 | dev-track | 测试跟踪 | web/src/pages/{functional*,plans,planDetail,caseReview*,defects,defectDetail,publicCases,track,planReportDetail}.tsx, web/src/api/{functional,plan,review,defect,publiccase,track}.ts, backend/app/modules/{functional,testplan,review,defect,publiccase,track}/** | 无 |
| W2 | dev-api | API·版本Diff/导出/报告 | web/src/pages/{api,apiReports,versionView}.tsx, web/src/api/{api,apiCase,version}.ts, backend/app/modules/{api_test,versioning}/** | W1 scene |
| W2 | dev-auth | 系统设置·认证/集成/资源池 | backend/app/modules/iam/**, web/src/pages/{settings,platformUsers,orgs}.tsx | 无 |
| W2 | dev-proj | 项目设置·文件/模板/应用 | web/src/pages/{files,projects,projectVersions,integrations}.tsx, backend/app/modules/{project_settings,project_meta,filelib}/** | 无 |
| W2 | dev-report | 报告·企业报告/统计 | web/src/pages/{reports,reportDetail,analysis*}.tsx, backend/app/modules/{analysis,share}/** | W1 perf |

## 六、每波次验收口径
1. 代码 review（lead 读 diff）
2. 界面查看（真浏览器，量版式/列宽/溢出）
3. 单元测试（各自新增/改动的测试文件，跑变异证明）
4. 契约门（只跑自己改动那一个，不跑全量）
5. U+FFFD 自检（中文文件 grep 必须 0）

## 七、e2e（全部完成后统一做）
精简+组合：按'用户旅程'而非'页面'组织（如'创建接口→场景→执行→看报告'一条线）；可并行的测试并行；不追求每个按钮都点，覆盖主流程+关键异常即可。