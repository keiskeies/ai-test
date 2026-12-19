"""F-10 判据刀：缺陷轴 / 评审轴的「谁引用了这个用例」反查端点（两条 GET）。

被钉的三条面（骨架抄 `test_s9_plan_case_refs_http.py`：dynamic_perm 怎么钉、种子怎么直插、
client 怎么用都写好了；`_BASE = "/api/v1"`）：

1. `GET /defect-case-references?project_id=&case_type=&case_id=` —— 挂着这条用例的缺陷。
2. `GET /review-case-references?project_id=&case_id=` —— 覆盖这条用例的评审 + 各自结论。
3. `app/core/service.py` 的 GET 分支新增的 `if not spec.dynamic_perm` 豁免（本车道的前置
   依赖，影响注册表里**全部** GET + dynamic_perm 的路由）。它对两条既有收件箱路由
   （`notify_inbox_list` / `notify_inbox_count`）**改掉了答案**：角色位集不含 `auth:*` 的
   项目成员带 `project_id` 调它们，从 403 变成 200（有意放行，理由写在
   `core/service.py` 该分支的注释段）。那一格由本文件末尾
   `test_inbox_self_scoped_routes_pass_for_project_role_without_auth_perm` 钉住。

口径逐字照抄计划轴 `plan_case_refs`：count 永远照报、明细按域读位给不给、有引用但看不见
名字时 `details_hidden=True`。所以**三态必须互不相同**（本批的立身之本）：

| 情形 | items | total | details_hidden | HTTP |
| --- | --- | --- | --- | --- |
| 查过且为零 | `[]` | 0 | false | 200 |
| 有引用、有读位 | 真行 | 真数 | false | 200 |
| 有引用、缺读位 | `[]` | **真数** | **true** | **200** |
| 非项目成员 | — | — | — | 403 |

种子直插 ORM 的理由与 s9 相同：缺陷/评审/关联行都不是本刀的写入方，本刀验的是 HTTP 派发 +
权限分层 + 两条排除判据，全部走真 HTTP。每用例 conftest 已 TRUNCATE 全表。
"""
from __future__ import annotations

import ast
import inspect
import re
import textwrap

import pytest

from app.modules.defect.models import Defect, DefectCaseLink
from app.modules.review.models import CaseReview, CaseReviewCase

_BASE = "/api/v1"
_DEFECT_REFS = _BASE + "/defect-case-references"
_REVIEW_REFS = _BASE + "/review-case-references"


# ══════════════════ 种子与角色小工具（全部直插 ORM，见模块 docstring） ══════════════════
async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _no_domain_read_role(client, h, pid: str, domain: str, label: str) -> str:
    """自定义角色：MEMBER 的读面全留，唯独挖掉 `<domain>:*`。

    为什么不用内置角色：内置四枚里 MEMBER 是 `*`、READONLY 是 `*:read`，两枚都命中
    `<domain>:<res>:read` —— 「项目成员但没有本域读位」这一格只能自定义（s9 同法）。
    `-<domain>:*` 的否决由 match_perm 的第一循环执行（先拒后允），矩阵语义原样吃。
    """
    r = await client.post(_BASE + "/custom-roles", json={
        "project_id": pid, "name": label, "template_code": "READONLY",
        "perms": ["*:read", "-" + domain + ":*"]}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["code"]


async def _seed_defect(session, pid: str, *, did: str, num: int, title: str,
                       status: str = "new", recycled: bool = False) -> None:
    session.add(Defect(id=did, project_id=pid, num=num, template_id="tpl-f10",
                       title=title, status=status, recycled=recycled))
    await session.commit()


async def _seed_defect_link(session, pid: str, *, did: str, case_type: str = "api_case",
                            case_id: str = "c1") -> None:
    session.add(DefectCaseLink(project_id=pid, defect_id=did, case_type=case_type,
                               case_id=case_id))
    await session.commit()


async def _seed_review(session, pid: str, *, rid: str, num: int, name: str) -> None:
    session.add(CaseReview(id=rid, project_id=pid, num=num, name=name))
    await session.commit()


async def _seed_review_case(session, pid: str, *, rid: str, case_id: str = "c1",
                            result: str = "pending") -> None:
    session.add(CaseReviewCase(project_id=pid, review_id=rid, case_id=case_id, result=result))
    await session.commit()


# ══════════════════ 缺陷轴 ══════════════════
@pytest.mark.anyio
async def test_defect_axis_reader_gets_details(client, session, make_user) -> None:
    """有 defect:defect:read：200 + num/title/status 全在 + details_hidden=false。"""
    _, hb = await make_user("f10dboss", admin=True)
    pid = await _project(client, hb, "f10-缺陷甲")
    reader, hr = await make_user("f10dreader")
    await _member(client, hb, pid, reader.id)
    await _seed_defect(session, pid, did="d2", num=100002, title="支付超时", status="resolved")
    await _seed_defect(session, pid, did="d1", num=100001, title="登录 500")
    await _seed_defect_link(session, pid, did="d2")
    await _seed_defect_link(session, pid, did="d1")

    r = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "api_case",
                                               "case_id": "c1"}, headers=hr)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 2 and body["details_hidden"] is False
    # num 升序（判据④）：越早提的越靠前；status 出原码，后端不编中文。
    assert body["items"] == [
        {"defect_id": "d1", "num": 100001, "title": "登录 500", "status": "new"},
        {"defect_id": "d2", "num": 100002, "title": "支付超时", "status": "resolved"},
    ]


