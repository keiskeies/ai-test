"""D372：测试里手写的身份快照必须**如实**——不许替真人编管理员身份，也不许替真人发自授权限。

缺陷形状（台账 §200–§201 取证）：
`actor=` 快照与 `ServiceCtx(...)` 是 actor→ctx 权限维的唯一入口，而测试里这两样长期由手写
字面量拼装。`is_system_admin: True` 一旦是我编的，`ensure_project_access`
（core/service.py:391-392）第一行就 return：既不查 ProjectMember，也不用 resolver 的真实
权限集覆写 `ctx.perms`（:396-399）⇒「丢 is_system_admin」「桥不搬 perms」这类洞永远绿——
D371（桥丢标志）与 D361（error 腿丢 actor）就是这么在我 12 条绿的 `test_adb_run.py` 后面
活下来的。反向形状同样致命：`is_system_admin` 不成立却发 `{"*"}`，等于我把「权限位够用」
这件事写死在自己的夹具里。

口径（收窄到能被静态判别的那两格，其余如实登记不判）：
- **判**：快照里同时能静态看到「谁的 id」和「身份/权限」时才判。真人 id（`u.id`、`me["id"]`）
  + `is_system_admin: True` 字面量 ⇒ 红：库里那一行到底是不是管理员是可以查的，写死就是编。
- **判**：真人 id + `perms={"*"}` 而管理员标志缺席或写成 False ⇒ 红：要么照 resolver 取，
  要么进白名单说明「本测试不测权限链」。
- **不判**：合成 id（`user_id="t8-sys"` 这类库里根本没有的人）+ True/`{"*"}`——那是这个假人
  的定义，不是对真人的断言。但这类站点仍要逐个进白名单：新增一个就得先说明理由，
  否则本门红。
- **不判**：`u.is_system_admin` / `bool(u.is_system_admin)` / `resolve_project_perms` 的结果
  ——照库里读，无论真假都是合法形状。

五条腿（每条都有能把它打红的输入，见各条 docstring）：
① 真人 id + True 字面量 ⇒ 红；合成站点靠白名单在册（白名单同时钉 user_id 的写法，
   将来把假人换成真 id 会立刻红）。
② 真人 id + 自授 `{"*"}` 且标志不可信 ⇒ 红，同样带在册白名单。
③ 分母门：身份快照的**逐文件计数 + 逐形状计数 + `**` 展开数**必须与在册表逐格相等。
   上一版的「所有站点恰好归类一次」是同义反复（每条分支都 `classified += 1`，
   实测 60==60 恒真），换成「与在册表相等」才有输入能把它打红；`**` 展开数钉 0 是
   因为一旦有人用 `{**base, ...}` 造快照，本尺子就看不全那个 dict——先红给我看。
④ 正对照：合成源码里种 3 个缺陷 + 2 个合法形状，① ② 必须各自只红在自己那两/一处。
   没有这条，① ② 的绿只是「我没看见」。
⑤ 执行触发链的 `actor=` 快照（会经 celery 进回填桥那一类）连白名单都不许有：
   那条链上管理员身份必须由 `resolve_project_perms` 解析（D361/D371 的回归面）。

纯 AST 读盘：不 import app、不连库，所以门禁 ②（快档）就能跑，不必等全量 ①。
"""
from __future__ import annotations

import ast
from pathlib import Path

ADMIN = "is_system_admin"
PERMS = "perms"
UID = "user_id"
UID_ALT = "id"  # api_test 那侧的调用点写 {"id": ctx.user_id}


def _tests_dir() -> Path:
    """从本文件往上找 `tests/`（落地后我在 backend/tests/ 里，彩排时我在仓库 .tmp/ 里）。

    两种位置的下标深度不同，写死任一个都会在另一种位置上以「目录不存在」失败；
    而 assert 之后的 glob 空集是假绿，所以解析不到就直接抛，不留空集给下面。
    """
    here = Path(__file__).resolve()
    for cand in (here.parents[0], here.parents[1] / "tests", here.parents[1] / "backend" / "tests"):
        if (cand / "conftest.py").is_file() and len(list(cand.glob("test_*.py"))) > 50:
            return cand
    raise AssertionError(f"解析不到 tests 目录（从 {here} 往上）⇒ 尺子域为空，拒绝开跑")


