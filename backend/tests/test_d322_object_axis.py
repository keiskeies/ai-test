"""D322 对象轴判据：功能用例接上同一条订阅流水线，且三处按对象分叉的点各自生效。

写在前面的口径（动手前先读）：

1. **开一类对象的成本在三处，加第四类时还是这三处**：①关注人表（_FOLLOWER_SQL）、
   ②承办人列（_ASSIGNEE_KEY）、③正文文案（template 的 EVENT_LABEL / OBJECT_LABEL /
   DETAIL_PATH / ASSIGNEE_ROLE）。漏①= 订阅建得出来却永不解出关注人；漏②= 用例的通知
   去读 handle_user_id（用例没这列）→ 责任人永远解不出；漏③= 用例的正文喊「处理人」。
   三种都不会报错，所以每种各有一腿。
2. **手抄的词表用相等断言钉**（第 11 道差集）：后端 template 词表 ↔ 前端 EVENTS /
   OBJECT_TYPES / PLACEHOLDERS_BY_OBJECT ↔ models.SUBSCRIPTION_{EVENTS,OBJECT_TYPES} ↔
   两域发射点常量。用例状态中文是**两份**（前端 api/functional.ts / functional.services），
   notify 侧故意没有第三份——显示名由发射点带进载荷，模板不认识用例状态码。
3. **每条相等断言都配一份正对照**（test_the_rulers_catch_a_fork）：把前端源码改坏一个词、
   少一个事件，同一把尺子必须报出差异。「尺子量过 = 没问题」在植入正对照打红之前只是
   对尺子的信仰——正则没匹配上时两边都是空字典，空 == 空 会永远绿。
"""
from __future__ import annotations

import asyncio
import pathlib
import re

from app.modules.defect import services as defect_svc
from app.modules.functional import services as case_svc
from app.modules.functional.services import (
    CASE_EVENT_ASSIGN,
    CASE_EVENT_COMMENT,
    CASE_EVENT_CREATE,
    CASE_EVENT_DELETED,
    CASE_EVENT_STATUS_CHANGED,
)
from app.modules.notify import subscription_hooks, template
from app.modules.notify.models import (
    RECEIVER_PLACEHOLDERS,
    SUBSCRIPTION_EVENTS,
    SUBSCRIPTION_EVENTS_BY_OBJECT,
    SUBSCRIPTION_OBJECT_TYPES,
    NotifyChannel,
)
from app.modules.testplan import services as plan_svc
from app.modules.testplan.services import (
    PLAN_EVENT_ASSIGN,
    PLAN_EVENT_CREATE,
    PLAN_EVENT_DELETED,
)
from tests.test_notify import FakeReceiver

_BASE = "/api/v1"
_SUBS = _BASE + "/notify-subscriptions"
_ROOT = pathlib.Path(__file__).resolve().parents[2]
_FE_SUBS = _ROOT / "web" / "src" / "api" / "notifySubscription.ts"
_FE_CASE = _ROOT / "web" / "src" / "api" / "functional.ts"
_FE_APP = _ROOT / "web" / "src" / "app.tsx"

_FE_READS: tuple[pathlib.Path, ...] = (_FE_SUBS, _FE_CASE, _FE_APP)


def _case_mismatches(path: pathlib.Path) -> list[str]:
    """路径各段与磁盘 readdir 逐字比对，列出对不上的段。

    Windows 的 FS 大小写不敏感：磁盘是 `app.tsx` 时写 `App.tsx` 也 read_text() 得出内容，
    于是「这条门存在且绿」与「这条门在区分大小写的机器上 FileNotFoundError、一行断言没跑」
    同时为真。判定只能比对磁盘，读门代码只会看到同一个错拼。

    「段根本不存在」也算一条：只报大小写失配的话，路径被删掉/改名会让本函数返回空列表，
    门在**最该红**的情况下绿（缺席断言钉不住任何东西，见 memory feedback-vacuous-assertion-audit）。
    """
    out: list[str] = []
    cur = pathlib.Path(path.parts[0])
    for part in path.parts[1:]:
        if not cur.is_dir():
            out.append("上级目录不存在：" + str(cur))
            return out
        names = [p.name for p in cur.iterdir()]
        if part in names:
            cur = cur / part
            continue
        near = [n for n in names if n.lower() == part.lower()]
        where = str(cur / part)
        out.append(where + ("（磁盘上是 " + near[0] + "）" if near else "（磁盘上不存在）"))
        return out
    return out


OBJ_DEFECT, OBJ_CASE, OBJ_PLAN = "DEFECT", "FUNCTIONAL_CASE", "TEST_PLAN"

# 每类对象的事件数（D323 起不再是「一律五个」）。这份数字**故意与
# models.SUBSCRIPTION_EVENTS_BY_OBJECT 各写一份**：两边相等由下面的断言判，所以哪天有人
# 只改后端词表而忘了前端选项（或反之），这里会红；若这里直接 import 后端词表，就退化成
# 「同一个字典和自己比」的永绿断言。
EXPECT_EVENTS = {OBJ_DEFECT: 5, OBJ_CASE: 5, OBJ_PLAN: 3}


# ══════════════ 尺子：从前端源码里把词表抠出来（纯函数，正对照复用同一把） ══════════════
def _fe_object_types(src: str) -> dict[str, str]:
    """OBJECT_TYPES 数组 → {对象码: 中文}。"""
    seg = src.split("export const OBJECT_TYPES", 1)[1].split("];", 1)[0]
    return dict(re.findall(r'\{ value: "([A-Z_]+)", label: "([^"]+)" \}', seg))


