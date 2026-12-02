"""D320 notify_subscription 的模型与迁移守卫。

形状照 test_schedule_models.py（同域的 1E 三表守卫），但这里多出两条那个文件没有的钉，
因为 D320 的两处「刻意偏离 MS」只在库里成立、不在代码里成立：

- **列名逐一对表**（declared == DB）：模型加一列忘了写迁移，前四条测试全绿——roundtrip 走
  的是模型，information_schema 那条只断言「我点名要的列在」，两边都放行。真正的漏网形状是
  「模型有、库里没有」，只有拿全量差集才拦得住。
- **没有 created_by，也没有任何地址列**：渠道表用 docstring 记的账（操作人归审计流水），
  这张表额外要钉「地址不在行里」——receivers 存的是占位符与用户 id，EMAIL 的收件地址来自
  渠道自己的 config["to_addr"]。行里能存地址 = 界面迟早给个填地址的框 = 开放中继（D319 同类）。
- enabled 默认 1 是**偏离** MS `enable BIT DEFAULT 0` 的裁定（见模型 docstring），所以默认值
  必须实测而不是照抄 MS；server_default="1" 也在库侧断言一次，直接 INSERT 绕过 ORM 时同向。
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from app.modules.notify.models import (
    SUBSCRIPTION_EVENTS,
    SUBSCRIPTION_EVENTS_BY_OBJECT,
    SUBSCRIPTION_OBJECT_TYPES,
    NotifySubscription,
)


@pytest_asyncio.fixture()
async def project(session):
    from app.modules.iam.models import Project

    p = Project(name="消息设置项目")
    session.add(p)
    await session.commit()
    return p.id


async def test_roundtrip_and_defaults(session, project) -> None:
    sub = NotifySubscription(
        project_id=project, object_type="DEFECT", event="STATUS_CHANGED",
        channel_ids=["c1", "c2"], receivers=["CREATE_USER", "u9"],
    )
    session.add(sub)
    await session.commit()

    got = await session.get(NotifySubscription, sub.id)
    assert got is not None
    assert got.channel_ids == ["c1", "c2"], "JSON 数组原样读回，顺序即保存顺序"
    assert got.receivers == ["CREATE_USER", "u9"], "占位符与用户 id 混存，读回不被改写"
    assert got.enabled == 1, "手动建的订阅默认生效（偏离 MS 的 BIT DEFAULT 0，见模型 docstring）"
    assert got.created_at is not None and got.updated_at is not None


async def test_empty_lists_default_to_empty_not_none(session, project) -> None:
    """遍历方（发射点）不判空是这里换来的：默认值必须是 []，不是 None 也不是空壳 dict。"""
    sub = NotifySubscription(project_id=project, object_type="DEFECT", event="CREATE")
    session.add(sub)
    await session.commit()
    assert sub.channel_ids == [] and sub.receivers == []


async def test_server_default_agrees_with_orm_default(conn, project) -> None:
    """绕过 ORM 直接 INSERT（回填脚本、手工修数据）时 enabled 也得是 1。

    ORM 的 default=1 只护应用写入；库里 server_default 若缺，裸 INSERT 会得到 0，
    于是「界面显示已开启、实际不发」这条假门又从后门进来了。
    """
    cols = await conn.run_sync(lambda c: {x["name"]: x for x in inspect(c).get_columns("notify_subscription")})
    assert cols["enabled"]["default"] is not None, "enabled 没有 server_default：裸 INSERT 会落成 0"
    await conn.execute(text(
        "INSERT INTO notify_subscription (id, project_id, object_type, event, channel_ids, "
        "receivers, created_at, updated_at) VALUES ('bare-1', :p, 'DEFECT', 'CREATE', "
        "JSON_ARRAY('c1'), JSON_ARRAY('CREATE_USER'), NOW(), NOW())"), {"p": project})
    row = (await conn.execute(text("SELECT enabled FROM notify_subscription WHERE id='bare-1'"))).one()
    assert row[0] == 1


async def test_no_operator_and_no_address_columns() -> None:
    """一列不多：创建人没有读者（界面与响应都不读），地址是解出来的不是存下来的。"""
    cols = {c.key for c in NotifySubscription.__table__.columns}
    assert not {"created_by", "updated_by"} & cols, "操作人追溯归审计流水（notify_channel 同口径）"
    assert not any(k in c.lower() for c in cols for k in ("email", "mail", "addr")), "行里不许出现地址列"
    assert {"object_type", "event", "channel_ids", "receivers", "enabled", "project_id"} <= cols
    assert set(SUBSCRIPTION_EVENTS) == {"CREATE", "STATUS_CHANGED", "DELETED",
                                        "COMMENT", "ASSIGN"}, "词表变了：前端 EVENTS / 模板 label / 发射点三处要一起改"
    assert SUBSCRIPTION_OBJECT_TYPES == ("DEFECT", "FUNCTIONAL_CASE", "TEST_PLAN"), \
        "开一类对象要同时改 subscription_hooks 的两张分叉表与 template 的三份词表"
    # D323：事件面自此**按对象给**（计划只有三个）。这一份是形状断言——「每类都等于全局元组」
    # 那种写法在 D323 之后是假的，会把子集对象判成缺陷。逐对象的相等与三方对表在
    # tests/test_d322_object_axis.py（词汇门），这里只钉「这份表存在、覆盖全、值域不外溢」。
    assert set(SUBSCRIPTION_EVENTS_BY_OBJECT) == set(SUBSCRIPTION_OBJECT_TYPES), \
        "按对象事件面必须与对象词表同键（少一类 = _check_enum 取键时 KeyError）"
    assert SUBSCRIPTION_EVENTS_BY_OBJECT["TEST_PLAN"] == ("CREATE", "ASSIGN", "DELETED"), \
        "计划的三个事件：没有落库的状态列就没有状态事件，没有评论表就没有评论事件"
    assert all(set(v) <= set(SUBSCRIPTION_EVENTS)
               for v in SUBSCRIPTION_EVENTS_BY_OBJECT.values()), "按对象事件面出现了全局词表外的值"
    # 列宽决定「开一类要不要迁移」：String(24) 装得下最长的 TEST_PLAN(9) ⇒ D323 零迁移。
    # 这条钉的是将来加对象码的情形——模型改了列宽而迁移没改，会被上面的
    # test_model_and_database_columns_agree 之外的路径漏掉（列宽不在那把尺的比对范围里）。
    width = NotifySubscription.__table__.columns["object_type"].type.length
    assert max(len(o) for o in SUBSCRIPTION_OBJECT_TYPES) <= width, \
        "对象码长度超过 object_type 列宽：需要迁移，不是只改词表"


async def test_model_and_database_columns_agree(conn) -> None:
    """模型声明的列 == 库里的列（双向差集）。

    这条是「模型改了迁移没改」的唯一闸门：roundtrip 只经过模型，点名断言只查我要的那几列，
    两者都看不见「多出来/少了」的那一列。
    """
    db_cols = await conn.run_sync(lambda c: {x["name"] for x in inspect(c).get_columns("notify_subscription")})
    declared = {c.name for c in NotifySubscription.__table__.columns}
    assert declared - db_cols == set(), f"模型声明了但库里没有：{sorted(declared - db_cols)}（迁移漏写）"
    assert db_cols - declared == set(), f"库里有但模型没有：{sorted(db_cols - declared)}（模型漏写或迁移多写）"
    idx = await conn.run_sync(lambda c: {i["name"] for i in inspect(c).get_indexes("notify_subscription")})
    assert any("project_id" in n for n in idx), f"project_id 无索引：{idx}（按项目查是主读路径）"


async def test_one_row_per_event(session, project) -> None:
    """同项目同事件第二条直接撞唯一键——发射点按行遍历，两行＝同一件事发两遍。

    服务面也会 409 拦一次（subscription_services 的 notify_subscription_create），但那是
    应用层判定：两个并发请求都看不到对方、双双通过判重，最后只有 DB 键拦得住。所以这里
    钉的是**库侧**那道，服务面的 409 归服务面测试。
    """
    session.add(NotifySubscription(project_id=project, object_type="DEFECT", event="CREATE",
                                   channel_ids=["c1"], receivers=["CREATE_USER"]))
    await session.commit()
    session.add(NotifySubscription(project_id=project, object_type="DEFECT", event="CREATE",
                                   channel_ids=["c2"], receivers=["OPERATOR"]))
    with pytest.raises(IntegrityError):
        await session.commit()
    await session.rollback()

    # 反向对照：换事件/换项目都不该撞键（否则唯一键钉错了列，第二个事件永远订不上）
    session.add(NotifySubscription(project_id=project, object_type="DEFECT", event="DELETED",
                                   channel_ids=["c1"], receivers=["CREATE_USER"]))
    await session.commit()


async def test_unique_key_shape_matches_the_ruling(conn) -> None:
    """唯一键的列集合与顺序都要钉：只钉「有唯一键」会放过 (event) 单列或列序写反。

    列序不是洁癖：MySQL 只按最左前缀走索引，键若建成 (event, project_id, object_type)，
    「按项目列订阅」这条主读路径就用不上它。
    """
    uqs = await conn.run_sync(lambda c: inspect(c).get_unique_constraints("notify_subscription"))
    by_name = {u["name"]: [c for c in u["column_names"]] for u in uqs}
    assert "uq_notify_subscription_event" in by_name, f"唯一键缺失：{sorted(by_name)}"
    assert by_name["uq_notify_subscription_event"] == ["project_id", "object_type", "event"]


@pytest.mark.parametrize("event", SUBSCRIPTION_EVENTS)
async def test_each_event_persists_verbatim(session, project, event) -> None:
    """事件轴是发射点硬编码的词，存进去不许被规范化（大写/小写/换序都会让读侧认不出）。"""
    sub = NotifySubscription(
        project_id=project, object_type="DEFECT", event=event,
        channel_ids=["c1"], receivers=["OPERATOR"],
    )
    session.add(sub)
    await session.commit()
    assert sub.event == event