TESTS = _tests_dir()

# ── 白名单：合成 id 的管理员站点（user_id 写法一并钉死，换成真 id 会立刻脱离白名单）──
# key = (文件名, is_system_admin 的 user_id 写法)。理由是判过的，不是「先放过去」。
SYNTH_ADMIN_ALLOWED: dict[tuple[str, str], str] = {
    ("test_engine_runner.py", "'t8-sys'"): "runner 单测无 HTTP/IAM 行，假人就是它的定义域",
    ("test_rerun_step.py", "'t13-sys'"): "同上：单步重跑只看 run 行与 dataset，不判权限链",
    ("test_env_config_ext.py", "'env-ext-sys'"): "环境配置扩展位单元档，无项目成员行",
    ("test_mcp_server.py", "'u-mcp'"): "MCP 面只判工具可见性；ServiceCtx 手工构造",
    ("test_skill.py", "'u-sk'"): "skill 面同上",
    # 合成但 id 是表达式：`uid or "u"`——已 grep 过 5 个调用点，全部没有传 uid（test_ui_debug.py:216/236/264/280/298）
    ("test_ui_debug.py", "uid or 'u'"): "注册表直调的注册件，调用点从不传真实 id（改了就必须照库读）",
    # D351：公共脚本执行链的单测，_actor_admin()（test_d351_public_script_exec.py:83）用合成系统管理员
    # 'd351-sys' 短路 env_resolve / public_script_resolve 的项目成员校验，库里根本没有这个人，
    # 是这个假人的定义而非对真人的断言（与 't8-sys' 同档）。
    ("test_d351_public_script_exec.py", "'d351-sys'"): "公共脚本执行单测的合成管理员假人，无 DB 行，只短路成员校验",
    # D359：单步重跑引擎档，_actor_admin()（test_d359_rerun_backfill.py:62）用合成系统管理员
    # 'd359-sys'（perms={"*"}）短路重跑路径里 env_resolve 的 ctx.require("env:config:read")；
    # 本档 seed 的是 bare-string 项目/run 行（同 test_rerun_step），库里没有这个人，是假人定义
    # 非对真人的断言（与 'd351-sys' 同档）。它不经 execution actor= 触发链（⑤ 只认内联 dict），
    # 故走本白名单而非「零容忍」。
    ("test_d359_rerun_backfill.py", "'d359-sys'"): "单步重跑引擎档的合成管理员假人，bare-string 项目无 DB 行，只短路 env_resolve",
    # D392：场景级数据驱动（CSV DataSet N 趟）的引擎档，_actor_admin()（test_d392_tree_dataset.py:91）
    # 用合成系统管理员 't392-sys'（is_system_admin=True + perms={"*"}）驱动真 worst-of-N，
    # 库里根本没有这个人、是假人定义非对真人的断言（与 'd351-sys'/'d359-sys' 同档）。
    ("test_d392_tree_dataset.py", "'t392-sys'"): "CSV 场景级 N 趟执行单测的合成管理员假人，无 DB 行，只短路 ensure_project_access",
    # G04（480acb4）：ui_case_resolve 是 http=None 的内部件，_resolve()（test_g04_scene_exec.py:193）
    # 直调注册表时造的合成假人 'u'——库里没有这个人，测的是 resolve 出参契约（变量注入/场景化
    # 增列），不是权限链；权限链另有 test_g04 的 HTTP 档与 d164 那组专判（与 'd351-sys' 同档）。
    ("test_g04_scene_exec.py", "'u'"): "resolve 内部件直调的合成假人，无 DB 行，只短路成员校验测出参契约",
    # D682 缺陷现场卡：观察员合成假人 'obs-user'（库里无行，只短路 ensure_project_access）。
    ("test_d682_defect_run_scene.py", "'obs-user'"): "缺陷现场卡观察员合成假人，无 DB 行，只短路成员校验",
    # W2 企业邮件报告：合成假人 'u1'（邮件订阅档）与 'u-admin'（管理员收件人档），库里均无行。
    ("test_w2_report_email.py", "'u1'"): "企业邮件报告订阅档的合成假人，无 DB 行，只判邮件发送链路",
    ("test_w2_report_email.py", "'u-admin'"): "企业邮件报告管理员收件人档的合成假人，无 DB 行",
    # gap8/W2 直调注册表档：user 来自 make_user("…", admin=True)——库里确有该行且确是管理员，
    # 但本档判的是同步/授权链路本身，成员权限链另有专档（d164 那组）判。
    ("test_gap8_defect_platform.py", "user.id"): "缺陷平台同步直调注册表档：真管理员行，判同步链路不判成员权限链",
    ("test_w2_auth_providers.py", "user.id"): "认证供应商 CRUD 直调注册表档：真管理员行，判增删改查不判成员权限链",
    # D672 删执行记录档：_ctx() 的参数 user_id 由调用方传 make_user 真 uid。
    ("test_d672_run_record_delete.py", "user_id"): "删执行记录档：_ctx() 参数由调用方传真管理员 uid，判删除链路不判成员权限链",
}

