"""D110 权限位语义哨兵：`:read` 结尾的位不许干写的事（注册表全量投影）。

为什么门禁①里已有的权限矩阵照不出这类问题：`test_permission_matrix` 钉的是
「**声明的**权限位 × 角色表 → 该不该放行」，声明是它的**输入**。声明本身错了
（该写类的端点把位声明成 `:read`），矩阵只会忠实地按错声明判绿。
R157 那类哨兵也照不出：它查的是「有没有项目门」，不是「权限位与副作用对不对得上」。

为什么这件事必须有个闸（不是洁癖）：READONLY 的角色位集是 `["*:read"]`
（test_permission_matrix.ROLE_TABLE，与生产 `iam/roles.BUILTIN_ROLES` 由
test_role_table_snapshot 逐字钉死），它的语义是**不许改状态**，不是「不许用 POST」。
把带副作用的端点声明成 `:read`，等于亲手取消这条不变量：
- 只读用户可触发外部副作用（D109：真发一条出站 webhook 并落库 last_send）；
- `agent/runner.tool_schemas` → `REGISTRY.list_tools(perms)` 只按 `tool` 与权限位过滤，
  **不看 effect**，而 `agent/dispatcher.py:73` 的模式门是 `mode == "PLAN" and effect != "read"`
  ——一个 effect 撒谎的写类工具因此可以绕过 PLAN 的只读承诺。

判定口径（与 R157 同一套纪律：先只报告、名单逐条裁决后才封盘）：
- 总体：`REGISTRY.all()` 运行时投影，按 `handler.__module__` 以 `app.` 开头剔掉测试专用
  service（`sample:*` 一 import 就永久在场，给空气盖章不如不盖）。
- 可疑形状：HTTP 动词是 POST/PATCH/DELETE，或路径含 `/delete` `/purge` `/restore`
  `/force`，**且** `perm` 以 `:read` 结尾。
- **可疑 ≠ 违规**：本轮 6 条可疑里 4 条正当（导出只读、cron 纯算、连设备不落库）。
  所以本例不判形状有罪，只钉「**名单不许悄悄变长**」：新增一条就必须进来写理由，
  或改成正确的写类权限位。判真伪仍然要读函数体——这一步脚本代不了。

腐烂双向钉：白名单里的服务若已消失/已改对权限位，`test_..._whitelist_does_not_rot`
反向变红，逼人来摘条目（一份只增不减的白名单三个月后就是另一层假绿）。
"""

from __future__ import annotations

from typing import Any

# 写语义的 HTTP 形状。PUT 全仓无使用，仍列上以防有人开始用。
_WRITE_VERBS = frozenset({"POST", "PATCH", "PUT", "DELETE"})
_WRITE_PATH_HINTS = ("/delete", "/purge", "/restore", "/force")

