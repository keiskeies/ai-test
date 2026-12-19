"""D337：权限位「代码里的 key == 界面上勾得到的 key」（行为侧）。

审计事实（MeterSphere v2.10）：权限字典单源，UI 与拦截器读同一张表；我们的等价物是
`REGISTRY.perm_points()`（装饰器 perm → `role_perm_tree` 出树 → `registry_sync` 落库 →
前端 `can(perms, …)`）。因此**不在树上的 key 是死 key**：角色编辑器里勾不到，内置模板
靠 `*` 通配兜住所以一直看不出来，自定义角色永远拿不到那一项能力，一旦被拒还回一个
界面上根本不存在的权限名。

实测揪出的两处（都由 `test_d337_perm_key_parity` 的静态门逮到；filelib 那处正则扫描
看不见——它住手写 router，不在 `@service` 装饰的函数里）：

① `taskcenter/services.py::task_rerun` 装饰器 `perm="task:center:run"`、体内却
   `ctx.require("task:center:rerun")`。修法取「两处同一个词 = task:center:run」，不开新位：
   装饰器位、`role_perm_tree`、前端 `taskCenter.tsx:55` 的按钮门三处已经都是 run；真正的
   执行能力在派发目标身上（`scenario_run`/`ui_case_run`/`adb_case_run` 各自 require 自己
   域的 run 位），所以这行不需要第二把新钥匙——同域的 `task_stop` 就是这个形状。

② `filelib/routes.py::upload_file` require `file:file:create`，而这一位没有任何 `@service`
   声明（multipart 上传走不了注册表投影）。这**不是**多余的钥匙：前端 `pages/files.tsx:126`
   就用它决定上传按钮可见。所以按 `agent/routes.py::_register_full_mode_perm` 的先例把
   这一位注册进注册表（http=None + tool=False）。反向修法——把 require 改成树上已有的
   `file:file:update`——是扩权：那会让「能改文件名」的人自动获得「能往仓库塞文件」。

本文件只钉**行为**（真自定义角色 + 真 JWT 过 build_ctx→resolver→ctx.require），不自造
ctx.perms：内置角色全是通配，照不出死 key，所以全部用自定义角色。

配对账：
- `test_d337_perm_key_parity`：静态门（后端 require 字面量、装饰器 perm、前端 `can()`
  字面量 ⊆ 权限树），带正对照；
- `test_role_services::test_perm_tree_is_registry_projection` 已把「树叶子 == perm_points」
  钉住，本文件不重复集合相等，只补「新位确实在树上、旧死 key 确实不在」；
- `test_d102_full_mode_gate::test_sync_perm_points_lands_full_bit` 是同法（零迁移入库）的
  先例，本文件照它钉 `file:file:create`。
"""
from __future__ import annotations

import ast
from pathlib import Path

from app.core.registry import REGISTRY


async def _boss_project(client, make_user, tag: str) -> tuple[dict, str]:
    boss, h = await make_user("d337boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "D337项目" + tag}, headers=h)
    assert r.status_code == 201, r.text
    return h, r.json()["id"]


async def _custom_role_headers(client, make_user, h_boss, pid: str, tag: str,
                               perms: list[str]) -> dict[str, str]:
    """真自定义角色 → 真成员（照 test_d164 的写法）。"""
    r = await client.post("/api/v1/custom-roles", json={
        "project_id": pid, "name": "D337角色" + tag, "template_code": "READONLY",
        "perms": perms}, headers=h_boss)
    assert r.status_code == 201, r.text
    code = r.json()["code"]
    u, h = await make_user("d337u" + tag)
    r = await client.put(f"/api/v1/projects/{pid}/members/{u.id}",
                         json={"role_code": code}, headers=h_boss)
    assert r.status_code == 200, r.text
    return h


async def _upload(client, h, pid: str, name: str, content: bytes):
    return await client.post("/api/v1/files/upload", data={"project_id": pid, "name": name},
                             files={"file": (name, content, "text/plain")}, headers=h)


def _require_literals_in_fn(fn) -> list[str]:
    """服务函数体内的 ctx.require 字面量（从注册表拿函数、自己定位源码，不手抄行号）。"""
    src = Path(fn.__code__.co_filename).read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    target = None
    for node in ast.walk(tree):
        if isinstance(node, ast.AsyncFunctionDef) and node.name == fn.__name__:
            target = node
            break
    assert target is not None, "注册表里的 handler 在源码里找不到同名函数"
    out: list[str] = []
    for node in ast.walk(target):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and node.func.attr == "require" and node.args
                and isinstance(node.args[0], ast.Constant)):
            out.append(str(node.args[0].value))
    return out


# ───────────── ① 两把钥匙在树上的形状 ─────────────

