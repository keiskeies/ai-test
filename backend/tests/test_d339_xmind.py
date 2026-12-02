"""D339 判据刀（审计 A5）：功能用例 `.xmind` 模板 / 导出 / 导入的 HTTP 面 + 词表单一来源。

翻译层自身的自验在 `backend/_mut339/check_codec.py`（一次性）；这里只钉**接起来之后**才成立的事，
一条判断一条用例：

1. **词表只有一个来源**：`FIELD_TOKENS` 里每个 token 必须能被解析侧认出来（把常量喂进正则，
   而不是把正则的字面量抄进断言）。「加了常量忘了加正则」表现为那个字段被当成步骤——一条会
   静默写坏数据的分叉，textual 断言看不见。
2. **导出→解析回环**：导出的字节再解析回来，name/priority/num/前置/备注/标签/步骤逐项对得上；
   步骤不得同时出现在字段行里（否则往返一次步骤翻倍）。未分类的用例不得被塞进某个模块。
3. **`id:` 只当钥匙**（口径 1）：没写 = 新建并自己发号；命中 = 更新那条；写了但项目里没有 =
   该行报错**而不是**新建一条带该编号的用例。
4. **更新覆盖脑图表征得到的列**（口径 2）：`tag:` 节点没写 = 标签清空（这个格式表征这一列，
   整份脑图就是它那一视图的真相）；而 case_status / owner 格式表征不到，必须原样留着。
5. **全有或全无，且一次给全**（口径 3）：两处错 → 一条 422 里两个 `errors[]`；且**模块也不建**
   （两趟：先定位后写入，不是靠回滚兜）。
5b. **两条轴同屏给全 + 回收站占位 + 落库宽度 + 默认版本**（写完后自抓的三条分叉，见台账 §133）：
   模块轴与用例轴的错必须落在同一条 422；回收只翻 status、槽位还在（`_sibling_name_taken`
   只看正常态），指向回收模块与同级重名两格原本分别落 404 与唯一键 1062/500；单行合法的
   前置/步骤/标签聚合起来会撞 `Text` 的 65535 与 `String(1000)`；脑图新建的用例必须与表单
   新建一样落到 open+latest 的默认版本，否则按版本一筛就凭空消失。
6. **老格式/坏字节明确报错**：只有 `content.xml` 的 XMind 8 → 422 带指路文案，不是 500，
   也不是「导入成功 0 条」这种看着像成功的绿。
7. **权限位**：READONLY 能拿模板/导出，导入 403 且 details.perm 指名。
8. **词表两端不手抄**（第 11 道分叉差集）：前端 `api/functional.ts` 里 xmind 那几条 URL 与
   后端注册的路由**双向**相等，并配一份把前端源码改坏的正对照。
"""

from __future__ import annotations

import json
import pathlib
import re
import uuid
import zipfile
from io import BytesIO
from typing import Any

from app.modules.functional import xmind_codec as xm

_BASE = "/api/v1"
_XMIND = "application/x-xmind"
_ROOT = pathlib.Path(__file__).resolve().parents[2]
_FE_API = _ROOT / "web" / "src" / "api" / "functional.ts"


