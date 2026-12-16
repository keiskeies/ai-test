"""R-6「计划记住资源池」—— Task 2：`plan_update` 的哨兵、两道门与「不许顺手抹掉」。

被验的写入方（都在 `testplan/services.py`）：
- `PlanUpdateIn.resource_pool_set` / `.resource_pool_id` 的显式哨兵分支；
- `_pool_ref()`（模块级 `RESOURCE_POOL` 表名反射）：同项目 + `enabled`，查不到 /
  跨项目 / 已停用 → 400，三类分开说人话，跨项目按「不存在」答（不泄漏存在性）；
- 只有**本次请求真动这一格**时才要求 `resource:pool:read`（条件性第二道 `ctx.require`）。

本文件现有 **11** 个 `test_` 函数（Task 2 的 A/D/F/F2/K（写入口）+ Task 3 的 B/C/E/I/J/K（投递侧叠加态）），
Task 4 再续 G 与 null 两条共 **13** 个：

  腿   钉的事
  A    绑池成功且 `PlanOut` 回显 id —— 顺带证明 `_out()` 投影把这格带出了库
  D    跨项目的池按「不存在」答，且 message 与「真不存在」**逐字相同**
       （不泄漏别人的池存在性，同 `test_d183_plan_crud.py` 那套受害者写法）
  F    弹窗式窄 PATCH（`resource_pool_set: true` + `resource_pool_id: null`）清空成功
  F2   `plans.tsx` 那种整单 PATCH **不**带 `resource_pool_set` → 池原样还在
       （这一条就是哨兵存在的全部理由；少了它「改名把池抹掉」会是 200）
  K（写入口）  绑池的 PATCH 缺 `resource:pool:read` → 403 且 `details.perm` 是那一格；
       不动这一格（只改描述）的 PATCH 缺它 → 200，不因为缺这个位而 403
  B    投递前校验：绑着已删除的池 → 400，报告容器没生出来、`execution_times` 没加
  C    投递前校验：绑着已停用的池 → 400，message 点名「停用」并带池名
  E    投递侧：执行人缺 `resource:pool:read` → 403 且 `details.perm` 是那一格
  I    零关联计划 + 坏池 → 仍然 400（不是 200/`submitted=0`）
  J    归档 + 坏池 → 409（归档优先于池）
  K（投递侧叠加态）  缺池读权 + 池已删 → 403 赢，且 403 message 不泄「已被删除」
  G    （Task 4）投递成功：`plan_report.run_info` 里 `resource_pool_id` 与
       `resource_pool_name` 都是**投递那一刻**的值；随后池改名 → 重新读报告 → 名字仍是旧的
  null （Task 4）没选池的投递 → 出参 `resource_pool_name is None`（键在）；
       事后快照报告（plan_report_create）→ 同样 None 且键在

两张都用 K 标注（函数名不改，`git log -S` 与既有引用不断线）：Task 2 那一条是**写入口**
缺读位，Task 3 那一条是**投递侧**缺读位 + 坏池的叠加态 —— 读表头时按 K（写入口）/K（投递侧叠加态）分。

**为什么这样切腿**：写入口这道门是最先被碰的，先把它钉死，Task 3/4 的投递侧
（`_verify_pool`）才能站在「计划已经能记住一个被验过的池」这个地基上。每个「只在
真动这一格时才要求权限」的写法（变异 M：把 `ctx.require("resource:pool:read")`
挪到 `if payload.resource_pool_set` 外面）会让 K 的第二半红；哨兵退化（变异 M：
`resource_pool_id` 直接用 `str | None` 不带哨兵）会让 F2 红；`_pool_ref` 不用
`select(RESOURCE_POOL)` 取 enabled（变异 M：`select(...).where(enabled)`）会把
「不存在」与「已停用」压成同一个答案，Task 3 的 C 腿才能区分它——那是 Task 3 的
判据，本文件只把「查不到 → 400」和「跨项目与不存在逐字同文案」这两件写入口的
责任钉死。

**手法**（与 `test_d683_report_item_dispatch_run.py` 同一套）：
- 建厂全走真 HTTP（`client` 是 ASGITransport，同一个 app）；池直插 ORM 表
  `resource_pool`（`id/project_id/name/kind/enabled/capacity`）——跨项目 / 已停用
  这些形状 HTTP 仍然造得出来，但直插一处里同时造四个池最省事，且**不 import
  `app.modules.platform_ops`**（import-linter 契约 1 是 independence，`lint-imports`
  会把直接 import 改红）。
- 腿 K 唯一可行的造法是**自定义角色**（`CustomRole`）：内置四档做不到「有
  `testplan:plan:update` 但没有 `resource:pool:read`」——MEMBER 的位集是裸 `*`
  加三把 deny（`iam/roles.py:14`），`resource:pool:read` 天然在里面；持 `*:read`
  的是 READONLY（`:15`），它连 `testplan:plan:update` 都没有。
  解析路径在 `app/modules/iam/project_services.py`（`:83`/`:288`）：成员只存
  `role_code`，逐人权从 `custom_role.perms` 的 JSON 快照现取。
"""
from __future__ import annotations

from sqlalchemy import text

_BASE = "/api/v1"


