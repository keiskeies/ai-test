"""D339（审计 A5）：功能用例 XMind 文件 ⇄ 站内用例的纯翻译层，不碰 DB / ctx。

为什么自己做而不引库：MS 用 `com.github.eljah:xmindjbehaveplugin:0.8`
（`G:/meterspher/pom.xml:50`、`framework/sdk-parent/sdk/pom.xml:349-353`）写出真 ZIP。那是 GPLv3 项目，
不进我们依赖；而 `.xmind` 本身就是「一个 ZIP + 几个 JSON」，stdlib `zipfile` + `json` 足够。

互操作的本体是**节点标题词表**，不是文件格式：`tc[-P0]:名称` 是用例、`id:` 编号、`pc:` 前置、
`rc:` 备注、`tag:` 标签，步骤是子节点、预期结果是步骤的子节点。取证见审计 §A5（`XmindExportUtil.java:200-246`
/ `XmindCaseParser.java:75-79`）。采用同一词表才谈得上「导出的能进 MS、MS 导出的能进我们」——这是 A5
唯一可证伪的复刻断言。MS 模板里的实际写法是 `tc-p1：测试用例1`（**全角冒号 + 小写优先级**），所以
解析侧对冒号半/全角、`P`/`p` 大小写都宽容；写出一律用半角 + 大写，保持我们自己产出的字节稳定可比。

诚实边界（都测过，别当已完成别的能力）：
- **只写 Zen（`content.json`）一种**。MS 两种都收（`XmindParser.java:113-125`），我们读也只认 Zen；
  收到 XMind 8 的老格式（只有 `content.xml`）**明确报错**，不静默当空文件——静默会让用户以为
  「导进来 0 条是因为我脑图是空的」。
- `id:` 的载体是 `FunctionalCase.num`（project 内唯一，`models.py:59`）。它是**唯一**能跨文件认回同一条
  用例的钥匙；名称没有唯一约束，所以「不带 id 的行 = 新建」是口径而不是妥协。
- 不写 `content.xml`、不写缩略图、不写 theme：它们是 XMind 客户端的显示资产，与用例数据无关。
- 解析全程**不用递归**（显式栈）。脑图深度由用户手搓，递归会在畸形深树上 RecursionError → 500；
  显式栈把同样的输入变成一条行级错误。
"""

from __future__ import annotations

import json
import re
import uuid
import zipfile
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from io import BytesIO
from typing import Any

# ── 词表（单一来源：导入、导出、模板、静态门都读这里，第十一形状「同一枚举两端手写」在这里钉死）──
TOKEN_ID = "id"
TOKEN_PRECONDITION = "pc"
TOKEN_REMARK = "rc"
TOKEN_TAG = "tag"
# 解析用的正则**由这组常量拼出来**，不重抄一遍字面量：否则「加了常量忘了加正则」会表现为
# 导出的字段行导入时被当成步骤——一条会静默写坏数据的分叉，而静态门看不见（词表两边都合法）。
FIELD_TOKENS: tuple[str, ...] = (TOKEN_ID, TOKEN_PRECONDITION, TOKEN_REMARK, TOKEN_TAG)
# `tc` / `tc-P0:` / `tc-p1：` 三种写法都要认（MS 导出用大写 P，MS 自带模板用小写 p + 全角冒号）。
_TC_RE = re.compile(r"^tc\s*(?:[-－]\s*([Pp]\s*[0-3]))?\s*[:：]\s*(.*)$", re.S)
_TOKEN_RE = re.compile(rf"^({'|'.join(FIELD_TOKENS)})\s*[:：]\s*(.*)$", re.S)