@pytest.mark.anyio
async def test_defect_axis_member_without_read_perm_counts_but_hides(client, session,
                                                                    make_user) -> None:
    """缺 defect:defect:read：200（**不是 403**）+ total 真数 + items 空 + details_hidden=true。

    dynamic_perm 的必要性全在这一条：静态门会把这位成员整请求 403，连「有 2 个缺陷挂着它」
    都报不出来，删除保护从「有引用但说不出」变形为「查询被拒」。
    这一条同时是 core/service.py 那条 GET 豁免的**主守护**：豁免被摘掉 ⇒ 本例当场红。
    """
    _, hb = await make_user("f10dboss2", admin=True)
    pid = await _project(client, hb, "f10-缺陷乙")
    code = await _no_domain_read_role(client, hb, pid, "defect", "无缺陷读位")
    mate, hm = await make_user("f10dmate")
    await _member(client, hb, pid, mate.id, code)
    await _seed_defect(session, pid, did="d1", num=100001, title="登录 500")
    await _seed_defect_link(session, pid, did="d1")

    r = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "api_case",
                                               "case_id": "c1"}, headers=hm)
    assert r.status_code == 200, "缺域读位的项目成员必须仍能拿到 count：" + r.text
    assert r.json() == {"items": [], "total": 1, "details_hidden": True}


@pytest.mark.anyio
async def test_defect_axis_nonmember_403(client, session, make_user) -> None:
    """非项目成员：403「无此项目权限」，连 count 都没有。

    这句 403 在 HTTP 面由 `build_ctx` 出（`core/service.py:346-348`，进 handler 之前），
    **不是** handler 体内 `ensure_project_access` 出的 —— 两处抛的是同一个 code 与同一句话
    （`:348` 与 `:401`），所以从响应上分不出来，本例再怎么加断言也钉不到体内那道门
    （要单独钉它得走不经 build_ctx 的入口，见两条 handler docstring 里写明的裁定）。
    """
    _, hb = await make_user("f10dboss3", admin=True)
    pid = await _project(client, hb, "f10-缺陷丙")
    stranger, hs = await make_user("f10dstranger")
    r = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "api_case",
                                               "case_id": "c1"}, headers=hs)
    assert r.status_code == 403, r.text
    assert r.json()["message"] == "无此项目权限"


@pytest.mark.anyio
async def test_defect_axis_off_vocabulary_case_type_is_422(client, make_user) -> None:
    """词表外 case_type → 422，绝不静默回空桶。

    `perf_case` 是**真实存在**的对象类型（性能用例），但它不在 DEFECT_CASE_TYPES 里 ——
    缺陷根本挂不了它。回空桶会被调用方读成「没缺陷挂着它，放心删」，那是比 422 危险得多的
    静默漏拦（plan_case_refs 对 subject_type 同一判断）。
    """
    _, hb = await make_user("f10dboss4", admin=True)
    pid = await _project(client, hb, "f10-缺陷丁")
    r = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "perf_case",
                                               "case_id": "c1"}, headers=hb)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "validation_failed"