# ── 白名单：真人 id + `{"*"}` 但管理员标志缺席/False（= 自授位）──
# 这些都是「测工具面/注册表面，不测权限链」的档；新增要写理由，否则 ② 红，
# 而写了理由却没人命中的条目会被 ⑥ 判红（白名单也会腐烂；变异 B 实测：死条目只红 ⑥，
# ①②③④⑤ 全绿 ⇒ 这条方向除了 ⑥ 没有任何别的腿兜着）。
WILDCARD_FOR_REAL_ID_ALLOWED: dict[tuple[str, str], str] = {
    ("test_agent_metatools_read.py", "boss.id"): "元工具可见性档：perms 只被 ctx.require 消费，成员行另由 *_perm 档判",
    ("test_agent_metatools_read.py", "user.id"): "同上",
    ("test_agent_metatools_cards.py", "user.id"): "卡片渲染档，同上",
    ("test_tool_surface_1a.py", "boss.id"): "工具面词表档：判 tool 可见性/入参，不判成员权限",
    ("test_tool_surface_1b.py", "boss.id"): "同 1a",
    ("test_tool_surface_1c.py", "boss.id"): "同 1a",
    ("test_api_definition.py", "me['id']"): "接口定义 CRUD 档：权限位由 test_d164_* 那组专判",
    ("test_env_service.py", "me['id']"): "环境 CRUD 档，同上",
    ("test_api_debug.py", "'u1'"): "id 是字符串常量：库里没有 'u1'，成员行不可能存在，本档只判 debug 链路",
    ("test_audit_query_1e.py", "'u-x'"): "审计查询档：is_system_admin 显式 False + 合成 id，只看审计行过滤",
    # G25（配额门单测）：quota_gate 把 ctx 原样转给 workspace_quota_check → check_quota，
    # 链路逐层核对（quota_gate.py 全文 + quota_services.py:185-231）零处读 ctx.perms——
    # 本档判的是门的放行/炸裂边界，不是权限位（与 'u1' 档同理：合成 id，库里没人）。
    ("test_g25_quota_gate.py", "'u-gate'"): "配额门边界档：quota_gate→check_quota 全链零处读 ctx.perms，测的是门不是位",
    # G10（归档只读门单测）：ctx 在本文件只喂 ensure_project_writable（全部 6 处调用逐处
    # 核对），而它只 select project.archived/deleted_at（project_gate.py 全文不出现 perms）——
    # id 虽是真人，权限集在本档根本没有读者；成员权限链由 test_d164_* 那组专判。
    ("test_g2_project_lifecycle.py", "user.id"): "归档门生命周期档：ensure_project_writable 只读生命周期两列，perms 无读者",
}