# 逐条裁决过的名单（key = service name）。理由必须能被人打开核对，不是形容词。
ADJUDICATED_READ_PERM_WRITES: dict[str, str] = {
    # —— 正当：POST 只是装得下筛选条件，函数体零副作用 ——
    "api_export": "只读导出，函数体不写库不发外部请求（POST 承载筛选条件）。",
    "scenario_export": "同上，形状逐字照抄 api_export。",
    "schedule_task_next_5": "纯算 cron，入参是**未落库草稿**，无副作用。",
    # D191/D201：POST 只为承载筛选/试探参数，函数体只读不写、不发外部请求。
    "defect_export": "只读导出 CSV（筛选条件走 POST body）；函数体不写库、不发外呼。",
    # D679：UI 用例导出，形状逐字照 scenario_export / api_export。
    # 函数体逐行读过：只一次 select（围栏 = project_id + visible_clause + 非回收，
    # 别人私有的进不了 rows），之后全是纯折叠与判定；零 add/flush/commit、零 delete、零外呼。
    # 用 POST 的理由和 plan_case_refs 同一条：GET 会把 list 字段投影成 query 而永远 422。
    # 权限位是 ui:case:read 而不是编一个 ui:case:export —— 导出确实不改任何状态，
    # 编一个写位反而让 READONLY 连「看一眼这批用例长什么样」都做不到。
    "ui_case_export": "只读导出 UI 用例快照（勾选 id 走 POST body）；函数体一次 select 后纯折叠，零写入零外呼。",
    # S-9（`145056a` 把 http=None 换成 POST /plan-case-refs 时被本门拦下）：
    # 形状与 api_export 同类 —— POST 唯一理由是「GET 把 list 字段投影成 query 必 422」
    # （该端点注释里记着这条坑）。函数体逐段读过：ensure_project_access 是一次 select +
    # 越权 403（app/core/service.py:394-401），_plan_refs_scan 两条 select，
    # _plan_ref_groups 纯折叠；全程无 insert/update/delete/commit/外呼。
    # 另外它是 dynamic_perm=True：路由层不做静态 require，鉴权在体内，
    # 所以「READONLY 触发副作用」这个担心在这里没有可触发的对象。
    "plan_case_refs": "计划轴对象反查，只 select 未归档计划的关联行；三段落点逐一读过，零写入零外呼。",
    "mock_rule_test": "只用方法与路径在本项目规则表里试匹配顺序；返回命中规则，不落库、不记命中。",
    # D236：POST 只承载 recycled 开关；函数体两次 count/group by，不写库不发外呼。
    "functional_case_stats": "功能用例分组计数（只为承载项目+视图参数用 POST）；只读聚合。",
    # D274/D275/D276：列表页当前页的批量投影，POST 只为一次装下一批 id（GET 装不下几十个
    # 且会逐行 N+1）。三个函数体逐行核对过：只有 select + 纯计算，无 commit/flush/add/delete。
    "api_def_case_summary_batch": "接口列表用例规模批量投影；只 select 三张表后聚合，零写入。",
    "functional_case_summary_batch": "功能用例评审/执行结论批量投影；只 select 两张 link 表后聚合，零写入。",
    "plan_status_batch": "计划列表状态/规模批量投影；只 select + 复用 _plan_display/_rates 纯算，零写入。",
    # D269：组织读接口用 POST 承载 org_id/q；函数体只 select，授权在体内按组织成员/管理员判定。
    # 平台面上非管理员只有 auth:*，READONLY 的项目位集又被 `-system:*` 裁掉，触发不到这些口。
    "org_list": "组织列表：只读 select；POST 仅为承载 q/status 筛选，零副作用。",
    "org_get": "组织详情：只读 select + count；授权按系统管理员/组织成员在现场判定。",
    "org_member_list": "组织成员列表：只读 join；要求系统管理员或该组织 ORG_ADMIN，不写库。",
    "org_project_list": "组织项目列表：只读 select；要求系统管理员或该组织成员，不写库。",
    # D270：用户组读接口同样用 POST 承载 org_id/group_id；只 select，不写库。
    "org_group_list": "用户组列表：只读 select + count；要求组织管理位持有者，零副作用。",
    "org_group_member_list": "用户组成员列表：只读 join；要求组织管理位持有者，不写库。",
    # D271：组织级缺陷状态流模板的读口同样用 POST 承载 org_id；只 select，不写库。
    # 写口（save/reset）声明的是 system:org:update，不在这份名单里。
    "defect_org_flow_get": "组织状态流模板读取：只 select 两张模板表；授权经 org_cap_check，零副作用。",
    # D271：跨模块能力核验口（缺陷等模块经 REGISTRY 调用）。只查成员/组权限并投影，
    # 不写库、不发外呼——POST 只是为了让请求体能装下 org_id + cap。
    "org_cap_check": "组织管理位核验：只查 org_member/组并集后返回投影，零副作用。",
    # D344 对象变更时间线读面（审计 A12 + B14，§141）：POST /object-changes 只为承载筛选参数
    # （project_id + object_type + object_id + 分页），函数体只 select(ObjectChange) 投影成 Page，
    # 无 commit/flush/add/delete；权限位随 object_type 现场定（defect:defect:read / env:config:read），
    # 动态位 objectchange:change:read 只是「能看时间线」的读口。与上面 org_list 一族同形。
    "object_change_list": "对象变更时间线只读投影：select ObjectChange → Page，零写库零外呼；POST 仅承载筛选参数。",
    # MeterSphere 全量对齐（G01/G04/G09）新增的 10 条同形口，逐条 AST 扫过函数体内全部 Call：
    # 零 session.add/commit/flush/delete、零外呼（下面每条给的是 Call 扫描 + 人读函数体的行号）。
    "workspace_get": "工作空间详情：单行 select（workspace_services.py:173-179），POST 仅承载 workspace_id。",
    "workspace_list": "工作空间列表：select + 聚合投影（workspace_services.py:124-164），POST 仅承载筛选。",
    "workspace_member_list": "工作空间成员列表：只读 join（workspace_services.py:260-272），零写库。",
    "workspace_project_list": "工作空间下项目列表：只读 select（workspace_services.py:338-348），零写库。",
    "workspace_quota_check": "配额核验：委托 check_quota（quota_services.py:185-231，AST 扫过零写入）后原样返回。",
    "analysis_report_preview": "报表构建器试算：ensure_project_access + _compute_for 纯取数，无定义行不写快照（report_definition_services.py:290-311）。",
    "analysis_report_export": "报表导出 CSV：读定义行 + 同一 _compute_for，返回文本，零写库（report_definition_services.py:323-357）。",
    "analysis_report_snapshot_compare": "两快照差集对比：select 两条已落库快照后纯算 diff（report_definition_services.py:544-579），零写库。",
    "ui_case_run_summary_batch": "UI 用例执行规模批量投影：只 select 用例与 run 两张表后聚合（case_services.py:926-975），零写入。",
    "ui_case_schedule_batch": "UI 用例日程批量投影：只 select schedule_task 后按 cron 在 Python 里聚合（case_services.py:984-1029），零写入。",
    # —— 边界：有外部动作但不改平台状态。D109 已按同一把尺子量过，业主裁决前留在名单里 ——
    "adb_device_test": "连设备取型号 + screencap，不写库（docstring 自述）；无密钥回显。",
    # D109 的两条（notify_channel_test / model_cfg_probe）已于 D319 修掉：权限位改成写类、
    # effect 如实声明，自动离开本名单。现在由 test_d319_adjudicated_writes_stay_write_class
    # 反向钉住（谁退回 :read 谁红），别把条目加回来。
    # —— P1 导出/调试/对比族（本轮新增，函数体逐行核过：零 add/flush/commit、零外呼）——
    # 与上面导出族同一把尺子：POST 只为承载筛选/勾选 id（GET 装不下 list 会 422），
    # 函数体只 select + 纯折叠。每条都给行号，可打开核对。
    "api_jmx_export": "接口 JMX 导出：select + build_jmx_doc 纯折叠（export_services.py:502-519），零写入零外呼；POST 承载勾选 id。",
    "api_test_data_generate": "测试数据生成：stdlib 纯函数（export_services.py:532-540），不落库不发外呼；POST 承载 JSON Schema 文本。",
    "functional_case_diff": "用例字段级并排对比：select 两个版本行后纯算 diff（services.py:2200-2254），零写入；POST 承载 left/right id。",
    "public_script_debug": "公共脚本调试：受限沙箱 exec（sandbox.run_script），脚本内容与 run 行都不落库（services.py:519-535），零写入；POST 承载输入变量。",
    "scenario_jmx_export": "场景 JMX 导出：select 场景后 build_scenario_threadgroup 纯折叠（export_services.py:146-183），零写入零外呼；POST 承载勾选 id。",
    "scenario_variable_export": "场景变量导出：select 场景后变量投影（敏感值降级）（variable_services.py:81-113），零写入；POST 承载 scenario_id。",
    "ui_element_export": "UI 元素导出：select + 元素快照折叠（element_services.py:583-615），零写入零外呼；POST 承载勾选 id。",
    # D686：场景打包导出 ZIP。函数体逐行核过：一次 select（围栏 = project_id + visible_clause + 非回收）
    # 后全是纯折叠——_entry 读列、_refs_of 遍历、zipfile 在内存 BytesIO 里打包（不落盘）、base64 编码；
    # 零 add/flush/commit、零 delete、零外呼。POST 承载勾选 id（GET 装不下 list 会 422）。
    "scenario_export_zip": "场景打包导出 ZIP：select 场景后 zipfile 内存打包（export_services.py），零写入零外呼；POST 承载勾选 id。",
    # D694（缺口 B3）：场景版本对比。函数体逐行核过：ensure_project_access + _scen +
    # assert_row_visible 三处 select（场景行与可见性），之后只 select ScenarioRevision 区间
    # 流水（>lo 且 <=hi，升序）后纯折叠成字段级 before/after——零 add/flush/commit、零外呼。
    # POST 承载 left/right 双版本号（GET 装不下两个路径参数会 422）；权限位 scenario:read
    # 与 scenario_revisions 一致，读不到场景自然 404。
    "scenario_revision_diff": "场景版本对比：select 区间流水后纯折叠字段级 before/after（scenario/services.py:705-751），零写入零外呼；POST 承载 left/right 版本。",
    # —— 2026-12-20 收口批次：统计/预览/依赖图/版本对比/草稿调试/元素 Excel/删除预检 ——
    # 逐条函数体与辅助函数核过：只有 ensure_project_access + select + 纯折叠；POST 只为
    # 承载复合筛选或一组 id（GET 会把 list 投影成 query 而 422），无 add/flush/commit、
    # 无 delete、无外呼。公开脚本草稿调试沿用 public_script_debug 的同一把尺子：
    # 只跑编辑器草稿沙箱，脚本与运行结果都不落库。
    "analysis_enterprise_report_preview": "企业报表预览：按 steps 现渲染 Markdown，_render_steps 只 select 历史报表/动态重算，零写入零外呼（enterprise_report_services.py:662-680,197-253）。",
    "analysis_project_stat_case_analysis": "项目统计·用例分析：_compute_case_analysis 只 select 聚合功能用例，无写入（statistics_services.py:643-655,504+）。",
    "analysis_project_stat_case_count": "项目统计·用例统计：_compute_case_count 只 select 聚合四类用例，无写入（statistics_services.py:487-500,367+）。",
    "api_definition_version_diff": "接口版本对比：读取两条版本行 + 版本名映射后纯算字段/请求体差异，零写入（api_test/version_services.py:463-512）。",
    "functional_case_graph": "功能用例依赖图：只 select 用例与关联行后建节点/边，零写入（functional/services.py:2533-2577）。",
    "public_script_debug_draft": "公共脚本草稿调试：只跑受限沙箱 run_script，草稿与结果都不落库（同 public_script_debug 口径，project_settings/services.py:754-773）。",
    "ui_element_excel_export": "UI 元素 Excel 导出：select 可见非回收元素后内存生成 xlsx（base64），零写入零外呼（ui_test/element_services.py:1268-1300）。",
    "ui_element_excel_template": "UI 元素 Excel 模板：纯常量表头内存生成 xlsx，不读写业务表（ui_test/element_services.py:1251-1266）。",
    "version_delete_check": "版本删除前预检：只读版本行与 ASSET_TABLES 计数后给 blockers，零写入（versioning/services.py:285-304,80-97；GET 路径含 delete 字样故入本名单）。",
}