def _fe_events(src: str) -> dict[str, dict[str, str]]:
    """EVENTS → {对象码: {事件码: 中文}}；每个对象一段 `KEY: [ ... ]`。"""
    body = src.split("export const EVENTS", 1)[1].split("\n};", 1)[0]
    out: dict[str, dict[str, str]] = {}
    for obj in _fe_object_types(src):
        seg = body.split("\n  " + obj + ": [", 1)[1].split("\n  ],", 1)[0]
        out[obj] = dict(re.findall(r'\{ value: "([A-Z_]+)", label: "([^"]+)"', seg))
    return out


def _fe_placeholders(src: str) -> dict[str, dict[str, str]]:
    """PLACEHOLDERS_BY_OBJECT → {对象码: {占位符: 中文}}。"""
    body = src.split("const PLACEHOLDERS_BY_OBJECT", 1)[1].split("\n};", 1)[0]
    out: dict[str, dict[str, str]] = {}
    for obj in _fe_object_types(src):
        seg = body.split("\n  " + obj + ": [", 1)[1].split("\n  ],", 1)[0]
        out[obj] = dict(re.findall(r'\{ value: "([A-Z_]+)", label: "([^"]+)" \}', seg))
    return out


def _fe_case_status(src: str) -> dict[str, str]:
    """CASE_STATUS_LABELS → {状态码: 中文}（用例状态的第二份手抄）。"""
    seg = src.split("CASE_STATUS_LABELS: Record<string, string> = {", 1)[1].split("};", 1)[0]
    return dict(re.findall(r"(\w+): \"([^\"]+)\"", seg))


def _diff(a: dict, b: dict) -> list[str]:
    """两份 {k: v} 或 {k: {k2: v}} 的差集点名（键缺失与值不同分开说）。"""
    out: list[str] = []
    for k in set(a) ^ set(b):
        out.append("键只在" + ("左" if k in a else "右") + "侧：" + str(k))
    for k in set(a) & set(b):
        av, bv = a[k], b[k]
        if isinstance(av, dict) or isinstance(bv, dict):
            for k2 in set(av) ^ set(bv):
                out.append(str(k) + "." + str(k2) + " 只在" + ("左" if k2 in av else "右") + "侧")
            for k2 in set(av) & set(bv):
                if av[k2] != bv[k2]:
                    out.append(str(k) + "." + str(k2) + "：" + str(av[k2]) + " ≠ " + str(bv[k2]))
        elif av != bv:
            out.append(str(k) + "：" + str(av) + " ≠ " + str(bv))
    return out


# ══════════════ 1. 词表相等（含分母，防空 == 空的假绿） ══════════════
def test_frontend_paths_match_the_disk_case() -> None:
    """本文件读的前端路径每段与磁盘逐字一致。

    这条门自己就是它防的那个缺陷：`_FE_APP` 曾写 `App.tsx` 而磁盘与 git 都是 `app.tsx`，
    在 Windows 上照常读出内容 ⇒ 门绿着，而它在区分大小写的机器上是 ERROR。
    """
    bad = [m for p in _FE_READS for m in _case_mismatches(p)]
    assert bad == [], "路径大小写与磁盘不符：" + "；".join(bad)