@pytest.mark.anyio
async def test_defect_axis_excludes_recycled_and_dangling(client, session, make_user) -> None:
    """回收站里的缺陷与被彻底删除的缺陷都不进桶（判据②③）；已关闭的进桶。

    三种行同池种子，只有两条该出现：
    · `d-rec` recycled=true → 排除（回收站不是活跃工作项，与计划轴「只数未归档」同判据）；
    · `d-gone` 关联行留着而缺陷行不存在（别的删除入口没清干净时的形状）→ join 不到即不进桶，
      这与反方向的 defect_link_list「保留并标 case_exists=false」**刻意不同**；
    · `d-closed` status=closed → **进桶**：终态工作流状态不是回收站轴，关联照样挂着。
    """
    _, hb = await make_user("f10dboss5", admin=True)
    pid = await _project(client, hb, "f10-缺陷戊")
    await _seed_defect(session, pid, did="d-closed", num=100001, title="已关闭但仍挂着",
                       status="closed")
    await _seed_defect(session, pid, did="d-rec", num=100002, title="回收站里的", recycled=True)
    await _seed_defect_link(session, pid, did="d-closed")
    await _seed_defect_link(session, pid, did="d-rec")
    await _seed_defect_link(session, pid, did="d-gone")  # 缺陷行不存在

    r = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "api_case",
                                               "case_id": "c1"}, headers=hb)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [i["defect_id"] for i in body["items"]] == ["d-closed"]
    assert body["total"] == 1 and body["details_hidden"] is False


@pytest.mark.anyio
async def test_defect_axis_zero_is_distinct_from_hidden(client, session, make_user) -> None:
    """「查过且为零」与「有引用但被隐瞒」两个形状必须互不相同（本批的立身之本）。"""
    _, hb = await make_user("f10dboss6", admin=True)
    pid = await _project(client, hb, "f10-缺陷己")
    code = await _no_domain_read_role(client, hb, pid, "defect", "无缺陷读位-零")
    mate, hm = await make_user("f10dmate2")
    await _member(client, hb, pid, mate.id, code)

    # 没被任何缺陷挂着
    empty = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "api_case",
                                                   "case_id": "c-none"}, headers=hm)
    assert empty.status_code == 200, empty.text
    assert empty.json() == {"items": [], "total": 0, "details_hidden": False}
    # 种一条后再问同一个人：同样是 items=[]，但 total 与 details_hidden 翻了个面
    await _seed_defect(session, pid, did="d1", num=100001, title="登录 500")
    await _seed_defect_link(session, pid, did="d1")
    hidden = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": "api_case",
                                                    "case_id": "c1"}, headers=hm)
    assert hidden.json() == {"items": [], "total": 1, "details_hidden": True}


@pytest.mark.anyio
async def test_defect_axis_case_type_and_project_are_both_scoped(client, session,
                                                                 make_user) -> None:
    """四个谓词都是门：case_type 分轴、case_id 分对象、project_id 两侧都筛。

    库里零外键，只筛关联行一侧时「A 项目的关联行 + B 项目的缺陷」这种脏行会进桶
    （手工造得出、应用层写不出，但读侧必须兜住 —— 所以 B 项目查不出 A 的行，
    A 项目也拿不到被挂到 B 缺陷上的那条）。
    """
    _, hb = await make_user("f10dboss7", admin=True)
    pa = await _project(client, hb, "f10-缺陷A")
    pb = await _project(client, hb, "f10-缺陷B")
    await _seed_defect(session, pa, did="da", num=100001, title="甲项目缺陷")
    await _seed_defect_link(session, pa, did="da", case_type="api_case", case_id="c1")
    await _seed_defect_link(session, pa, did="da", case_type="ui_case", case_id="c1")
    # 脏行：关联行挂在 A 项目下，缺陷行却在 B 项目（直插才造得出）。
    await _seed_defect(session, pb, did="dx", num=100001, title="乙项目缺陷")
    await _seed_defect_link(session, pa, did="dx", case_type="api_case", case_id="c1")

    async def _q(pid: str, case_type: str, case_id: str) -> dict:
        r = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": case_type,
                                                   "case_id": case_id}, headers=hb)
        assert r.status_code == 200, r.text
        return r.json()

    assert [i["defect_id"] for i in (await _q(pa, "api_case", "c1"))["items"]] == ["da"], \
        "跨项目的缺陷行不能进桶"
    assert (await _q(pa, "ui_case", "c1"))["total"] == 1, "case_type 是分轴谓词，不能一锅端"
    assert (await _q(pa, "api_case", "c2"))["total"] == 0
    assert (await _q(pb, "api_case", "c1")) == {"items": [], "total": 0,
                                                "details_hidden": False}, \
        "B 项目不能看见 A 项目关联行牵出的引用"