# ───────────────────────── 建厂 helper（照 d683 那份的形状）─────────────────────────

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan_create(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/plans",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _pool_seed(session, *, pool_id: str, pid: str, name: str,
                     enabled: bool = True) -> None:
    """资源池直插 ORM 表。

    为什么不走 HTTP `POST /resource-pools`：那条路径吃配额门（project_meta 的
    workspace_quota_check）与归档门，而本刀要造的是「池**已在库里**」这个起点；
    直插让测试不依赖别的域的门，也顺带一步造出「已停用」这类 HTTP 不便的形状。
    不 import platform_ops 的理由在文件头「手法」里。
    """
    from sqlalchemy import text

    # 表名反射直插（不 import 模型）；列对 platform_ops/models.py ResourcePool 现核，
    # ProjectScopedMixin 提供 project_id/created_at/updated_at，id 宽度 36。
    # capacity=1 不是随手填的：直插绕过 ORM 的列默认值（models.py:59 default=1），
    # 而该列 NOT NULL，不写就是 1048；1 同时等于 ORM 默认与 schema 下界
    # （schemas.py:104 `Field(default=1, ge=1, le=1000)`）——「HTTP 建出来的池」那个起点。
    # 本刀不做真调度（设计 §10.1），所以这个值只用来把行插成合法形状，不参与任何断言。
    await session.execute(text(
        "INSERT INTO resource_pool (id, project_id, name, kind, description, capacity, "
        "enabled, created_by, updated_by, created_at, updated_at) "
        "VALUES (:id, :pid, :name, 'local', NULL, 1, :enabled, NULL, NULL, NOW(), NOW())"
    ), {"id": pool_id, "pid": pid, "name": name, "enabled": enabled})
    await session.commit()


async def _patch(client, h, pid: str, plan_id: str, body: dict) -> object:
    return await client.patch(_BASE + f"/plans/{plan_id}", json={"project_id": pid, **body},
                              headers=h)


async def _detail(client, h, pid: str, plan_id: str) -> dict:
    r = await client.get(_BASE + f"/plans/{plan_id}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ═══════════════ A 腿：绑池成功且 PlanOut 回显 id（投影通了） ═══════════════

async def test_a_binding_pool_echoes_in_plan_out(client, session, make_user) -> None:
    """绑池的 PATCH 成功 → 库里落了这一格，且 PlanOut 把它带出来了。

    这条同时是「`_out()` 投影这格没漏」的最短证明：库里写了、出参没带 = 前端弹窗
    预填永远读到 null，用户下次还得重选。出参缺失与库未写是两种不同的失败，都要拦。
    """
    boss, h = await make_user("r6a", admin=True)
    pid = await _proj(client, h, "R6A")
    plan_id = await _plan_create(client, h, pid, "A计划")
    await _pool_seed(session, pool_id="a-pool", pid=pid, name="甲池")

    r = await _patch(client, h, pid, plan_id,
                     {"resource_pool_set": True, "resource_pool_id": "a-pool"})
    assert r.status_code == 200, r.text
    assert r.json()["resource_pool_id"] == "a-pool", (
        f"PlanOut 没回显这一格：{r.json()!r}（库里写了、出参没带 = 前端预填读到 null）")

    d = await _detail(client, h, pid, plan_id)
    assert d["resource_pool_id"] == "a-pool", f"详情读回的池没了：{d!r}"


# ═══════════════ D 腿：跨项目的池按「不存在」答，与真不存在逐字同文案 ═══════════════

async def test_d_cross_project_pool_reads_as_missing(client, session, make_user) -> None:
    """跨项目的池与「真不存在」的 message **逐字相同**（不泄漏别人的池存在性）。

    写法与 `test_d183_plan_crud.py` 的受害者式跨项目访问同族：两个请求只差一个
    池 id，一个指向别的项目里真存在的池（`elsewhere`），一个指向哪都不存在的池
    （`absent`）。如果跨项目被答成「池不存在」（泄漏「默认有池」名目）或 message
    不同，这条红。
    """
    boss, h = await make_user("r6d", admin=True)
    pid_a = await _proj(client, h, "R6DA")
    pid_b = await _proj(client, h, "R6DB")
    plan_id = await _plan_create(client, h, pid_a, "D计划")

    await _pool_seed(session, pool_id="d-a-pool", pid=pid_a, name="甲池")
    await _pool_seed(session, pool_id="d-b-pool", pid=pid_b, name="乙池")

    bound_elsewhere = await _patch(client, h, pid_a, plan_id,
                                   {"resource_pool_set": True, "resource_pool_id": "d-b-pool"})
    assert bound_elsewhere.status_code == 400, (
        f"跨项目的池被放行了（不存在的池反而该 400）：{bound_elsewhere.text}")
    absent = await _patch(client, h, pid_a, plan_id,
                          {"resource_pool_set": True, "resource_pool_id": "no-such-pool"})
    assert absent.status_code == 400, f"真不存在的池没被 400：{absent.text}"

    assert bound_elsewhere.json()["message"] == absent.json()["message"], (
        "跨项目与不存在答成了两句话 = 泄漏了别人的池存在性："
        f"{bound_elsewhere.json()['message']!r} != {absent.json()['message']!r}")


# ═══════════════ F 腿：弹窗式窄 PATCH（resource_pool_set + null）清空成功 ═══════════════

async def test_f_narrow_patch_clears_the_pool(client, session, make_user) -> None:
    """`resource_pool_set: true` + `resource_pool_id: null` → 清空成功。

    这是执行配置弹窗里「不指定池」发的那一包：带哨兵 + null = 把这一格清掉，
    不是「这次不改」。如果哨兵分支漏了 null 手（把 null 当不改），这条红在
    「库里还是旧值」。
    """
    boss, h = await make_user("r6f", admin=True)
    pid = await _proj(client, h, "R6F")
    plan_id = await _plan_create(client, h, pid, "F计划")
    await _pool_seed(session, pool_id="f-pool", pid=pid, name="甲池")

    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "f-pool"})
    assert bind.status_code == 200, bind.text
    assert bind.json()["resource_pool_id"] == "f-pool", "前置：先绑上池"

    clear = await _patch(client, h, pid, plan_id,
                         {"resource_pool_set": True, "resource_pool_id": None})
    assert clear.status_code == 200, clear.text
    assert clear.json()["resource_pool_id"] is None, (
        f"清空没生效（把 null 当『不改』了）：{clear.json()!r}")
    d = await _detail(client, h, pid, plan_id)
    assert d["resource_pool_id"] is None, f"库里这一格还是旧值：{d!r}"