def test_object_axis_vocabulary_matches_the_frontend() -> None:
    """对象 × 事件 × 占位符三份词表逐字相等，且每份的**分母**先钉住。

    分母断言（3 个对象 / 按对象各自的事件数 / 每类 4 个占位符）不是凑数：解析函数一旦失配就返回
    空字典，「空 == 空」是绿的，而那正是这套断言唯一的失效方式。
    """
    fe = _FE_SUBS.read_text(encoding="utf-8")
    fe_objs = _fe_object_types(fe)
    fe_events = _fe_events(fe)
    fe_placeholders = _fe_placeholders(fe)

    assert set(EXPECT_EVENTS) == set(SUBSCRIPTION_OBJECT_TYPES), \
        "本文件的事件数分母落后于 models 词表（开了新对象没同步这里）：" + \
        str(set(EXPECT_EVENTS) ^ set(SUBSCRIPTION_OBJECT_TYPES))
    assert len(fe_objs) == len(SUBSCRIPTION_OBJECT_TYPES) == 3, \
        "前端解析失配：分母不是 3 个对象（开了新对象要同时改这里）"
    assert len(fe_events) == len(fe_objs), "EVENTS 的对象段数与 OBJECT_TYPES 不符"
    for obj, want in EXPECT_EVENTS.items():
        assert len(fe_events[obj]) == want, obj + " 应有 " + str(want) + " 个事件，解析失配就是 0 条"
    assert all(len(v) == 4 for v in fe_placeholders.values()), "占位符四个（MS 的 RelatedUser）"
    # D323 之后**不能**再断言「两侧事件集合彼此相等且 == 全局元组」：计划只有三个事件，
    # 那句话永远是假的。按对象各判一次，全局元组则由「并集」判（漏一个事件仍会红）。
    for obj in SUBSCRIPTION_OBJECT_TYPES:
        assert set(fe_events[obj]) == set(SUBSCRIPTION_EVENTS_BY_OBJECT[obj]), \
            obj + " 的前端事件集合与后端可订面分叉：" + \
            str(set(fe_events[obj]) ^ set(SUBSCRIPTION_EVENTS_BY_OBJECT[obj]))
    assert set().union(*(set(v) for v in fe_events.values())) == set(SUBSCRIPTION_EVENTS), \
        "全部对象的事件并集必须覆盖全局事件词表（多出来的词没人发、缺的词订不到）"
    # 「某类对象是子集」这件事得真的存在，否则上面的按对象判等价于全等判（分叉形状变了
    # 而尺子看不见）。计划是那份真子集，所以这里钉它确实短一截。
    assert set(SUBSCRIPTION_EVENTS_BY_OBJECT[OBJ_PLAN]) < set(SUBSCRIPTION_EVENTS), \
        "TEST_PLAN 的按对象词表若不再全局相等，本文件的事件数分母与前端选项要一起复核"

    assert _diff(fe_objs, template.OBJECT_LABEL) == [], "对象名两边不一致：" + str(
        _diff(fe_objs, template.OBJECT_LABEL))
    for obj in SUBSCRIPTION_OBJECT_TYPES:
        assert _diff(fe_events[obj], template.EVENT_LABEL[obj]) == [], \
            obj + " 的事件展示词分叉：" + str(_diff(fe_events[obj], template.EVENT_LABEL[obj]))
        assert set(fe_placeholders[obj]) == set(RECEIVER_PLACEHOLDERS), \
            obj + " 的占位符与后端词表分叉"
    assert set(SUBSCRIPTION_OBJECT_TYPES) == set(fe_objs) == set(template.EVENT_LABEL) == \
        set(template.OBJECT_LABEL) == set(template.DETAIL_PATH) == set(template.ASSIGNEE_ROLE) == \
        set(SUBSCRIPTION_EVENTS_BY_OBJECT), \
        "开一类对象必须同时补齐：models 词表（含按对象事件面）/ 前端 / 模板三份表 / 钩子两张分叉表"
    # 按对象事件面与展示词表必须逐对象同键：少了 = 订不到，多了 = 建得出来却永不触发
    # （subscription_services._check_enum 只认前者，模板只认后者，两边各拿一份就会错开）。
    for obj in SUBSCRIPTION_OBJECT_TYPES:
        assert set(SUBSCRIPTION_EVENTS_BY_OBJECT[obj]) == set(template.EVENT_LABEL[obj]), \
            obj + " 的可订事件与展示词表不同键：" + \
            str(set(SUBSCRIPTION_EVENTS_BY_OBJECT[obj]) ^ set(template.EVENT_LABEL[obj]))
    # 值域：按对象词表里的每个事件都得是全局词表的成员（拼错一个字母 = 与库里的行永远对不上）
    assert all(set(v) <= set(SUBSCRIPTION_EVENTS)
               for v in SUBSCRIPTION_EVENTS_BY_OBJECT.values()), \
        "SUBSCRIPTION_EVENTS_BY_OBJECT 出现了全局词表外的事件：" + str({
            k: sorted(set(v) - set(SUBSCRIPTION_EVENTS))
            for k, v in SUBSCRIPTION_EVENTS_BY_OBJECT.items() if set(v) - set(SUBSCRIPTION_EVENTS)})


def test_detail_paths_are_real_routes() -> None:
    """DETAIL_PATH 必须对得上 app.tsx 的真路由：拼错路由的链接比没链接更坏。"""
    app_src = _FE_APP.read_text(encoding="utf-8")
    for obj, prefix in template.DETAIL_PATH.items():
        want = 'path: "' + prefix.lstrip("/") + ":id\""
        assert want in app_src, obj + " 的跳转前缀在路由表里找不到：" + want


def test_assignee_role_matches_the_placeholder_label() -> None:
    """ASSIGN 正文里的角色称呼 = 订阅页对 PROCESSOR 的称呼（同一个词，两处读者）。

    这正是「同一个 token 在两类对象上解的不是同一个人」的可见面：缺陷 handle_user_id 叫
    处理人，用例 owner_id 叫责任人。写成一个常量而不是两份手抄，这里钉的是它没分叉。
    """
    fe_placeholders = _fe_placeholders(_FE_SUBS.read_text(encoding="utf-8"))
    for obj in SUBSCRIPTION_OBJECT_TYPES:
        assert template.ASSIGNEE_ROLE[obj] == fe_placeholders[obj]["PROCESSOR"], obj
        assert subscription_hooks._ASSIGNEE_KEY[obj], obj
    assert template.ASSIGNEE_ROLE[OBJ_DEFECT] != template.ASSIGNEE_ROLE[OBJ_CASE], \
        "两类对象的承办人称呼必须不同，否则分叉表就是摆设"
    assert set(subscription_hooks._ASSIGNEE_KEY) == set(subscription_hooks._FOLLOWER_SQL) == \
        set(SUBSCRIPTION_OBJECT_TYPES), "钩子的两张分叉表必须覆盖全部对象"


def test_case_status_labels_match_the_frontend() -> None:
    """用例状态中文的两份手抄相等（notify 侧故意没有第三份：显示名由发射点带）。"""
    fe = _fe_case_status(_FE_CASE.read_text(encoding="utf-8"))
    assert len(fe) == 3, "前端解析失配（应为三态）：" + str(fe)
    assert _diff(fe, case_svc.CASE_STATUS_LABEL) == [], \
        "统计图与通知正文会各叫各的：" + str(_diff(fe, case_svc.CASE_STATUS_LABEL))
    assert set(fe) == set(case_svc.CASE_STATUSES), "状态码集合与 models.CASE_STATUSES 分叉"