@pytest.mark.anyio
async def test_defect_axis_works_for_every_case_type(client, session, make_user) -> None:
    """五类用例都能问（词表由 DEFECT_CASE_TYPES 生成，不是写死的 api_case）。"""
    from app.modules.defect.models import DEFECT_CASE_TYPES

    _, hb = await make_user("f10dboss8", admin=True)
    pid = await _project(client, hb, "f10-缺陷词表")
    for i, t in enumerate(DEFECT_CASE_TYPES, start=1):
        await _seed_defect(session, pid, did="d-" + t, num=100000 + i, title="挂 " + t)
        await _seed_defect_link(session, pid, did="d-" + t, case_type=t, case_id="cx")
    for t in DEFECT_CASE_TYPES:
        got = await client.get(_DEFECT_REFS, params={"project_id": pid, "case_type": t,
                                                     "case_id": "cx"}, headers=hb)
        assert got.status_code == 200, t + " " + got.text
        assert [i["defect_id"] for i in got.json()["items"]] == ["d-" + t], t


# ══════════════════ 评审轴 ══════════════════
@pytest.mark.anyio
async def test_review_axis_reader_gets_details_with_result(client, session, make_user) -> None:
    """有 review:review:read：两条评审各带**自己的** result（这条轴比计划轴多的那个真信息）。"""
    _, hb = await make_user("f10rboss", admin=True)
    pid = await _project(client, hb, "f10-评审甲")
    reader, hr = await make_user("f10rreader")
    await _member(client, hb, pid, reader.id)
    await _seed_review(session, pid, rid="r2", num=32, name="十二月评审")
    await _seed_review(session, pid, rid="r1", num=31, name="十一月评审")
    await _seed_review_case(session, pid, rid="r2", result="fail")
    await _seed_review_case(session, pid, rid="r1", result="pass")

    r = await client.get(_REVIEW_REFS, params={"project_id": pid, "case_id": "c1"}, headers=hr)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 2 and body["details_hidden"] is False
    # num 升序 + review_id 次键；result 逐行各出自己的。
    assert body["items"] == [
        {"review_id": "r1", "num": 31, "name": "十一月评审", "result": "pass"},
        {"review_id": "r2", "num": 32, "name": "十二月评审", "result": "fail"},
    ]


@pytest.mark.anyio
async def test_review_axis_member_without_read_perm_counts_but_hides(client, session,
                                                                     make_user) -> None:
    """缺 review:review:read：200 + total 真数 + items 空 + details_hidden=true。"""
    _, hb = await make_user("f10rboss2", admin=True)
    pid = await _project(client, hb, "f10-评审乙")
    code = await _no_domain_read_role(client, hb, pid, "review", "无评审读位")
    mate, hm = await make_user("f10rmate")
    await _member(client, hb, pid, mate.id, code)
    await _seed_review(session, pid, rid="r1", num=31, name="十一月评审")
    await _seed_review_case(session, pid, rid="r1")

    r = await client.get(_REVIEW_REFS, params={"project_id": pid, "case_id": "c1"}, headers=hm)
    assert r.status_code == 200, "缺域读位的项目成员必须仍能拿到 count：" + r.text
    assert r.json() == {"items": [], "total": 1, "details_hidden": True}


@pytest.mark.anyio
async def test_review_axis_nonmember_403_and_zero_shape(client, session, make_user) -> None:
    """非成员 403；查过且为零 = items=[]/total=0/details_hidden=false（与「被隐瞒」不同形）。"""
    _, hb = await make_user("f10rboss3", admin=True)
    pid = await _project(client, hb, "f10-评审丙")
    stranger, hs = await make_user("f10rstranger")
    denied = await client.get(_REVIEW_REFS, params={"project_id": pid, "case_id": "c1"},
                              headers=hs)
    assert denied.status_code == 403, denied.text
    assert denied.json()["message"] == "无此项目权限"

    zero = await client.get(_REVIEW_REFS, params={"project_id": pid, "case_id": "c1"}, headers=hb)
    assert zero.status_code == 200, zero.text
    assert zero.json() == {"items": [], "total": 0, "details_hidden": False}
    # 正对照：同一人同一端点，种上关联就出数 —— 空回包来自没数据，不是查询坏了。
    await _seed_review(session, pid, rid="r1", num=31, name="十一月评审")
    await _seed_review_case(session, pid, rid="r1")
    hit = await client.get(_REVIEW_REFS, params={"project_id": pid, "case_id": "c1"}, headers=hb)
    assert hit.json()["total"] == 1


