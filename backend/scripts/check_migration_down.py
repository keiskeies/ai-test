"""一次性校验迁移的 down 真能跑（计划 T2 Step 4，§13 纪律 3）。

为什么不进测试套件：pytest 每轮新建临时库并升到 head，**从不跑 downgrade**——
「down 里写了 drop_table」与「down 真能跑」是两件事（漏一张表、顺序反了、
带了 down 里取不到的东西，全套件都是绿的）。所以要单独跑一次，并把输出留档。

自建一次性 schema、用完即删，不碰演示库。

用法（cwd=backend；链上任意一条都能验）：
    .venv/Scripts/python.exe scripts/check_migration_down.py 0071

三步是 `upgrade {rev} → downgrade -1 → upgrade {rev}`，第 1 步升到**这条 rev 自己那一级**
而不是 head。这两点各管一件事：
- 升到自己那一级：快照 A 里没有后世的表（后世迁移还没跑），于是 A−B 差集就是「只属于这条
  rev 的东西」，不会被后世建的表污染。
- 第 2 步的 `downgrade -1` 从当前版本（= rev）往下走一步，跑的正是**这条 rev 自己的 down**。
  第 1 步原先写死 `upgrade head`，于是只有链尾那条能被验；传链中间的 rev 只能拒跑
  （0101/0102 登记进 EXPECT 时踩到的就是它）。而链上除了最新那条以外，每一条的 down
  都在这种跑法里从没被执行过 —— 「迁移必带 downgrade」（migrations/README）这条规矩
  此前只对一条迁移有真判据，其余几十条的 down 是纸面的。

判定用的是**整库快照差集**（down 前后库里真少了什么）对 alembic 渲染出的这条 up 的 DDL，
所以新加一条迁移只要登记 EXPECT（交叉核对）就能验；纯加列的迁移也有真断言。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pymysql
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

# migrations/env.py 里 `from app.core.db import Base`，所以 app 包要在 import 路径上；
# alembic.ini 与 migrations/ 按相对路径找，所以 cwd 必须是 backend。照 migrate_dev.py 的做法。
BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
os.chdir(BACKEND)

from app.shared.localenv import require_env  # noqa: E402  （上一行 chdir 之前 app 不在路径上）

# 每条迁移新增的表在这里点名——现在只是**交叉核对**，不是判定用的清单。
# 为什么连查询一起改：原来查的是写死的 `LIKE 'ui_%'`，注释却说「扩到 0019+ 加一行即可」——
# 加了也白加，0020/0021 自查会得到一张空清单然后「通过」。假绿比没测更糟。
# ⚠ 判定用的新表/新列由 `_effects(cfg, rev)` 让 alembic 渲染这条 rev 的 up 现算；查库改成整库
#   快照做差集（`snap()`），不再按任何名单点名查。空清单曾经等于「什么都不查也通过」
#   （见 `_effects` 的 docstring），所以这份清单写漏不再造成假绿，而是造成清单与渲染漂移
#   ⇒ 当场拒跑（FAIL 2）。
EXPECT: dict[str, list[str]] = {
    "0018": ["ui_case", "ui_element", "ui_module"],
    "0020": ["adb_case", "adb_device", "adb_module"],
    "0021": ["kv_setting", "notify_channel", "schedule_task"],
    "0022": ["custom_role"],
    "0023": ["saved_view"],
    "0024": ["plan_record"],
    "0025": ["plan_case_link"],
    "0026": ["plan_report", "plan_report_item"],
    "0027": ["defect", "defect_case_link"],
    "0028": ["defect_follower", "defect_comment"],
    "0029": ["num_sequence", "project_template", "project_custom_field",
             "project_custom_field_option", "project_template_field", "defect_custom_field"],
    "0030": ["functional_module", "functional_case", "functional_case_custom_field"],
    "0031": ["case_review_module", "case_review", "case_review_case",
             "case_review_reviewer", "case_review_result"],
    "0032": ["file_blob", "file_folder", "file_entry", "file_link"],
    "0033": ["functional_case_comment", "functional_case_relation"],
    "0034": ["user_api_key"],
    "0035": ["project_application", "fake_error"],
    "0036": ["environment_group", "environment_group_item", "public_script"],
    "0037": ["mock_service", "mock_rule"],
    "0038": ["share_link"],
    "0039": ["service_integration", "resource_pool", "plugin"],
    "0040": ["plan_functional_exec", "plan_functional_exec_history"],
    # 0041 是纯加列（plan_case_link 的 executor_id/sort_order）+ 组合索引，没有新表；
    # 空清单不是漏登记——新表那一条没得查，但两列由整库快照差集查（`_effects` 从渲染 DDL 现算）。
    "0041": [],
    # 0042 建 plan_module 一张表 + 给 plan_record 加 module_id 一列 + 索引；
    # down 必须把表与列一起脱掉（清单只列新表，列由 `_effects` 现算 + 差集查）。
    "0042": ["plan_module"],
    "0043": ["plan_follower"],
    "0044": ["functional_case_follower"],
    "0045": ["scenario_revision"],
    "0046": ["mcp_server"],
    "0047": ["skill"],
    "0048": ["defect_status", "defect_status_transition"],
    "0049": ["functional_minder_note"],
    # 0050 是 org 扩列 + 新建 org_member + project.organization_id；
    # 清单只列新表，扩的列由整库快照差集查（0050 的 up 里有 DML 回填 ⇒ 走源码正则回落，见 `_effects`）。
    "0050": ["org_member"],
    # 0051 建 org_user_group + org_user_group_member 两张表（D270 组织用户组）。
    "0051": ["org_user_group", "org_user_group_member"],
    # 0052 建 org_defect_status + org_defect_status_transition 两张表（D271 组织级状态流模板）。
    "0052": ["org_defect_status", "org_defect_status_transition"],
    # 0053 是 plan_record 纯加列（D279 阶段/计划与实际起止/责任人）；0054 是 defect 纯加列
    # （D280 来源/严重程度）；0055 是 functional_case 纯加列（D281 责任人）；0056 是
    # api_definition 纯加列（D282 描述/标签）；0057 是 functional_case 纯加列（D283 标签）；
    # 0058 是 scenario 纯加列（D284 标签）；0059 是 plan_record 纯加列（D285 标签）；
    # 0060 是 functional_case 纯加列（D289 前置条件/步骤/备注/用例状态）。
    # 都没有新表，空清单不是漏登记——加的列由整库快照差集逐列查（不再是「只验能重放」）。
    "0053": [],
    "0054": [],
    "0055": [],
    "0056": [],
    "0057": [],
    "0058": [],
    "0059": [],
    "0060": [],
    # 0061 是 case_review 纯加列（D291 标签）；0062 建 functional_case_automation_link /
    # plan_run_link 两张表（D292 自动化回填），另给 plan_record/plan_case_link/scenario 加列；
    # 0063 建 perf_case / perf_run / perf_run_sample（D293）；
    # 0064 建 public_case_library / public_case_item / public_case_grant（D294）；
    # 0065 建 project_version / project_version_setting 并给五类资产加 version_id（D295）。
    "0061": [],
    "0062": ["functional_case_automation_link", "plan_run_link"],
    "0063": ["perf_case", "perf_run", "perf_run_sample"],
    "0064": ["public_case_library", "public_case_item", "public_case_grant"],
    "0065": ["project_version", "project_version_setting"],
    # 0066 建 model_provider 并给 model_config 加 4 列；0067 只是数据回填（无 DDL）。
    "0066": ["model_provider"],
    "0067": [],
    # 0068 平台级基础参数表（站点 / 监控 / 浏览器网格 / 帮助文档），不存密钥。
    "0068": ["system_parameter"],
    # 0069 项目级消息设置 notify_subscription（D320），单表无外键。
    "0069": ["notify_subscription"],
    # 0070 给 fake_error 加 subject 一列（D325 误报主体轴）、0071 给 plan_report 加
    # fake_error 计数一列（D325 计划报告结论）。都是纯加列，无新表。
    "0070": [],
    "0071": [],
    # 0072 建 notify_inbox（D329 站内信，单表无外键）；0073 只改 receivers 里的一个词
    # （D329 接收人词表），纯 DML 无 DDL——整库快照差集看不见它动了什么值，
    # 所以它的真判据在 tests/test_d329_inbox.py，这里登记 [] 只是「看过一眼」的回执。
    "0072": ["notify_inbox"],
    "0073": [],
    # 0074 给 functional_case 加 demand_id 一列（D330 需求关联），纯加列无新表。
    # ⚠ [] 是「整库差集看过一眼」的回执，不是判定——加列的真判据在 tests/test_d330_case_demand.py
    # （列写得进、读得出、清得掉、按它筛得出行）。空 allow-list 曾让 13 条加列迁移从没被看过。
    "0074": [],
    # 0075 一条建三张关注表（D333 接口域关注人）——整库快照差集必须真见到这三张。
    "0075": ["api_definition_follower", "api_case_follower", "scenario_follower"],
    # 0076 一张关注表（D334 评审关注人）——整库快照差集必须真见到这张。
    "0076": ["case_review_follower"],
    # 0077 给 api_case 加 extractors 一列（D356 用例提取器），纯加列无新表 ⇒ [] 只是回执。
    # 真判据在 tests/test_d356_case_extractors.py（写得进、读得出、随 resolve 交给引擎、
    # 空值老用例逐字不变）。
    "0077": [],
    # 0078 给 run_record 加 request_snapshot_grade 一列（D368 快照分级），纯加列无新表。
    # 真判据在 tests/test_d368_snapshot_grade.py（带快照的出生点各自落对等级、
    # 不带快照的出生点读出 None、老行不回填也读出 None）。
    "0078": [],
    # 0079 给 plan_report 加 cancelled 一列（D363 取消计数），纯加列无新表 ⇒ [] 只是回执。
    # 真判据在 tests/test_d363_plan_cancelled.py（列在、生成路径落库、
    # 旧报告既不因删 run 变小也不因事后取消变大）。
    "0079": [],
    # 0080 给 scenario 加 var_types 一列（D352 参数化变量·LIST 腿，§210.34），纯加列无新表 ⇒
    # [] 只是回执。真判据在 tests/test_d352_list_vars.py（列在、装配期 expand_list_vars 展开
    # k_1..k_n、未标类型的场景行为逐字不变）。
    "0080": [],
    # 0081 给 mock_rule 加 match_req 一列（D357 入站请求维度匹配，§210.36），纯加列无新表 ⇒
    # [] 只是回执。真判据在 tests/test_d357_mock_req_match.py（列在、match_rule 请求维度
    # 命中/落空、同优先级带条件者胜、无条件老规则行为逐字不变）。
    "0081": [],
    # 0082 建分析域存档表 analysis_report（D343 / 审计 A2，§139.4）：新表 ⇒ down 之后
    # 这张表必须消失。真判据在 tests/test_d343_analysis.py。
    "0082": ["analysis_report"],
    # 0083 建 object_change（D344 对象变更时间线表，§210.47）：append-only 流水，
    # 新表 ⇒ down 之后这张表必须消失。真判据在 tests/test_d344_object_change.py。
    "0083": ["object_change"],
    # 0084 建 api_sync_source（D345 OpenAPI 在线同步源表，§145）：新表 ⇒ down 之后
    # 这张表必须消失。真判据在 tests/test_d345_openapi_sync.py。
    "0084": ["api_sync_source"],
    # 0085 run_record 加 plan_id 一列（D374 / 审计 A9，§204.4）：纯加列不建新表 ⇒ 空表清单。
    # 真判据在 tests/test_d374_plan_id_at_birth.py（四类出生点各落一行、plan_id 读得回来）。
    "0085": [],
    # 0086 退役 plan_run_link 整表 drop（D376 / 审计 A9 后段，§210.54）：纯删表不建新表 ⇒ 空表清单。
    # ⚠ 这是一条表删除成链尾，本脚本的 up-additive-only 判定模型（down 脱掉的表 == up 建的表）
    # 结构上覆盖不了：up 建零表 ⇒ 渲染 want_t=∅，而 down 重建的 plan_run_link 正是 up 没建的表，
    # 第 3 步「down 造出了 up 里没有的东西」必 FAIL ⇒ **不要**对 0086 跑 ⑧。这里登记 [] 只是
    # 「链尾看过一眼」的回执（与 0041/0053–0060/0085 同款），drop 的两脚真判据在
    # tests/test_d376_plan_run_link_retired.py（head 负断言 + 零引用普查 + 阳性对照 + downgrade 可重放静态门）。
    "0086": [],
    # 0087 建 run_archive 冷表（D389 报告保留期，§210.61）：纯 create/drop ⇒ ⑧ 可跑。
    # 真判据在 tests/test_d389_retention_cleanup.py。
    "0087": ["run_archive"],
    # D392：场景 CSV 数据集列（纯 add_column，无 drop）。
    "0088": [],
    # D394：场景 COUNTER 全局持久游标列 ctr_state（纯 add_column，无 drop）。
    "0089": [],
    "0090": [],
    # D410：adb_device 加 transport / hw_serial 两列 + hw_serial 索引（纯加，无 drop 表）。
    # 真判据在 tests/test_d410_connect_plan.py（列可空性/默认值 + 链头从迁移目录自证）。
    "0091": [],
    # D422：run_record 加 failure_kind 一列 + 同名索引（纯加，无 drop 表）。
    # 真判据在 tests/test_d422_failure_kind.py（列在、词表对表、写入路径落值、NULL=未判定）。
    "0092": [],
    # ── MeterSphere 全量对齐（docs/2026-12-08-metersphere-full-parity-plan.md）──────────
    # 0093 工作空间兼容层：workspace_member + workspace_quota 两张新表 + project.workspace_id。
    # up 里有 DML 回填（op.get_bind）⇒ 走源码正则回落；回填四脚（每组织一枚 workspace、
    # 项目按 organization_id 归属、无组织项目留空、org_member→workspace_member 角色映射 +
    # 幂等重升）的一次性判据见本轮 §Phase 0.3 记录，不在本脚本里（本脚本只验 down 脱得干净）。
    "0093": ["workspace_member", "workspace_quota"],
    # 0094 UI 场景层：ui_suite 一张表 + ui_case 四列（browser/performance_mode/variables/suite_id）。
    "0094": ["ui_suite"],
    # 0095 性能场景来源：perf_case 五列（source/jmx_file_id/thread_groups/csv_files/source_scenario_id）。
    "0095": [],
    # 0096 报表构建器存储层：report_definition + report_snapshot 两张表（都不是项目级混入，
    # project_id 可空装平台级行）。
    "0096": ["report_definition", "report_snapshot"],
    # 0097 Mock 显式绑定接口定义：mock_rule 加 api_definition_id 一列 + 索引，零回填。
    "0097": [],
    # 0098 项目生命周期 + 报告总结：project 三列（archived/deleted_at/deleted_by）+ plan_report.summary。
    "0098": [],
    # 0099 G08 的 on_sample_error：perf_case 纯加一列（NOT NULL + server_default 'continue'，
    # 零回填——默认值就是存量行为）。没有新表，列由整库快照差集查。
    "0099": [],
    # 0100 列表拖拽排序：十张表各加一列 sort（NOT NULL + server_default '0'，零回填）。
    # 没有新表，列由整库快照差集查。
    "0100": [],
    # 0101 接口依赖关系（D505）：新建 api_definition_relation 一张表。
    # 0102 计划执行完通知（S-7）：plan_record 纯加列，零回填。两条都是 0100 之后落地的，
    # 当时只动了链尾没登记它们 —— 与 27a6d33 修的「漏登记 0098」同一个形状，一并补齐。
    # 登记本不等于验过：这两条是**链中间**的 rev，旧版脚本只验链尾，传它们会当场拒跑
    # （实测退出码 2）。第 9 行那段改完（升到 rev 自己那一级）才第一次真跑到它们的 down，
    # 结果写在下面的 RUN 记录里 —— 没跑成之前就写「验过」是本文件开头说的那类假绿。
    "0101": ["api_definition_relation"],
    "0102": [],
    # 0103 默认版本回填（业主 2026-12-13 裁定推翻 0065 的「旧数据不回填」）：
    # 只有 downgrade 认行用的账本表一张，五张业务表是纯 UPDATE。
    # 用 op.create_table 建它就是为了这条能真判：裸 SQL 建表 alembic 渲染不出来，
    # want_tables 会是空清单，「down 没删账本」也照样绿（本文件开头记过这个假绿形状）。
    # ⚠ 本脚本只验 DDL 那条腿（账本表建了/脱了）。它的一次性库是空库升上来的，五张业务表
    # 零行 ⇒ 0103 那条 UPDATE … JOIN 命中的行数**恒为 0**，靠账本逐行退回的 downgrade 在这里
    # 只是空跑。DML 的真判据在 tests/test_d295_project_versions.py
    # ::test_migration_0103_backfill_predicate_is_narrow（四种 NULL 形状 + 账本内容 + 幂等重放），
    # 与 0073 同一套路。两边都跑才算验过 0103。
    "0103": ["alembic_0103_version_backfill"],
    # 0104 R-1 T1 执行报告对象的表结构（docs/2026-12-12-ux-polish-plan.md §R-1 / §10.2 T1）：
    # 四组加列（plan_record 2 / plan_report 6 / plan_case_link 3 / run_record 1）
    # + 一张 plan_execution_queue，另有两只索引（ix_run_record_report_id /
    # ix_plan_execution_queue_report_id）。纯 DDL 零 DML ⇒ 本脚本两腿都真判：表要真消失、
    # 12 列要逐列真脱掉（列清单由 alembic 渲染这条 up 的 DDL 现算，见 `_effects`）。
    # ⚠ 索引不在本脚本的判定面里：它的快照差集只数「表 + (表,列)」，索引漏脱在这里不可见
    # （MySQL drop_table/drop_column 会连带删索引，所以快照照样对得上）。索引的真判据在
    # tests/test_r1_execution_report_schema.py（真库反射 + down 里的顺序）。
    # ⚠ 与 0098 的分工：`plan_report.summary` 归 0098，本条**不加**它 —— 计划正文 §R-1 的补列
    # 清单要它，但那列 0098 已建且 plan_report_update 在写，重复 ADD 会撞 Duplicate column。
    # 存量语义（NULL/0/false = 真值）与「模型 ↔ 迁移逐列互对」的真判据在
    # tests/test_r1_execution_report_schema.py（本脚本只看 DDL 脱得干净不干净）。
    "0104": ["plan_execution_queue"],
    "0105": ["case_review_comment"],
    # 0106 S-1（D682）：defect 加三列执行现场指针。纯加列、零新表、零 DML ⇒ 空清单，
    # 与 0092/0098 同款：列那条腿由 alembic 渲染 up 的 DDL 现算（`_effects`），不靠这里手抄。
    # ⚠ 索引不在本脚本判定面（上面 0104 那段理由逐字适用）；0106 **不建索引**，
    # 判据在 tests/test_d682_defect_run_scene.py（真库反射断言这三列无索引）。
    "0106": [],
    # 0107 S-1 ⑤（D682）：新建 `run_step_known_issue`（步骤级已知问题标记，业主裁定「只记录、
    # 不改任何通过率口径」）。建表走本脚本的「表」那条腿 ⇒ 点名这一张。
    # 不建索引（读路径两种都走 (run_id, step_key, row_no) 的 PK，`run_id` 是其最左前缀），
    # 判据在 tests/test_d682_step_known_issue.py（真库反射断言除 PK 外零索引）。
    "0107": ["run_step_known_issue"],
    # 0108 S-2（D683）：纯加列（plan_report_item.dispatch_run_id +
    # plan_execution_queue.link_id/run_id），零新表 ⇒ 空清单（列那条腿由 alembic
    # 渲染 up 的 DDL 现算，见本脚本对空清单的解释）。
    "0108": [],
    # 0109 R-6：纯加一列（plan_record.resource_pool_id），零新表 ⇒ 空清单，
    # 与 0108/0106 同款：列那条腿由 alembic 渲染 up 的 DDL 现算（`_effects`），不靠这里手抄。
    # 列的存在由那两张列钉（tests/test_d183_plan_crud.py、test_d183_plan_status.py）的
    # 真库反射断言判；不建索引 / 零外键是这条迁移实写的形状，没有独立判据。
    "0109": [],
    # 0110 W1 P0-6：新建 `ui_scenario`（UI 场景实体，多步骤组合+环境+变量，一次执行一份报告）。
    # 建表走本脚本的「表」那条腿 ⇒ 点名这一张。零索引（除主键/唯一键）零外键，读路径都是
    # 「拿 project_id 取整页再过滤」或「按主键取整行」，唯一键已覆盖 project_id 前缀。
    "0110": ["ui_scenario"],
    # 0111：perf 异步化与报告补齐（D590/D592/D605，设计 §48/§54）。纯加四列
    # （perf_run.request_stats/error_log/config_snapshot + perf_case.executor_kind），
    # 零新表、零索引、零外键、零回填 ⇒ 空清单，与 0109/0108 同款：列那条腿由 alembic
    # 渲染 up 的 DDL 现算（`_effects`），不靠这里手抄。列的形状由
    # tests/performance/test_perf_async_columns.py 的真库反射断言判。
    "0111": [],
    # 0112：缺口② 计划评论表 `plan_comment`（设计 §3.2 缺口②）。新建表、三根单列索引
    # （project_id/plan_id/parent_id）、零外键、零回填 ⇒ 点名这一张表。列那条腿由 alembic
    # 渲染 up 的 DDL 现算（`_effects`），EXPECT 只当交叉核对。表形状由
    # tests/test_gap2_plan_comment.py 的真库反射断言判。
    "0112": ["plan_comment"],
    # 0113：run_record 加报告中心「重命名/删除=隐藏投影」两列（title/hidden，设计 §29/§38
    # P1，跨域功能所以落统一 run_record）。纯加列、零新表、零索引、零外键、零回填 ⇒ 空清单，
    # 与 0111/0109/0108 同款：列那条腿由 alembic 渲染 up 的 DDL 现算（`_effects`），不靠
    # 这里手抄。列的形状由 web/src/pages/uiReports 的读面接线与后端报告列表 where hidden=0 判。
    "0113": [],
    # 0114：defect 表加第三方缺陷平台三列（platform/external_key/platform_status，缺口⑧，
    # 设计 §4.4）。纯加列、零新表、零索引、零外键、零回填 ⇒ 空清单，与 0111/0113 同款：
    # 列那条腿由 alembic 渲染 up 的 DDL 现算（`_effects`），不靠这里手抄。列的形状由
    # tests/test_gap8_defect_platform.py 的真库反射断言判。
    "0114": [],
    # 0115：functional_case 加版本链两列（ref_id/is_latest）+ drop num 唯一约束
    # （缺口⑥，设计 §4.5，对齐 MS：无 num 相关唯一约束）。加列 + 回填 + 删约束：
    # 列那条腿由 alembic 渲染 up 的 DDL 现算，不靠这里手抄。约束删除与回填的真库
    # 行为由 tests/test_gap6_case_version.py 判。
    "0115": [],
    # 0116：认证源（缺口 G24，设计 §4.3）—— app_user 加四列（source/external_id/phone/
    # ldap_dn）+ 新建 auth_provider_config 表（系统级认证提供者配置）。加列那条腿由
    # alembic 渲染 up 的 DDL 现算；建表那条腿点名这一张。列与表的真库反射断言由
    # tests/test_w2_auth_providers.py 判。
    "0116": ["auth_provider_config"],
    # 0117（W2 dev-proj）：public_script 加 tags 列——纯加列，无新表，空清单（与 0111/0113 同款）。
    "0117": [],
    # 0118（W2 dev-proj）：项目编号配置表。
    "0118": ["project_num_config"],
    # 0119：建 asset_version_snapshot 一张表（资产版本历史快照，可回放 / 可 Diff 的旁路数据源，
    # 对齐 MS 版本历史但走旁路快照，不动 0115 版本链、不动乐观锁）。建表走本脚本的「表」那条腿
    # ⇒ 点名这一张；新表零行零回填，down 之后这张表必须消失（纯新表无存量回填）。
    "0119": ["asset_version_snapshot"],
    # 0120：perf_run 加 name 一列（D593 报告改名，String(255) 可空，NULL=未改名显示 case_name）。
    # 纯加列、零新表 ⇒ 空清单（与 0113/0114/0117 同款）：列那条腿由 alembic 渲染 up 的 DDL 现算
    # （`_effects`），不靠这里手抄；整库快照差集查这一列脱没脱。
    "0120": [],
    # 0121：perf_run 加 started_at / ended_at 两列（D604 起止时刻，DATETIME 可空，零回填）。
    # 纯加列、零新表 ⇒ 空清单（与 0120/0113 同款）：列那条腿由 `_effects` 现算，不靠这里手抄；
    # 整库快照差集查这两列脱没脱。
    "0121": [],
    # 0122：perf_run 加 trigger_source 一列（D593 前置，VARCHAR(16) 可空，NULL=触发方式未知）。
    # 纯加列、零新表 ⇒ 空清单（与 0120/0121 同款）：列那条腿由 `_effects` 现算，不靠这里手抄。
    "0122": [],
    # 0123：建 perf_case_follower 一张表（D601 性能用例关注人，复合主键 (case_id, user_id)，
    # project_id 冗余带索引，零外键）。建表走本脚本的「表」那条腿 ⇒ 点名这一张，down 之后必须消失。
    "0123": ["perf_case_follower"],
    # 0124–0142（MeterSphere 全量对齐各批）：纯加列/空节点记空清单（列由 `_effects` 现算），
    # 建表迁移逐一点名新表；0136 为预留号段跳过，不在链上。
    "0124": [],
    "0125": [],
    "0126": ["plan_exec_config", "plan_functional_detail_exec"],
    "0127": [],
    "0128": ["ui_report_meta"],
    "0129": ["perf_case_version"],
    "0130": ["system_license", "project_quota", "project_quota_default", "user_group",
             "user_group_member"],
    "0131": ["statistics_report", "enterprise_report", "enterprise_report_send_record"],
    "0132": ["project_issue_template", "project_app_config", "notify_subscription_template",
             "file_commit"],
    "0133": [],
    "0134": ["ui_element_log", "ui_scenario_version"],
    "0135": [],
    "0137": ["workbench_ignored_item", "project_profile"],
    "0138": [],
    "0139": [],
    "0140": [],
    "0141": [],
    "0142": [],
}


def _effects(cfg: Config, rev: str) -> tuple[list[tuple[str, str]], list[str]]:
    """让 alembic 自己把这条 rev 的 up 渲染成 DDL（offline，不连库），从渲染结果取判定清单。

    返回 (up 加的列 [(表, 列)], up 建的新表)——两者都是「down 之后必须消失的东西」。

    为什么不再只信 EXPECT 手抄清单：纯加列的迁移在 EXPECT 里是空清单，而旧版的点名查一看到
    空清单就直接回 [] —— 那不是「没有新表所以没什么可查」，那是**空 allow-list**，
    `drop_column("写错的表名", "写错的列名")` 照样「通过」。0041/0053–0061/0067/0070/0071
    全在这个形状里（台账 §116.4 记过一次）。

    为什么用 offline SQL 而不是正则读迁移源码：本仓迁移里有**循环加列**的写法（0014 按列表给
    run_record 加 7 列、0065 给五张表各加 version_id），表名列名是变量，正则一律看不见——实测
    正则在这两条上少认 7 条与 5 条。而「清单少一条」正是假绿的入口：把判定清单人为削掉一条，
    整个脚本立刻「OK」（在解析函数里砍掉最后一条列实测 RC=0）。让 alembic 渲染完再读 DDL，
    循环与变量都归它负责，我只解析渲染结果。

    为什么没有「up 删掉的列」这一腿：链上没有一条 up 删列（逐文件核过 upgrade 体）。真有那种
    迁移时，down 漏还原会让第 3 步重放撞「列已存在」——重放腿已经兜住。

    DML 迁移渲染不出来：0029/0050/0067 的 up 里 `op.get_bind()` 查了库（回填），offline 模式没有
    连接，alembic 直接抛 AttributeError。这种 rev 落到回落正则那一条路。之所以敢回落：判定已经
    改成「整库差集 vs 这份清单」（见 main），清单少认一条会红，不再像原来的点名查那样「查不到＝
    不用查」。回落只在链尾真的是 DML 混合迁移时才会走到。
    """
    import contextlib
    import io
    import re

    src = next((BACKEND / "migrations" / "versions").glob(f"{rev}_*.py")).read_text(encoding="utf-8")
    up, _, _d = src.partition("\ndef downgrade(")
    cols: list[tuple[str, str]] = []
    tables: list[str] = []
    down = ScriptDirectory.from_config(cfg).get_revision(rev).down_revision
    if not down:
        raise ValueError(f"{rev} 是链首，没有 down_revision，渲染不出「只这一条」的窗口")
    try:
        target = f"{down}:{rev}"
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            command.upgrade(cfg, target, sql=True)
        ddl = buf.getvalue()
        cols = re.findall(r"ALTER TABLE `?(\w+)`? ADD COLUMN `?(\w+)`?", ddl)
        tables = re.findall(r"CREATE TABLE `?(\w+)`?", ddl)
    except Exception as e:  # noqa: BLE001 —— DML 迁移在 offline 下必然炸，不是判定失败
        print(f"WARN: {rev} 的 up 渲染失败（{type(e).__name__}: {e}）→ 回落到源码正则")
        cols = re.findall(r'op\.add_column\(\s*"(\w+)"\s*,\s*sa\.Column\(\s*"(\w+)"', up)
        tables = re.findall(r'op\.create_table\(\s*"(\w+)"', up)
    if not (cols or tables):
        # 渲染不出 DDL 有两种可能：这条 rev 真的只有数据（0067 那种回填），或渲染/解析坏了。
        # 两者不能混——后者会让脚本拿着空清单「通过」。所以核对源码里有没有 DDL 调用。
        if re.search(r"op\.(add_column|create_table)\(", up):
            raise ValueError(f"{rev} 的 up 里有 DDL 调用，但一条也没认到——渲染/解析坏了")
    return sorted(set(cols)), sorted(set(tables))


def main(rev: str) -> int:
    if rev not in EXPECT:
        print(f"FAIL: 脚本没有 {rev} 的期望表清单（EXPECT 加一行）")
        return 2
    expected = EXPECT[rev]
    base = require_env("TP_DB_URL")
    hostport = base.split("@")[1].split("/")[0]
    host, _, port = hostport.partition(":")
    user, _, pw = base.split("@")[0].split("//")[1].partition(":")
    schema = "testpilot_downchk"
    # 不能用 str(urlsplit(...))：3.9 起它把密码显示成 ***，拼出来的 URL 连不上（真实踩过）
    dbpart, _, tail = base.partition("/testpilot?")
    sync_url = (dbpart + "/" + schema + "?" + tail).replace("+asyncmy", "+pymysql")
    assert schema in sync_url and "***" not in sync_url

    cfg = Config("alembic.ini")
    cfg.set_main_option("script_location", "migrations")
    cfg.set_main_option("sqlalchemy.url", sync_url)
    # 判定清单由 alembic 自己渲染这条 rev 的 up 现算；EXPECT 只当交叉核对（不一致＝清单与
    # 源码漂移：写了源码里没有的表名，或漏登记。两种都说明这份清单不再是证据，当场停）。
    want_cols, want_tables = _effects(cfg, rev)
    if sorted(want_tables) != sorted(expected):
        print(f"FAIL: EXPECT[\"{rev}\"]={sorted(expected)} 与迁移源码里的 create_table="
              f"{want_tables} 不一致（清单与源码漂移，先对齐再跑）")
        return 2
    # 三步都围绕**这一条 rev**（第 1/3 步升到它自己那一级，不是 head）：从 rev 往下
    # `downgrade -1` 走一步，跑的就是这条 rev 自己的 down。链尾那条等价于原来的跑法。

    def admin_conn() -> pymysql.connections.Connection:
        return pymysql.connect(host=host, port=int(port or 3306), user=user, password=pw, autocommit=True)

    ad = admin_conn()
    with ad.cursor() as c:
        c.execute(f"DROP DATABASE IF EXISTS `{schema}`")
        c.execute(f"CREATE DATABASE `{schema}` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci")
    ad.close()

    conn = pymysql.connect(host=host, port=int(port or 3306), user=user, password=pw,
                           database=schema, autocommit=True)

    def snap() -> tuple[set[str], set[tuple[str, str]]]:
        """整库快照：（表名集合，(表, 列) 集合）。判定用的**独立分母**——不问清单认了几条，问库里真少了什么。"""
        with conn.cursor() as c:
            c.execute(
                "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema=%s",
                (schema,),
            )
            rows = c.fetchall()
        return {r[0] for r in rows}, {(r[0], r[1]) for r in rows}

    def version() -> list[str]:
        with conn.cursor() as c:
            try:
                c.execute("SELECT version_num FROM alembic_version")
                return [r[0] for r in c.fetchall()]
            except pymysql.err.ProgrammingError:
                return ["<alembic_version 不存在>"]

    fails: list[str] = []

    def fail(msg: str) -> None:
        """失败当场打，不只攒着末尾汇总。

        为什么：down 一旦抛（漏删列 → 第 3 步重放撞「列已存在」）就永远走不到末尾，
        「哪里不对」这行字就印不出来（实测：down 里写 `pass` 的变异只剩 alembic 的栈）。
        """
        fails.append(msg)
        print("FAIL:", msg, flush=True)

    want_t, want_c = set(want_tables), set(want_cols)
    want_c_txt = sorted(f"{t}.{c}" for t, c in want_c)
    try:
        command.upgrade(cfg, rev)
        a_t, a_c = snap()
        print(f"1) upgrade {rev}  → 版本 {version()}，{len(a_t)} 张表 / {len(a_c)} 列")
        miss_t = sorted(want_t - a_t)
        miss_c = sorted(f"{t}.{c}" for t, c in want_c - a_c)
        if miss_t or miss_c:
            fail(f"upgrade 后本条迁移建的东西没出现：表 {miss_t} 列 {miss_c}")

        command.downgrade(cfg, "-1")
        b_t, b_c = snap()
        # 整库差集，不按清单点名查：清单少认一条时，按点名的查法「查不到＝不用查」照样绿；
        # 差集会摆出「库真少了一列而清单没登记」——分母换了，假绿的路就断了。
        gone_t = a_t - b_t
        gone_c = {(t, c) for (t, c) in a_c - b_c if t not in gone_t}  # 整张表消失不算它的列
        gone_c_txt = sorted(f"{t}.{c}" for t, c in gone_c)
        print(f"2) downgrade -1  → 版本 {version()}，脱掉表 {sorted(gone_t)} 列 {gone_c_txt}")
        if gone_t != want_t:
            fail(f"down 脱掉的表 ≠ up 建的表：库 {sorted(gone_t)} vs 渲染 {sorted(want_t)}"
                 "（清单少认，或 down 多删/漏删）")
        if gone_c != want_c:
            fail(f"down 脱掉的列 ≠ up 加的列：库 {gone_c_txt} vs 渲染 {want_c_txt}"
                 "（清单少认，或 drop_column 的表名列名对不上）")
        made_t = sorted(b_t - a_t)
        made_c = sorted(f"{t}.{c}" for t, c in b_c - a_c)
        if made_t or made_c:
            fail(f"down 造出了 up 里没有的东西：表 {made_t} 列 {made_c}")

        command.upgrade(cfg, rev)
        c_t, c_c = snap()
        print(f"3) 再 upgrade {rev} → 版本 {version()}，{len(c_t)} 张表 / {len(c_c)} 列")
        if (c_t, c_c) != (a_t, a_c):
            back_c = sorted(f"{t}.{c}" for t, c in c_c - a_c)
            lost_c = sorted(f"{t}.{c}" for t, c in a_c - c_c)
            fail("down 之后升不回原样（不可重放）："
                 f"少表 {sorted(a_t - c_t)} 多表 {sorted(c_t - a_t)}"
                 f" 少列 {lost_c} 多列 {back_c}")
    finally:
        conn.close()
        ad = admin_conn()
        with ad.cursor() as c:
            c.execute(f"DROP DATABASE IF EXISTS `{schema}`")
        ad.close()
        print(f"临时库已删：{schema}")

    if fails:
        print(f"FAIL: {rev} 的 up/down/up 有 {len(fails)} 处不对（逐条见上）")
        return 1
    print(f"OK: {rev} 的 up/down/up 真能跑（表真消失、真回来）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "0018"))