def _prod_services() -> list[Any]:
    """注册表里的生产 service（剔掉测试专用：handler 源头模块不以 `app.` 开头）。"""
    from app.core.registry import REGISTRY

    return [s for s in REGISTRY.all() if getattr(s.handler, "__module__", "").startswith("app.")]


def _write_verb_read_perm(services: list[Any]) -> set[str]:
    out = set()
    for s in services:
        http = getattr(s, "http", None)
        if not http or not str(s.perm).endswith(":read"):
            continue
        if http["method"] in _WRITE_VERBS or any(h in http["path"] for h in _WRITE_PATH_HINTS):
            out.add(s.name)
    return out


def test_read_perm_writes_are_all_adjudicated(client) -> None:
    """闸门：出现**没裁决过**的「写形状 + :read 位」服务即红。

    client 夹具顺带完成 create_app（注册表是进程级单例，见 conftest 与矩阵同款说明）。
    """
    services = _prod_services()
    # 先确认探针确实量到了东西：注册表在 create_app 里才填充，
    # 曾经没有这条断言时，探针报过「HTTP 服务 0 个」这种一脸正经的假绿。
    assert services, "注册表为空：应用未装配，本测试失去意义"
    suspicious = _write_verb_read_perm(services)
    new = suspicious - set(ADJUDICATED_READ_PERM_WRITES)
    assert not new, (
        "新增的端点把写语义声明成了 :read 权限位，READONLY 角色因此能触发它的副作用"
        "（READONLY 的位集是 [\"*:read\"]，语义是「不许改状态」而不是「不许用 POST」）。"
        f"请改用写类权限位；若确认无副作用，把它连同**可核对的理由**加进 "
        f"ADJUDICATED_READ_PERM_WRITES：{sorted(new)}"
    )