# ── ③ 在册分母表（首版 2026-11-29 量出 55/36/14；2026-12-06 由同一台扫描器重量为
#    70 个快照 / 50 文件 / 形状 14 种；2026-12-09 重量为 75 / 54 / 14——G 系列五站点，
#    逐格增量见 PIN_SHAPE_COUNTS 注释。中途每张新卡都在往这里加格子，
#    写着的数字只是"上一次量到的"，真判据是上面三张表逐格相等）──
# 改了形状、加了快照、或把某处的身份来源换掉，都要跟着改这张表——那一步正是本门要你
# 显式承认的东西（上一版分母只 print 不判，覆盖面缩了没人知道）。
PIN_FILE_COUNTS: dict[str, int] = {
    "test_adb_run.py": 2,
    "test_agent_dod_cards.py": 1,
    "test_agent_metatools_cards.py": 1,
    "test_agent_metatools_read.py": 5,
    "test_amqp_step.py": 1,
    "test_api_debug.py": 1,
    "test_api_definition.py": 1,
    "test_audit_operator_filter.py": 1,
    "test_audit_query.py": 1,
    "test_audit_query_1e.py": 1,
    "test_case_resolve.py": 1,
    "test_d164_run_cancel_domain_perm.py": 1,
    "test_d228_api_case_run.py": 1,
    "test_d335_plan_ref_protection.py": 1,
    "test_d338_scenario_engine.py": 3,
    "test_d338_scenario_ref_db.py": 2,
    "test_d351_public_script_exec.py": 1,
    "test_d356_case_extractors.py": 2,
    "test_d358_hosts_binding.py": 1,
    "test_d359_rerun_backfill.py": 1,
    "test_d361_adb_error_actor.py": 1,
    "test_d371_bridge_actor_flags.py": 1,
    "test_d373_queued_run_stranded.py": 1,
    "test_d374_plan_id_at_birth.py": 2,
    "test_d392_tree_dataset.py": 1,
    "test_d399_protocols.py": 1,
    # D458：取消位不回补档——身份全从库行解析（d371 纪律），干净快照照样进分母。
    "test_d458_cancelled_no_backfill.py": 1,
    # D406：Dubbo 全链档的 ExecutionContext actor（真实 make_user 用户 + 显式权限集）
    "test_dubbo_step.py": 1,
    "test_dispatcher.py": 1,
    "test_engine_context.py": 2,
    "test_engine_handlers.py": 4,
    "test_engine_runner.py": 2,
    "test_env_advanced_config.py": 1,
    # 0139 环境类型化变量/HTTP 条件档：ServiceCtx 照 resolve_project_perms + 库行标志构造。
    "test_env_api2_variables_conditions.py": 1,
    "test_env_config_ext.py": 1,
    "test_env_secret_masking.py": 1,
    "test_env_service.py": 1,
    # MeterSphere 全量对齐（G04 resolve 直调档 ×2 / G25 配额门档 / G10 归档门档）新增四文件。
    "test_g04_scene_exec.py": 2,
    "test_g25_quota_gate.py": 1,
    "test_g2_project_lifecycle.py": 1,
    # D672/D682/gap8/W2 五张新档（删执行记录 / 缺陷现场卡 / 缺陷平台同步 / 认证供应商 / 企业邮件报告）。
    "test_d672_run_record_delete.py": 1,
    "test_d682_defect_run_scene.py": 1,
    "test_gap8_defect_platform.py": 2,
    "test_w2_auth_providers.py": 4,
    "test_w2_report_email.py": 3,
    "test_mcp_server.py": 2,
    "test_mqtt_step.py": 1,
    "test_registry.py": 1,
    "test_rerun_step.py": 4,
    "test_scenario_run.py": 1,
    "test_scenario_run_adb.py": 1,
    "test_skill.py": 1,
    "test_ssh_step.py": 1,
    "test_tool_surface_1a.py": 1,
    "test_tool_surface_1b.py": 1,
    "test_tool_surface_1c.py": 1,
    "test_ui_case.py": 1,
    "test_ui_debug.py": 1,
    "test_ui_element.py": 2,
    "test_ws_step.py": 1,
}
PIN_SHAPE_COUNTS: dict[str, int] = {
    # 2026-12-09（MeterSphere 全量对齐收尾）：+5 站点全部由当天新落盘的 G 系列档带来——
    # g04 的 resolve 直调假人 'u'（True 字面量，进白名单）与场景引擎的 owner.id/False 真 actor、
    # g25 的 'u-gate'、g10 生命周期档的 user.id（后两处 `{"*"}` 进白名单，理由=被测门不读 perms）、
    # d458 的纯库行解析快照（白名单都不需要，只是分母 +1）。总量 70→75。
    "flag=False-literal uid=expr wild=False": 1,
    "flag=False-literal uid=real-row wild=False": 5,
    "flag=False-literal uid=synthetic wild=False": 3,
    "flag=False-literal uid=synthetic wild=True": 1,
    "flag=True-literal uid=expr wild=False": 2,
    "flag=True-literal uid=real-row wild=False": 6,
    "flag=True-literal uid=synthetic wild=False": 3,
    "flag=True-literal uid=synthetic wild=True": 10,
    "flag=absent uid=expr wild=False": 1,
    "flag=absent uid=real-row wild=False": 6,
    "flag=absent uid=real-row wild=True": 9,
    "flag=absent uid=synthetic wild=False": 3,
    "flag=absent uid=synthetic wild=True": 2,
    "flag=from-row/expr uid=expr wild=False": 2,
    # 2026-12-06：env 两档（test_env_advanced_config / test_env_secret_masking）的
    # `perms={"*"}` 改成 `resolve_project_perms` 解析 + `is_system_admin=me[...]` 照行读
    # ⇒ 各从上一行迁到本行（10→8、24→26）。总数 70 不变：这是形状迁移，不是新增站点。
    # 2026-12-09：d458 的纯库行解析快照落进本形状（26→27）。
    # 0139：test_env_api2_variables_conditions 的 ServiceCtx 走 resolve_project_perms（27→28）。
    "flag=from-row/expr uid=real-row wild=False": 28,
    "flag=from-row/expr uid=real-row wild=True": 5,
}
PIN_UNPACK = 0