def test_case_side_emit_sites_are_the_five_events_only() -> None:
    """发射点用的就是那五个常量，且分母实测；缺陷侧同尺（见 test_d320_defect_events 第 8 组）。"""
    assert {CASE_EVENT_CREATE, CASE_EVENT_STATUS_CHANGED, CASE_EVENT_DELETED,
            CASE_EVENT_COMMENT, CASE_EVENT_ASSIGN} == set(SUBSCRIPTION_EVENTS)
    assert case_svc.OBJECT_TYPE == "FUNCTIONAL_CASE" and defect_svc.OBJECT_TYPE == "DEFECT"
    assert {case_svc.OBJECT_TYPE, defect_svc.OBJECT_TYPE, plan_svc.OBJECT_TYPE} == \
        set(SUBSCRIPTION_OBJECT_TYPES), \
        "发射点认识的对象必须与订阅词表一致（多一个 = 发得出来没人订，少一个 = 订了没人发）"
    src = pathlib.Path(case_svc.__file__).read_text(encoding="utf-8")
    for const, want in (("CASE_EVENT_CREATE", 1),
                        ("CASE_EVENT_STATUS_CHANGED", 2),   # 人工改 + 自动化执行回写
                        ("CASE_EVENT_DELETED", 2),          # 单删 + 批量删
                        ("CASE_EVENT_COMMENT", 1),
                        ("CASE_EVENT_ASSIGN", 1)):
        got = src.count("event=" + const)
        assert got == want, const + " 发射点数 = " + str(got) + "（应为 " + str(want) + "）"
    assert src.count("await object_event(") == 7, "发射点总数变了，上面的分母要一起改"
    assert 'event="' not in src, "有发射点现场写事件字面量，绕过了常量比对"
    assert "case_status=target" not in src, "自动化回写又变回盲覆盖了（判据必须是值真的变了）"


def test_plan_side_emit_sites_are_the_three_events_only() -> None:
    """计划侧发射点分母：CREATE 1 / DELETED 2（单删 + 批量）/ ASSIGN 1，共 4 处 object_event。

    与用例侧同尺的第 11 道差集：常量值须与 SUBSCRIPTION_EVENTS_BY_OBJECT["TEST_PLAN"] 逐字
    一致（契约 1 不许 import），且**不得**出现 STATUS_CHANGED / COMMENT 的发射点——计划的
    状态是现算的、评论表不存在，哪天有人补一个「看着像状态变化」的发射点，那条订阅根本
    订不出来（_check_enum 会 422），发了也没人收：正是「发得出来却没人订」的形状。
    """
    assert {PLAN_EVENT_CREATE, PLAN_EVENT_DELETED, PLAN_EVENT_ASSIGN} == \
        set(SUBSCRIPTION_EVENTS_BY_OBJECT[OBJ_PLAN])
    assert plan_svc.OBJECT_TYPE == OBJ_PLAN
    src = pathlib.Path(plan_svc.__file__).read_text(encoding="utf-8")
    for const, want in (("PLAN_EVENT_CREATE", 1),
                        ("PLAN_EVENT_DELETED", 2),   # 单删 + 批量删（批量折叠成一条摘要）
                        ("PLAN_EVENT_ASSIGN", 1)):
        got = src.count("event=" + const)
        assert got == want, const + " 发射点数 = " + str(got) + "（应为 " + str(want) + "）"
    assert src.count("await object_event(") == 4, "发射点总数变了，上面的分母要一起改"
    assert 'event="' not in src, "有发射点现场写事件字面量，绕过了常量比对"
    # 裁掉的两个事件必须**真的没有**发射点，而不是「有词表没人发」：前者是口径，后者是死代码。
    # 尺子是「常量声明」而不是「这两个词在文件里出现过」——services.py 里有一段注释**解释**为什么
    # 计划没有状态事件（我第一次写成裸子串判定，当场被自己的注释判红）。既然 event=" 已全面禁用，
    # 多发一类事件必然要新声明一枚 PLAN_EVENT_*，所以数常量声明就够，且不会误伤散文。
    declared = set(re.findall(r"^PLAN_EVENT_(\w+) = ", src, re.M))
    assert declared == {"CREATE", "DELETED", "ASSIGN"}, \
        "计划侧的事件常量不再恰好是那三个：" + str(sorted(declared))
    assert 'event="STATUS_CHANGED"' not in src and 'event="COMMENT"' not in src
    # 复制不发 CREATE（与用例侧 batch-copy 同裁）：plan_copy 里不许出现 object_event
    copy_seg = src.split("async def plan_copy(", 1)[1].split("\n@service(", 1)[0]
    assert "object_event(" not in copy_seg, "plan_copy 开始发 CREATE 了（一次复制刷屏）"
    # ASSIGN 的判据必须是「值变了」，且必须在赋值之前留旧值快照——否则 p.owner_id 已是新值，
    # 「换人」这件事再无人知道，判据会退化成「恒不等」（每次保存都发一条）。
    upd_seg = src.split("async def plan_update(", 1)[1].split("\nasync def _purge_plan", 1)[0]
    # 按**整行语句**定位，不按子串：services.py 里那条注释原文引用了赋值语句（第一版用裸子串，
    # 注释里那次引用先命中，顺序判定就被散文判红了）。行首缩进 + 语句 = 只可能是真代码。
    lines = [ln.strip() for ln in upd_seg.splitlines()]
    snap_at = next((i for i, ln in enumerate(lines) if ln == "from_owner_id = p.owner_id"), None)
    assign_at = next((i for i, ln in enumerate(lines)
                      if ln == "p.owner_id = payload.owner_id"), None)
    assert snap_at is not None, "plan_update 没在赋值前留责任人旧值快照"
    assert assign_at is not None, "plan_update 里找得到赋值语句本体（改动形状变了，这条尺要重写）"
    assert snap_at < assign_at, \
        "旧值快照必须在赋值之前取（取晚了等于拿新值和自己比，永远「没换人」或永远「换了」）"