# ═══════════════ F2 腿：整单 PATCH 不带哨兵 → 池原样还在 ═══════════════

async def test_f2_whole_form_patch_keeps_the_pool(client, session, make_user) -> None:
    """整单提交的计划编辑（plans.tsx 那种只发自己那几格 + 六个 *_set 的 PATCH）
    **不许**顺手把池抹掉 —— 这一条就是 `resource_pool_set` 哨兵存在的全部理由。
    顺带钉哨兵的退化面：不带哨兵的 `resource_pool_id: null` 也是「本次不改」。

    plans.tsx:213-220 的整单 PATCH 只发 name/description/那两个开关/通知档位 +
    `stage_set` 等六个哨兵；它**不发** `resource_pool_set` ⇒ 这一格必须原样保留。
    若把 `resource_pool_id: str | None` 直接当「不改」之外的选项（哨兵退化，None =
    清空），这次保存会在 200 回执里把池抹掉 —— 一次只改名字的保存就毁了配置。
    """
    boss, h = await make_user("r6f2", admin=True)
    pid = await _proj(client, h, "R6F2")
    plan_id = await _plan_create(client, h, pid, "F2计划")
    await _pool_seed(session, pool_id="f2-pool", pid=pid, name="甲池")
    await _patch(client, h, pid, plan_id,
                 {"resource_pool_set": True, "resource_pool_id": "f2-pool"})

    # 形状照 plans.tsx 编辑保存那一包：只动 form 自己的几格 + 六个 *_set，不带 resource_pool_set。
    save = await _patch(client, h, pid, plan_id, {
        "name": "改名后的计划",
        "description": "改过一次描述",
        "stage_set": True, "stage": None,
        "planned_start_set": True, "planned_start": None,
        "planned_end_set": True, "planned_end": None,
        "actual_start_set": True, "actual_start": None,
        "actual_end_set": True, "actual_end": None,
        "owner_set": True, "owner_id": None,
        "tags": ["回归"],
        "automatic_status_update": True,
        "repeat_case": False,
        "notify_event": "none",
    })
    assert save.status_code == 200, save.text

    after = save.json()
    assert after["resource_pool_id"] == "f2-pool", (
        f"一次只改名字的保存把池抹掉了：{'f2-pool'!r} → {after['resource_pool_id']!r}；"
        "PlanUpdateIn 少了 *_set 哨兵就会这样（200 回执、配置已死）")
    assert after["name"] == "改名后的计划", "改名没生效（前置自证：这包确实被处理了）"

    # 再补一刀哨兵的退化面：这一包**显式带** `resource_pool_id: null` 但不带
    # `resource_pool_set` —— 没有哨兵的 null 必须是「本次不改」，不是「清空」，
    # 否则任何沿用旧形状（先有 id 后有 None）的调用方都会静默毁掉配置。
    bare_null = await _patch(client, h, pid, plan_id,
                             {"description": "带了裸 null", "resource_pool_id": None})
    assert bare_null.status_code == 200, bare_null.text
    assert bare_null.json()["resource_pool_id"] == "f2-pool", (
        f"裸 null 被当成清空了：{bare_null.json()['resource_pool_id']!r}"
        "（哨兵退化的形状：只有 resource_pool_set=true 才允许把这一格写掉）")
    d = await _detail(client, h, pid, plan_id)
    assert d["resource_pool_id"] == "f2-pool", f"库里这一格被裸 null 抹掉了：{d!r}"


# ═══════════════ K 腿：只有真动这一格时才要求 resource:pool:read ═══════════════

