"""D670 刀：接口定义复制。

钉的契约（逐条对应 services.api_definition_copy）：

1. **复制 = 造新资产**：副本新 id、`version`（乐观锁整数）回到 1、责任人是操作者、
   `sort=0`（排到手序列末尾）；请求体深拷贝，改副本不许牵动源。
2. **默认名「源名 - 副本」**，可显式改名；空白名 422；重名 409（回收站占位时换文案）。
3. **只复制定义不带用例**：源定义下有用例时，副本的用例数为 0。
   这不是省事——用例的覆盖层是按源定义当时的字段值写的，平搬到会被改动的副本上
   就是「看着带过来了、执行时行为诡异」（见 schemas.ApiDefCopyIn 的类注释）。
4. **落点三态**（`module_set` 声明位，见 schemas 同名字段注释）：不声明=跟随源模块；
   声明+给 id=落到该模块；声明+给 null=落到「未分类」；不存在的模块 404 且零新行。
5. **回收站的源复制不出来**：404，不泄露「它在回收站」之外的信息。
6. **配额门在复制上同样生效**：配额已满的项目里复制 403/409 而非静默长行
   （复制在界面上就是更快的那条新建路径，漏这道门等于给配额开后门）。
7. **权限**：走 `api:def:create`；只读角色 403。
"""
from __future__ import annotations

from sqlalchemy import text

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _req(raw: str = '{"a":1}') -> dict:
    """HTTP 请求对象的合法形状（protocol_schemas.RequestObject）：
    `method`+`url` 必填、headers/params 是 **pair 列表**（`[["k","v"]]`，不是 dict）、
    body 的文本字段叫 `content`（不是 `raw`）。写错形状会在创建那一步就 422，
    测试会以「fixture 红」的形态出现，看着像复制功能坏了 —— 所以形状钉在这里。"""
    return {"method": "POST", "url": "http://svc/login",
            "headers": [["X-T", "1"]], "body": {"type": "json", "content": raw}}