def test_the_rulers_catch_a_fork() -> None:
    """正对照：把前端源码改坏，同一把尺子必须报出来。

    没有这一条，上面四组的「全部相等」只是「正则大概能用」的信仰。三个植入点各打一种
    真实分叉：改一个词 / 少一个事件 / 少一个对象。
    """
    src = _FE_SUBS.read_text(encoding="utf-8")
    # ① 一个词的展示文案分叉（订阅页叫「新建用例」而正文叫「新建功能用例」）
    mutated = src.replace('{ value: "CREATE", label: "新建用例"',
                          '{ value: "CREATE", label: "新建功能用例"', 1)
    assert mutated != src, "植入点本身失效了（前端源码里的字样变了）"
    assert _diff(_fe_events(mutated)[OBJ_CASE], template.EVENT_LABEL[OBJ_CASE]), \
        "改了词却没量出来 = 这把尺子永远绿"
    # ② 少一个事件（前端漏了 ASSIGN 的选项 → 订不了，后端却在发）
    lost = _fe_events(src.replace('{ value: "ASSIGN", label: "指派责任人",', "", 1))
    assert set(lost[OBJ_CASE]) != set(SUBSCRIPTION_EVENTS), "少一个事件没被发现"
    # ②b 子集那一类也照样量得出（D323）：计划去掉 DELETED 后，按对象的可订面判据必须红。
    #     没有这一腿，「按对象判」在 TEST_PLAN 上只是没被执行过——它是唯一形状不同的对象。
    lost_plan = _fe_events(src.replace('{ value: "DELETED", label: "已删除",', "", 1))
    assert set(lost_plan[OBJ_PLAN]) != set(SUBSCRIPTION_EVENTS_BY_OBJECT[OBJ_PLAN]), \
        "子集对象的按对象判据形同虚设：少一个事件没被发现"
    # ③ 少一个对象（前端 OBJECT_TYPES 只留缺陷 → 用例订阅页画不出选项）
    only = src.replace('{ value: "FUNCTIONAL_CASE", label: "功能用例" },', "", 1)
    assert set(_fe_object_types(only)) == {OBJ_DEFECT, OBJ_PLAN}, "少一个对象没被发现"
    # ③b 第三类单独缺席也要红（否则「开了 TEST_PLAN 但前端 OBJECT_TYPES 忘了加」能一路绿到
    #     运行时：EVENTS 里有词表而对象下拉里点不到，用户根本订不上）。
    no_plan = src.replace('{ value: "TEST_PLAN", label: "测试计划" },', "", 1)
    assert no_plan != src and set(_fe_object_types(no_plan)) == {OBJ_DEFECT, OBJ_CASE}, \
        "少第三类对象没被发现"
    # ④ 状态中文分叉（统计图「准备中」vs 正文「待准备」）
    st = _FE_CASE.read_text(encoding="utf-8").replace('prepare: "准备中"', 'prepare: "待准备"', 1)
    assert _diff(_fe_case_status(st), case_svc.CASE_STATUS_LABEL), "状态中文分叉没被发现"
    # 尺子自己：空 == 空 必须是「有差异」被 _diff 之外拦住，所以分母断言不能省
    assert _diff({}, {}) == [], "正对照的写法要依赖 _diff 只比内容——分母断言才是防线"


# ══════════════ 发射侧：功能用例走的是同一条流水线 ══════════════
async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str) -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": "MEMBER"}, headers=h)
    assert r.status_code == 200, r.text