def _kw_map(node: ast.AST) -> tuple[dict[str, ast.expr] | None, bool]:
    """把 Dict/Call 摊成 {键名: 值节点}；返回 (映射, 是否含 ** 展开)。"""
    if isinstance(node, ast.Call):
        return ({k.arg: k.value for k in node.keywords if k.arg is not None},
                any(k.arg is None for k in node.keywords))
    if isinstance(node, ast.Dict):
        return ({k.value: v for k, v in zip(node.keys, node.values, strict=True)
                 if isinstance(k, ast.Constant) and isinstance(k.value, str)},
                any(k is None for k in node.keys))
    return None, False


def _is_wild(v: ast.expr | None) -> bool:
    """字面量 `{"*"}` / `["*"]` / `("*",)`——管理员 resolver 的唯一返回值形状（iam/project_services.py:353）。"""
    return (isinstance(v, (ast.Set, ast.List, ast.Tuple)) and len(v.elts) == 1
            and isinstance(v.elts[0], ast.Constant) and v.elts[0].value == "*")


def _flag_shape(v: ast.expr | None) -> str:
    if v is None:
        return "absent"
    if isinstance(v, ast.Constant) and v.value is True:
        return "True-literal"
    if isinstance(v, ast.Constant) and v.value is False:
        return "False-literal"
    return "from-row/expr"


def _uid_kind(v: ast.expr | None) -> str:
    """`real-row`（有对应库行的写法）/ `synthetic`（字符串常量）/ `expr`（其余）。"""
    if v is None:
        return "no-id"
    if isinstance(v, ast.Constant) and isinstance(v.value, str):
        return "synthetic"
    if isinstance(v, (ast.Attribute, ast.Subscript)):
        return "real-row"
    return "expr"