# —————————————————————————— D319 反向钉 ——————————————————————————
# 钉的方向和上面的 D109 测试相反。原测试钉「别悄悄变好」，因为那两条当时是已知违规、
# 挂在名单里当证据；现在它们是已修的洞，退回 `:read` 就是重新开门，所以要钉「别悄悄变坏」。
#   - notify_channel_test：真发一条出站 webhook + row.last_send 落库。渠道表无 project_id
#     （平台级资源），旧位 notify:channel:read 四个内置角色全命中，只读角色也能对外发消息。
#   - model_cfg_probe：拿密钥真打模型 + cfg.probe_result 落库。
#   - model_provider_fetch_models：出网 GET /models，且会带上库里解密的供应商密钥。
#     这条是 D319 跑门禁时被本文件自己的闸照出来的（当时是名单外的新增红），
#     凭据外送的实际拦截见 tests/test_d319_fetch_models_key.py。
D319_WRITE_DECLARATIONS: dict[str, str] = {
    "notify_channel_test": "notify:channel:update",
    "model_cfg_probe": "model:cfg:update",
    "model_provider_fetch_models": "model:cfg:update",
}


def test_d319_adjudicated_writes_stay_write_class(client) -> None:
    """D319 修过的三处不许退回 `:read`——退回 = 只读角色重新拿到外呼、写入与凭据外送。"""
    from app.core.permissions import match_perm
    from app.core.registry import REGISTRY

    for name, perm in D319_WRITE_DECLARATIONS.items():
        spec = REGISTRY.get(name)
        assert spec is not None, (
            f"{name} 已不存在：若确实下线，请把 D319 条目与本测试一并删掉，别只删一半"
        )
        assert str(spec.perm) == perm, (
            f"{name} 的权限位现在是 {spec.perm}，不是 {perm}。退回 :read 会让只读角色"
            "（位集 *:read 通配）重新触发它的副作用，D319 的结论作废，请回台账改口径"
        )
        assert not match_perm({"*:read"}, str(spec.perm)), (
            f"{name} 又被 READONLY 的位集命中了"
        )
        assert spec.effect == "write", (
            f"{name} 的 effect 现在是 {spec.effect}：声明成 read 会同时离开审计通路"
            '（只有 body 方法路由落 audit_log）与 dispatcher 的 PLAN 模式门'
            '（mode == "PLAN" and effect != "read"）'
        )
        assert spec.tool is False, f"{name} 是写类服务：D29 口径下写类不进 agent 工具面"