PRIORITIES: tuple[str, ...] = ("P0", "P1", "P2", "P3")
DEFAULT_PRIORITY = "P2"
MODULE_SEP = "/"
MAX_NODES = 20000
MAX_CASES = 2000
MAX_STEPS_PER_CASE = 200
MAX_MODULE_DEPTH = 50
# 与库里列宽一致：超了不是 422 而是数据库 1406 → 500，所以必须在翻译层就挡住。
MAX_NAME_LEN = 255
MAX_MODULE_NAME_LEN = 200
MAX_TEXT_LEN = 65535
# 单行步骤的上限沿用 `schemas.CaseStep` 的 max_length（两处必须同值，见 _check_case_fields）。
STEP_FIELD_LEN = 2000
# 标签合计串上限 = `functional_case.tags` 的 String(1000)（`shared/tags.join_tags` 同值）。
TAGS_TOTAL_LEN = 1000

_CONTENT_JSON = "content.json"
_CONTENT_XML = "content.xml"
_METADATA_JSON = "metadata.json"
_MANIFEST_JSON = "manifest.json"


class XmindFormatError(ValueError):
    """整份文件层面的错误（不是节点级）：不是 zip、没有 content.json、结构不合法。

    节点级的错（坏 `id:`、用例挂用例、超长）**不抛**，一律攒进
    `XmindCase.node_errors` → `XmindParseResult.errors`：一处错不该吃掉同一用例里
    其余的问题，否则用户要一轮一轮地改（Excel 那边一屏给全行错，口径要一致）。
    """


@dataclass
class XmindStep:
    desc: str = ""
    expected: str = ""


@dataclass
class XmindCase:
    """一条用例的导入产物。`module_path` 为空元组 = 未分类（直接挂在根节点下）。"""

    name: str
    priority: str = DEFAULT_PRIORITY
    num: int | None = None
    module_path: tuple[str, ...] = ()
    precondition: str | None = None
    remark: str | None = None
    tags: list[str] = field(default_factory=list)
    steps: list[XmindStep] = field(default_factory=list)
    # 「这条子树里有东西我拒绝解释」（用例挂用例、步骤超限）——不静默丢，交给 errors 汇总。
    node_errors: list[str] = field(default_factory=list)


@dataclass
class XmindParseResult:
    cases: list[XmindCase] = field(default_factory=list)
    module_paths: list[tuple[str, ...]] = field(default_factory=list)
    errors: list[dict[str, str]] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


def _norm_priority(raw: str | None) -> str:
    if not raw:
        return DEFAULT_PRIORITY
    v = raw.replace(" ", "").upper()
    return v if v in PRIORITIES else DEFAULT_PRIORITY


def _clip(v: str | None) -> str:
    return (v or "").strip()


# ══════════════════════════ 解析：文件字节 → 用例 ══════════════════════════


def read_archive(raw: bytes) -> dict[str, bytes]:
    """拆 ZIP。不是 zip / 没有 content.json 都抛 `XmindFormatError`（带指路文案）。"""
    try:
        with zipfile.ZipFile(BytesIO(raw)) as zf:
            names = set(zf.namelist())
            blobs = {n: zf.read(n) for n in zf.namelist()}
    except zipfile.BadZipFile as e:
        raise XmindFormatError("不是有效的 .xmind 文件（打不开这个压缩包）：请用 XMind 另存为 .xmind 或本平台导出的文件") from e
    if _CONTENT_JSON in names:
        return blobs
    if _CONTENT_XML in names:
        raise XmindFormatError(
            "只支持 XMind Zen/2020 及以后的格式（content.json），这份是 XMind 8 老格式（content.xml）："
            "请在 XMind 里重新导出一份，或改用 Excel 导入")
    raise XmindFormatError("这个压缩包里找不到 content.json，不像 .xmind 文件")