async def test_k_binding_requires_the_pool_read_perm(client, session, make_user) -> None:
    """只有本次真动这一格才要求 `resource:pool:read`：动它 → 403 且 `details.perm`
    是那一格；不动它（只改描述）→ 200，不因为缺这个位而 403。

    事实一：MEMBER/PROJECT_ADMIN 之外，还有一个「有 `testplan:plan:update` 但没有
    `resource:pool:read`」的现实身份 = 自定义角色（内置四档做不到：MEMBER 的位集是裸
    `*` + 三把 deny，`iam/roles.py:14`，池读位天然在内）。
    事实二：把 `ctx.require("resource:pool:read")` 无条件放在 `plan_update` 里
    （变异 M：不在 `if payload.resource_pool_set` 之内），这段身体的第二半（只改描述
    不带池）会 403 —— 有 `testplan:plan:update` 却改不了计划描述，门就过宽了。
    """
    from app.modules.iam.models import CustomRole, ProjectMember
    from app.modules.iam.project_services import role_by_code

    boss, h = await make_user("r6k-boss", admin=True)
    worker, hw = await make_user("r6k-worker")
    pid = await _proj(client, h, "R6K")
    plan_id = await _plan_create(client, h, pid, "K计划")
    await _pool_seed(session, pool_id="k-pool", pid=pid, name="甲池")

    # 自定义角色 = MEMBER 位集 + 一条显式 deny `-resource:pool:read`。为什么不能「摘掉」
    # 字面量：MEMBER 的位集是 `["*", "-*:delete", ...]`，那条裸 `*` 会再次盖住
    # resource:pool:read——摘掉 `resource:pool:read` 那一行，`*` 照样放它进来
    # （match_perm 对 `*` 本就恒真）。必须用 deny 项（match_perm 先判 `-` 前缀，deny
    # 优先）：实测 `resource:pool:read ⇒ False`、`testplan:plan:update ⇒ True`，写位没被误伤。
    perms = [*role_by_code("MEMBER")["perms"], "-resource:pool:read"]
    session.add(CustomRole(code="r6-nopool", project_id=pid, name="R6无池",
                           template_code="MEMBER", perms=perms))
    session.add(ProjectMember(project_id=pid, user_id=worker.id, role_code="r6-nopool"))
    await session.commit()

    # 半部①：动这一格 → 403，details.perm 是那一格。
    got = await _patch(client, hw, pid, plan_id,
                       {"resource_pool_set": True, "resource_pool_id": "k-pool"})
    assert got.status_code == 403, f"缺 resource:pool:read 却绑上池了：{got.text}"
    assert got.json()["details"]["perm"] == "resource:pool:read", (
        f"缺的位名不是那一格：{got.json().get('details')}")

    # 半部②：不动这一格（只改描述）→ 200。若条件性 require 被挪到哨兵外（变异 M），
    # 这句会 403，把「有 testplan:plan:update 的成员改不了描述」的错误形状钉进来。
    ok = await _patch(client, hw, pid, plan_id, {"description": "只改描述"})
    assert ok.status_code == 200, (
        f"没动池的 PATCH 却因为缺 resource:pool:read 403 了（条件性 require 没生效）：{ok.text}")
    d = await _detail(client, hw, pid, plan_id)
    assert d["description"] == "只改描述", f"描述没改成：{d!r}"


# ═══════════════════ Task 3：plan_execute 投递前的 _verify_pool（B/C/E/I/J）═══════════════════
#
# 被验的投递侧：`plan_execute` 在归档门之后、`_plan_links()` 之前插入 `_verify_pool` 调用
# （`testplan/services.py`）。校验点这个**位置**一次满足 spec §5.3 三件事——一条不投、一份
# 报告不生、`execution_times` 不加（自 `_plan` 到段 1 那次 commit 在同一条事务里，中途 raise
# 什么都留不下）——外加两件：**零关联计划**配了坏池照样 400（腿 I），且**归档永远优先于池**
# （腿 J，顺序是设计不是巧合）。
#
# 池行直插用文件头那份 `_pool_seed`（不 import platform_ops 的理由见文件头「手法」）。
# 建厂全走真 HTTP；执行侧因为本刀要的是「投递前那道门」，不需要任何真实关联/真 run ——
# 零关联计划正是最干净的形状（腿 I 直接用它）。

async def _execute(client, h, pid: str, plan_id: str) -> object:
    return await client.post(_BASE + f"/plans/{plan_id}/execute",
                             json={"project_id": pid, "plan_id": plan_id}, headers=h)


async def _pool_state_from_db(session, plan_id: str) -> dict:
    """计划行三样的**库内**取证（本刀把「报告容器没生出来」钉在库里，而不是 HTTP 回执上）。

    为什么用同一把 session 就能取证：`_verify_pool` 在**任何写入之前**抛穿（校验点先于
    段 1 那唯一一次 commit），所以「execution_times==0 / 当前报告仍 NULL / 报告 0 行」
    读出来就是事前事实；若不校验（变异态）则容器行会被那次 commit 落进库、同一把 session
    commit 后也能读到。相比 d683 的 `_db_all`：那里要在投递**成功后**读终态，而 HTTP 侧在
    共用连接上留悬挂只读事务时同连接读不出「已 commit」——本刀断的是失败侧，没有那个悬挂。
    """
    row = (await session.execute(text(
        "SELECT current_report_id, execution_times, archived FROM plan_record WHERE id = :pid"
    ), {"pid": plan_id})).first()
    report_count = (await session.execute(text(
        "SELECT COUNT(*) FROM plan_report WHERE plan_id = :pid"
    ), {"pid": plan_id})).scalar_one()
    return {
        "current_report_id": row[0],
        "execution_times": row[1],
        "archived": row[2],
        "report_rows": report_count,
    }


# ═══════════════ B 腿：绑着已删除的池 → 400，且报告容器没生出来 ═══════════════