def test_adjudicated_whitelist_does_not_rot(client) -> None:
    """反向腐烂：名单里的服务消失、或已不再可疑 ⇒ 红，逼人来摘。"""
    suspicious = _write_verb_read_perm(_prod_services())
    from app.core.registry import REGISTRY

    for name in sorted(ADJUDICATED_READ_PERM_WRITES):
        assert REGISTRY.get(name) is not None, f"名单里的 {name} 已不存在，请摘掉条目"
        assert name in suspicious, (
            f"{name} 已不再是「写形状 + :read 位」（权限位或路由改了），"
            "名单条目该随现状摘掉——留着就是把一份会腐烂的台账当事实"
        )


# —————————————————————————— 第二道闸：写副作用能不能被审计看到 ——————————————————————————
# 蓝图 :142「全写操作 + 全部 Agent 工具调用落 audit_log」、:284「所有写接口走权限位依赖 + 审计」。
# 审计只有三个落点，都在**调用侧**而非 service 自身：HTTP body 方法的路由投影
# （core/service.py:339-347，成败都落）、agent dispatcher（dispatcher.py:98-104）、
# 定时入口显式 write_audit（schedule/service.py:342/369/379）。
# 所以「effect 声明为写，但三条通路一条都不沾」= 一个静默的审计盲区。
# 本轮实测（写/破坏性 94 条）：93 条走 HTTP body 方法落审计，0 条靠工具面，1 条不沾。
# 顺带记录一条本轮量出来的**假阳**：GET 路由投影确实不落审计（service.py:368-373 零审计调用），
# 但全仓没有 GET + 真改动静形的 service —— 首个候选 scenario_references 的 `.add(`
# 是 `set.add`（services.py:419）。判定「有无写」必须读函数体，形状匹配只能圈出待读清单。
ADJUDICATED_UNREACHABLE_WRITES: dict[str, str] = {
    "adb_case_engine_run": (
        "http=None + tool=False：既不进 HTTP 面也不进 agent 面，只被场景引擎进程内直调"
        "（engine/handlers.py:510-518 spec.handler(...)），因此它自身不落审计行。"
        "这不是漏审：它的每一次执行都发生在一个 scenario_run 内部，而 scenario_run 是 "
        "POST service、由路由投影落审计——审计粒度是「一次场景运行」，不是「一次设备交互」，"
        "逐步明细在 run_step 表而非 audit_log（§4.9 两表分工）。"
    ),
    # 以下三条同为 `http=None + tool=False` 的内部件，只在已带门的写服务同一事务内被调用；
    # 审计由外层那次 HTTP body 写调用承载（audit_log 记 action=外层服务名），
    # 本条自身没有独立入口，因此也不该要求它单独落行。
    "project_num_next": "内部取号：由创建缺陷/功能用例的 POST 服务同事务调用，审计落外层那次创建。",
    "file_target_purge": "内部附件清理：由删除缺陷/用例的 POST 服务同事务调用，审计落外层那次删除。",
    "review_case_auto_re_review": (
        "内部重提审：由更新功能用例的 POST/PATCH 服务在同事务内触发（受项目开关控制），"
        "审计落外层那次更新。"
    ),
    # R-1 T3 终态通知接收端：run 落终态后回收它所属的执行容器（重算计数/明细/执行标记）。
    # http=None + tool=False：只被执行侧旁路进程内直调（app/shared/plan_terminal.py 的
    # notify_plan_run_terminal，五个调用点 ui/adb/scenario/api/execution 都 await 它），
    # 既不进 HTTP 面也不进 agent 面。它自身不落审计行是**有意的**：被通知的那一侧 run 行
    # 早已存在，一次已跑完的执行不因「报告进度刷新」而失败（裁决 4 末句）；收尾动作的审计
    # 粒度归外层那次 run 写入（scenario.run / ui_case.run 等 POST 服务已落审计）。
    "plan_run_terminal": (
        "内部终态收尾：run 落终态后由执行侧旁路进程内直调（plan_terminal.py 桥，五调用点），"
        "http=None+tool=False 不进任何面；审计落外层那次 run 写入的 POST 服务。"
    ),
}