async def _chan(session, cid: str, url: str) -> str:
    from datetime import UTC, datetime

    session.add(NotifyChannel(id=cid, name="研发群", type="WEBHOOK", config={"url": url},
                              created_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
    await session.commit()
    return cid


async def _sub(client, h, pid: str, object_type: str, event: str, receivers: list[str],
               cid: str) -> None:
    r = await client.post(_SUBS, json={"project_id": pid, "object_type": object_type,
                                       "event": event, "channel_ids": [cid],
                                       "receivers": receivers}, headers=h)
    assert r.status_code == 201, r.text


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _n_msgs(rec: FakeReceiver, want: int) -> int:
    for _ in range(100):
        if len(rec.received) >= want:
            break
        await asyncio.sleep(0.01)
    return len(rec.received)


async def _quiet(rec: FakeReceiver, expected: int) -> None:
    await asyncio.sleep(0.2)
    assert len(rec.received) == expected, \
        "多出 " + str(len(rec.received) - expected) + " 条：" + _last(rec)[:140]


def _last(rec: FakeReceiver) -> str:
    return rec.received[-1]["json"]["text"]


# ══════ 2. 分叉点③：正文是用例的词，不是缺陷的词 ══════
async def test_case_body_uses_case_flavoured_copy(
    client, session, make_user
) -> None:
    """新建用例的正文：「新建用例」+「功能用例通知」+ /functional/cases/ 跳转。

    只订用例的 CREATE 却收到「新建缺陷」，或跳到 /defects/<用例 id>（一条打不开的链接），
    都是漏改 template 词表的形状。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322a1boss", admin=True)
        pid = await _proj(client, hb, "D322正文")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-a1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "CREATE", ["CREATE_USER", "OPERATOR"], cid)

        c = await _case(client, hb, pid, "登录验证码过期")
        assert await _n_msgs(rec, 1) == 1
        text = _last(rec)
        assert "功能用例通知 · 新建用例" in text, text
        assert "新建缺陷" not in text and "缺陷" not in text, "正文里不许出现别类对象的词"
        assert "（[打开](/functional/cases/" + c["id"] + ")）" in text, text
        assert "#" + str(c["num"]) in text and "登录验证码过期" in text
        seg = text.split("通知给：", 1)[1].splitlines()[0]
        assert seg == boss.name, "CREATE_USER 与 OPERATOR 是同一人：解一次念一次"
    finally:
        rec.stop()


async def test_defect_subscription_never_receives_case_events(
    client, session, make_user
) -> None:
    """对象轴的隔离面：订了缺陷新建的人，建十条用例也不该收到一条。

    反向对照在末尾（同一批 fake 真订一次用例 → 收到），否则前面的 0 只是接收端坏了。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322a2boss", admin=True)
        pid = await _proj(client, hb, "D322隔离")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-a2", rec.url)
        await _sub(client, hb, pid, OBJ_DEFECT, "CREATE", ["OPERATOR"], cid)
        for i in range(3):
            await _case(client, hb, pid, "用例" + str(i))
        await _quiet(rec, 0)

        r = await client.post(_BASE + "/defects", json={
            "project_id": pid, "title": "该发的一条"}, headers=hb)
        assert r.status_code == 201, r.text
        assert await _n_msgs(rec, 1) == 1, "接收端是活的，上面的 0 才是判定生效"
        assert "缺陷通知" in _last(rec)
    finally:
        rec.stop()


# ══════════════ 3. 分叉点①②：关注人表与承办人列解的是用例自己的行 ══════════════
async def test_followers_and_assignee_resolve_from_the_case_tables(
    client, session, make_user
) -> None:
    """FOLLOW_PEOPLE 读 functional_case_follower、PROCESSOR 解 owner_id。

    把 _FOLLOWER_SQL 的 FUNCTIONAL_CASE 一行删掉，这条腿就是「订阅建得出来却永不解出人」；
    把 _ASSIGNEE_KEY 指向 handle_user_id，责任人就永远解不出（用例没这列）。两种都只在这里红。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322b1boss", admin=True)
        owner, _ho = await make_user("d322b1owner")
        watcher, hw = await make_user("d322b1watch")
        pid = await _proj(client, hb, "D322解人")
        for u in (boss, owner, watcher):
            await _member(client, hb, pid, u.id)
        c = await _case(client, hb, pid, "被关注的用例", owner_id=owner.id)
        r = await client.post(f"{_BASE}/functional-cases/{c['id']}/follow",
                              json={"project_id": pid, "case_id": c["id"]}, headers=hw)
        assert r.status_code == 200, r.text
        cid = await _chan(session, "c-d322-b1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "STATUS_CHANGED",
                   ["FOLLOW_PEOPLE", "PROCESSOR", "CREATE_USER"], cid)

        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "case_status": "underway"}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1
        names = _last(rec).split("通知给：", 1)[1].splitlines()[0].split("、")
        assert watcher.name in names, "关注人从用例自己的关注表解出来：" + str(names)
        assert owner.name in names, "PROCESSOR 解的是 owner_id（责任人）：" + str(names)
        assert boss.name in names
    finally:
        rec.stop()


async def test_assign_body_names_the_owner_not_the_handler(
    client, session, make_user
) -> None:
    """ASSIGN 正文写「责任人：某某」，清空写「责任人已清空」——两类对象的称呼各归各。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322b2boss", admin=True)
        owner, _ho = await make_user("d322b2owner")
        pid = await _proj(client, hb, "D322指派")
        for u in (boss, owner):
            await _member(client, hb, pid, u.id)
        cid = await _chan(session, "c-d322-b2", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "ASSIGN", ["OPERATOR"], cid)
        c = await _case(client, hb, pid, "待指派的用例")
        await _quiet(rec, 0)

        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "owner_id": owner.id,
                                     "owner_set": True}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1
        assert "责任人：" + owner.name in _last(rec), _last(rec)
        assert "处理人" not in _last(rec)

        # 同一个责任人原样送回 = 什么都没发生 → 不发（判据是值变了，不是请求带了字段）
        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "owner_id": owner.id,
                                     "owner_set": True}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 1)

        # 清空责任人也算一次分配：活儿没人接了，创建人需要知道
        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "owner_id": None,
                                     "owner_set": True}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 2) == 2
        assert "责任人已清空" in _last(rec), _last(rec)
    finally:
        rec.stop()