def scan_tree(tree: ast.AST) -> list[dict]:
    """身份快照清单：同一 AST 里同时带 id 与 (管理员标志|perms) 的 dict/构造调用。

    只走 ast.walk，所以函数体内联的 dict、模块级常量、`ctx_from_actor({...})` 的位置参数
    都在范围内；`ServiceCtx(user_id=...)` 这种关键字构造也算。构造调用与它的位置 dict
    不会重复计（前者的关键字里没有 user_id）。
    """
    out: list[dict] = []
    for n in ast.walk(tree):
        d, unpack = _kw_map(n)
        if d is None:
            continue
        if not ((UID in d) or (UID_ALT in d)):
            continue
        if (ADMIN not in d) and (PERMS not in d):
            continue
        uid_node = d.get(UID, d.get(UID_ALT))
        out.append({
            "line": n.lineno,
            "flag": _flag_shape(d.get(ADMIN)),
            "uid_kind": _uid_kind(uid_node),
            "uid_text": "" if uid_node is None else ast.unparse(uid_node),
            "wild_perms": _is_wild(d.get(PERMS)),
            "unpack": unpack,
        })
    return out


def scan_file(f: Path) -> list[dict]:
    return scan_tree(ast.parse(f.read_text(encoding="utf-8-sig")))


def _rule1(s: dict) -> bool:
    """①：管理员标志是 True 字面量 ⇒ 只有「合成 id + 在册」才放行。"""
    return s["flag"] == "True-literal"


def _rule2(s: dict) -> bool:
    """②：字面量 `{"*"}`，而管理员标志缺席或 False ⇒ 自授位。

    id 形状三种都算：`owner_id` 这类本地变量八成是真人的 id，静态分不出来时按「可能是真人」
    处理；合成 id（`'u1'`）也进来——它和合成管理员假人同一档，靠白名单写理由而不是免检。
    """
    return (s["wild_perms"] and s["uid_kind"] in ("real-row", "expr", "synthetic")
            and s["flag"] in ("absent", "False-literal"))


def _verdict(f: Path, s: dict) -> bool:
    """在册（已判过、有理由）＝不算违规。"""
    if _rule1(s):
        return (f.name, s["uid_text"]) in SYNTH_ADMIN_ALLOWED
    if _rule2(s):
        return (f.name, s["uid_text"]) in WILDCARD_FOR_REAL_ID_ALLOWED
    return True


def _violations() -> list[tuple[str, dict]]:
    bad: list[tuple[str, dict]] = []
    for f in sorted(TESTS.glob("*.py")):
        if f.name == Path(__file__).name:
            continue  # 本文件的白名单字面量里有 'is_system_admin' 键名，但都是 dict 键的字符串，不是快照
        for s in scan_file(f):
            if not _verdict(f, s):
                bad.append((f.name, s))
    return bad


def test_no_fabricated_admin_flag_for_a_real_user() -> None:
    """① 真人 id + `is_system_admin: True` 字面量 ⇒ 红（在册的合成假人除外）。

    打红它的输入：把任一在册假人的 user_id 换成 `u.id`（白名单按写法钉，会立刻脱离），
    或新写一处 `actor={"user_id": boss.id, "is_system_admin": True}`。
    """
    hits = [(n, s) for n, s in _violations() if _rule1(s)]
    assert hits == [], (
        f"这 {len(hits)} 处替**库里存在的用户**断言了系统管理员身份："
        f"{[(n, s['line'], s['uid_text']) for n, s in hits]}。管理员快路径让"
        " ensure_project_access 首行 return ⇒ 成员行、权限覆写、桥的标志转达全都不再被验证"
        "（D361/D371 就是这样藏了两轮）。改成 `u.is_system_admin` 或 "
        "`resolve_project_perms(...)`；确实需要一个假人就把 id 写成字符串常量并进白名单")


def test_no_self_granted_wildcard_perms_for_a_real_user() -> None:
    """② 真人 id + `perms={"*"}` 且标志缺席/False ⇒ 红（在册的「不测权限链」档除外）。

    `{"*"}` 是 resolver 只给系统管理员的返回值（iam/project_services.py:353）。非管理员却
    发它＝把「权限位够用」写死进夹具，成员真实权限集（PROJECT_ADMIN = ["*","-system:*"]，
    iam/roles.py:10）永不被读。
    """
    hits = [(n, s) for n, s in _violations() if _rule2(s)]
    assert hits == [], (
        f"这 {len(hits)} 处给真人发了只有系统管理员才有的 {{\"*\"}}："
        f"{[(n, s['line'], s['uid_text'], s['flag']) for n, s in hits]}。要么照 resolver 取"
        "权限集，要么把理由写进 WILDCARD_FOR_REAL_ID_ALLOWED（本测试不测权限链）——"
        "默默留着，权限维的覆盖面就是 0")