@pytest.mark.anyio
async def test_review_axis_dangling_link_and_project_scoped(client, session, make_user) -> None:
    """关联行指向已删评审 → 不进桶；project_id 谓词在两侧都有。

    评审**没有回收站**（review_delete 硬删 + 同事务显式删净四张子表），所以这里没有
    「排除回收站」那一步 —— 不是漏了。留得下来的只有没清干净的断链，它不构成牵连。
    """
    _, hb = await make_user("f10rboss4", admin=True)
    pa = await _project(client, hb, "f10-评审A")
    pb = await _project(client, hb, "f10-评审B")
    await _seed_review(session, pa, rid="ra", num=31, name="甲评审")
    await _seed_review_case(session, pa, rid="ra")
    await _seed_review_case(session, pa, rid="r-gone")  # 评审行不存在
    await _seed_review(session, pb, rid="rb", num=31, name="乙评审")
    await _seed_review_case(session, pa, rid="rb")  # 脏行：关联在 A、评审头在 B

    in_a = await client.get(_REVIEW_REFS, params={"project_id": pa, "case_id": "c1"}, headers=hb)
    assert in_a.status_code == 200, in_a.text
    assert [i["review_id"] for i in in_a.json()["items"]] == ["ra"]
    in_b = await client.get(_REVIEW_REFS, params={"project_id": pb, "case_id": "c1"}, headers=hb)
    assert in_b.json() == {"items": [], "total": 0, "details_hidden": False}, \
        "B 项目不能看见 A 项目关联行牵出的引用"


# ══════════════════ core/service.py 那条 GET 豁免的影响面 ══════════════════
@pytest.mark.anyio
async def test_static_get_gate_is_still_enforced(client, session, make_user) -> None:
    """反向守护：摘掉的只是 dynamic_perm 那一路，**非** dynamic_perm 的 GET 缺位照样 403。

    这是「别把整道门摘掉」的那一根钉。用三种形状各钉一次，因为仓里对「体内要不要再
    ctx.require 一遍」有两派写法，只测一派会漏：

    ① `defect_list` / `review_list`（本域）：体内**也** `ctx.require(...)`。豁免条件写错
       （比如整行删掉）时它们仍绿 —— 体内那遍兜住了。它们钉的是「装饰器位名没漂」。
    ② `GET /ui-case-references`（`ui_test/case_services.py:1055`，早于本车道存在的同族
       反查面，非 dynamic_perm）：**体内一次 ctx.require 都没有**，`ui:case:read` 这一位
       在全仓唯一的执法点就是路由层那句 `ctx.require(spec.perm)`（跨模块委托给
       `scenario_case_refs` 的那条腿只查成员归属，不查这一位 —— 现查过：体内
       `ensure_project_access` 都没有，只有 `if not payload.case_id: raise 422`）。
       所以这条才是真正的哨兵：**若有人嫌 `if not spec.dynamic_perm` 麻烦、把 GET 分支的
       `ctx.require` 整个删掉，只有它红。** 用两个内置角色测法都测不出这一位（`defect_list`
       那类被体内兜住），只有拿这种「体内零自守护」的现成路由才测得出来。
    """
    _, hb = await make_user("f10gboss", admin=True)
    pd = await _project(client, hb, "f10-门甲")
    pr = await _project(client, hb, "f10-门乙")
    pu = await _project(client, hb, "f10-门丙")
    dcode = await _no_domain_read_role(client, hb, pd, "defect", "无缺陷读位-门")
    rcode = await _no_domain_read_role(client, hb, pr, "review", "无评审读位-门")
    ucode = await _no_domain_read_role(client, hb, pu, "ui", "无UI读位-门")
    mate, hm = await make_user("f10gate")
    await _member(client, hb, pd, mate.id, dcode)
    await _member(client, hb, pr, mate.id, rcode)
    await _member(client, hb, pu, mate.id, ucode)

    d = await client.get(_BASE + "/defects", params={"project_id": pd}, headers=hm)
    assert d.status_code == 403, "静态门的 GET 被摘了：" + d.text
    assert d.json()["code"] == "insufficient_permission"
    assert d.json()["details"]["perm"] == "defect:defect:read"
    r = await client.get(_BASE + "/case-reviews", params={"project_id": pr}, headers=hm)
    assert r.status_code == 403, "静态门的 GET 被摘了：" + r.text
    assert r.json()["details"]["perm"] == "review:review:read"
    ui = await client.get(_BASE + "/ui-case-references",
                          params={"project_id": pu, "case_id": "c1"}, headers=hm)
    assert ui.status_code == 403, \
        "体内零 ctx.require 的 GET 也被放行了 —— 路由层那句静态 require 被摘掉了：" + ui.text
    assert ui.json()["code"] == "insufficient_permission"
    assert ui.json()["details"]["perm"] == "ui:case:read"