# ══════════════════ 造文件：测试自己拼 content.json，不走导出侧 ══════════════════
def _topic(title: str, kids: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    t: dict[str, Any] = {"id": str(uuid.uuid4()), "title": title}
    if kids:
        t["children"] = {"attached": kids}
    return t


def _doc(root: dict[str, Any]) -> bytes:
    """一份最小 Zen 文件（sheet 数组 + content.json），不写 theme/缩略图。"""
    sheet = [{"id": "s1", "title": "脑图", "rootTopic": root}]
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("content.json", json.dumps(sheet, ensure_ascii=False))
        zf.writestr("metadata.json", "{}")
    return buf.getvalue()


def _case(name: str, *, prio: str | None = None, num: int | None = None,
          pc: str | None = None, rc: str | None = None, tags: list[str] | None = None,
          steps: list[tuple[str, str]] | None = None) -> dict[str, Any]:
    """按词表拼一个用例节点。

    优先级**只能写成 `tc-P0:名称`**：`tc:P0:名称` 里的 `P0:` 属于名称（正则的优先级段前面
    必须有连字符），照抄 MS 模板的写法才会得到 P0。
    """
    kids: list[dict[str, Any]] = []
    if num is not None:
        kids.append(_topic(f"{xm.TOKEN_ID}:{num}"))
    if pc:
        kids.append(_topic(f"{xm.TOKEN_PRECONDITION}:{pc}"))
    if tags:
        kids.append(_topic(f"{xm.TOKEN_TAG}:{','.join(tags)}"))
    if rc:
        kids.append(_topic(f"{xm.TOKEN_REMARK}:{rc}"))
    for desc, expected in steps or []:
        kids.append(_topic(desc, [_topic(expected)] if expected else None))
    return _topic(f"tc-{prio}:{name}" if prio else f"tc:{name}", kids or None)


def _mind(mods: dict[str, list[dict[str, Any]]], root: str = "用例") -> bytes:
    """`{模块路径: [用例节点]}` → 脑图字节；模块路径用 `/` 分层，`""` = 未分类直接挂根。"""
    tree: dict[str, Any] = {}
    for path, cases in mods.items():
        node = tree
        for seg in [s for s in path.split("/") if s]:
            node = node.setdefault("__m__", {}).setdefault(seg, {})
        node.setdefault("__c__", []).extend(cases)

    def build(name: str, node: dict[str, Any]) -> dict[str, Any]:
        kids = [build(k, v) for k, v in (node.get("__m__") or {}).items()]
        kids += list(node.get("__c__") or [])
        return _topic(name, kids or None)

    return _doc(build(root, tree))


def _doc_xml_only() -> bytes:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("content.xml", "<xmap-content/>")
    return buf.getvalue()


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _module(client, h, pid: str, name: str, parent: str | None = None) -> str:
    r = await client.post(_BASE + "/functional-modules",
                          json={"project_id": pid, "name": name, "parent_id": parent}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case_create(client, h, pid: str, name: str, **over) -> dict:
    body = {"project_id": pid, "name": name}
    body.update(over)
    r = await client.post(_BASE + "/functional-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _detail(client, h, pid: str, case_id: str) -> dict:
    r = await client.get(_BASE + f"/functional-cases/{case_id}",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _cases(client, h, pid: str, keyword: str = "") -> list[dict]:
    r = await client.get(_BASE + "/functional-cases",
                         params={"project_id": pid, "current": 1, "size": 200, "keyword": keyword},
                         headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _tree(client, h, pid: str) -> list[dict]:
    r = await client.get(_BASE + "/functional-modules/tree",
                         params={"project_id": pid, "include_recycled": True}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["tree"]


async def _recycled(client, h, pid: str) -> list[str]:
    """回收站里的模块名——正常树里看不到它们，所以判「有没有偷偷重建一条同名」必须单列取。"""
    r = await client.get(_BASE + "/functional-modules/tree",
                         params={"project_id": pid, "include_recycled": True}, headers=h)
    assert r.status_code == 200, r.text
    return sorted(str(n["name"]) for n in r.json()["recycled"])


def _flat(nodes: list[dict], depth: int = 0) -> dict[str, int]:
    """树 → {模块名: 层级}，用来判「模块建了没有、挂在第几层」。"""
    out: dict[str, int] = {}
    for n in nodes:
        out[str(n["name"])] = depth
        out.update(_flat(n.get("children") or [], depth + 1))
    return out


async def _normal_names(client, h, pid: str) -> dict[str, int]:
    """正常状态模块的 {名字: 层级}——回收站那一列单独走 `recycled`，不在这里。"""
    return _flat(await _tree(client, h, pid))


async def _versions(client, h, pid: str) -> list[dict]:
    r = await client.get(_BASE + "/project-versions",
                         params={"project_id": pid, "current": 1, "size": 50}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _version_create(client, h, pid: str, name: str, *, latest: bool = False) -> str:
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": name, "latest": latest}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _module_delete(client, h, pid: str, module_id: str) -> None:
    r = await client.post(_BASE + f"/functional-modules/{module_id}/delete",
                          json={"project_id": pid, "module_id": module_id}, headers=h)
    assert r.status_code == 200, r.text


async def _export(client, h, pid: str, module_id: str | None = None) -> bytes:
    params = {"project_id": pid}
    if module_id:
        params["module_id"] = module_id
    r = await client.get(_BASE + "/functional-cases/xmind-export", params=params, headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith(_XMIND), r.headers.get("content-type")
    return r.content


async def _import(client, h, pid: str, data: bytes, filename: str = "cases.xmind"):
    return await client.post(_BASE + "/functional-cases/xmind-import",
                             data={"project_id": pid},
                             files={"file": (filename, data, _XMIND)}, headers=h)


# ══════════════════════════ 1. 词表只有一个来源 ══════════════════════════
def test_field_tokens_are_the_regex_single_source() -> None:
    """把常量本身喂进正则：加常量忘加正则 ⇒ 这里红（而不是那个字段被当成步骤）。"""
    assert xm.FIELD_TOKENS == (xm.TOKEN_ID, xm.TOKEN_PRECONDITION, xm.TOKEN_REMARK, xm.TOKEN_TAG)
    for tok in xm.FIELD_TOKENS:
        m = xm._TOKEN_RE.match(f"{tok}:值")
        assert m is not None, f"FIELD_TOKENS 里的 {tok} 解析不出来（正则与常量分叉了）"
        assert m.group(1).lower() == tok
        assert m.group(2) == "值"
    # 词表外的前缀**不得**被认成字段行——否则步骤「step: 说明」会被吃掉。
    assert xm._TOKEN_RE.match("step:说明") is None


def test_exported_field_lines_round_trip_through_the_parser() -> None:
    """`case_titles` 写出的每一行，解析侧必须认得；这是「写/读两端共用一个词表」的行为证据。"""
    case = xm.XmindCase(name="登录成功", priority="P1", num=100012, module_path=("登录",),
                        precondition="已装 App", remark="冒烟必跑", tags=["回归", "核心"],
                        steps=[xm.XmindStep(desc="点登录", expected="进入首页")])
    titles = xm.case_titles(case)
    got: dict[str, str] = {}
    for t in titles:
        m = xm._TOKEN_RE.match(t)
        assert m is not None, f"导出写的字段行解析侧不认：{t!r}"
        got[m.group(1).lower()] = m.group(2)
    assert got == {"id": "100012", "pc": "已装 App", "tag": "回归,核心", "rc": "冒烟必跑"}, got
    # 步骤不在字段行里：它在独立节点上，混进来会让往返一次步骤翻倍。
    assert all("点登录" not in t for t in titles), titles


# ══════════════════════════ 2. 模板 ══════════════════════════
async def test_template_shows_the_vocabulary_but_never_an_id(client, make_user) -> None:
    """模板不是空文件：解析回来后示例用例的四个字段与步骤都要在。

    并且**一条 `id:` 都不许有**——这条是被自己的测试逼出来的。`id:` 是更新钥匙：模板里写
    `id:100001`，用户下载后原样导回就会命中他项目里那条 100001，把真用例整条换成示例内容
    （一份「模板」成了覆盖数据的按钮）；写非整数则模板自己 `parsed.ok is False`。两头都错，
    所以词表演示止于 `tc:`/`pc:`/`rc:`/`tag:`，`id:` 只在导出件里由系统自己写。
    """
    boss, h = await make_user("d339tpl", admin=True)
    pid = await _proj(client, h, "D339TPL")
    r = await client.get(_BASE + "/functional-cases/xmind-template",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith(_XMIND)
    parsed = xm.parse_document(r.content)
    assert parsed.ok, parsed.errors
    assert len(parsed.cases) == 2, [c.name for c in parsed.cases]
    assert [c.num for c in parsed.cases] == [None, None], \
        "模板里出现了 `id:`：原样导回会覆盖用户项目里同编号的真用例"
    demo = next(c for c in parsed.cases if c.name.startswith("示例"))
    assert demo.precondition and demo.remark, demo
    assert demo.tags == ["标签A", "标签B"], demo.tags
    assert [(s.desc, s.expected) for s in demo.steps] == [
        ("步骤一", "步骤一的预期结果（挂在步骤下面）")], demo.steps
    # 模板本身就是「可导入的形状」：模块路径非空，说明 `示例模块` 被当模块而不是用例。
    assert demo.module_path == ("示例模块",), demo.module_path
    assert ("示例模块",) in parsed.module_paths, parsed.module_paths


async def test_template_round_trips_as_two_new_cases(client, make_user) -> None:
    """正对照那一条的正面：下载模板原样导入 ⇒ created=2、updated=0，一条真数据都不碰。

    「模板安全」如果只靠「不含 id:」这一句断言，判的是字节而不是后果。这里真的把下载件灌回
    导入端点：只有 updated=0 才证明模板走不了更新分支。

    正对照实测（`_mut339tpl_drive.py` 给示例用例塞 `num=100001`）：本腿红在 **422「编号 100001
    在本项目不存在」**，不是红在「真用例被覆盖」。差别要说清——假的号命不中任何用例，所以撞的是
    unknown-id 那条拦网；**真正会吃数据的是号命中了**，那条后果不在这里证，由
    `test_import_with_id_updates_that_case_in_place` 证（带真 num 的导入确实把姓名/优先级/前置/
    步骤整条换掉）。两条合起来才是模板不带 id 的完整理由：带假号 ⇒ 模板自己导不进；带真号 ⇒ 删数据。
    """
    boss, h = await make_user("d339tr", admin=True)
    pid = await _proj(client, h, "D339TR")
    r = await client.get(_BASE + "/functional-cases/xmind-template",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    imp = await _import(client, h, pid, r.content)
    assert imp.status_code == 200, imp.text
    assert imp.json()["created"] == 2 and imp.json()["updated"] == 0, imp.json()
    assert sorted(c["name"] for c in await _cases(client, h, pid)) == sorted([
        "删掉我，直接在模块下挂 tc: 节点", "示例：用例名称写在 tc: 后面"])
    # 发号照常：新建的两条各有自己的 num（模板不携带号 ⇒ 不与用户已有号撞）
    assert len({c["num"] for c in await _cases(client, h, pid)}) == 2


# ══════════════════════════ 3. 导出 → 解析回环 ══════════════════════════
async def test_export_reparses_field_by_field(client, make_user) -> None:
    boss, h = await make_user("d339rt", admin=True)
    pid = await _proj(client, h, "D339RT")
    parent = await _module(client, h, pid, "登录")
    child = await _module(client, h, pid, "异常", parent)
    a = await _case_create(client, h, pid, "登录成功", module_id=child, priority="P0",
                           precondition="已装 App", remark="冒烟必跑", tags=["回归", "核心"],
                           steps=[{"desc": "点登录", "expected": "进入首页"},
                                  {"desc": "输错密码", "expected": "提示错误"}])
    await _case_create(client, h, pid, "没模块的用例")  # 未分类：不得被塞进某个模块

    parsed = xm.parse_document(await _export(client, h, pid))
    assert parsed.ok, parsed.errors
    by_name = {c.name: c for c in parsed.cases}
    assert set(by_name) == {"登录成功", "没模块的用例"}, sorted(by_name)
    got = by_name["登录成功"]
    assert (got.priority, got.num, got.module_path) == ("P0", a["num"], ("登录", "异常")), got
    assert (got.precondition, got.remark, got.tags) == ("已装 App", "冒烟必跑", ["回归", "核心"]), got
    assert [(s.desc, s.expected) for s in got.steps] == [
        ("点登录", "进入首页"), ("输错密码", "提示错误")], got
    assert by_name["没模块的用例"].module_path == (), "未分类的用例被挂到了模块上"
    # 行数与步骤数在回环里都不许变（步骤被当字段行重复一遍是最典型的往返坏法）。
    assert len(parsed.cases) == 2
    assert sum(len(c.steps) for c in parsed.cases) == 2, [
        [(s.desc, s.expected) for s in c.steps] for c in parsed.cases]


async def test_export_scopes_to_the_selected_subtree(client, make_user) -> None:
    boss, h = await make_user("d339sub", admin=True)
    pid = await _proj(client, h, "D339SUB")
    keep = await _module(client, h, pid, "留下")
    drop = await _module(client, h, pid, "不要")
    await _case_create(client, h, pid, "子树里的", module_id=keep)
    await _case_create(client, h, pid, "子树外的", module_id=drop)
    parsed = xm.parse_document(await _export(client, h, pid, module_id=keep))
    assert [c.name for c in parsed.cases] == ["子树里的"], [c.name for c in parsed.cases]
    assert parsed.module_paths == [("留下",)], parsed.module_paths


async def test_export_keeps_modules_without_cases(client, make_user) -> None:
    """按模块导出一棵还没挂用例的树：拿到空文件会被当成导出坏了。"""
    boss, h = await make_user("d339empty", admin=True)
    pid = await _proj(client, h, "D339EMPTY")
    parent = await _module(client, h, pid, "规划中")
    await _module(client, h, pid, "还没用例", parent)
    parsed = xm.parse_document(await _export(client, h, pid, module_id=parent))
    assert parsed.cases == []
    assert parsed.ok, parsed.errors
    assert ("规划中",) in parsed.module_paths and ("规划中", "还没用例") in parsed.module_paths


# ══════════════════════════ 4. 导入：`id:` 三态 ══════════════════════════
async def test_import_without_id_creates_and_numbers(client, make_user) -> None:
    boss, h = await make_user("d339new", admin=True)
    pid = await _proj(client, h, "D339NEW")
    r = await _import(client, h, pid, _mind({"支付/退款": [
        _case("退款成功", prio="P0"),
        _case("没写优先级也行"),
    ]}))
    assert r.status_code == 200, r.text
    assert r.json()["created"] == 2 and r.json()["updated"] == 0, r.json()
    rows = {c["name"]: c for c in await _cases(client, h, pid)}
    assert set(rows) == {"退款成功", "没写优先级也行"}, sorted(rows)
    assert rows["退款成功"]["priority"] == "P0", rows["退款成功"]
    assert rows["没写优先级也行"]["priority"] == xm.DEFAULT_PRIORITY
    assert _flat(await _tree(client, h, pid)) == {"支付": 0, "退款": 1}
    assert rows["退款成功"]["module_id"] == rows["没写优先级也行"]["module_id"]


async def test_import_does_not_break_the_numbering_counter(client, make_user) -> None:
    """口径 1 的代价：库里不能出现计数器不认识的 num，否则下一次取号撞唯一键变 500。"""
    boss, h = await make_user("d339seq", admin=True)
    pid = await _proj(client, h, "D339SEQ")
    assert (await _import(client, h, pid, _mind({"": [_case("导入的一条")]}))).status_code == 200
    before = [c["num"] for c in await _cases(client, h, pid)]
    made = await _case_create(client, h, pid, "接口新建的一条")
    assert made["num"] not in before, (made["num"], before)
    again = await _import(client, h, pid, _mind({"": [_case("再导入一条")]}))
    assert again.status_code == 200, again.text
    nums = [c["num"] for c in await _cases(client, h, pid)]
    assert len(nums) == len(set(nums)) == 3, nums


async def test_import_with_id_updates_that_case_in_place(client, make_user) -> None:
    boss, h = await make_user("d339upd", admin=True)
    pid = await _proj(client, h, "D339UPD")
    old = await _module(client, h, pid, "旧模块")
    c = await _case_create(client, h, pid, "原名", module_id=old, priority="P2")
    num = c["num"]
    r = await _import(client, h, pid, _mind({"新模块": [
        _case("改成这样", prio="P0", num=num, pc="改过的前置",
              steps=[("步骤一", "预期一")])]}))
    assert r.status_code == 200, r.text
    assert r.json() == {"created": 0, "updated": 1, "rows": 1, "modules": 1}, r.json()
    got = await _detail(client, h, pid, c["id"])
    assert got["name"] == "改成这样", got
    assert (got["priority"], got["num"]) == ("P0", num), got
    assert got["precondition"] == "改过的前置", got
    assert [s["desc"] for s in got["steps"]] == ["步骤一"], got["steps"]
    assert _flat(await _tree(client, h, pid)) == {"旧模块": 0, "新模块": 0}
    assert got["module_id"] and got["module_id"] != old, "模块轴没跟着脑图走"


async def test_import_update_leaves_columns_the_format_cannot_express(client, make_user) -> None:
    """口径 2：脑图表征不到的列（状态、责任人）必须原样留着；表征得到的那列没写就是清空。"""
    boss, h = await make_user("d339keep", admin=True)
    pid = await _proj(client, h, "D339KEEP")
    c = await _case_create(client, h, pid, "有主有用例状态的用例", case_status="completed",
                           tags=["老标签"], precondition="旧前置", remark="旧备注",
                           steps=[{"desc": "旧步骤", "expected": "旧预期"}])
    # `owner_set: true` 不是笔误多出来的参数，是 D281 的三态开关（不带 = 不改、带 null = 清空）。
    # 第一版夹具漏了它 ⇒ PATCH 返回 200 但 owner 仍是 NULL，于是「导入不该吃掉责任人」这条
    # 断言在**前提就没成立**的情况下红了一次。200 不等于写进去了，所以这里当场把前提钉住。
    m = await client.patch(_BASE + f"/functional-cases/{c['id']}",
                           json={"project_id": pid, "owner_id": boss.id, "owner_set": True},
                           headers=h)
    assert m.status_code == 200, m.text
    before = await _detail(client, h, pid, c["id"])
    num = before["num"]
    assert num is not None and before["owner_id"] == boss.id, \
        "导入前责任人就没设上：这条测试要证的「导入不吃责任人」根本还没开始"
    r = await _import(client, h, pid, _mind({"": [_case("只改名字和优先级", prio="P0", num=num)]}))
    assert r.status_code == 200, r.text
    after = await _detail(client, h, pid, c["id"])
    assert (after["name"], after["priority"], after["num"]) == ("只改名字和优先级", "P0", num), after
    assert after["case_status"] == "completed", after
    assert after["owner_id"] == boss.id, after
    # 「表征得到的列没写」= 清空：这份脑图就是它那一视图的真相（与步骤轴同一个尺）。
    assert after["tags"] == [], after
    assert after["precondition"] is None and after["remark"] is None, after
    assert after["steps"] == [], after
    assert len(await _cases(client, h, pid)) == 1, "带 id 的更新被当成新建"


async def test_import_rejects_unknown_id_instead_of_creating(client, make_user) -> None:
    """从别的项目拷来的脑图 num 全落空：报错是有意的，静默改号会让用户手里的编号失去意义。"""
    boss, h = await make_user("d339miss", admin=True)
    pid = await _proj(client, h, "D339MISS")
    r = await _import(client, h, pid, _mind({"": [_case("外来的一条", num=900001)]}))
    assert r.status_code == 422, r.text
    errs = r.json()["details"]["errors"]
    assert len(errs) == 1 and errs[0]["path"] == "外来的一条", errs
    assert "不存在" in errs[0]["message"], errs
    assert await _cases(client, h, pid) == [], "id 落空却被当成新建落库了"


async def test_import_reports_every_error_at_once_and_builds_no_module(client, make_user) -> None:
    """口径 3 + 两趟：新模块 + 两处 id 错 → 一条 422 两个 errors，且模块一个都不建。"""
    boss, h = await make_user("d339all", admin=True)
    pid = await _proj(client, h, "D339ALL")
    r = await _import(client, h, pid, _mind({"全新模块": [
        _case("第一条", num=900001),
        _case("第二条", num=900002),
    ]}))
    assert r.status_code == 422, r.text
    body = r.json()
    assert "2 处" in body["message"], body["message"]
    errs = body["details"]["errors"]
    assert len(errs) == 2, errs
    assert {e["path"] for e in errs} == {"全新模块/第一条", "全新模块/第二条"}, errs
    assert await _cases(client, h, pid) == [], "整批没拦住，落了一半"
    assert await _tree(client, h, pid) == [], "模块先建了一半（两趟不成立，是靠回滚兜的）"


async def test_import_rejects_duplicate_id_in_one_file(client, make_user) -> None:
    boss, h = await make_user("d339dup", admin=True)
    pid = await _proj(client, h, "D339DUP")
    c = await _case_create(client, h, pid, "被引用两次")
    num = c["num"]
    r = await _import(client, h, pid, _mind({"": [
        _case("甲", num=num), _case("乙", num=num)]}))
    assert r.status_code == 422, r.text
    errs = r.json()["details"]["errors"]
    assert any("两次" in e["message"] for e in errs), errs
    assert [x["name"] for x in await _cases(client, h, pid)] == ["被引用两次"]


async def test_import_cannot_update_a_recycled_case(client, make_user) -> None:
    boss, h = await make_user("d339rec", admin=True)
    pid = await _proj(client, h, "D339REC")
    c = await _case_create(client, h, pid, "回收掉的用例")
    num = c["num"]
    d = await client.post(_BASE + f"/functional-cases/{c['id']}/delete",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert d.status_code == 200, d.text
    r = await _import(client, h, pid, _mind({"": [_case("想覆盖回收站的那条", num=num)]}))
    assert r.status_code == 422, r.text
    assert "回收站" in r.json()["details"]["errors"][0]["message"], r.text
    assert await _cases(client, h, pid) == []


# ══════════════════════════ 4b. 回收站占位 / 超长 / 版本（自抓的三条分叉）══════════════
async def test_import_refuses_a_recycled_module_slot(client, make_user) -> None:
    """缺陷 A：回收只翻 status，槽位还在，`_sibling_name_taken` 只看正常态抓不到。

    端到端的后果有两格，都必须落在 422 而不是写阶段：路径正好指向回收模块 → 服务里 404
    「模块不存在（在回收站）」；只是与它同级重名 → 唯一键 1062 变 500。两条都发生在
    `functional_module_create` 中途 commit **之后**，先建的兄弟模块退不回去。
    """
    boss, h = await make_user("d339mslot", admin=True)
    pid = await _proj(client, h, "D339MSLOT")
    gone = await _module(client, h, pid, "被回收的分类")
    await _module_delete(client, h, pid, gone)
    assert await _normal_names(client, h, pid) == {}, "回收的模块还在正常树里"
    r = await _import(client, h, pid, _mind({"被回收的分类": [_case("挂在回收分类下的用例")]}))
    assert r.status_code == 422, r.text
    errs = r.json()["details"]["errors"]
    assert len(errs) == 1, errs
    assert errs[0]["path"] == "被回收的分类", errs
    assert "回收站" in errs[0]["message"], errs
    # 一个模块都不许建：悄悄新建一条同名同父的分类 = 撞唯一键之前先把回收站演成不存在。
    assert await _normal_names(client, h, pid) == {}
    assert await _recycled(client, h, pid) == ["被回收的分类"]
    assert await _cases(client, h, pid) == []


async def test_import_refuses_sibling_of_recycled_module(client, make_user) -> None:
    """缺陷 A 的第二格：与回收模块**同级重名**的兄弟路径——原本连 404 都没有，直接 1062/500。"""
    boss, h = await make_user("d339msib", admin=True)
    pid = await _proj(client, h, "D339MSIB")
    top = await _module(client, h, pid, "父分类")
    kid = await _module(client, h, pid, "子分类", top)
    await _module_delete(client, h, pid, kid)
    # 脑图里 `父分类/子分类` 的父级是正常模块，所以父 id 可比对：这一格走 recycled_slots。
    r = await _import(client, h, pid, _mind({"父分类/子分类": [_case("想复用它")]}))
    assert r.status_code == 422, r.text
    errs = r.json()["details"]["errors"]
    assert [e["path"] for e in errs] == ["父分类/子分类"], errs
    assert await _normal_names(client, h, pid) == {"父分类": 0}, "1062 之前偷偷建了东西"
    assert await _recycled(client, h, pid) == ["子分类"]
    assert await _cases(client, h, pid) == []


async def test_import_rejects_oversize_fields_before_any_commit(client, make_user) -> None:
    """缺陷 B：单行合法不代表落库合法——`steps` 存成一列 JSON、`tags` 存成一列逗号串。

    尺在翻译层：`precondition` 超 `Text`、标签合计超 `String(1000)`、步骤合计超 `Text`
    三处原本都到**写阶段**才炸（1406/500 或 `join_tags` 422），而那时模块已经 commit。
    """
    boss, h = await make_user("d339size", admin=True)
    pid = await _proj(client, h, "D339SIZE")
    r = await _import(client, h, pid, _mind({"超长专区": [
        _case("前置条件爆表", pc="前" * (xm.MAX_TEXT_LEN + 1)),
        # 60 个**互不相同**的 30 字标签：`join_tags` 先去重，重复标签会被吃掉量不出长度。
        _case("标签爆表", tags=[f"标签{i:02d}" + "x" * 23 for i in range(60)]),
        _case("步骤合计爆表", steps=[("步" * xm.STEP_FIELD_LEN, "果" * xm.STEP_FIELD_LEN)] * 40),
    ]}))
    assert r.status_code == 422, r.text
    body = r.json()
    assert "3 处" in body["message"], body["message"]
    errs = body["details"]["errors"]
    msgs = {e["path"]: e["message"] for e in errs}
    assert set(msgs) == {"超长专区/前置条件爆表", "超长专区/标签爆表", "超长专区/步骤合计爆表"}, msgs
    assert "前置条件" in msgs["超长专区/前置条件爆表"], msgs
    assert "标签" in msgs["超长专区/标签爆表"], msgs
    assert "步骤" in msgs["超长专区/步骤合计爆表"], msgs
    assert await _normal_names(client, h, pid) == {}, "超长字段拦住了，但模块已经建了一半"
    assert await _cases(client, h, pid) == []


async def test_import_lands_cases_on_the_default_version(client, make_user) -> None:
    """第三条分叉：Excel/表单新建都会落 `version_id`，脑图这条路原本留 NULL。

    NULL 的用例能建出来，但列表按版本一筛就消失——两条「新建用例」给出两种结果，比导入
    报错难查。所以这里钉住：默认版本（open+latest）+ 出参 `version_name` + 版本筛选都能看见。
    """
    boss, h = await make_user("d339mver", admin=True)
    pid = await _proj(client, h, "D339MVER")
    v1 = await _version_create(client, h, pid, "v1.0.0")
    v2 = await _version_create(client, h, pid, "v9.9.9", latest=True)
    assert v1 != v2
    assert (await _versions(client, h, pid))[0]["id"] == v2, "latest 没换人"

    r = await _import(client, h, pid, _mind({"版本这一列": [_case("导入的用例")]}))
    assert r.status_code == 200, r.text
    got = await _cases(client, h, pid, "导入的用例")
    assert len(got) == 1, got
    assert got[0]["version_id"] == v2, "脑图导入的用例没落到 open+latest 的默认版本"
    assert got[0]["version_name"] == "v9.9.9", got[0]
    detail = await _detail(client, h, pid, got[0]["id"])
    assert detail["version_id"] == v2, detail
    # 反面向：按版本筛必须能捞到它（留 NULL 的坏法正是「列表里凭空消失」）。
    hit = await client.get(_BASE + "/functional-cases",
                           params={"project_id": pid, "current": 1, "size": 50,
                                   "version_id": v2}, headers=h)
    assert hit.status_code == 200, hit.text
    assert [c["name"] for c in hit.json()["items"]] == ["导入的用例"], hit.json()
    miss = await client.get(_BASE + "/functional-cases",
                            params={"project_id": pid, "current": 1, "size": 50,
                                    "version_id": v1}, headers=h)
    assert miss.json()["items"] == [], "默认版本没生效，v1 里冒出东西来了"


async def test_import_names_module_and_case_failures_in_the_same_screen(client, make_user) -> None:
    """两轴的失败必须在**同一条** 422 里给全。

    钉的是端点里「用例轴查完接着查模块轴」那一行：少了它，模块轴的问题要等写完才炸，
    而用户已经看到一半的用例报错、以为改完那几处就能重导。
    """
    boss, h = await make_user("d339both", admin=True)
    pid = await _proj(client, h, "D339BOTH")
    gone = await _module(client, h, pid, "回收的分类")
    await _module_delete(client, h, pid, gone)
    r = await _import(client, h, pid, _mind({"回收的分类": [
        _case("编号不存在的", num=900777),
        _case("名字太短没事的"),
    ]}))
    assert r.status_code == 422, r.text
    errs = r.json()["details"]["errors"]
    paths = sorted(e["path"] for e in errs)
    assert paths == ["回收的分类", "回收的分类/编号不存在的"], paths
    by_path = {e["path"]: e["message"] for e in errs}
    assert "回收站" in by_path["回收的分类"], by_path
    assert "900777" in by_path["回收的分类/编号不存在的"], by_path
    assert await _normal_names(client, h, pid) == {}, "两条轴都拦住了，却还是建了模块"
    assert await _cases(client, h, pid) == []


# ══════════════════════════ 5. 坏文件 ══════════════════════════
async def test_xmind8_archive_fails_with_direction(client, make_user) -> None:
    """静默当空文件会让人以为「我的脑图是空的」，所以必须点名老格式并指路。"""
    boss, h = await make_user("d339v8", admin=True)
    pid = await _proj(client, h, "D339V8")
    r = await _import(client, h, pid, _doc_xml_only(), filename="old.xmind")
    assert r.status_code == 422, r.text
    body = r.json()["message"]
    assert "content.xml" in body and "XMind 8" in body, body
    assert await _cases(client, h, pid) == []


async def test_non_archive_bytes_return_422_not_500(client, make_user) -> None:
    boss, h = await make_user("d339junk", admin=True)
    pid = await _proj(client, h, "D339JUNK")
    r = await _import(client, h, pid, b"this is not a zip file at all")
    assert r.status_code == 422, (r.status_code, r.text)
    assert "xmind" in r.json()["message"].lower() or "打不开" in r.json()["message"], r.text
    empty = await _import(client, h, pid, b"")
    assert empty.status_code == 422 and empty.json()["code"] == "empty_file", empty.text


async def test_case_under_case_is_named_not_swallowed(client, make_user) -> None:
    """静默忽略会让人以为导进来了；这里要一条带路径的错误。

    父节点写 `tc-P1:` 而不是 `tc:P1:`——这条差点被我改成「迁就测试」：按词表（与 MS
    `XmindExportUtil.java:202` 的 `"tc-"+priority+":"` 同尺），`tc:P1:父用例` 是**合法**的
    用例标题，优先级段在 `tc` 与 `:` 之间，所以它解析出的名字就是 `P1:父用例`。错的是夹具
    想要 P1 却写错了位置，不是解析侧弄丢了名字。
    """
    boss, h = await make_user("d339nest", admin=True)
    pid = await _proj(client, h, "D339NEST")
    nested = _topic("tc-P1:父用例", [_topic("tc-P2:挂在下面的子用例")])
    r = await _import(client, h, pid, _doc(_topic("用例", [nested])))
    assert r.status_code == 422, r.text
    errs = r.json()["details"]["errors"]
    assert errs[0]["path"] == "父用例", errs
    assert "用例" in errs[0]["message"], errs
    assert await _cases(client, h, pid) == []


def test_priority_belongs_before_the_colon_not_after_it() -> None:
    """`tc-P1:x` 与 `tc:P1:x` 是两件事，且两者都必须能解析（不许把前者当成唯一写法）。

    钉这一条是因为上面那个夹具就是写错这一格才红的：若解析侧「顺手」把 `tc:P1:` 也当成优先级，
    用户给用例起名叫 `P1:登录` 就会被改名——那是静默写坏数据，比报错贵。
    """
    flat = [(t, xm._TC_RE.match(t)) for t in ("tc-P1:父用例", "tc:P1:父用例", "tc:普通名")]
    for title, m in flat:
        assert m is not None, title + " 解析不出用例节点"
    prio = {t: (m.group(1), m.group(2)) for t, m in flat}
    assert prio["tc-P1:父用例"] and prio["tc-P1:父用例"][1] == "父用例", prio
    assert prio["tc:P1:父用例"][1] == "P1:父用例", prio
    assert prio["tc:普通名"][1] == "普通名", prio


# ══════════════════════════ 6. 权限位与边界 ══════════════════════════
async def test_readonly_may_download_but_may_not_import(client, make_user) -> None:
    boss, h = await make_user("d339p", admin=True)
    pid = await _proj(client, h, "D339P")
    await _case_create(client, h, pid, "给只读看看的用例")
    ro, hr = await make_user("d339pro")
    m = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                         json={"role_code": "READONLY"}, headers=h)
    assert m.status_code == 200, m.text
    assert (await client.get(_BASE + "/functional-cases/xmind-template",
                             params={"project_id": pid}, headers=hr)).status_code == 200
    assert (await client.get(_BASE + "/functional-cases/xmind-export",
                             params={"project_id": pid}, headers=hr)).status_code == 200
    denied = await _import(client, hr, pid, _mind({"": [_case("导不进来")]}))
    assert denied.status_code == 403, denied.text
    assert denied.json()["details"]["perm"] == "functional:case:create", denied.text
    assert await _cases(client, h, pid, "导不进来") == []


async def test_export_of_unknown_module_is_404(client, make_user) -> None:
    boss, h = await make_user("d339nf", admin=True)
    pid = await _proj(client, h, "D339NF")
    r = await client.get(_BASE + "/functional-cases/xmind-export",
                         params={"project_id": pid, "module_id": "not-a-module"}, headers=h)
    assert r.status_code == 404, r.text


# ══════════════════════════ 7. 词表两端不手抄 ══════════════════════════
def _fe_xmind_paths(src: str) -> set[str]:
    """前端 xmind 那几条 URL → 归一化路径集合。"""
    return {"/api/v1/" + m.group(1)
            for m in re.finditer(r'"/(functional-cases/xmind-[a-z]+)"', src)}


def _be_xmind_paths(app) -> set[str]:
    return {p for p in app.openapi()["paths"] if "/xmind" in p}


def test_frontend_paths_and_registered_routes_agree_both_ways(app) -> None:
    fe = _fe_xmind_paths(_FE_API.read_text(encoding="utf-8"))
    be = _be_xmind_paths(app)
    assert fe, "前端一个 xmind 端点都没抠出来 —— 这把尺子在量空气"
    assert fe <= be, f"前端调了后端没有的路由：{sorted(fe - be)}"
    assert be <= fe, f"后端注册了前端没接的路由：{sorted(be - fe)}"
    assert be == {"/api/v1/functional-cases/xmind-template",
                  "/api/v1/functional-cases/xmind-export",
                  "/api/v1/functional-cases/xmind-import"}, sorted(be)


def test_the_ruler_catches_a_fork() -> None:
    """正对照：改坏一个字母，缺席与多余两个方向都必须报出来。"""
    src = _FE_API.read_text(encoding="utf-8")
    ok = _fe_xmind_paths(src)
    typo = _fe_xmind_paths(src.replace("xmind-import", "xmind-improt", 1))
    assert "/api/v1/functional-cases/xmind-import" in ok - typo, "改坏了 typo 却没红：正则没在匹配"
    extra = _fe_xmind_paths(src + '\nconst _ = "/functional-cases/xmind-ghost";\n')
    assert "/api/v1/functional-cases/xmind-ghost" in extra - ok
