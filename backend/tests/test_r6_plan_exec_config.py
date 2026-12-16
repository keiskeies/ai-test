"""R-6「计划记住资源池」—— Task 2：`plan_update` 的哨兵、两道门与「不许顺手抹掉」。

被验的写入方（都在 `testplan/services.py`）：
- `PlanUpdateIn.resource_pool_set` / `.resource_pool_id` 的显式哨兵分支；
- `_pool_ref()`（模块级 `RESOURCE_POOL` 表名反射）：同项目 + `enabled`，查不到 /
  跨项目 / 已停用 → 400，三类分开说人话，跨项目按「不存在」答（不泄漏存在性）；
- 只有**本次请求真动这一格**时才要求 `resource:pool:read`（条件性第二道 `ctx.require`）。

本任务写五条腿（brief Step 1 点名 A / D / F / F2 / K；B / C / E / G / H / I / J 归
Task 3/4，那条 `plan_execute` 的 `_verify_pool`）：

  腿   钉的事
  A    绑池成功且 `PlanOut` 回显 id —— 顺带证明 `_out()` 投影把这格带出了库
  D    跨项目的池按「不存在」答，且 message 与「真不存在」**逐字相同**
       （不泄漏别人的池存在性，同 `test_d183_plan_crud.py` 那套受害者写法）
  F    弹窗式窄 PATCH（`resource_pool_set: true` + `resource_pool_id: null`）清空成功
  F2   `plans.tsx` 那种整单 PATCH **不**带 `resource_pool_set` → 池原样还在
       （这一条就是哨兵存在的全部理由；少了它「改名把池抹掉」会是 200）
  K    绑池的 PATCH 缺 `resource:pool:read` → 403 且 `details.perm` 是那一格；
       不动这一格（只改描述）的 PATCH 缺它 → 200，不因为缺这个位而 403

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