# ══════════════ 4. 状态真变才发（人工轴） ══════════════
async def test_only_a_real_case_status_change_fires(
    client, session, make_user
) -> None:
    """改标题不发 → 带同一个 case_status 不发 → 真换态发且带「准备中 → 进行中」。

    「准备中」这两个字来自 functional.services.CASE_STATUS_LABEL，前端词表由上面的相等断言
    钉住——这条腿是那份词表**唯一**被读者看到的时刻。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322c1boss", admin=True)
        pid = await _proj(client, hb, "D322状态")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-c1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "STATUS_CHANGED", ["OPERATOR"], cid)
        c = await _case(client, hb, pid, "支付回调重试")
        await _quiet(rec, 0)

        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "name": "支付回调重试（改题）"}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 0)

        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "case_status": "prepare"}, headers=hb)
        assert r.status_code == 200 and r.json()["case_status"] == "prepare", r.text
        await _quiet(rec, 0)

        r = await client.patch(f"{_BASE}/functional-cases/{c['id']}",
                               json={"project_id": pid, "case_status": "underway"}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1
        text = _last(rec)
        assert "准备中 → 进行中" in text, text
        assert "支付回调重试（改题）" in text, "正文用的是改题之后的标题（commit 之后才发）"
    finally:
        rec.stop()


# ══════════════ 5. 回收站轴：单删 / 批量折叠 / 恢复与彻底删除不发 ══════════════
async def test_recycle_events_collapse_and_the_silent_paths_stay_silent(
    client, session, make_user
) -> None:
    """批量回收 = 一封摘要列出三条；恢复与彻底删除不发（与缺陷轴同裁）。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322d1boss", admin=True)
        pid = await _proj(client, hb, "D322回收")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-d1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "DELETED", ["OPERATOR"], cid)
        cases = [await _case(client, hb, pid, "待回收" + x) for x in ("甲", "乙", "丙")]
        await _quiet(rec, 0)

        r = await client.post(_BASE + "/functional-cases/batch-delete", json={
            "project_id": pid, "case_ids": [c["id"] for c in cases]}, headers=hb)
        assert r.status_code == 200 and r.json()["affected"] == 3, r.text
        assert await _n_msgs(rec, 1) == 1, "三条用例发一封，不是三封"
        text = _last(rec)
        assert "移入回收站（共 3 条）" in text, text
        for x in ("甲", "乙", "丙"):
            assert "待回收" + x in text, "整行列出，不做「只列第一条 + 还有两条」：" + text

        # 同一批再删一次：命中 0 行 = 什么都没变 → 不发（钉的是 `if rows:`）
        r = await client.post(_BASE + "/functional-cases/batch-delete", json={
            "project_id": pid, "case_ids": [c["id"] for c in cases]}, headers=hb)
        assert r.status_code == 200 and r.json()["affected"] == 0, r.text
        await _quiet(rec, 1)

        r = await client.post(f"{_BASE}/functional-cases/{cases[0]['id']}/restore",
                              json={"project_id": pid, "case_id": cases[0]["id"]}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 1)

        # 恢复过的用例再回收一次（单条路径 = 反向对照：证明上面那些 0 不是接收端坏了）
        r = await client.post(f"{_BASE}/functional-cases/{cases[0]['id']}/delete",
                              json={"project_id": pid, "case_id": cases[0]["id"]}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 2) == 2
        assert "（共" not in _last(rec), "单条不写「共 1 条」"

        # 彻底删除只在回收站里能做（409 的门槛先钉住），删成功也不发
        r = await client.post(f"{_BASE}/functional-cases/{cases[0]['id']}/purge", json={
            "project_id": pid, "case_id": cases[0]["id"], "confirm_name": "待回收甲"}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 2)

        # 批量复制不发：MS 的脑图/复制都发 CREATE，本仓故意不发（一次复制 200 条 = 200 封）
        r = await client.post(f"{_BASE}/functional-cases/{cases[1]['id']}/restore",
                              json={"project_id": pid, "case_id": cases[1]["id"]}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 2)

        r = await client.post(_BASE + "/functional-cases/batch-copy", json={
            "project_id": pid, "case_ids": [cases[1]["id"]]}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 2)

        # 单删发一条（反向对照）
        r = await client.post(f"{_BASE}/functional-cases/{cases[1]['id']}/delete",
                              json={"project_id": pid, "case_id": cases[1]["id"]}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 3) == 3, "单条回收要发得出——否则上面那几个 0 只是接收端坏了"
        assert "（共" not in _last(rec), "单条不写「共 1 条」"
    finally:
        rec.stop()