async def test_b_deleted_pool_blocks_whole_dispatch(client, session, make_user) -> None:
    """绑着一个已被删除的池（行没了）执行 → 400，且三样「没发生」在库里可证：
    报告容器 0 行、`current_report_id` 仍 NULL、`execution_times` 仍 0。

    这条是本任务最值钱的一条：它钉的是「**一份报告都不生**」——校验点必须在 `if links:`
    那次建 `plan_report` 容器**之前**。所以本腿**带了一条关联**（functional_case，人工执行、
    无 run）：若校验点挪进 `if links:` 里面，这条腿会在「报告行多出 1 行 + current_report_id
    被盖 + execution_times=1」上红（brief Step 2 原话：B 先红在「报告容器生出来了」，
    正是本任务要修的东西）。断言先取证三样再断 message，失败信息里带当时的值。
    """
    from app.modules.testplan.models import PlanCaseLink

    boss, h = await make_user("r6b", admin=True)
    pid = await _proj(client, h, "R6B")
    plan_id = await _plan_create(client, h, pid, "B计划")
    # functional_case 是计划内人工执行、无 run 行（_PLAN_RUN_SERVICES 查不到 → 跳过分支），
    # 但段 1 照样给它建队列行、这次投递照样建报告容器 —— 用它让「坏池还是生出了容器」这件
    # 事变得可观测（零关联时容器本来就该不生，那座桥测丢了）。
    session.add(PlanCaseLink(id="lk-b-fn", project_id=pid, plan_id=plan_id,
                             subject_type="functional_case", subject_id="fn-b",
                             subject_name="功能用例B",
                             # 这格不参与 `_plan_links` 的排序（排序键是 PlanCaseLink.id 升序，
                             # services.py 的 `_plan_links`），填 9 只为显式造出一个非默认值；
                             # 本腿只在乎「关联存在使得容器会被建出来」，不读排序结果。
                             sort_order=9))
    await session.commit()
    # 先直插池再绑，然后把行删掉（模拟 resource_pool_delete 的裸 db.delete：不会回头清
    # plan_record.resource_pool_id，见 spec §5.3 的「行删不清指针」段）。
    await _pool_seed(session, pool_id="b-gone-pool", pid=pid, name="将被删的池")
    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "b-gone-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"
    await session.execute(text("DELETE FROM resource_pool WHERE id = :pid"),
                          {"pid": "b-gone-pool"})
    await session.commit()

    # 执行前取证三样。
    before = await _pool_state_from_db(session, plan_id)
    r = await _execute(client, h, pid, plan_id)

    # 先断「没发生」三样（brief 原话：B 先红在「报告容器生出来了」），再断 message。
    after = await _pool_state_from_db(session, plan_id)
    assert after["current_report_id"] is None, (
        f"current_report_id 被盖了值（报告容器生出来了）：before={before!r} after={after!r}")
    assert after["execution_times"] == 0, (
        f"execution_times 被 +1 了（这一次投递算了执行次数）：before={before!r} after={after!r}")
    assert after["report_rows"] == 0, (
        f"plan_report 多了行（坏池还是给了一次投递一份容器）：before={before!r} after={after!r}")

    assert r.status_code == 400, f"绑着已删除的池没被 400 挡下：{r.text}"
    assert r.json()["message"] == "计划绑定的资源池已被删除，请重新选择", (
        f"message 与投递侧指针悬空那句不符：{r.json()['message']!r}")


# ═══════════════ C 腿：绑着已停用的池 → 400，且话里点名停用并带池名 ═══════════════

async def test_c_disabled_pool_blocks_dispatch_with_disabled_message(
    client, session, make_user,
) -> None:
    """`enabled=false` 的池 → 400，且 message 与 B **不同**——点名是「停用」并带池名。

    先绑上一个**启用中**的池，再把它 `enabled=false`（直插 DB 模拟在资源池页停用——这是
    「绑了之后被停用」的现实形状）；Task 2 写入口那道 `_pool_ref` 会把「绑一个已停用的池」
    拦在绑定时，所以本腿**只能**绑了再停，绑已停用的池反而造不出投递侧的形状。

    这句话是 `_pool_ref` 里 `select(RESOURCE_POOL)` 取 enabled 后自己判来的（不把「不存在」
    与「已停用」压成一个答案）。若 `_verify_pool` 丢了 enabled 半句（变异 3），这条红在
    message 变成「已被删除」或直接 200 上。
    """
    boss, h = await make_user("r6c", admin=True)
    pid = await _proj(client, h, "R6C")
    plan_id = await _plan_create(client, h, pid, "C计划")
    await _pool_seed(session, pool_id="c-pool", pid=pid, name="丙池", enabled=True)

    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "c-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"
    # 绑好之后在资源池页停用它（直插——HTTP 的停用端点不在本刀范围，且走它是别的域的活）。
    await session.execute(text("UPDATE resource_pool SET enabled = 0 WHERE id = :pid"),
                          {"pid": "c-pool"})
    await session.commit()

    r = await _execute(client, h, pid, plan_id)
    assert r.status_code == 400, f"绑着已停用的池没被 400 挡下：{r.text}"
    assert "停用" in r.json()["message"] and "丙池" in r.json()["message"], (
        f"message 没点名停用 + 池名：{r.json()['message']!r}")
    assert r.json()["message"] != "计划绑定的资源池已被删除，请重新选择", (
        "「已停用」被答成了「已被删除」= enabled 半句判定丢了")


# ═══════════════ E 腿：执行人缺 resource:pool:read → 403 且 details.perm 是那一格 ═══════════════

