"""误报规则匹配（D325）：规则库与执行结果之间唯一的桥。

三件事都必须是纯函数，因为两侧的执行核形状不同却要说同一种话：
- 接口域 `api_test._execute_case` 拿到的是 `execution.core.RunResult`；
- 场景引擎的 `_send` 拿到的是 `StepOutcome` + detail dict（响应体可能已被
  `offload_detail` 外置，所以判定必须在响应还在手上的那一刻做并把结论记下来）。
两侧都不该各自抄一份 `if pattern in body`——一份口径两处手写必然漂移。

与 MeterSphere 的对应关系（GPLv3 源码只读，仅记口径）：
- 判定门 `FakeErrorUtils.java:52`：命中规则本身不改状态，只有两条环境开关决定它。
  `higher_than_error` 管「请求失败/断言失败」的命中要不要置误报，
  `higher_than_success` 管「本来通过」的命中要不要置误报。
- 主体轴 `FakeErrorUtils.java:30-50`：Response Code / Response Headers / Response Data；
  未知主体 = 不匹配（`default -> item.setPass(false)`）。
- 条件轴 `parseResponseCode`：包含 / 不包含 / 等于 / 开头是 / 结尾是。
- 取规则只取启用的（`ApiFakeErrorUtil.andStatusEqualTo(true)`）。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

# 规则库的枚举（project_settings 的 schema pattern 与此同源，勿增删其一）：
# 词表契约测试会同时扫这两处，漂移就直接红。
SUBJECT_PATTERN = "^(status|headers|body|any)$"
MATCH_TYPE_PATTERN = "^(contains|not_contains|equals|starts_with|ends_with|regex|exact)$"

# 环境侧两条开关的默认值＝「本功能上线前的行为」：误报库存在但不参与判定。
FAKE_ERROR_DEFAULTS: dict[str, bool] = {
    "enabled": False,
    "higher_than_error": True,
    "higher_than_success": False,
}

SUBJECT_LABELS: dict[str, str] = {"status": "响应码", "headers": "响应头", "body": "响应体", "any": "任意"}
MATCH_TYPE_LABELS: dict[str, str] = {
    "contains": "包含",
    "not_contains": "不包含",
    "equals": "等于",
    "starts_with": "开头是",
    "ends_with": "结尾是",
    "regex": "正则",
    "exact": "完全相同",
}

# 命中之后、且环境允许置误报时，落库的 run_record.status 值。
FAKE_ERROR_STATUS = "fake_error"

# 步骤层（engine 的 StepOutcome.status，见 handlers.STATUS）里「不算失败」的三个结论。
# 一处定义、四个调用点共用（runner 的兄弟循环与 _top_status、handlers 的容器归并与
# make_runner 兄弟循环）——这份枚举此前手抄在各调用点，D325 加 fake_error 时只改了
# _top_status 一处，于是同一次误报执行出现了三种互相矛盾的口径：运行结论认它是误报，
# fail_fast 却把它当失败停掉后续步骤（免罪了这一步、把后面几步一起判死刑），容器又把
# 它归并成 fail。免罪的语义是「这次不追究」：既不通过（不算进 pass_rows），也不追究。
STEP_NOT_FAILING = ("pass", "skip", FAKE_ERROR_STATUS)


@dataclass(frozen=True)
class FakeErrorRule:
    """一条规则的匹配视图（不依赖 ORM，供执行核与测试共用）。"""

    rule_id: str
    name: str
    pattern: str
    subject: str = "any"
    match_type: str = "contains"


@dataclass(frozen=True)
class MatchHit:
    rule_id: str
    name: str
    subject: str
    match_type: str


@dataclass
class MatchReport:
    """一轮匹配的结论——刻意与「最终状态」分开表达。

    `ok_to_mark` 只说明「命中了规则 + 两条环境门允许」；状态字由调用方落。
    两条腿的落法对称，这是刻意的（对齐 `FakeErrorUtils.java:52`）：
    - 原本失败（断言不通过）+ `higher_than_error` → 这次结果置 `fake_error`；
    - 原本通过 + `higher_than_success` → 同样置 `fake_error`，不是留作 `passed`。
      否则「断言成功时置误报」这条开关在我们这里就没人读——画在设置页上却
      不改变任何行为＝假控件。语义：误报＝这次结果既不算通过也不算失败，
      只算「已执行且已知有问题」（MS：executedCount = 未通过 + 误报 + 通过）。

    一条不在覆盖范围内的腿：请求本身没发出去（`RunResult.ok=False`，连接失败/超时）。
    那种运行没有响应体、响应头与状态码可比，规则命中无从谈起，直接留 `error`。
    """

    hits: list[MatchHit] = field(default_factory=list)
    ok_to_mark: bool = False
    enabled: bool = False
    reason: str | None = None

    @property
    def hit_names(self) -> list[str]:
        return [h.name for h in self.hits]

    def as_record(self) -> dict[str, Any] | None:
        """落进 RunResult.fake_error / 步骤 detail 的形态（只有真被允许标误报才有内容）。

        存名字而不是只存一个 bool：报告侧要能回答「凭哪条规则免罪的」，
        否则用户看到一条误报却查不到依据，等价于一个不可解释的状态。
        """

        if not self.ok_to_mark:
            return None
        return {
            "rule_names": self.hit_names,
            "rule_ids": [h.rule_id for h in self.hits],
            "subjects": sorted({h.subject for h in self.hits}),
        }


def config_flags(config: Any) -> dict[str, bool]:
    """把环境 config（可能是 None / 任意 JSON）读成三条布尔开关，缺省即用默认值。"""

    raw = config if isinstance(config, dict) else {}
    out: dict[str, bool] = {}
    for key, default in FAKE_ERROR_DEFAULTS.items():
        val = raw.get(key)
        out[key] = val if isinstance(val, bool) else default
    return out


def applies(flags: dict[str, bool], *, passed: bool) -> bool:
    """两条环境门：本次命中的规则有没有资格改变结果状态。"""

    if not flags.get("enabled", False):
        return False
    return flags["higher_than_success"] if passed else flags["higher_than_error"]


def terminal_status(*, ok: bool, passed: bool, marked: bool) -> str:
    """一次运行最终落库的 run_record.status（execution.save_run 唯一调用点）。

    顺序是刻意的：
    - `not ok` 优先于误报——请求没发出去就没有可比对的响应，也不该被免罪成误报；
    - `marked` 优先于 passed/failed——误报的语义是「这次结果既不计通过也不计失败」，
      若只在失败时生效，`higher_than_success` 那条环境开关就永远没人读（假控件）。
    """

    if not ok:
        return "error"
    if marked:
        return FAKE_ERROR_STATUS
    return "passed" if passed else "failed"


def _subject_text(rule: FakeErrorRule, resp: dict[str, Any]) -> str | None:
    """按主体轴取待比对文本；None = 这个主体本次无从比对（视为不匹配）。"""

    if rule.subject == "status":
        status = resp.get("status")
        return None if status is None else str(status)
    if rule.subject == "headers":
        headers = resp.get("headers") or {}
        if not isinstance(headers, dict):
            return None
        return "\n".join(f"{k}:{v}" for k, v in headers.items())
    if rule.subject == "body":
        body = resp.get("body_text")
        return None if body is None else str(body)
    if rule.subject == "any":
        parts: list[str] = []
        status = resp.get("status")
        if status is not None:
            parts.append(str(status))
        headers = resp.get("headers") or {}
        if isinstance(headers, dict):
            parts.extend(f"{k}:{v}" for k, v in headers.items())
        body = resp.get("body_text")
        if body is not None:
            parts.append(str(body))
        return "\n".join(parts)
    return None  # 未知主体＝不匹配（MS 的 default 分支）


def matches(rule: FakeErrorRule, resp: dict[str, Any]) -> bool:
    text = _subject_text(rule, resp)
    if text is None:
        return False
    pat = rule.pattern
    mt = rule.match_type
    if mt == "contains":
        return pat in text
    if mt == "not_contains":
        return pat not in text
    if mt in ("equals", "exact"):
        return text == pat
    if mt == "starts_with":
        return text.startswith(pat)
    if mt == "ends_with":
        return text.endswith(pat)
    if mt == "regex":
        try:
            return re.search(pat, text) is not None
        except re.error:
            return False  # 建规则时已校验过；执行期绝不因规则而抛
    return False


def match_rules(rules: list[FakeErrorRule], resp: dict[str, Any]) -> list[MatchHit]:
    hits: list[MatchHit] = []
    for rule in rules:
        if matches(rule, resp):
            hits.append(MatchHit(rule.rule_id, rule.name, rule.subject, rule.match_type))
    return hits


def rules_from_dicts(items: Any) -> list[FakeErrorRule]:
    """REGISTRY 取回的规则视图（dict / BaseModel 混合）→ 匹配用的规则对象。

    容错到「坏行丢掉」而不是抛：执行期因为一条设置页里的规则而让整个运行报错，
    用户看到的会是「一跑就 500」，而真正该红的是写入口（schema pattern 已挡）。
    """

    out: list[FakeErrorRule] = []
    for it in items or []:
        d = it if isinstance(it, dict) else getattr(it, "__dict__", {})
        rid = str(d.get("rule_id") or d.get("id") or "")
        pat = d.get("pattern")
        if not rid or not isinstance(pat, str) or not pat:
            continue
        subject_raw = d.get("subject")
        mt_raw = d.get("match_type")
        subject = subject_raw if isinstance(subject_raw, str) else "any"
        mt = mt_raw if isinstance(mt_raw, str) else "contains"
        out.append(FakeErrorRule(rule_id=rid, name=str(d.get("name") or rid),
                                 pattern=pat, subject=subject, match_type=mt))
    return out


def response_view(resp: Any) -> dict[str, Any]:
    """把执行核的响应形状归一成匹配要读的三段（RunResult / detail dict 都能进来）。"""

    if isinstance(resp, dict):
        return {"status": resp.get("status"), "headers": resp.get("headers") or {},
                "body_text": resp.get("body_text") if resp.get("body_text") is not None
                else resp.get("body")}
    return {"status": getattr(resp, "status", None),
            "headers": getattr(resp, "headers", None) or {},
            "body_text": getattr(resp, "body_text", None)}


def decide(rules: list[FakeErrorRule], resp: dict[str, Any], *, flags: dict[str, bool], passed: bool) -> MatchReport:
    """一次完整判定：规则命中 + 环境门 → 是否允许标误报。"""

    report = MatchReport(enabled=flags.get("enabled", False))
    if not report.enabled:
        report.reason = "环境未开启误报判定"
        return report
    report.hits = match_rules(rules, resp)
    if not report.hits:
        report.reason = "无命中规则"
        return report
    if not applies(flags, passed=passed):
        report.reason = (
            "环境未开启「断言失败时置误报」" if not passed else "环境未开启「断言成功时置误报」"
        )
        return report
    report.ok_to_mark = True
    return report