def _census() -> tuple[dict[str, int], dict[str, int], int]:
    """实测三张分母表：逐文件计数、逐形状计数、dict 解包数（本文件自己不参与）。"""
    files: dict[str, int] = {}
    shapes: dict[str, int] = {}
    unpack = 0
    for f in sorted(TESTS.glob("*.py")):
        if f.name == Path(__file__).name:
            continue
        snaps = scan_file(f)
        if snaps:
            files[f.name] = len(snaps)
        for s in snaps:
            key = f"flag={s['flag']} uid={s['uid_kind']} wild={s['wild_perms']}"
            shapes[key] = shapes.get(key, 0) + 1
            unpack += 1 if s["unpack"] else 0
    return files, shapes, unpack


def _shape_keys_present() -> set[tuple[str, str]]:
    """白名单可证伪性的另一半：在册条目必须仍有命中站点。"""
    present: set[tuple[str, str]] = set()
    for f in sorted(TESTS.glob("*.py")):
        if f.name == Path(__file__).name:
            continue
        for s in scan_file(f):
            if _rule1(s) or _rule2(s):
                present.add((f.name, s["uid_text"]))
    return present


def test_snapshot_census_matches_the_pinned_table() -> None:
    """③ 分母门：逐文件计数、逐形状计数、`**` 展开数三张在册表必须逐格相等。

    替代上一版的「所有 `actor=` 站点恰好归类一次」——那条每个分支都 `classified += 1`，
    `classified == total` 恒真（实测 60==60），任何输入都打不红，是条死尺子。
    `**` 展开钉 0：`{**base, "perms": ...}` 会让本尺子看不见 base 里的身份位，
    覆盖面会静默缩小——先让它红，别让它哑。
    """
    files, shapes, unpack = _census()
    assert unpack == PIN_UNPACK, (
        f"发现 {unpack} 处 dict 解包（星号双星）拼出来的身份快照（在册 {PIN_UNPACK}）"
        "⇒ 扫描器看不见被合进来的键，覆盖面会静默缩水；先扩尺子再写这种形状")
    assert files == PIN_FILE_COUNTS, (
        f"逐文件快照分母变了（在册 {sum(PIN_FILE_COUNTS.values())} / 实测 {sum(files.values())}）："
        f"仅册有={ {k: v for k, v in PIN_FILE_COUNTS.items() if files.get(k) != v} } "
        f"仅实测有={ {k: v for k, v in files.items() if PIN_FILE_COUNTS.get(k) != v} }"
        "——新增/删除身份快照必须同时更新在册表（这正是要你显式承认的那一步）")
    assert shapes == PIN_SHAPE_COUNTS, (
        f"逐形状分母变了：仅册有={ {k: v for k, v in PIN_SHAPE_COUNTS.items() if shapes.get(k) != v} } "
        f"仅实测有={ {k: v for k, v in shapes.items() if PIN_SHAPE_COUNTS.get(k) != v} }"
        "——形状迁移（例如 True 字面量改成 from-row）也要过这道门")
    print(f"身份快照分母={sum(files.values())} / 文件 {len(files)} 个 / 形状 {len(shapes)} 种 ✓")


def test_whitelist_entries_are_all_still_hit() -> None:
    """⑥ 白名单不许留死条目：每条在册理由都必须仍有真实命中。

    ①② 只判「命中且不在册 ⇒ 红」，反方向（在册但没人命中）永远绿——白名单会随重构腐烂，
    而一份没人读的白名单比没有更糟：下一个人会以为那些形状还被管着。
    """
    present = _shape_keys_present()
    dead_admin = [k for k in SYNTH_ADMIN_ALLOWED if k not in present]
    dead_wild = [k for k in WILDCARD_FOR_REAL_ID_ALLOWED if k not in present]
    assert not dead_admin, f"这些合成管理员白名单条目已无命中站点，删掉：{dead_admin}"
    assert not dead_wild, f"这些自授位白名单条目已无命中站点，删掉：{dead_wild}"