_GATE_SHAPE = re.compile(
    r"ensure_project_access\s*\("      # 项目归属门（两条反查面走这条）
    r"|ctx\.require\s*\("              # 体内再比对权限位
    r"|match_perm\s*\("                # 按位分流（明细给不给）
    r"|(?:\(|,\s*)ctx\.user_id\b"      # 按「当前登录人」收行（收件箱 / personal_* / 回收站走这条）
    r"|==\s*ctx\.user_id\b"
    # 项目配额面专用授权助手：系统管理员 / 工作空间管理员 / 持 quota:manage cap 三者之一
    # 才放行（quota_services._project_for_quota），其余抛 403；它是该面真实的体内门。
    r"|_project_for_quota\s*\("
    # 0130 三级审计/空间配额/用户组读面的授权助手：体内各自校验系统管理员、空间管理员、
    # 空间管理员或成员/组 cap，未过抛 403。
    r"|_can_view_workspace_logs\s*\("
    r"|_require_ws_admin\s*\("
    r"|_require_group_read\s*\("
)
# 任何登录用户可取的纯词表（非业务数据，0130 设计明确）：不造数据面门，但逐名登记 + 反向钉。
_OPEN_BY_DESIGN: dict[str, str] = {
    "audit_meta": "操作日志筛选词表：纯静态入口/对象类型/模块名，任何登录用户可取（0130）",
    "user_group_permission_catalog": "用户组可授予权限位目录：任何登录用户可取，组表单渲染需要（0130 G02）",
}
_OWN_DEF_TMPL = r"\b(?:async\s+)?def\s+{}\s*\("


def _own_source(handler) -> str:
    """取「确实是这个 handler 自己、且不含它 docstring」的源码；解析串到邻居就当场红。

    两层各防一种假绿：
    ① 串位 —— 口径抄 `tests/test_r157_project_scope_coverage.py::_own_source`（本仓惯例是
      测试之间不互相 import，所以这里另立一份而不是 import 它）。`inspect.getsource` 靠
      `co_firstlineno` 定位，**跑测试这几分钟里文件被保存**会让行号指到旧位置，于是拿到
      邻居函数的块。串位是双向的 —— 邻居**带**门 ⇒ 漏门的服务被判绿（比假红严重得多）。
    ② docstring —— 本批写注释时实测踩过：在 docstring 里写「函数名 + 左括号」做说明，
      会被「扫整个函数源码（含 docstring）认调用形状」的尺子读成「这个函数带了门」。
      本例判的就是「体内有没有门」，同一条腐烂路径对它同样成立，所以先把 docstring 摘掉。
    """
    src = inspect.getsource(handler)
    if not re.search(_OWN_DEF_TMPL.format(re.escape(handler.__name__)), src):
        raise AssertionError(
            f"inspect.getsource({handler.__name__}) 拿到的源码里没有它自己的 def 行——"
            "解析串到了邻居函数，本例的「带门」判定此刻不可信。"
            "先确认没有测试在跑期间改过该文件（行号错位是唯一已知成因），"
            "若是真包装器（handler 不是 def 本体）则本例口径需要改，别放开这条断言。")
    # 解析不了就**当场红**，不吞。走到这里的源码刚验过「有它自己的 def 行」，
    # 真报 SyntaxError 只有两种可能：被测 handler 里确有语法问题，或文件正被人改 ——
    # 两种都值得响亮报错，都不是「按整段照抄」的理由。
    # 这里曾是 `except (SyntaxError, IndexError): return src`，被
    # `tests/test_d369_encoding_hygiene.py::test_no_gate_swallows_a_syntax_error_from_ast_parse`
    # 扫成「静态门把 SyntaxError 吞成没扫到」。那条门说得对，而且伤的不只是它自己：
    # 退回 `return src` 等于连 docstring 都摘不掉，于是上面 ② 专门防的那个假绿复活
    # （docstring 里写「函数名 + 左括号」会被「扫整个函数源码认调用形状」读成「带了门」）。
    fn = ast.parse(textwrap.dedent(src)).body[0]
    if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) or not fn.body:
        return src
    doc = fn.body[0]
    if not (isinstance(doc, ast.Expr) and isinstance(doc.value, ast.Constant)
            and isinstance(doc.value.value, str)):
        return src
    lines = src.splitlines()
    return "\n".join(lines[:doc.lineno - 1] + lines[doc.end_lineno:])


