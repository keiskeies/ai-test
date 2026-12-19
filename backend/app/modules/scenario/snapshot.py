"""场景版本快照的纯函数口径（0140）。

## 为什么快照存在 `asset_version_snapshot` 而不是 `scenario_revision`

`scenario_revision`（D262）是**追责摘要**：它刻意只存 variables 键名与 step_graph 步骤数，
不回变量值/节点配置（历史不是密钥的第二份拷贝）。版本恢复需要完整可回放内容，所以落
到迁移 0119 已经建好的 `asset_version_snapshot`（docstring 明写 `api_scenario=step_graph
全量`），本模块只负责「场景行 ↔ 快照 dict」的纯变换与形状校验，DB 读写留在 services.py。

## 快照字段

只收**用户可编辑、影响执行或管理语义**的列：
name / description / priority / module_id / tags / step_graph / variables / var_types /
tree_dataset / fail_fast / max_runtime_ms / common_assertions / env_id / headers /
share_cookie / env_group_id / version_id / project_public。

刻意不收的列（各自有理由，改这里之前先读）：
- `version`：恢复本身使版本 +1，旧版本号记在快照行的 `version_no`，不混进内容；
- `step_count`：由 `graph.iter_nodes` 从 step_graph 现算，不收派生冗余值；
- `ctr_state`：COUNTER 全局游标的执行残留（引擎独占写），不是用户配置，回滚它等于把
  已消费过的计数器重放一遍；
- `last_run_at` / `last_run_status` / `created_by` / `updated_by` / 时间戳：审计与运行事实，
  不是场景内容。

## 形状校验

`parse_snapshot` 对任何输入都返回 (values, error)：不是 dict、缺 `step_graph`（dict）、
缺合法 `name`（非空 str）都算**快照不可回放**，调用方据 `error` 抛 409/404 并如实说明，
绝不拿半份快照把场景恢复成 DEFAULT 假值。
"""
from __future__ import annotations

import copy
from typing import Any

from app.shared.tags import split_tags

# 快照内容 schema 版本：未来若增删字段可据此做迁移；当前只有 1。
# 值本身不需要「魔数注释」：它是本模块写、本模块读的版本标记（写入处见
# `build_scenario_snapshot`），读侧只认这一个版本。
SNAPSHOT_SCHEMA = 1
SNAPSHOT_ASSET_TYPE = "api_scenario"

RESTORABLE_FIELDS: tuple[str, ...] = (
    "name", "description", "priority", "module_id", "tags", "step_graph",
    "variables", "var_types", "tree_dataset", "fail_fast", "max_runtime_ms",
    "common_assertions", "env_id", "headers", "share_cookie", "env_group_id",
    "version_id", "project_public",
)


def build_scenario_snapshot(s: Any) -> dict[str, Any]:
    """场景 ORM 行 → 可回放快照 dict（深拷贝，不共享 ORM 的 JSON 对象）。"""
    return {
        "schema": SNAPSHOT_SCHEMA,
        "name": str(s.name or ""),
        "description": s.description,
        "priority": str(s.priority or "P2"),
        "module_id": s.module_id,
        "tags": split_tags(s.tags),
        "step_graph": copy.deepcopy(s.step_graph) if isinstance(s.step_graph, dict)
        else {"version": 1, "nodes": []},
        "variables": dict(s.variables or {}),
        "var_types": dict(s.var_types or {}),
        "tree_dataset": copy.deepcopy(s.tree_dataset) if isinstance(s.tree_dataset, dict)
        else None,
        "fail_fast": bool(s.fail_fast),
        "max_runtime_ms": s.max_runtime_ms,
        "common_assertions": copy.deepcopy(s.common_assertions or []),
        "env_id": s.env_id,
        "headers": dict(s.headers or {}),
        "share_cookie": bool(s.share_cookie),
        "env_group_id": s.env_group_id,
        "version_id": s.version_id,
        "project_public": bool(s.project_public),
    }