# ══════════════ 6. 评论：只有顶层发 ══════════════
async def test_case_comment_fires_on_top_level_only(
    client, session, make_user
) -> None:
    """顶层评论发 COMMENT、回复不发（与缺陷轴同裁，MS 的 REPLY 不进订阅面）。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322e1boss", admin=True)
        pid = await _proj(client, hb, "D322评论")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-e1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "COMMENT", ["OPERATOR"], cid)
        c = await _case(client, hb, pid, "被评论的用例")
        await _quiet(rec, 0)

        r = await client.post(f"{_BASE}/functional-cases/{c['id']}/comments", json={
            "project_id": pid, "case_id": c["id"], "content": "步骤 3 少了预期结果"}, headers=hb)
        assert r.status_code == 201, r.text
        top = r.json()
        assert await _n_msgs(rec, 1) == 1
        assert "评论：步骤 3 少了预期结果" in _last(rec), _last(rec)

        r = await client.post(f"{_BASE}/functional-cases/{c['id']}/comments", json={
            "project_id": pid, "case_id": c["id"], "content": "已补", "parent_id": top["id"]},
            headers=hb)
        assert r.status_code == 201, r.text
        await _quiet(rec, 1)
    finally:
        rec.stop()


# ══════════════ 7. 自动化执行回写：先读再比，值真变了才发 ══════════════
async def _plan(client, h, pid: str, name: str, *, auto: bool) -> str:
    r = await client.post(_BASE + "/plans", json={
        "project_id": pid, "name": name, "automatic_status_update": auto}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _link(session, pid: str, case_id: str, subject_id: str) -> None:
    from app.modules.functional.models import FunctionalCaseAutomationLink

    session.add(FunctionalCaseAutomationLink(
        project_id=pid, case_id=case_id, subject_type="api_case", subject_id=subject_id,
        created_by="sys"))
    await session.commit()


async def _run_link(session, pid: str, plan_id: str, run_id: str) -> None:
    """D374：回填 handler 读的是 run 行上的 plan_id（不是旧的 run→计划关联表），所以这条腿
    造一行真 RunRecord 并盖 plan_id；status 无所谓（handler 只 join 出来读计划开关）。
    plan_id=NULL 的「非计划 run」对照不种行（run-d322-unlinked 走的就是无行分支）。"""
    from app.modules.execution.models import RunRecord

    session.add(RunRecord(
        id=run_id, project_id=pid, subject_type="api_case", subject_id="api-subj",
        subject_name="d322 run", trigger="manual", status="passed", plan_id=plan_id))
    await session.commit()


async def _sync(client, h, pid: str, run_id: str, subject_id: str, status: str) -> dict:
    r = await client.post(_BASE + "/functional-cases/automation-status-sync", json={
        "project_id": pid, "run_id": run_id, "subject_type": "api_case",
        "subject_id": subject_id, "status": status}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _case_status(client, h, pid: str, case_id: str) -> str:
    r = await client.get(f"{_BASE}/functional-cases/{case_id}",
                         params={"project_id": pid, "case_id": case_id}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["case_status"]


async def test_automation_writeback_fires_only_for_rows_that_moved(
    client, session, make_user
) -> None:
    """计划开关打开时：跑通 → 已完成并发的这条**必须是「准备中 → 已完成」**。

    第二腿（再跑一次同样 passed）是这条判据的全部价值：原来是盲覆盖（一条 UPDATE 打全部
    id），改不成「先读当前值再比」的话，每次回归跑都给同一条用例发一条「状态没变的状态变化」——
    跑一次通知一次的狼来了，几天后所有人关掉订阅。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322f1boss", admin=True)
        pid = await _proj(client, hb, "D322回写")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-f1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "STATUS_CHANGED", ["OPERATOR"], cid)
        c = await _case(client, hb, pid, "被自动化覆盖的用例")
        await _link(session, pid, c["id"], "api-subj-1")
        await _run_link(session, pid, await _plan(client, hb, pid, "D322计划", auto=True),
                        "run-d322-1")
        await _quiet(rec, 0)

        await _sync(client, hb, pid, "run-d322-1", "api-subj-1", "passed")
        assert await _n_msgs(rec, 1) == 1
        text = _last(rec)
        assert "准备中 → 已完成" in text, text
        assert await _case_status(client, hb, pid, c["id"]) == "completed"

        await _sync(client, hb, pid, "run-d322-1", "api-subj-1", "passed")
        await _quiet(rec, 1)

        # 跑挂 → 进行中（目标态不同，仍是「真变了」）
        await _sync(client, hb, pid, "run-d322-1", "api-subj-1", "failed")
        assert await _n_msgs(rec, 2) == 2
        assert "已完成 → 进行中" in _last(rec), _last(rec)

        # 非计划 run（没有 run 行 / run 行 plan_id 为 NULL）= 与计划无关的执行，不动状态也不发
        await _sync(client, hb, pid, "run-d322-unlinked", "api-subj-1", "passed")
        await _quiet(rec, 2)
    finally:
        rec.stop()


async def test_writeback_respects_the_plan_switch_off(
    client, session, make_user
) -> None:
    """开关关着的计划：一条都不改、一条都不发（D292 的默认老行为，别被通知顺手打开）。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322f2boss", admin=True)
        pid = await _proj(client, hb, "D322回写关")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-f2", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "STATUS_CHANGED", ["OPERATOR"], cid)
        c = await _case(client, hb, pid, "开关关着的用例")
        await _link(session, pid, c["id"], "api-subj-2")
        await _run_link(session, pid, await _plan(client, hb, pid, "D322计划关", auto=False),
                        "run-d322-2")
        await _quiet(rec, 0)
        await _sync(client, hb, pid, "run-d322-2", "api-subj-2", "passed")
        await _quiet(rec, 0)
        assert await _case_status(client, hb, pid, c["id"]) == "prepare", \
            "开关关着却回填了状态"
    finally:
        rec.stop()


# ══════════════ 8. 钩子层：对象词表外的行为是「什么都不做」，不是抛 ══════════════
async def test_unknown_object_type_resolves_nobody_and_sends_nothing(
    client, session, make_user
) -> None:
    """词表外的对象（比如直接调钩子时传 "CASE"）：一条都不发，且**不抛**。

    这条钉的是「表里没有 = 一类没关注人可解」而不是「查全表 / KeyError」。抛会撞上 core
    的吞异常点，回执消失、日志里全是栈，而业务保存照样成功——那是最难查的一种假象。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d322g1boss", admin=True)
        pid = await _proj(client, hb, "D322枚外对象")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d322-g1", rec.url)
        await _sub(client, hb, pid, OBJ_CASE, "CREATE",
                   ["OPERATOR", "FOLLOW_PEOPLE", "PROCESSOR"], cid)
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="CASE", event="CREATE",
            objects=[{"id": "x1", "num": 1, "title": "枚外对象的行", "status": "prepare",
                      "owner_id": boss.id, "created_by": boss.id}],
            operator_id=boss.id)
        assert out == [], "对象不匹配却发出去了（订阅行是 FUNCTIONAL_CASE）：" + str(out)
        await _quiet(rec, 0)
        # 同一份载荷换成真对象 → 发得出（反向对照）
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type=OBJ_CASE, event="CREATE",
            objects=[{"id": "x1", "num": 1, "title": "枚外对象的行", "status": "prepare",
                      "owner_id": boss.id, "created_by": boss.id}],
            operator_id=boss.id)
        assert out and out[0]["object_type"] == OBJ_CASE, str(out)
        assert await _n_msgs(rec, 1) == 1
    finally:
        rec.stop()