def _root_topic(blobs: dict[str, bytes]) -> dict[str, Any]:
    try:
        content = json.loads(blobs[_CONTENT_JSON].decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise XmindFormatError(f"content.json 不是合法 JSON：{e}") from e
    # 真文件的顶层是 sheet 数组（MS 自带模板实测 `[{"id","title","rootTopic",...}]`）。
    if isinstance(content, dict):
        sheets = [content]
    elif isinstance(content, list):
        sheets = content
    else:
        raise XmindFormatError("content.json 顶层既不是数组也不是对象，无法定位脑图")
    sheet = next((s for s in sheets if isinstance(s, dict) and isinstance(s.get("rootTopic"), dict)), None)
    if sheet is None:
        raise XmindFormatError("content.json 里没有 rootTopic，无法定位脑图")
    return sheet["rootTopic"]


def _attached(topic: dict[str, Any]) -> list[dict[str, Any]]:
    kids = (topic.get("children") or {}).get("attached") or []
    return [k for k in kids if isinstance(k, dict)]


def _title(topic: dict[str, Any]) -> str:
    return str(topic.get("title") or "").strip()


def parse_document(raw: bytes) -> XmindParseResult:
    """脑图 → 用例 + 需要创建的模块路径 + 逐节点错误。

    遍历口径（与 MS `XmindCaseParser.recursion` 同尺）：不是 `tc` 的节点是模块、并进路径；
    `tc` 节点是用例、**它的子节点不再当模块**（那是 `id:`/`pc:`/步骤）。用例下面的子树里若还出现
    `tc`，那是用户把用例挂在了用例下——报错而不是静默忽略，静默会让人以为导进来了。
    """
    root = _root_topic(read_archive(raw))
    res = XmindParseResult()
    seen_nodes = 0
    # 显式栈：(topic, 模块路径)。倒序入栈以保持文档顺序。
    stack: list[tuple[dict[str, Any], tuple[str, ...]]] = [(root, ())]
    while stack:
        topic, path = stack.pop()
        title = _title(topic)
        tc = _TC_RE.match(title)
        if topic is not root and tc:
            case = _case_from(topic, path, tc)
            if len(res.cases) >= MAX_CASES:
                res.errors.append({"path": _join(path, case.name),
                                   "message": f"用例数超过上限 {MAX_CASES} 条，请拆分脑图后分批导入"})
                continue
            res.cases.append(case)
            if case.module_path:
                _remember_module(res, case.module_path)
            continue
        if title:
            if topic is not root and len(title) > MAX_MODULE_NAME_LEN:
                res.errors.append({"path": _join(path, title),
                                   "message": f"模块名超过 {MAX_MODULE_NAME_LEN} 字符"})
                continue
            if topic is not root:
                if len(path) + 1 > MAX_MODULE_DEPTH:
                    res.errors.append({"path": _join(path, title),
                                       "message": f"模块层级超过 {MAX_MODULE_DEPTH} 层"})
                    continue
                path = path + (title,)
                _remember_module(res, path)
        kids = _attached(topic)
        seen_nodes += len(kids)
        if seen_nodes > MAX_NODES:
            raise XmindFormatError(f"脑图节点数超过上限 {MAX_NODES}，请拆分后再导入")
        for kid in reversed(kids):
            stack.append((kid, path))
    if res.cases:
        _check_case_fields(res)
    return res


def _remember_module(res: XmindParseResult, path: tuple[str, ...]) -> None:
    """父路径先于子路径登记——服务层据此按序建模块，不用再做拓扑排序。"""
    if path and path not in res.module_paths:
        res.module_paths.append(path)


def _join(path: tuple[str, ...], *parts: str) -> str:
    return MODULE_SEP.join([*path, *([p for p in parts if p])])


def _case_from(case_topic: dict[str, Any], path: tuple[str, ...],
               tc: re.Match[str]) -> XmindCase:
    name = _clip(tc.group(2))
    case = XmindCase(name=name, priority=_norm_priority(tc.group(1)), module_path=path)
    for kid in _attached(case_topic):
        kt = _title(kid)
        tk = _TOKEN_RE.match(kt)
        if tk:
            key, val = tk.group(1).lower(), _clip(tk.group(2))
            if key == TOKEN_ID:
                num = _parse_num(val)
                if num is None:
                    # 记错但**继续**：一处坏 id 不该吃掉这条用例里其余的问题，
                    # 否则用户要一轮一轮地改（Excel 那边是一屏给全行错的，口径要一致）。
                    case.node_errors.append(f"id: 后面的编号不是整数：{val[:20]!r}")
                else:
                    case.num = num
            elif key == TOKEN_PRECONDITION:
                case.precondition = val or None
            elif key == TOKEN_REMARK:
                case.remark = val or None
            elif key == TOKEN_TAG:
                # 多个 `tag:` 子节点要合并：MS 一份脑图里常按行写多个标签。
                case.tags.extend(t for t in val.split(",") if _clip(t))
            continue
        if _TC_RE.match(kt):
            case.node_errors.append(
                f"用例下又挂了用例「{kt[:20]}」：用例的子节点只能是步骤或 id:/pc:/rc:/tag:")
            continue
        # 普通子节点 = 步骤描述；它自己的第一个子节点 = 预期结果（MS `getSteps` 同尺）。
        expects = [_title(g) for g in _attached(kid) if _title(g)]
        case.steps.append(XmindStep(desc=kt, expected=expects[0] if expects else ""))
    if len(case.steps) > MAX_STEPS_PER_CASE:
        case.steps = case.steps[:MAX_STEPS_PER_CASE]
        case.node_errors.append(f"步骤超过 {MAX_STEPS_PER_CASE} 行，已截断")
    case.tags = list(dict.fromkeys(t for t in case.tags if _clip(t)))
    return case


def _parse_num(val: str) -> int | None:
    try:
        return int(val)
    except ValueError:
        return None


def _check_case_fields(res: XmindParseResult) -> None:
    for c in res.cases:
        where = _join(c.module_path, c.name or "(无名用例)")
        if not c.name:
            res.errors.append({"path": where, "message": "用例名为空：`tc:` 后面要写名称"})
        elif len(c.name) > MAX_NAME_LEN:
            res.errors.append({"path": where, "message": f"用例名超过 {MAX_NAME_LEN} 字符"})
        for extra in c.node_errors:
            res.errors.append({"path": where, "message": extra})
        steps_json_len = 0
        for s in c.steps:
            if len(s.desc) > STEP_FIELD_LEN or len(s.expected) > STEP_FIELD_LEN:
                res.errors.append({"path": where, "message": f"步骤或预期结果超过 {STEP_FIELD_LEN} 字符"})
            steps_json_len += len(s.desc) + len(s.expected)
        # 长度按**最终落库那一串**判，不按单行判。`steps` 存的是 JSON 文本：200 行 ×
        # 2000 字符的单行都合法，`_dump_steps` 出来却是 41 万字符，直接撞 `Text` 的 65535
        # 变 1406（500）。单行上限管不住聚合，所以这里单独量一次聚合。
        if steps_json_len > MAX_TEXT_LEN:
            res.errors.append({"path": where, "message":
                               f"步骤合计内容超过 {MAX_TEXT_LEN} 字符（整份步骤存成一列 JSON）"})
        # `join_tags` 在**写阶段**才抛 422，而模块那一步已经 commit 过了（见
        # `xmind_routes` 的 3b）。所以标签长度必须在翻译层判掉，不能留给它。
        tags_len = len(",".join(dict.fromkeys(t.strip() for t in c.tags if t.strip())))
        if tags_len > TAGS_TOTAL_LEN:
            res.errors.append({"path": where, "message":
                               f"标签合计超过 {TAGS_TOTAL_LEN} 字符（标签存成一列逗号串）"})
        for field_name, raw in (("前置条件", c.precondition), ("备注", c.remark)):
            if raw and len(raw) > MAX_TEXT_LEN:
                res.errors.append({"path": where,
                                   "message": f"{field_name}超过 {MAX_TEXT_LEN} 字符"})


# ══════════════════════════ 生成：站内数据 → 文件字节 ══════════════════════════


def _topic(title: str, children: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    t: dict[str, Any] = {"id": str(uuid.uuid4()), "title": title}
    if children:
        t["children"] = {"attached": children}
    return t


def case_titles(case: XmindCase) -> list[str]:
    """一条用例的**字段行**标题序列：`id:`/`pc:`/`tag:`/`rc:`（步骤不在这里，它是独立节点）。

    导出、模板、以及「词表是否只有一处定义」的静态门共用这一个函数——词表若分叉，这里先红。
    顺序即写出顺序：编号在前，备注在后，与 MS 导出的观感一致。
    """
    titles: list[str] = []
    if case.num is not None:
        titles.append(f"{TOKEN_ID}:{case.num}")
    if case.precondition:
        titles.append(f"{TOKEN_PRECONDITION}:{case.precondition}")
    if case.tags:
        titles.append(f"{TOKEN_TAG}:{','.join(case.tags)}")
    if case.remark:
        titles.append(f"{TOKEN_REMARK}:{case.remark}")
    return titles


def case_title(case: XmindCase) -> str:
    return f"tc-{case.priority}:{case.name}"


def build_document(root_title: str, module_paths: Iterable[Sequence[str]],
                   cases: Sequence[XmindCase]) -> bytes:
    """模块路径 + 用例 → 一份 `.xmind` 的字节。

    树先拼成「父路径 → 子名列表」的字典（保序，导出字节才稳定），再由 build 递归落成节点；
    build 的递归深度受解析侧 MAX_MODULE_DEPTH 约束，不会因用户手搓的深树爆栈。
    """
    kids: dict[tuple[str, ...], list[str]] = {}
    for path in module_paths:
        p = tuple(x for x in path if x)
        if not p:
            continue
        for i in range(1, len(p) + 1):
            frag = p[:i]
            if frag not in kids:
                kids[frag] = []
                bucket = kids.setdefault(frag[:-1], [])
                if frag[-1] not in bucket:
                    bucket.append(frag[-1])

    case_nodes: dict[tuple[str, ...], list[dict[str, Any]]] = {}
    for c in cases:
        cases_at = case_nodes.setdefault(tuple(x for x in c.module_path if x), [])
        step_nodes = [_topic(s.desc or " ", [_topic(s.expected)] if s.expected else None)
                      for s in c.steps if s.desc or s.expected]
        # 字段行在前、步骤在后：与 MS 导出的子节点顺序一致，往返时 diff 才只有 id 在变。
        cases_at.append(_topic(case_title(c),
                               [_topic(t) for t in case_titles(c)] + step_nodes))

    def build(path: tuple[str, ...]) -> dict[str, Any]:
        children = [build(path + (n,)) for n in kids.get(path, [])]
        children.extend(case_nodes.get(path, []))
        title = path[-1] if path else root_title
        return _topic(title, children)

    # build 本身是递归的，但深度受 MAX_MODULE_DEPTH 约束（解析侧已挡，导出侧来自库里同一棵树）。
    root = build(())
    sheet = {"id": str(uuid.uuid4()), "title": root_title, "rootTopic": root,
             "topicPositioning": "fixed"}
    content = json.dumps([sheet], ensure_ascii=False).encode("utf-8")
    meta = json.dumps({"creator": {"name": "TestPilot", "version": "1.0"}},
                      ensure_ascii=False).encode("utf-8")
    manifest = json.dumps({"file-entries": {_CONTENT_JSON: {}, _METADATA_JSON: {}}},
                          ensure_ascii=False).encode("utf-8")
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(_CONTENT_JSON, content)
        zf.writestr(_METADATA_JSON, meta)
        zf.writestr(_MANIFEST_JSON, manifest)
    return buf.getvalue()