def _is_str_dict(x: Any) -> bool:
    return isinstance(x, dict) and all(isinstance(k, str) and isinstance(v, str)
                                       for k, v in x.items())


def parse_snapshot(snap: Any) -> tuple[dict[str, Any] | None, str | None]:
    """快照 dict → (规范化可回放值, 错误说明)。错误时第一项为 None。

    「缺字段」分两类：核心字段（name / step_graph）缺席 = 不是可回放快照 → 报错；
    其余可选字段缺席按「该字段未配置」的既有默认（{} / False / None / []）回落——写侧
    `build_scenario_snapshot` 每次都会写全，这里只是让将来加字段前或手工改坏的快照
    不至于把场景形态写异。
    """
    if not isinstance(snap, dict):
        return None, "该版本快照不是对象，无法恢复"
    name = snap.get("name")
    if not isinstance(name, str) or not name.strip():
        return None, "该版本快照缺少场景名称，无法恢复"
    graph = snap.get("step_graph")
    if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list):
        return None, "该版本快照缺少合法步骤图（step_graph），无法恢复"
    variables = snap.get("variables")
    if variables is not None and not isinstance(variables, dict):
        return None, "该版本快照的变量层形状非法，无法恢复"
    var_types = snap.get("var_types")
    if var_types is not None and not isinstance(var_types, dict):
        return None, "该版本快照的参数类型层形状非法，无法恢复"
    headers = snap.get("headers")
    if headers is not None and not _is_str_dict(headers):
        return None, "该版本快照的场景请求头形状非法，无法恢复"
    priority = snap.get("priority")
    priority = str(priority) if isinstance(priority, str) and priority else "P2"
    tags = snap.get("tags")
    tags = [str(t) for t in tags] if isinstance(tags, list) else []
    common = snap.get("common_assertions")
    common = copy.deepcopy(common) if isinstance(common, list) else []
    tree = snap.get("tree_dataset")
    tree = copy.deepcopy(tree) if isinstance(tree, dict) else None
    max_runtime = snap.get("max_runtime_ms")
    if not isinstance(max_runtime, int) or isinstance(max_runtime, bool):
        max_runtime = None
    out: dict[str, Any] = {
        "name": name.strip(),
        "description": snap.get("description") if isinstance(snap.get("description"), str) else None,
        "priority": priority,
        "module_id": snap.get("module_id") if isinstance(snap.get("module_id"), str) else None,
        "tags": tags,
        "step_graph": copy.deepcopy(graph),
        "variables": {str(k): str(v) for k, v in (variables or {}).items()},
        "var_types": {str(k): str(v) for k, v in (var_types or {}).items()},
        "tree_dataset": tree,
        "fail_fast": bool(snap.get("fail_fast", True)),
        "max_runtime_ms": max_runtime,
        "common_assertions": common,
        "env_id": snap.get("env_id") if isinstance(snap.get("env_id"), str) else None,
        "headers": {str(k): str(v) for k, v in (headers or {}).items()},
        "share_cookie": bool(snap.get("share_cookie", False)),
        "env_group_id": snap.get("env_group_id")
        if isinstance(snap.get("env_group_id"), str) else None,
        "version_id": snap.get("version_id") if isinstance(snap.get("version_id"), str) else None,
        "project_public": bool(snap.get("project_public", True)),
    }
    return out, None


def next_ref_step_key(existing: set[str], *, prefix: str = "ref_") -> str:
    """为一个新引用步骤挑一个不撞已有 key 的键：`ref_1`、`ref_2`…（确定性，可复现）。

    prefix 由调用方给（本模块只给默认）；key 字符集满足 graph._KEY_RE（字母数字下划线短横线，
    单段 1..40）。以现有 key 集为真源递增，不依赖数据库自增或 UUID 截断——后者撞 key 时
    只能静默覆盖别人的步骤。
    """
    i = 1
    while True:
        k = prefix + str(i)
        if k not in existing:
            return k
        i += 1
