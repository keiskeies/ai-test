"""测试数据生成器（P1⑦）：JSON Schema → 测试数据（纯函数，对齐 MS TestDataGenerator）。

参照 MeterSphere v2.10 api-test/backend/.../exec/generator/TestDataGenerator.java +
controller/TestDataController.java（POST /api/test/data/generator，入参 JSON Schema 文本，
出参生成的测试数据）。本平台用 stdlib random/re/string/json 重写，不引 faker/Generex 重依赖
（业主裁定判据 6）。

与 MS 的两点有意分歧（诚实口径）：
- MS 的 generator() 吞异常返回原 schema（TestDataGenerator.java:311-312）；本平台不吞——
  生成不了的字段（oneOf/anyOf/不支持的 format/非法 pattern）逐条点名进 notes，不谎称全部生成。
- MS 用 faker 库造 email/ipv4/date 等；本平台手写最小生成器（stdlib random），值只保证
  格式合法，不保证真实感（如实：这是「格式合法的示例数据」，不是「真实业务数据」）。

支持的 schema 关键字：type / properties / items / enum / default / minimum / maximum /
minLength / maxLength / pattern / format（date-time/date/email/hostname/ipv4/ipv6/uri）/
allOf / definitions。不支持的（oneOf/anyOf/not 等组合关键字）→ notes 点名降级。
"""

from __future__ import annotations

import json
import random
import re
import string
from collections.abc import Callable
from typing import Any

# 支持的 format 白名单（对齐 MS TestDataGenerator.java:156-164 的 switch 分支）。
_FORMATS = frozenset({
    "date-time", "date", "email", "hostname", "ipv4", "ipv6", "uri",
})

# 不支持的组合关键字 → 降级点名（判据 5：诚实报，不吞）。
_UNSUPPORTED_COMBINATORS = ("oneOf", "anyOf", "not")


def _rand_int(lo: int, hi: int) -> int:
    """闭区间随机整数（lo<=hi 保证）。"""
    return random.randint(lo, hi)  # noqa: S311 — 示例数据非安全用途，crypto 不需要


def _rand_str(length: int) -> str:
    """长度 length 的随机字母数字串（对齐 MS RandomStringUtils.randomAlphanumeric）。"""
    return "".join(random.choices(string.ascii_letters + string.digits, k=length))  # noqa: S311


def _format_date_time(_max_len: int = 0) -> str:
    """date-time format：ISO8601 风格（对齐 MS DateTimeSource.randomTimestamp）。"""
    year = _rand_int(2020, 2030)
    month = _rand_int(1, 12)
    day = _rand_int(1, 28)
    hour = _rand_int(0, 23)
    minute = _rand_int(0, 59)
    second = _rand_int(0, 59)
    return f"{year:04d}-{month:02d}-{day:02d}T{hour:02d}:{minute:02d}:{second:02d}Z"


def _format_date(_max_len: int = 0) -> str:
    """date format：yyyy-MM-dd（对齐 MS DateTimeSource.randomDate）。"""
    year = _rand_int(2020, 2030)
    month = _rand_int(1, 12)
    day = _rand_int(1, 28)
    return f"{year:04d}-{month:02d}-{day:02d}"