def test_existing_get_dynamic_perm_routes_carry_their_own_gate() -> None:
    """影响面论证落成机械钉：GET + dynamic_perm 的每一条路由都必须自带体内的门。

    core/service.py 的 GET 分支过去无条件 `ctx.require(spec.perm)`；豁免生效后「路由层不比对
    权限」是**真**的，安全性全靠体内那道门，本例把它钉住。体内的门有两种真实形状，
    两者都算（逐条在盘上核过 9 条各走哪条）：

    · 项目面：`ensure_project_access(` —— 两条反查面（defect_case_references /
      review_case_references）走这条；
    · 人面：handler 按 `ctx.user_id` 收行 —— 收件箱两条（list 与 count 的 `ctx.user_id`
      经共用出处 `_base_conds`，`notify/inbox_services.py:97` 起手就是
      `NotifyInbox.receiver_id == user_id`）、personal_* 四条、project_recycle_list 走这条。

    **这里一条都不豁免。** 上一版按 `spec.perm == "auth:self"` 一律 continue，理由是「静态位
    是 auth:self 而 build_ctx 给每人发了 auth:*，那条 require 本来也拦不住」—— 那个理由是假的：
    `{"auth:*"}` 只在 payload **不带 project_id** 的 else 支（`core/service.py:349-352`），
    带 project_id 时走 `:346` 的 resolver 拿项目作用域位集，而 `*:read` 不命中 `auth:self`
    （`core/permissions.py:20-21` 按尾词匹配）。所以静态位是不是 auth:self 与「体内有没有门」
    毫无关系，豁免它等于把真正要盯的那两条收件箱路由排除在扫描面外。改成认上面的形状之后，
    收件箱两条靠 `_base_conds` 的 receiver 收口通过 —— 那是它们**真实**的门，不是为了让测试
    绿而给服务层补一句没人用的 `ctx.require`。

    以后谁再加一条 GET + dynamic_perm 而体内既不比位也不按登录人收行，本例红。

    自己调 `create_app()` 而不是赌「跑到我之前有 fixture 装配过」：REGISTRY 是 import 期
    由各模块的装饰器填的，装配动作在 create_app 里（worker.py 的第一条铁律就是「任务体第一步
    必须 create_app()，在那之前 REGISTRY 是空的」）。本条是纯静态例、不带 client 夹具，
    一旦它是这次运行里第一个碰 app 的（`-k` 单跑、或全量里排序靠前），REGISTRY 就是空的，
    下面那条反假绿断言当场红 —— 实测过：把 core/service.py 的豁免摘掉后跑本文件，DB 在
    setup 阶段就炸，13 条带 client 的用例全 error，只剩这一条静态例「红」，红的还是
    `assert ... <= set()`（空集）而不是我要它杀的变异。**红得不是地方 = 这次变异没被钉住**，
    所以这里显式装配。create_app 可重复调用（第二次不重复注册，实测 651 → 651）。
    """
    from app.core.registry import REGISTRY
    from app.main import create_app

    create_app()  # 装配 REGISTRY（幂等），见 docstring

    checked = []
    for spec in REGISTRY.all():
        if not spec.dynamic_perm or not spec.http or spec.http.get("method") != "GET":
            continue
        if not getattr(spec.handler, "__module__", "").startswith("app."):
            continue  # 测试专用的 sample:* 一 import 就永久在场，不给空气盖章
        checked.append(spec.name)
        if spec.name in _OPEN_BY_DESIGN:
            continue
        src = _own_source(spec.handler)
        assert _GATE_SHAPE.search(src), \
            f"{spec.name}：GET + dynamic_perm（路由层不比对静态位 {spec.perm}），体内却没有" \
            "任何门（既不比位也不按 ctx.user_id 收行）—— 这条面现在裸奔"
    # 反假绿：本例真的扫到了东西（REGISTRY 没 import 起来 / 判定条件写错都会让它空转）。
    assert {"defect_case_references", "review_case_references"} <= set(checked), str(checked)
    assert set(_OPEN_BY_DESIGN) <= set(checked), \
        f"设计上开放词表的条目不在 GET+dynamic_perm 面里（改名/删了请摘）：{sorted(set(_OPEN_BY_DESIGN) - set(checked))}"
    assert len(checked) >= 9, f"GET + dynamic_perm 的路由面收窄了，只扫到：{checked}"