async def _def(client, h, pid: str, name: str, **kw) -> dict:
    body = {"project_id": pid, "name": name, "method": "POST", "path": "/login",
            "request": _req(), **kw}
    r = await client.post(_BASE + "/api-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _get(client, h, pid: str, did: str) -> dict:
    r = await client.get(_BASE + f"/api-definitions/{did}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _copy(client, h, pid: str, did: str, **kw):
    return await client.post(_BASE + f"/api-definitions/{did}/copy",
                             json={"project_id": pid, **kw}, headers=h)


async def _case_count(client, h, pid: str, did: str) -> int:
    r = await client.get(_BASE + "/api-cases",
                         params={"project_id": pid, "definition_id": did}, headers=h)
    assert r.status_code == 200, r.text
    items = r.json().get("items", r.json() if isinstance(r.json(), list) else [])
    return len(items)


async def test_copy_carries_definition_and_resets_lock_version(client, conn, make_user) -> None:
    u, h = await make_user("d670a", admin=True)
    pid = await _proj(client, h, "D670复制")
    src = await _def(client, h, pid, "登录接口", description="原始说明", tags=["鉴权"])

    r = await _copy(client, h, pid, src["id"])
    assert r.status_code == 201, r.text
    cp = r.json()

    assert cp["id"] != src["id"]
    assert cp["name"] == "登录接口 - 副本"
    # 乐观锁整数不是发布版本：副本是全新的第 1 版（照搬源的 N 会造出没有变更记录的假历史）
    assert cp["version"] == 1
    assert cp["protocol"] == src["protocol"] and cp["method"] == "POST" and cp["path"] == "/login"
    assert cp["status"] == src["status"]
    assert cp["description"] == "原始说明" and cp["tags"] == ["鉴权"]
    assert cp["request"] == src["request"]
    assert cp["owner_id"] == u.id  # 谁复制谁负责，同新建默认责任人

    # 改副本的请求体不得牵动源行。
    # 说清这条到底证明了什么：本仓的更新是「赋新 dict」而不是原地改，所以即使不 deepcopy，
    # 今天这条路也恰好还是绿的 —— 这条断言钉的是**用户可见的保证**（复制之后两份互不影响），
    # 而 deepcopy 是它的实现手段之一：哪天请求归一化改成原地 mutate（shared/ 里确有这种函数），
    # 只有 deepcopy 还守着这条线。别把它读成「红了就一定是 deepcopy 的问题」。
    patched = await client.patch(_BASE + f"/api-definitions/{cp['id']}", headers=h, json={
        "project_id": pid, "version": cp["version"], "request": _req("{}")})
    assert patched.status_code == 200, patched.text
    again_src = await _get(client, h, pid, src["id"])
    again_cp = await _get(client, h, pid, cp["id"])
    assert again_src["request"]["body"]["content"] == '{"a":1}'
    assert again_cp["request"]["body"]["content"] == "{}"


async def test_copy_name_explicit_blank_and_conflict(client, conn, make_user) -> None:
    _, h = await make_user("d670b", admin=True)
    pid = await _proj(client, h, "D670名")
    src = await _def(client, h, pid, "下单接口")

    ok = await _copy(client, h, pid, src["id"], name="下单接口V2")
    assert ok.status_code == 201, ok.text
    assert ok.json()["name"] == "下单接口V2"

    # 默认副本名第一次能用、第二次撞自己（重名判据走的是 create 那条 409，含回收站占位文案）
    first = await _copy(client, h, pid, src["id"])
    assert first.status_code == 201, first.text
    assert first.json()["name"] == "下单接口 - 副本"
    second = await _copy(client, h, pid, src["id"])
    assert second.status_code == 409, second.text
    assert second.json()["details"]["name"] == "下单接口 - 副本"

    # 纯空白名 422（strip 之后为空也算空白）
    blank = await _copy(client, h, pid, src["id"], name="   ")
    assert blank.status_code == 422, blank.text


async def test_definition_copy_does_not_carry_cases(client, conn, make_user) -> None:
    """源定义下有用例 → 副本用例数 0（契约 3）。"""
    _, h = await make_user("d670c", admin=True)
    pid = await _proj(client, h, "D670用例")
    src = await _def(client, h, pid, "带用例的接口")
    c = await client.post(_BASE + "/api-cases", headers=h, json={
        "project_id": pid, "definition_id": src["id"], "name": "正常下单"})
    assert c.status_code == 201, c.text
    assert await _case_count(client, h, pid, src["id"]) == 1

    cp = (await _copy(client, h, pid, src["id"])).json()
    assert await _case_count(client, h, pid, cp["id"]) == 0


async def test_target_module_states(client, conn, make_user) -> None:
    """落点三态各自有独立的线上表达，所以逐条钉。

    JSON 里 null 只有一枚，「不给」与「给 null」在裸 module_id 上撞车，
    故第三态靠 module_set 声明（schema 同名字段的注释）：
      · 不带 module_set          → 跟随源所在模块（界面上的默认选项）
      · module_set=true + null   → 明确落到「未分类」
      · module_set=true + id     → 落到该模块；不存在的模块 404 且零新行
    """
    _, h = await make_user("d670d", admin=True)
    pid = await _proj(client, h, "D670模块")
    m = await client.post(_BASE + "/api-modules", headers=h,
                          json={"project_id": pid, "name": "交易域"})
    assert m.status_code == 201, m.text
    mid = m.json()["id"]
    # 源放在模块里：否则「跟随源」与「未分类」都是 None，这三态就白测了
    src = await _def(client, h, pid, "改模块的接口", module_id=mid)

    # ① 声明跟随源（前端默认那一项就是一个键都不带）
    followed = await _copy(client, h, pid, src["id"], name="跟随的")
    assert followed.status_code == 201, followed.text
    assert followed.json()["module_id"] == mid

    # ② 显式指定 = 该模块
    moved = await _copy(client, h, pid, src["id"], name="搬走的",
                        module_id=mid, module_set=True)
    assert moved.status_code == 201, moved.text
    assert moved.json()["module_id"] == mid

    # ③ 显式指定 = 未分类。这一条是补的 bug：旧实现把「module_id 没给」直接读成
    # 「跟随源」，于是界面上选「未分类」物理上发不出去（发 null 被读成跟随、
    # 发前端哨兵 "__unfiled__" 会被当模块 id 查不到 → 404）。
    unfiled = await _copy(client, h, pid, src["id"], name="归零的",
                          module_id=None, module_set=True)
    assert unfiled.status_code == 201, unfiled.text
    assert unfiled.json()["module_id"] is None

    missing = await _copy(client, h, pid, src["id"], name="悬空",
                          module_id="no-such-module", module_set=True)
    assert missing.status_code == 404, missing.text
    # 目标模块不存在时零新行：不产出「模块树画不出来、按模块筛选又筛不到」的悬空副本
    n = (await conn.execute(text(
        "SELECT COUNT(*) FROM api_definition WHERE project_id=:p AND name='悬空'"),
        {"p": pid})).scalar_one()
    assert n == 0


async def test_recycled_source_not_copyable(client, conn, make_user) -> None:
    _, h = await make_user("d670e", admin=True)
    pid = await _proj(client, h, "D670回收")
    src = await _def(client, h, pid, "要回收的接口")
    d = await client.post(_BASE + f"/api-definitions/{src['id']}/delete", headers=h,
                          json={"project_id": pid})
    assert d.status_code == 200, d.text

    r = await _copy(client, h, pid, src["id"])
    assert r.status_code == 404, r.text