def test_write_services_are_auditable(client) -> None:
    """闸门：出现**没裁决过**的「写副作用但三条审计通路一条都不沾」的 service 即红。

    为什么权限矩阵与 R157 都照不出：它们查的是「能不能调用」「有没有项目门」，
    调用之后**留不留痕**不在它们的口径里。
    """
    services = _prod_services()
    assert services, "注册表为空：应用未装配，本测试失去意义"
    from app.core.service import _BODY_METHODS

    def auditable(s: Any) -> bool:
        if s.tool:  # dispatcher 每次工具调用都落 entry=agent
            return True
        http = getattr(s, "http", None)
        return bool(http) and str(http["method"]).upper() in _BODY_METHODS

    loose = {s.name for s in services if s.effect in ("write", "destructive") and not auditable(s)}
    new = loose - set(ADJUDICATED_UNREACHABLE_WRITES)
    assert not new, (
        "新增的写类 service 既没有 HTTP body 方法路由、也没进 agent 工具面 ⇒ 它的执行不落 "
        "audit_log，业主在 §11.4.27 查不到它（蓝图 :142「全写操作落审计」）。"
        "给它一条 HTTP body 方法路由或 tool=True；若它确实只被内部直调、"
        "审计由外层那次调用承载，把它连同**可核对的理由**加进 "
        f"ADJUDICATED_UNREACHABLE_WRITES：{sorted(new)}"
    )