def test_file_create_perm_is_projected_into_the_tree() -> None:
    """上传位必须在树上——否则自定义角色永远勾不到「上传」。"""
    pts = set(REGISTRY.perm_points())
    assert "file:file:create" in pts, "上传位没进注册表：自定义角色永远拿不到上传能力"
    spec = REGISTRY.get("filelib_create_perm")
    assert spec is not None and spec.perm == "file:file:create", \
        "上传位的权限投影注册项 filelib_create_perm 不在注册表（file_repository_pull 也会占同名位）"
    assert spec.http is None, "注册项不该长出 HTTP 路由（真路由是手写 multipart router）"
    assert spec.tool is False, "注册项不是 Agent 工具，模型永远不该看见它"
    assert spec.name not in {t.name for t in REGISTRY.list_tools(None)}, \
        "注册项漏进工具面 = 模型能选到一个按了必炸的假工具"


def test_task_rerun_requires_exactly_its_own_decorator_perm() -> None:
    """同一把钥匙不许写两个名字（第十一形状：同一个值两端手抄）。

    只钉**调用位置**（ast），不钉「源码里不许出现 `task:center:rerun` 这个词」：本文件与
    `services.py` 的口径注释都要正当提到那个旧名字，用「不许出现」来钉会被自己的解释性注释
    打红（记忆第 25 条，本条测试第一版就被自己的注释打红过一次实证）。调用位置的断言也够：
    旧 key 若复活在 `ctx.require(...)` 里，这条先红。
    """
    spec = REGISTRY.get("task_rerun")
    assert spec is not None
    lits = _require_literals_in_fn(spec.handler)
    assert lits == [spec.perm], (
        f"task_rerun 体内 require 的位应当只有一个且等于装饰器 perm（{spec.perm}），实际：{lits}")
    assert "task:center:rerun" not in lits


# ───────────── ② 真实权限层：自定义角色的三种姿势 ─────────────

async def test_upload_perm_is_not_included_by_update_perm(client, monkeypatch, tmp_path,
                                                          make_user) -> None:
    """能改名 ≠ 能上传——修 ② 时最容易被「顺手改成 file:file:update」抹掉的那条边界。"""
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "files_dir", str(tmp_path / "files"))
    h_boss, pid = await _boss_project(client, make_user, "A")
    h = await _custom_role_headers(client, make_user, h_boss, pid, "noupload",
                                   ["file:file:read", "file:file:update"])
    r = await _upload(client, h, pid, "x.txt", b"x")
    assert r.status_code == 403, r.text
    assert r.json()["details"]["perm"] == "file:file:create", (
        "拒绝时指名的钥匙必须是前端勾选项本身：" + r.text)


async def test_custom_role_with_upload_perm_can_upload(client, monkeypatch, tmp_path,
                                                       make_user) -> None:
    """正向腿：勾了 file:file:create 的角色真能传（否则 ① 的注册只是给死位换了个名字）。"""
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "files_dir", str(tmp_path / "files"))
    h_boss, pid = await _boss_project(client, make_user, "B")
    h = await _custom_role_headers(client, make_user, h_boss, pid, "upload",
                                   ["file:file:read", "file:file:create"])
    r = await _upload(client, h, pid, "ok.txt", b"hello")
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "ok.txt"


async def test_rerun_denial_names_the_key_the_button_is_gated_on(client, make_user) -> None:
    """前端按 `task:center:run` 放按钮，后端必须按同一个词放门。

    修复前这里回的是 `task:center:rerun`——用户拿着这条 403 去角色页找那一项，找不到。
    只钉钥匙，不钉放行后的派发（那是 test_d196 的地盘）。
    """
    h_boss, pid = await _boss_project(client, make_user, "C")
    h = await _custom_role_headers(client, make_user, h_boss, pid, "rerun",
                                   ["task:center:read"])
    r = await client.post("/api/v1/task-center/tasks/nope-337/rerun",
                          json={"project_id": pid, "run_id": "nope-337"}, headers=h)
    assert r.status_code == 403, r.text
    assert r.json()["details"]["perm"] == "task:center:run", (
        "拒绝时报的钥匙必须是权限树里勾得到的那一项：" + r.text)


async def test_both_keys_appear_in_the_role_editor_tree(client, make_user) -> None:
    """出树：勾得到才是真能力（集合相等由 test_role_services 钉，这里只钉这两项）。"""
    h_boss, pid = await _boss_project(client, make_user, "D")
    r = await client.get("/api/v1/role-perm-tree", params={"project_id": pid}, headers=h_boss)
    assert r.status_code == 200, r.text
    leaves = {c["key"] for n in r.json()["nodes"] for c in n["children"]}
    assert "file:file:create" in leaves
    assert "task:center:rerun" not in leaves


async def test_sync_lands_the_new_bit_without_a_migration(session) -> None:
    """零迁移入库（`agent:full:use` 同法）：树上有、库里没有 = 角色页勾了也不生效。"""
    from sqlalchemy import select

    from app.modules.iam.models import PermPoint
    from app.modules.iam.registry_sync import sync_perm_points

    await sync_perm_points(session)
    codes = {r.code for r in (await session.execute(select(PermPoint))).scalars().all()}
    assert "file:file:create" in codes
    assert set(REGISTRY.perm_points()) <= codes, "树上每一位都该在库里"