async def test_e_executor_without_pool_read_gets_403_on_details_perm(
    client, session, make_user,
) -> None:
    """执行人没有 `resource:pool:read` → 403，且 `details.perm` **就是那一格**。

    **为什么只用自定义角色**：内置四档角色永远撞不到这条 —— MEMBER 的位集是
    `["*", "-*:delete", "-*:manage", "-system:*", "-agent:full:*"]`（`iam/roles.py:14`），
    那条裸 `*` 天然含 `resource:pool:read`；READONLY 又没有 `testplan:plan:execute`。
    拿内置角色测出来的「已覆盖」是假的。
    **为什么只能在 MEMBER 位集后追加 `-resource:pool:read`（deny 优先）**：`match_perm`
    对 `-` 前缀先判 deny（`core/permissions.py:9`），所以这条 deny 在 `*` 之前把这一格拦下。
    「从 MEMBER 位集里摘掉 `resource:pool:read`」是空操作 —— 那个字面量根本不在位集里，
    摘完 `match_perm(..., "resource:pool:read")` 仍为 True（Task 2 腿 K 就是这么红的）。
    若实现漏了 `ctx.require("resource:pool:read")`，这条红在 400/200 上；若带的是**别的位**
    （如直接复用 `plan_execute` 的 `testplan:plan:execute`），这条**照实报告那个位是什么**，
    不往 `perms` 里加东西把它糊到通过。本腿零关联即可（要的是投递前那道门，不是执行链）。

    —— 判据只有 `details.perm` 那一格。若回来的是别的位，改这里就是自欺。
    """
    from app.modules.iam.models import CustomRole, ProjectMember
    from app.modules.iam.project_services import role_by_code

    boss, h = await make_user("r6e-boss", admin=True)
    worker, hw = await make_user("r6e-worker")
    pid = await _proj(client, h, "R6E")
    plan_id = await _plan_create(client, h, pid, "E计划")
    await _pool_seed(session, pool_id="e-pool", pid=pid, name="戊池")

    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "e-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"

    # 自定义角色：MEMBER 位集（含裸 `*`）+ 一条显式 deny `-resource:pool:read`。
    perms = [*role_by_code("MEMBER")["perms"], "-resource:pool:read"]
    session.add(CustomRole(code="r6-no-pool-read", project_id=pid, name="R6无池读",
                           template_code="MEMBER", perms=perms))
    session.add(ProjectMember(project_id=pid, user_id=worker.id, role_code="r6-no-pool-read"))
    await session.commit()

    r = await _execute(client, hw, pid, plan_id)
    assert r.status_code == 403, f"缺 resource:pool:read 却放行了：{r.text}"
    assert r.json()["details"]["perm"] == "resource:pool:read", (
        f"缺的位名不是那一格，照实报告：{r.json().get('details')}")


# ═══════════════ I 腿：零关联计划 + 坏池 → 仍然 400 ═══════════════

async def test_i_zero_link_plan_with_bad_pool_still_400(client, session, make_user) -> None:
    """零关联计划 + 坏池 → **仍然 400**，不是 200/`submitted=0`。

    若校验被挪进 `if links:` 里面（变异 1），零关联计划根本不进那个分支，坏池被说成
    「跑完了，只是没东西跑」—— 200/`submitted=0`。这条钉的就是「坏配置不许悄悄成功」。
    """
    boss, h = await make_user("r6i", admin=True)
    pid = await _proj(client, h, "R6I")
    plan_id = await _plan_create(client, h, pid, "I计划")  # 零关联
    await _pool_seed(session, pool_id="i-bad-pool", pid=pid, name="将删的池")
    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "i-bad-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"
    await session.execute(text("DELETE FROM resource_pool WHERE id = :pid"),
                          {"pid": "i-bad-pool"})
    await session.commit()

    r = await _execute(client, h, pid, plan_id)
    assert r.status_code == 400, f"零关联 + 坏池没被挡：{r.text}"
    assert r.json()["message"] == "计划绑定的资源池已被删除，请重新选择", (
        f"message 与投递侧指针悬空那句不符：{r.json()['message']!r}")
    after = await _pool_state_from_db(session, plan_id)
    assert after["report_rows"] == 0 and after["execution_times"] == 0, (
        f"坏池还是留下证据了：{after!r}")


# ═══════════════ J 腿：归档 + 坏池 → 409（归档优先于池）═══════════════