# ══════════ core/service.py 那条豁免**改到的**两条既有路由（有意放行，理由写在该文件
#              GET 分支 `if not spec.dynamic_perm` 上方的注释段） ══════════
async def _seed_inbox(session, pid: str, *, receiver_id: str, note: str) -> str:
    """直插一行收件箱。绕开订阅/事件主路：本例要的是「谁的盒子里有一行」这个可辨认的靶子，
    发射链（订阅→emit_inbox）由 `test_d329_inbox.py` 专钉，这里不重跑那条链。"""
    from app.modules.notify.models import NotifyInbox

    row = NotifyInbox(project_id=pid, object_type="DEFECT", event="CREATE",
                      receiver_id=receiver_id, operator_id=receiver_id,
                      operator_name=receiver_id, objects=[{"id": "o-" + note, "name": note}])
    session.add(row)
    await session.commit()
    return row.id


@pytest.mark.anyio
async def test_inbox_self_scoped_routes_pass_for_project_role_without_auth_perm(
        client, session, make_user) -> None:
    """钉住豁免的真实行为变化：角色位集不含 `auth:*` 的项目成员带 project_id 打这两条 ⇒ 200，
    且回包里只有**自己**的行。

    为什么是这一格（不是内置 READONLY 一句话带过）：这两条 GET 的静态位是 `auth:self`，
    豁免生效前路由层无条件 `ctx.require("auth:self")`。payload 带 project_id 时 ctx.perms 来自
    `resolve_project_perms`（`core/service.py:346`）= 角色位集并上 `-system:*`
    （`iam/project_services.py:398-411`），而 `match_perm` 里只有 `*` / `auth:*` 那类**前缀**
    通配命中 auth:self，`*:read` 按尾词匹配而 auth:self 不以 `:read` 结尾
    （`core/permissions.py:15-22`，实测 `match_perm({"*:read"},"auth:self")` = False）
    ⇒ 内置 READONLY（`["*:read"]`，`iam/roles.py:15`）与任何没写 `*`/`auth:*` 的自定义角色
    在豁免前是 403 insufficient_permission，豁免后是 200。内置 MEMBER/PROJECT_ADMIN 位集含 `*`
    命中 auth:self，照它们测就什么都照不出来 —— 所以必须自定义一个最小集角色。

    这一格是**被有意放行**的（放行理由三条写在该文件 core/service.py 的同名注释段：
    体内按 receiver 收 / 那个 403 本来就是错的答案 / 其余 5 条不入此格）。本例的存在意义：
    以后有人觉得这里该回 403，必须**显式改这条测试**，而不是靠注释里一句话。
    它同时钉「只回自己的行」—— 放行如果顺手把 project_id 当成可见性边界，本例的后半段红。
    """
    _, hb = await make_user("f10gboss2", admin=True)
    pid = await _project(client, hb, "f10-收件箱门")
    # 最小集自定义角色：一个单点读位，**不含** `*` / `*:read` / `auth:*` 任何一条通配。
    r = await client.post(_BASE + "/custom-roles", json={
        "project_id": pid, "name": "无自助位", "template_code": "READONLY",
        "perms": ["defect:defect:read"]}, headers=hb)
    assert r.status_code == 201, r.text
    code = r.json()["code"]
    mate, hm = await make_user("f10ginbox")
    await _member(client, hb, pid, mate.id, code)
    # 反对照：另一个人的行，落在**同一个项目**（不这样就没法区分「只看自己」与「项目筛选生效」）
    other, _ = await make_user("f10ginboxother")
    await _member(client, hb, pid, other.id)
    other_row = await _seed_inbox(session, pid, receiver_id=other.id, note="别人的通知")
    my_row = await _seed_inbox(session, pid, receiver_id=mate.id, note="我的通知")

    listed = await client.get(_BASE + "/notify-inbox", params={"project_id": pid}, headers=hm)
    assert listed.status_code == 200, \
        "GET 分支的 static-perm 豁免被摘掉了（这条面回到 403 = 本例的立论变了，先改口径再改代码）：" \
        + listed.text
    body = listed.json()
    assert [i["id"] for i in body["items"]] == [my_row], "只许回自己的行"
    assert body["total"] == 1 and other_row not in [i["id"] for i in body["items"]]

    counted = await client.get(_BASE + "/notify-inbox/unread-count",
                               params={"project_id": pid}, headers=hm)
    assert counted.status_code == 200, counted.text
    assert counted.json() == {"unread": 1}, "未读数同样只数自己的行"