def test_rulers_redden_on_planted_defects_only() -> None:
    """④ 正对照：种 3 个缺陷形状 + 1 个在册形状 + 3 个合法形状，两把尺子各只红自己那几处。

    没有这条，① ② 的「0 命中」只是对尺子的假设。判定按**形状身份**（id 写法 + 标志形状 +
    是否 wild）逐个核对，不按行号——行号是我自己数的，数错就变成「期望红点写错」的假红。
    两把尺子互相混淆（① 抓到 ② 的形状）同样算尺子坏。
    """
    src = '''
def build(u, pid):
    return [
        ServiceCtx(user_id=u.id, is_system_admin=True),
        {"user_id": "sys-ghost", "is_system_admin": True},
        ServiceCtx(user_id=u.id, perms={"*"}),
        ServiceCtx(user_id=u.id, is_system_admin=False, perms=["*"]),
        ServiceCtx(user_id=u.id, is_system_admin=u.is_system_admin, perms={"*"}),
        ServiceCtx(user_id=u.id, is_system_admin=bool(u.is_system_admin)),
        ServiceCtx(user_id="ghost-2", perms=set()),
    ]
'''
    snaps = scan_tree(ast.parse(src))
    assert len(snaps) == 7, f"合成样本应有 7 个快照，读到 {len(snaps)} ⇒ 分母坏了"

    def ident(s: dict) -> tuple:
        return (s["uid_text"], s["flag"], s["wild_perms"])

    r1 = {ident(s) for s in snaps if _rule1(s)}
    r2 = {ident(s) for s in snaps if _rule2(s)}
    assert r1 == {("u.id", "True-literal", False), ("'sys-ghost'", "True-literal", False)}, (
        f"尺子① 只该管「is_system_admin 写成 True 字面量」这一维，实际命中 {sorted(r1)}")
    assert r2 == {("u.id", "absent", True), ("u.id", "False-literal", True)}, (
        f"尺子② 该抓到「标志缺席」与「标志 False」两种 wild 形状（且不含 True 字面量，"
        f"那归 ①），实际 {sorted(r2)}")
    assert not (r1 & r2), "两把尺子命中同一形状＝口径重叠，红点归因会失真"
    ghost = [s for s in snaps if s["uid_text"] == "'sys-ghost'"]
    assert len(ghost) == 1 and _rule1(ghost[0]), (
        "合成假人的 True 站点必须**形状命中**（再由在册表决定放不放行）——若连形状都不命中，"
        "白名单就成了唯一防线，而白名单是会写错的")



def test_execution_actor_snapshots_have_no_whitelist() -> None:
    """⑤ 执行触发链（actor= 会经 celery 进回填桥）上的 True 字面量：零容忍，白名单不适用。

    ① 的白名单承认「单元档可以用假人」，但 `actor=` 快照是要被 `ctx_from_actor` 重建去跑
    真链路的，那里必须有成员行与真实权限位可解析（D361 的 error 腿、D371 的管理员腿都在这条
    链上）。所以这条只认库读：命中即红，不看在册表。
    """
    hits: list[str] = []
    for f in sorted(TESTS.glob("*.py")):
        if f.name == Path(__file__).name:
            continue
        tree = ast.parse(f.read_text(encoding="utf-8-sig"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            for kw in node.keywords:
                if kw.arg != "actor":
                    continue
                d, _ = _kw_map(kw.value)
                if d and _rule1({"flag": _flag_shape(d.get(ADMIN))}):
                    fname = (node.func.id if isinstance(node.func, ast.Name)
                             else node.func.attr if isinstance(node.func, ast.Attribute) else "?")
                    hits.append(f"{f.name}:{node.lineno} {fname}()")
    assert hits == [], (
        f"执行触发点的 actor 里写死了管理员（{hits}）⇒ 这条链上的成员/权限解析全被跳过，"
        "回填桥的 403 永远探不到（D361/D371 本体形状）")