def test_get_routed_services_declare_read_effect(client) -> None:
    """GET 路由投影不落审计（`core/service.py:368-373` 一条审计调用都没有），所以它必须真是只读。

    为什么单独钉：上面两道闸都从 `effect` 出发，而 `effect` 是**声明**——把写服务声明成
    GET，它就同时离开审计（GET 不落）与「写可达性」判定（effect 声明成 read 就不被查）。
    这一条把「GET ⇒ effect=read」变成硬约束：想走 GET 就只能老实声明只读。
    本轮实测 GET 路由服务里的写声明数 = 0（所以名单是空的，不需要白名单）。
    """
    services = _prod_services()
    assert services, "注册表为空：应用未装配，本测试失去意义"
    from app.core.service import _BODY_METHODS

    bad = {
        s.name
        for s in services
        if s.http
        and str(s.http["method"]).upper() not in _BODY_METHODS
        and s.effect not in ("read",)
    }
    assert not bad, (
        "这些服务挂的是 GET 路由，但 effect 声明成写类：GET 的路由投影不落 audit_log，"
        f"它们要么改成 body 方法路由（从而被审计），要么 effect 如实改成 read：{sorted(bad)}"
    )


# —————————————————————————— 第四道闸：GET + effect=read 的谎报体 ——————————————————————————
# 前三道闸都从 HTTP 形状或 effect 声明出发，于是留出一个结构性盲区：
# 把带副作用的服务声明成 GET + effect="read" + :read 位，它同时离开三条判定——
# 「写形状 + :read 位」（动词是 GET 不在写动词表里）、审计可达性（effect 是 read 就不被查）、
# 以及「GET 必须声明 read」那条。而 GET 的路由投影恰恰一条 audit 都不落
# （core/service.py 只对 body 方法落行）。唯一补法是读函数体。
# D319 用一次性静态扫（165 个 :read + effect=read 的生产服务，扫 handler 自身源码）
# 找到 1 处：project_template_list——GET /templates 首次访问懒建系统默认模板并 commit，
# 实测证据见 tests/test_d319_fetch_models_key.py::test_get_route_that_seeds_a_row_actually_writes
# （READONLY 成员一次 GET 之后 project_template 真多一行）。
#
# 裁定：保持现状，不改权限位也不改成 POST。
# 这不是豁免而是如实登记——挡住它等于让只读角色连「模板列表」都打不开（列表页第一发请求就是它），
# 而懒建出来的那行 internal=True 是引导数据，不是用户动作，不落审计这条因此可接受。
# 但它必须有名有姓：新增同形状的服务，本例红，来人说清「谁该建这行」或登记理由。
#
# 探针覆盖面（别把这条闸当全知的）：只扫 handler 自身源码。
# 「写发生在被调用的助手内、由更外层提交」这一类照不出来——那要跨函数做过程间分析，正则代不了。
# 所以本闸是绊线，不是证明；判真伪仍然要读函数体。
ADJUDICATED_GET_ROUTE_WRITES: dict[str, str] = {
    "project_template_list": (
        "GET /templates 首次访问懒建系统默认模板（internal=True）后 commit。"
        "读口的引导副作用：改成写类位会让只读角色连模板列表都打不开。"
        "实测：READONLY 成员一次 GET 之后 project_template 多一行（见 D319 那条测试）。"
    ),
}