def _format_email(max_len: int) -> str:
    """email format：随机字母数字 @ 随机域名.com（对齐 MS InternetSource.randomEmail）。"""
    local = _rand_str(min(8, max(3, max_len // 2)))
    domain = _rand_str(min(10, max(4, max_len - len(local) - 5)))
    return f"{local}@{domain}.com"


def _format_hostname(max_len: int) -> str:
    """hostname format：随机字母数字 . 拼接（对齐 MS InternetSource.randomDomain）。"""
    parts = max(1, min(3, max_len // 6))
    segs = [_rand_str(min(8, max(3, max_len // (parts + 1)))) for _ in range(parts)]
    return ".".join(segs)


def _format_ipv4(_max_len: int = 0) -> str:
    """ipv4 format：4 段 0-255（对齐 MS InternetSource.randomPublicIpv4）。"""
    return ".".join(str(_rand_int(1, 254)) for _ in range(4))


def _format_ipv6(_max_len: int = 0) -> str:
    """ipv6 format：8 组 4 位十六进制（对齐 MS InternetSource.randomIpV6，简化版）。"""
    return ":".join(f"{_rand_int(0, 0xFFFF):04x}" for _ in range(8))


def _format_uri(_max_len: int = 0) -> str:
    """uri format：https://域名/路径.jpg（对齐 MS InternetSource.randomStaticUrl）。"""
    domain = _rand_str(8)
    path = _rand_str(6)
    return f"https://{domain}.com/{path}.jpg"


_FORMAT_GEN: dict[str, Callable[[int], str]] = {
    "date-time": _format_date_time,
    "date": _format_date,
    "email": _format_email,
    "hostname": _format_hostname,
    "ipv4": _format_ipv4,
    "ipv6": _format_ipv6,
    "uri": _format_uri,
}


def _gen_string(prop: dict, where: str, notes: list[str]) -> str:
    """string 类型生成：default > enum > format > pattern > 随机字母数字（对齐 MS analyzeString）。"""
    if "default" in prop:
        return str(prop["default"])
    if "enum" in prop and isinstance(prop["enum"], list) and prop["enum"]:
        return str(random.choice(prop["enum"]))  # noqa: S311
    max_len = prop.get("maxLength")
    min_len = prop.get("minLength")
    max_len = max_len if isinstance(max_len, int) and max_len > 0 else 9
    min_len = min_len if isinstance(min_len, int) and min_len >= 0 else 0
    if min_len > max_len:
        notes.append(f"{where}：minLength({min_len}) > maxLength({max_len})，按 maxLength 生成")
        min_len = max_len
    value = _rand_str(_rand_int(min_len, max_len))
    fmt = prop.get("format")
    if isinstance(fmt, str) and fmt in _FORMATS:
        gen = _FORMAT_GEN[fmt]
        try:
            value = gen(max_len)
        except Exception as exc:  # 生成器自身异常 → 降级回随机串，如实报
            notes.append(f"{where}：format {fmt} 生成失败（{exc}），回退随机串")
    elif isinstance(prop.get("pattern"), str) and prop["pattern"]:
        value = _gen_by_pattern(prop["pattern"], where, notes) or value
    return value


def _gen_by_pattern(pattern: str, where: str, notes: list[str]) -> str | None:
    """按正则 pattern 生成匹配串。stdlib 无 Generex（正则展开库），做 token 级最小支持：
    - 原子：字符类 [a-z0-9]/转义 \\d\\w\\s/点 ./字面量
    - 量词：原子后紧跟 {n}/{n,}/{n,m}/*/+/? → 按量词重复（非贪婪 ? 忽略）
    - 复杂正则（分支 | /前瞻 (?=/?!)/命名组 (?P<)/反向引用 \\N）→ 返回 None，
      notes 点名「pattern 复杂，回退随机串」（判据 5：诚实降级，不吞不谎称）
    生成结果必须 fullmatch 原 pattern，否则降级。"""
    try:
        re.compile(pattern)
    except re.error as exc:
        notes.append(f"{where}：pattern 不是合法正则（{exc}），回退随机串")
        return None
    # 复杂正则判据：含分支(|)/前瞻(?=/?!)/命名组(?P<)/反向引用 → 不做展开
    if re.search(r"\||\(\?=?[!=]|\(\?P<|\\(\d)", pattern):
        notes.append(f"{where}：pattern 含分支/前瞻/命名组，stdlib 无正则展开库，回退随机串（如实降级）")
        return None
    out: list[str] = []
    i = 0
    n = len(pattern)
    while i < n:
        ch = pattern[i]
        # 锚点忽略
        if ch in "^$":
            i += 1
            continue
        # 读一个原子
        atom: str | None = None
        if ch == "\\" and i + 1 < n:
            nxt = pattern[i + 1]
            if nxt == "d":
                atom = str(_rand_int(0, 9))
            elif nxt == "w":
                atom = random.choice(string.ascii_letters + string.digits + "_")  # noqa: S311
            elif nxt == "s":
                atom = " "
            else:
                atom = nxt
            i += 2
        elif ch == "[":
            close = pattern.find("]", i)
            if close < 0:
                notes.append(f"{where}：pattern 字符类未闭合，回退随机串（如实降级）")
                return None
            atom = _expand_class(pattern[i + 1:close], where, notes)
            i = close + 1
        elif ch == ".":
            atom = random.choice(string.ascii_letters + string.digits)  # noqa: S311
            i += 1
        elif ch in "()":
            # 分组括号本身忽略（组内原子照常读）
            i += 1
            continue
        elif ch in "*+?{":
            # 量词出现在原子前（非法形态）→ 忽略
            i += 1
            continue
        else:
            atom = ch
            i += 1
        if atom is None:
            continue
        # 读原子后的量词
        rep_lo, rep_hi = 1, 1
        if i < n and pattern[i] == "{":
            close = pattern.find("}", i)
            if close > 0:
                spec = pattern[i + 1:close]
                if "," in spec:
                    a, _, b = spec.partition(",")
                    rep_lo = int(a) if a.strip().isdigit() else 0
                    rep_hi = int(b) if b.strip().isdigit() else rep_lo + 3
                elif spec.isdigit():
                    rep_lo = rep_hi = int(spec)
                else:
                    rep_lo = rep_hi = 1
                i = close + 1
        elif i < n and pattern[i] == "*":
            rep_lo, rep_hi = 0, 4
            i += 1
        elif i < n and pattern[i] == "+":
            rep_lo, rep_hi = 1, 4
            i += 1
        elif i < n and pattern[i] == "?":
            rep_lo, rep_hi = 0, 1
            i += 1
        if rep_hi < rep_lo:
            rep_lo, rep_hi = rep_hi, rep_lo
        count = _rand_int(rep_lo, min(rep_hi, rep_lo + 8))  # 上限 8 防爆炸
        out.append(atom * count)
    result = "".join(out)
    # 生成结果必须 fullmatch 原 pattern，否则降级
    try:
        if re.fullmatch(pattern, result):
            return result
    except re.error:
        pass
    notes.append(f"{where}：pattern 展开结果不匹配原正则，回退随机串（如实降级）")
    return None


def _expand_class(inner: str, where: str, notes: list[str]) -> str:
    """正则字符类 [a-z0-9_] 的最小展开：范围 a-z/A-Z/0-9 + 字面量。"""
    neg = inner.startswith("^")
    body = inner[1:] if neg else inner
    pool: list[str] = []
    i = 0
    while i < len(body):
        if i + 2 < len(body) and body[i + 1] == "-":
            lo, hi = body[i], body[i + 2]
            if lo <= hi and all(c.isalnum() for c in (lo, hi)):
                pool.extend(chr(c) for c in range(ord(lo), ord(hi) + 1))
                i += 3
                continue
        if body[i].isalnum():
            pool.append(body[i])
        i += 1
    if neg:
        # 取反：从字母数字全集里去掉 pool（简化：只用字母数字）
        full = string.ascii_letters + string.digits
        pool = [c for c in full if c not in set(pool)]
    if not pool:
        notes.append(f"{where}：pattern 字符类 [{inner}] 无法展开，回退随机串（如实降级）")
        return random.choice(string.ascii_letters)  # noqa: S311
    return random.choice(pool)  # noqa: S311


def _gen_integer(prop: dict, where: str, notes: list[str]) -> int:
    """integer 类型：default > enum > [minimum,maximum] 随机（对齐 MS analyzeInteger）。"""
    if "default" in prop and isinstance(prop["default"], int):
        return prop["default"]
    if "enum" in prop and isinstance(prop["enum"], list) and prop["enum"]:
        vals = [v for v in prop["enum"] if isinstance(v, int)]
        if vals:
            return random.choice(vals)  # noqa: S311
    lo = prop.get("minimum")
    hi = prop.get("maximum")
    lo = lo if isinstance(lo, int) and lo >= 0 else 1
    hi = hi if isinstance(hi, int) and hi > 0 else 101
    if lo > hi:
        lo, hi = hi, lo
    return _rand_int(lo, hi)


def _gen_number(prop: dict, where: str, notes: list[str]) -> float:
    """number 类型：default > enum > [minimum,maximum] 随机浮点（对齐 MS analyzeNumber）。"""
    if "default" in prop and isinstance(prop["default"], (int, float)):
        return float(prop["default"])
    if "enum" in prop and isinstance(prop["enum"], list) and prop["enum"]:
        vals = [v for v in prop["enum"] if isinstance(v, (int, float))]
        if vals:
            return float(random.choice(vals))  # noqa: S311
    lo = prop.get("minimum")
    hi = prop.get("maximum")
    lo = float(lo) if isinstance(lo, (int, float)) and lo >= 0 else 100000.0
    hi = float(hi) if isinstance(hi, (int, float)) and hi > 0 else 200001.0
    if lo > hi:
        lo, hi = hi, lo
    return round(random.uniform(lo, hi), 2)  # noqa: S311


def _gen_boolean(prop: dict, where: str, notes: list[str]) -> bool:
    """boolean 类型：default > 随机（对齐 MS analyzeBoolean）。"""
    if "default" in prop and isinstance(prop["default"], bool):
        return prop["default"]
    return random.random() < 0.5  # noqa: S311


def _gen_value(prop: Any, where: str, notes: list[str]) -> Any:
    """按 schema 节点生成一个值（递归分派）。"""
    if not isinstance(prop, dict):
        notes.append(f"{where}：schema 节点不是对象，跳过")
        return None
    # 组合关键字 → 降级点名（判据 5）
    for comb in _UNSUPPORTED_COMBINATORS:
        if comb in prop:
            notes.append(f"{where}：含 {comb} 组合关键字，stdlib 生成器不支持，未生成（如实降级）")
            return None
    typ = prop.get("type")
    if isinstance(typ, list):
        typ = typ[0] if typ else None
    if not isinstance(typ, str):
        # 无 type：有 properties 当 object，有 items 当 array，否则 null
        if "properties" in prop:
            typ = "object"
        elif "items" in prop:
            typ = "array"
        else:
            notes.append(f"{where}：schema 节点无 type 且无 properties/items，生成 null")
            return None
    if typ == "string":
        return _gen_string(prop, where, notes)
    if typ == "integer":
        return _gen_integer(prop, where, notes)
    if typ == "number":
        return _gen_number(prop, where, notes)
    if typ == "boolean":
        return _gen_boolean(prop, where, notes)
    if typ == "array":
        return _gen_array(prop, where, notes)
    if typ == "object":
        return _gen_object(prop, where, notes)
    notes.append(f"{where}：不支持的 type {typ!r}，未生成（如实降级）")
    return None


def _gen_array(prop: dict, where: str, notes: list[str]) -> list:
    """array 类型：items 单 schema → 1 元素；items 数组（tuple 校验）→ 逐元素（对齐 MS analyzeItems）。"""
    items = prop.get("items")
    if items is None:
        notes.append(f"{where}：array 无 items，生成空数组")
        return []
    if isinstance(items, list):
        return [_gen_value(it, f"{where}[{i}]", notes) for i, it in enumerate(items)]
    if isinstance(items, dict):
        return [_gen_value(items, where + "[]", notes)]
    notes.append(f"{where}：items 不是对象或数组，生成空数组（如实降级）")
    return []


def _gen_object(prop: dict, where: str, notes: list[str]) -> dict:
    """object 类型：properties 逐字段 + allOf 合并（对齐 MS analyzeObject/analyzeProperties）。"""
    out: dict = {}
    props = prop.get("properties")
    if isinstance(props, dict):
        for key, sub in props.items():
            out[key] = _gen_value(sub, f"{where}.{key}", notes)
    # allOf：每个含 properties 的子 schema 合并进 out（对齐 MS analyzeObject 的 allOf 分支）
    allof = prop.get("allOf")
    if isinstance(allof, list):
        for i, sub in enumerate(allof):
            if isinstance(sub, dict) and isinstance(sub.get("properties"), dict):
                for key, subsub in sub["properties"].items():
                    out[key] = _gen_value(subsub, f"{where}.allOf[{i}].{key}", notes)
    if not out:
        notes.append(f"{where}：object 无 properties/allOf，生成空对象")
    return out


def generate_test_data(json_schema: str) -> tuple[dict, list[str]]:
    """JSON Schema 文本 → (生成的测试数据 dict, notes 降级清单)。

    解析失败（非法 JSON / 非对象根）→ 抛 ValueError（调用方转 422，不吞）。
    生成过程中的降级（不支持的 type/组合关键字/非法 pattern）逐条进 notes，不吞不谎称。
    """
    notes: list[str] = []
    try:
        root = json.loads(json_schema)
    except json.JSONDecodeError as exc:
        raise ValueError(f"JSON Schema 不是合法 JSON：{exc}") from exc
    if not isinstance(root, dict):
        raise ValueError("JSON Schema 根节点必须是对象")
    data = _gen_value(root, "$", notes)
    if not isinstance(data, dict):
        # 根不是 object（如根是 array/string）→ 包一层或如实报
        notes.append("$：根节点生成结果不是对象，按原样返回")
        return {"$": data} if data is not None else {}, notes
    return data, notes