async def test_j_archived_plan_409_wins_over_bad_pool(client, session, make_user) -> None:
    """归档 + 坏池同时成立 → **409**（归档那句赢），不是 400。

    归档是终态、不是配置能修的，那条 409 已有裁决钉着。校验点摆在归档门**之后**正是为此，
    顺序是设计不是巧合 —— 挪到归档门之前（变异 2）会把坏池的 400 顶到归档的 409 前面，
    这条红在状态码是 400 上。
    """
    boss, h = await make_user("r6j", admin=True)
    pid = await _proj(client, h, "R6J")
    plan_id = await _plan_create(client, h, pid, "J计划")
    await _pool_seed(session, pool_id="j-bad-pool", pid=pid, name="将删的池")
    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "j-bad-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"
    await session.execute(text("DELETE FROM resource_pool WHERE id = :pid"),
                          {"pid": "j-bad-pool"})
    await session.commit()

    arch = await client.post(_BASE + f"/plans/{plan_id}/archive",
                             json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert arch.status_code == 200, f"前置：先归档：{arch.text}"

    r = await _execute(client, h, pid, plan_id)
    assert r.status_code == 409, f"归档优先没生效（拿到 {r.status_code}）：{r.text}"
    assert "归档" in r.json()["message"], f"409 的 message 没点名归档：{r.json()['message']!r}"


# ═══════════════ K′ 腿（复审补）：缺 pool 读权 + 池已删 → 403 赢，且不泄池删除性 ═══════════════

async def test_k_missing_pool_read_wins_over_deleted_pool_403(
    client, session, make_user,
) -> None:
    """执行人既缺 `resource:pool:read`、池又已被删 → **403**（perm 优先于坏池的 400）。

    **为什么是 403 赢而不是 400**：`ctx.require("resource:pool:read")` 跑在 `_verify_pool`
    之前（services.py 调用点先权限门后校验）。设计 §5.3 三格并列、没钉叠加胜负；本卡**裁定**
    取安全侧——一个看不见池的人不该从错误信息里读出「计划绑定的资源池已被删除」这句（那等于
    把「池被删了」的存在性泄露给无读权的人）。**别写成设计规定的**：这是本卡的选型，不是 Spec。

    由此真正在守的事：制裁的是 **403 的 message 里没有「已被删除」那句**。若实现把顺序倒过来
    （先 `_verify_pool` 后 `ctx.require`），这条会在 message 泄露上红；若漏了权限门，这条红在
    status=400 上。`details.perm` 是契约字段，必须是 `resource:pool:read` 那一格。
    """
    from app.modules.iam.models import CustomRole, ProjectMember
    from app.modules.iam.project_services import role_by_code

    boss, h = await make_user("r6k2-boss", admin=True)
    worker, hw = await make_user("r6k2-worker")
    pid = await _proj(client, h, "R6K2")
    plan_id = await _plan_create(client, h, pid, "K2计划")
    await _pool_seed(session, pool_id="k2-pool", pid=pid, name="将删的池")
    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "k2-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"

    # 自定义角色：MEMBER 位集（含裸 `*`）+ 显式 deny `-resource:pool:read`（同 E 腿的造法，
    # deny 优先于 `*`；理由逐字写在 E 腿表头）。
    perms = [*role_by_code("MEMBER")["perms"], "-resource:pool:read"]
    session.add(CustomRole(code="r6-k2-no-pool-read", project_id=pid, name="R6K2无池读",
                           template_code="MEMBER", perms=perms))
    session.add(ProjectMember(project_id=pid, user_id=worker.id, role_code="r6-k2-no-pool-read"))
    await session.commit()

    # 池在绑上之后被删（与 B/I 同形状：裸 db.delete 不清指针）——叠加态：缺读权 + 坏池。
    await session.execute(text("DELETE FROM resource_pool WHERE id = :pid"), {"pid": "k2-pool"})
    await session.commit()

    r = await _execute(client, hw, pid, plan_id)
    assert r.status_code == 403, f"缺 resource:pool:read + 坏池，先该 403（拿到 {r.status_code}）：{r.text}"
    assert r.json()["details"]["perm"] == "resource:pool:read", (
        f"缺的位名不是那一格，照实报告：{r.json().get('details')}")
    assert "已被删除" not in r.json()["message"], (
        "403 的 message 把「池被删了」泄给了无读权的人："
        f"{r.json()['message']!r}")


# ═══════════════════ Task 4：run_info 快照带 id + 名字（G / null 两条腿）═══════════════════
#
# 被验的写侧：`_run_info_snapshot(resource_pool_id, resource_pool_name)` 两个新参，`plan_execute`
# 把 Task 3 `_verify_pool` 的返回值传进去（services.py 那格从 `await _verify_pool(...)` 改
# `pool = await _verify_pool(...)`，再把两格传进 `_run_info_snapshot(pool...)`）。被验的读侧：
# `_report_out` 从 `r.run_info` 取名字——**不许** join `resource_pool` 现查（那是把快照读成
# 实时值，违反报告读路径零现算的判据 2，Step 5 变异自检要杀的形状）。
#
# G 腿与 null 腿都用 functional_case 关联（同 B 腿）：投递仍建容器 + 队列行，run_info 随容器
# 落库；投不投 run 与快照内容无关，省去桩 run 的 monkeypatch。名字断言走 HTTP 读详情
# （`_report_out` 就是详情投影）；快照本体读库（run_info 是 JSON 列，`PlanReportOut` 只出名字
# 不出 id，id 只能在库里看）。


async def _report_detail(client, h, pid: str, report_id: str) -> dict:
    r = await client.get(_BASE + f"/plan-reports/{report_id}",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _report_create(client, h, pid: str, plan_id: str) -> dict:
    r = await client.post(_BASE + f"/plans/{plan_id}/reports",
                          json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _run_info(session, report_id: str) -> dict | None:
    """plan_report 行的 run_info JSON 列（库里重心，不挂 HTTP）。

    asyncmy 直连读 JSON 列回的是**文本串**，这里 `json.loads` 还原成 dict ——
    不还原的话后续断言拿字符串按下标取键会先炸成 `TypeError`，把「键缺失」的
    `KeyError` 盖住。这与 ORM JSON 类型的身影无关，本文件其余 helper 都走 raw text()。
    """
    import json

    row = (await session.execute(text(
        "SELECT run_info FROM plan_report WHERE id = :rid"
    ), {"rid": report_id})).first()
    return None if row[0] is None else json.loads(row[0])


# ═══════════════ G 腿：快照带 id + 名字，改名不回头动历史报告 ═══════════════

async def test_g_snapshot_carries_pool_id_and_name_renaming_does_not_chase(
    client, session, make_user,
) -> None:
    """投递成功 → `plan_report.run_info` 里 `resource_pool_id` / `resource_pool_name`
    都是**投递那一刻**的值；随后把池改名 → 重新读那份报告 → 名字**仍是旧的那个**。

    这就是 design §5.4「快照必须能脱离原表说话」（design §2 反目标）：报告说「这一批跑在
    哪个池」用的是当时盖进快照的名字，不是实时 join `resource_pool`。若 `_report_out`
    为了拿名字去 join 池表现查（变异 M，外显 = Step 5 的变异自检），改名后读详情会带出
    新名字，本条红在「名字变了」。快照不追名的先例是明细行的 `subject_name`。
    """
    from app.modules.testplan.models import PlanCaseLink

    boss, h = await make_user("r6g", admin=True)
    pid = await _proj(client, h, "R6G")
    plan_id = await _plan_create(client, h, pid, "G计划")
    await _pool_seed(session, pool_id="g-pool", pid=pid, name="甲池")
    bind = await _patch(client, h, pid, plan_id,
                        {"resource_pool_set": True, "resource_pool_id": "g-pool"})
    assert bind.status_code == 200, f"前置：先把池绑上：{bind.text}"

    session.add(PlanCaseLink(id="lk-g-fn", project_id=pid, plan_id=plan_id,
                             subject_type="functional_case", subject_id="fn-g",
                             subject_name="功能用例G", sort_order=9))
    await session.commit()

    ex = await _execute(client, h, pid, plan_id)
    assert ex.status_code == 200, ex.text
    rid = ex.json()["report_id"]
    assert rid is not None, f"投递没建容器：{ex.text}"

    # 快照本体（库里 JSON 列）：id 与名字都是投递那一刻的值。
    snap = await _run_info(session, rid)
    assert snap is not None, f"容器报告的 run_info 恒 NULL？report_id={rid}"
    assert snap["resource_pool_name"] == "甲池", f"快照没盖池名字：{snap!r}"
    assert snap["resource_pool_id"] == "g-pool", f"快照没盖池 id：{snap!r}"

    # 详情出参：`resource_pool_name` 键在、值是投递时那份名字（`_report_out` 的活）。
    d = await _report_detail(client, h, pid, rid)
    assert "resource_pool_name" in d, f"详情漏了 resource_pool_name 键：{sorted(d)}"
    assert d["resource_pool_name"] == "甲池", f"详情出参名字不是投递时的：{d['resource_pool_name']!r}"

    # 改名 → 库里池行已是新名字，报告快照仍是旧的（不追名）。
    await session.execute(text("UPDATE resource_pool SET name = :n WHERE id = :pid"),
                          {"n": "改名后的池", "pid": "g-pool"})
    await session.commit()

    d2 = await _report_detail(client, h, pid, rid)
    assert d2["resource_pool_name"] == "甲池", (
        f"改名后报告追了实时池名（快照被读成实时值）：{d2['resource_pool_name']!r}"
        "（变异 M：`_report_out` join 池表现查 = 快照不脱原表）")


# ═══════════════ null 腿：没选池 → 名字 None 且键在（两类报告） ═══════════════

async def test_null_no_pool_and_snapshot_report_name_is_none_with_key_present(
    client, session, make_user,
) -> None:
    """两类报告上 `resource_pool_name` 都是 **None 且键在**，不是键缺失。

    - 没选池的投递（容器类报告）：run_info 两格都 null；
    - 事后快照报告（`plan_report_create` 建的那类）：`run_info` **整列 NULL**
      （models.py:450-453 的两类行区分位：只有投递路径会写 run_info），名字读出来同样 None。
    **为什么不是「键缺失」**：`_dump` 是裸 `model_dump()` 无 `exclude_none`
    （core/service.py:663），可空字段永远序列化成 null 而不是消失；D683 已把
    「键在、值为 null」钉成快照报告的正确形状（test_d183_plan_reports.py:259-263）。
    键缺失 = 前端画 undefined；值非 null = 没选池却谎称跑在某个池上，两种都拦。
    """
    from app.modules.testplan.models import PlanCaseLink

    boss, h = await make_user("r6null", admin=True)
    pid = await _proj(client, h, "R6N")
    plan_id = await _plan_create(client, h, pid, "N计划")  # 不绑池
    session.add(PlanCaseLink(id="lk-n-fn", project_id=pid, plan_id=plan_id,
                             subject_type="functional_case", subject_id="fn-n",
                             subject_name="功能用例N", sort_order=9))
    await session.commit()

    # 容器类：没选池的投递 → run_info 两格 null + 出参键在、值 None。
    ex = await _execute(client, h, pid, plan_id)
    assert ex.status_code == 200, ex.text
    rid = ex.json()["report_id"]
    snap = await _run_info(session, rid)
    assert snap["resource_pool_id"] is None and snap["resource_pool_name"] is None, (
        f"没绑池的投递快照不该有真值：{snap!r}")
    d = await _report_detail(client, h, pid, rid)
    assert "resource_pool_name" in d and d["resource_pool_name"] is None, (
        f"没选池的容器报告出参该是『键在、值 None』：{d.get('resource_pool_name')!r}")

    # 事后快照类：`plan_report_create` 的 `PlanReport(...)` 不写 run_info → 整列 NULL → 名字
    # 照样 None 且键在。读侧必须容 NULL（`(r.run_info or {}).get(...)`，不是对 None 下标）。
    rep = await _report_create(client, h, pid, plan_id)
    assert rep["id"], f"快照报告没生成：{rep}"
    d2 = await _report_detail(client, h, pid, rep["id"])
    assert "resource_pool_name" in d2 and d2["resource_pool_name"] is None, (
        f"快照报告的 resource_pool_name 该是『键在、值 None』：{d2.get('resource_pool_name')!r}"
        "（run_info 整列 NULL，读侧必须容 NULL，不能对 None 下标）")