_GET_ROUTE_WRITE_MARKERS = (".commit(", ".flush(", "db.add(", "db.delete(")


def _get_route_write_services() -> set[str]:
    """GET（非 body 方法）路由 + effect=read，但 handler 自身源码里有持久化标记。"""
    import inspect

    from app.core.service import _BODY_METHODS

    out = set()
    for s in _prod_services():
        http = getattr(s, "http", None)
        if not http or str(http["method"]).upper() in _BODY_METHODS:
            continue
        if s.effect != "read":
            continue
        try:
            src = inspect.getsource(s.handler)
        except (OSError, TypeError):  # 取不到源码的（动态生成）不在本闸口径内，如实跳过
            continue
        if any(m in src for m in _GET_ROUTE_WRITE_MARKERS):
            out.add(s.name)
    return out


def test_get_routes_that_write_are_adjudicated(client) -> None:
    """闸门：出现没裁决过的「GET 路由却真写库」即红。"""
    assert _prod_services(), "注册表为空：应用未装配，本测试失去意义"
    found = _get_route_write_services()
    # 先证明探针真的量到了东西，再证明它抓得住已知这一条：
    # 少了第二条，「名单一条都没新增」可能只是因为探针根本没扫到任何东西。
    assert "project_template_list" in found, (
        "探针照不出已知的 project_template_list 了：要么它已不写库（请摘名单条目），"
        "要么 _prod_services/标记集被改坏（探针失效 = 本闸变成假绿）。found=" + str(sorted(found)))
    new = found - set(ADJUDICATED_GET_ROUTE_WRITES)
    assert not new, (
        "新增的 GET 路由服务在函数体里写了库：GET 的路由投影不落 audit_log，"
        "而 effect=read 让它离开所有写类判定，业主在 §11.4.27 查不到这件事。"
        "请把副作用挪出读口（引导类副作用改由创建或首次写调用承载），"
        f"或连同可核对的理由加进 ADJUDICATED_GET_ROUTE_WRITES：{sorted(new)}")


def test_get_route_write_whitelist_does_not_rot(client) -> None:
    """同前几道的反向腐烂钉：条目已不再写库就请摘。"""
    from app.core.registry import REGISTRY

    found = _get_route_write_services()
    for name in sorted(ADJUDICATED_GET_ROUTE_WRITES):
        assert REGISTRY.get(name) is not None, f"名单里的 {name} 已不存在，请摘掉条目"
        assert name in found, (
            f"{name} 已不在「GET 路由却写库」的扫描结果里，名单条目该随现状摘掉")


def test_unreachable_write_whitelist_does_not_rot(client) -> None:
    """同上腐烂双向钉：盲区条目若已补上路由或工具面，就该从名单里摘掉。"""
    from app.core.registry import REGISTRY
    from app.core.service import _BODY_METHODS

    for name in sorted(ADJUDICATED_UNREACHABLE_WRITES):
        spec = REGISTRY.get(name)
        assert spec is not None, f"名单里的 {name} 已不存在，请摘掉条目"
        http = getattr(spec, "http", None)
        on_body = bool(http) and str(http["method"]).upper() in _BODY_METHODS
        assert spec.effect in ("write", "destructive"), (
            f"{name} 已不再是写 effect，名单条目请摘掉"
        )
        assert not (spec.tool or on_body), (
            f"{name} 已落进审计通路（tool={spec.tool} http={http}），"
            "盲区条目该随现状摘掉"
        )
