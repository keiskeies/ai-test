"""环境变量类型化定义（0139）：config.var_defs 的写侧校验 / 读侧归一化。

设计依据：
- **存储形态**：住在 `environment.config` JSON 的 `var_defs` 列表，不加列、不改存量
  `vars`（[[k, v], ...] 常量表照旧）。旧环境没有 `var_defs` ⇒ 解析结果逐字不变。
  这样每个环境独立持有自己的类型定义，复制/导入/导出天然一起走 JSON，无需额外迁移。
- **兼容存量字符串**：`vars` 仍是常量层；`var_defs` 里的同名条目覆盖它（显式类型优先），
  两条来源合并后由执行核 `resolve_env_variables` 产出最终字符串变量表。
- **类型集对齐 MeterSphere**：constant / csv / list / counter / random。
  - constant：value 字符串；
  - csv：value 为 CSV 文本，delimiter 缺省 `,`（RFC 4180 的标准分隔符），row/col 1 起；
  - list：value 逗号分隔（与 MS LIST split(",") 同口径），mode 缺省 random（另一档
    round_robin）；
  - counter：start/end/increment 整数，有界语义复用 shared/vars.ctr_next；
  - random：min/max 整数闭区间。
- **上限**：MAX_VAR_DEFS = 200，与同一环境配置表 domains/hosts 的 MAX_DOMAINS = 200 同尺
  （一个环境表单里同类配置行的上限），不另造一个凭空的数。
- 未知键一律 422（拼错字段名不能静默被忽略），与 advanced_config 同一纪律。
"""
from __future__ import annotations

import copy
from typing import Any

from app.core.errors import ApiError
from app.shared.vars import check_var_name

VAR_TYPES: tuple[str, ...] = ("constant", "csv", "list", "counter", "random")
LIST_MODES: tuple[str, ...] = ("random", "round_robin")
MAX_VAR_DEFS = 200  # 与 services.MAX_DOMAINS 同尺：单环境同类配置行上限
CSV_DEFAULT_DELIMITER = ","  # RFC 4180 标准分隔符

_ALLOWED_KEYS: dict[str, set[str]] = {
    "constant": {"name", "type", "value"},
    "csv": {"name", "type", "value", "delimiter", "row", "col"},
    "list": {"name", "type", "value", "mode"},
    "counter": {"name", "type", "start", "end", "increment"},
    "random": {"name", "type", "min", "max"},
}


def _bad(message: str) -> ApiError:
    return ApiError("validation_error", message, 422)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def validate_var_defs(raw: Any) -> None:
    """写侧校验 config.var_defs；None/缺省 = 不配置（通过）。"""
    if raw is None:
        return
    if not isinstance(raw, list):
        raise _bad("var_defs 必须是数组")
    if len(raw) > MAX_VAR_DEFS:
        raise _bad("var_defs 最多 " + str(MAX_VAR_DEFS) + " 条")
    seen: set[str] = set()
    for i, row in enumerate(raw):
        label = "var_defs[" + str(i) + "]"
        if not isinstance(row, dict):
            raise _bad(label + " 必须是对象")
        name = row.get("name")
        if not isinstance(name, str) or not name.strip():
            raise _bad(label + ".name 不能为空")
        name = name.strip()
        try:
            check_var_name(name, where=label + ".name")
        except ValueError as exc:
            raise _bad(str(exc)) from exc
        if name in seen:
            raise _bad("var_defs 变量名重复：" + name)
        seen.add(name)
        kind = row.get("type")
        if kind not in VAR_TYPES:
            raise _bad(label + ".type 不支持：" + repr(kind)
                       + "（支持 " + " / ".join(VAR_TYPES) + "）")
        extra = sorted(set(row) - _ALLOWED_KEYS[str(kind)])
        if extra:
            raise _bad(label + "（" + str(kind) + "）不支持的字段：" + "、".join(extra))
        if kind == "constant":
            if "value" in row and not isinstance(row["value"], str):
                raise _bad(label + ".value 必须是字符串")
        elif kind == "csv":
            value = row.get("value")
            if not isinstance(value, str) or not value.strip():
                raise _bad(label + ".value 不能为空（写入 CSV 文本）")
            delimiter = row.get("delimiter", CSV_DEFAULT_DELIMITER)
            if not isinstance(delimiter, str) or len(delimiter) != 1 \
                    or delimiter in ("\r", "\n"):
                raise _bad(label + ".delimiter 必须是单个非换行字符")
            for key in ("row", "col"):
                if key in row and (not _is_int(row[key]) or row[key] < 1):
                    raise _bad(label + "." + key + " 必须是 ≥1 的整数")
        elif kind == "list":
            value = row.get("value")
            if not isinstance(value, str):
                raise _bad(label + ".value 必须是逗号分隔的字符串")
            items = [p.strip() for p in value.split(",") if p.strip() != ""]
            if not items:
                raise _bad(label + ".value 至少给一个候选项（逗号分隔）")
            mode = row.get("mode", "random")
            if mode not in LIST_MODES:
                raise _bad(label + ".mode 只支持 " + " / ".join(LIST_MODES)
                           + "，收到 " + repr(mode))
        elif kind == "counter":
            for key in ("start", "end", "increment"):
                if not _is_int(row.get(key)):
                    raise _bad(label + "." + key + " 必须是整数")
            start, end, inc = row["start"], row["end"], row["increment"]
            if inc == 0:
                raise _bad(label + ".increment 不能为 0（否则计数器不会变）")
            if inc > 0 and start > end:
                raise _bad(label + ".start 不能大于 end（递增计数器的下界要 ≤ 上界）")
            if inc < 0 and start < end:
                raise _bad(label + ".start 不能小于 end（递减计数器的下界要 ≥ 上界）")
        elif kind == "random":
            for key in ("min", "max"):
                if not _is_int(row.get(key)):
                    raise _bad(label + "." + key + " 必须是整数")
            if row["min"] > row["max"]:
                raise _bad(label + ".min 不能大于 max")


def var_defs_config(config: dict | None) -> list[dict[str, Any]]:
    """读侧归一化：只收 dict 条目并深拷贝（脏行跳过——写侧已拦截，这里护住存量数据）。"""
    raw = (config or {}).get("var_defs")
    if not isinstance(raw, list):
        return []
    return [copy.deepcopy(r) for r in raw if isinstance(r, dict)]


__all__ = ["CSV_DEFAULT_DELIMITER", "LIST_MODES", "MAX_VAR_DEFS", "VAR_TYPES",
           "validate_var_defs", "var_defs_config"]
