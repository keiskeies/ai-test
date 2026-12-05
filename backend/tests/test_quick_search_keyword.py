"""快捷搜索（工具栏那枚输入框）的后端半边：`filter.keyword` 在页面登记的列上做 OR 包含。

钉四件会说谎的事：

1. **搜索面不是前端说了算**：默认取本页所有可 CONTAINS 的文本列；页面显式收窄就只听它的。
   一个「敲了什么都搜不到」的框，比没有框更糟。
2. **keyword 与条件组整体 AND**：条件组是 OR 时，keyword 不许被并进那个「或」——
   那是把「搜索」偷换成「放宽」。用 SQL 文本钉，不靠结果集（数据少时看不出来）。
3. **空白关键词 = 没搜**：全空白若当关键字，LIKE '%%' 之外还会把用户看不见的空格算进去。
4. **转义**：用户敲的 % / _ 是字面量，不是通配符。
"""
from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import Boolean, Column, DateTime, Integer, MetaData, String, Table
from sqlalchemy.dialects import mysql
from sqlalchemy.sql.elements import ColumnElement

from app.core.errors import ApiError
from app.shared.filter_registry import FieldDecl, ListViewFilter

_MD = MetaData()
_T = Table("qs_probe", _MD,
           Column("name", String(100), nullable=False),
           Column("path", String(100)),
           Column("note", Integer),
           Column("flag", Boolean),
           Column("when", DateTime))


def _entry(**over: Any) -> ListViewFilter:
    return ListViewFilter(
        view_type="probe",
        label="探针页",
        fields={
            "name": FieldDecl(_T.c.name, "text", "名称", nullable=False),
            "path": FieldDecl(_T.c.path, "text", "路径"),
            "note": FieldDecl(_T.c.note, "number", "数量"),
            "flag": FieldDecl(_T.c.flag, "bool", "标记", nullable=False),
        },
        **over,
    )


def _sql(pred: ColumnElement[bool]) -> str:
    return str(pred.compile(dialect=mysql.dialect(), compile_kwargs={"literal_binds": True}))


def _doc(keyword: Any, conditions: list[dict] | None = None, mode: str = "AND") -> dict:
    return {"search_mode": mode, "conditions": conditions or [], "keyword": keyword}


# ---- 搜索面 ------------------------------------------------------------------------


def test_default_keyword_fields_are_the_text_columns() -> None:
    """默认 = 本页可 CONTAINS 的文本列；number/bool 不进（LIKE 打不上，也不该打）。"""
    e = _entry()
    assert e.keyword_names() == ("name", "path")
    assert e.keyword_meta() == {"fields": ["name", "path"], "labels": ["名称", "路径"]}


def test_explicit_keyword_fields_narrow_the_surface() -> None:
    e = _entry(keyword_fields=("path",))
    assert e.keyword_names() == ("path",)
    sql = _sql(e.parse(_doc("订单")))
    assert "qs_probe.path LIKE" in sql
    assert "qs_probe.name" not in sql       # 收窄之后不再搜名称


def test_page_without_text_columns_rejects_keyword_instead_of_searching_nothing() -> None:
    """没有可搜列的页面：400 说清楚，不返回「没筛过」的全量结果骗人。"""
    e = ListViewFilter(view_type="probe2", label="无数值页",
                       fields={"note": FieldDecl(_T.c.note, "number", "数量")})
    with pytest.raises(ApiError) as ei:
        e.parse(_doc("订单"))
    assert ei.value.http_status == 400
    assert "可快捷搜索" in ei.value.message


# ---- 谓词形状 ----------------------------------------------------------------------


def test_keyword_ors_across_columns_and_trailing_spaces_are_trimmed() -> None:
    sql = _sql(_entry().parse(_doc("  订单  ")))
    assert "qs_probe.name LIKE" in sql and "qs_probe.path LIKE" in sql
    assert " OR " in sql
    assert "订单" in sql and "  订单" not in sql


def test_blank_keyword_is_no_search() -> None:
    for blank in ("", "   ", None):
        assert "LIKE" not in _sql(_entry().parse(_doc(blank)))


def test_keyword_is_anded_with_conditions_not_folded_into_or() -> None:
    """条件组是「或」时，keyword 仍是整体 AND：SQL 里能看到两组括号各自独立。"""
    sql = _sql(_entry().parse(_doc(
        "订单", conditions=[{"field": "path", "operator": "CONTAINS", "value": "/pay"}], mode="OR")))
    assert " OR " in sql                 # 条件组自己的「或」
    assert " AND " in sql                # keyword 与它整体「且」
    # keyword 的 OR 组必须自带括号：裸 OR 会吃掉条件组与可见性谓词（filters 模块那条纪律）
    assert sql.count("(") >= 2


def test_wildcards_in_keyword_are_literal() -> None:
    sql = _sql(_entry().parse(_doc("50%_x")))
    # SQLAlchemy 的 autoescape 默认用 '/' 作转义符：% 与 _ 都被它挡成字面量
    assert "50/%%/_x" in sql
    assert "ESCAPE '/'" in sql.upper()


def test_non_string_keyword_is_400_not_500() -> None:
    with pytest.raises(ApiError) as ei:
        _entry().parse(_doc(123))
    assert ei.value.http_status == 400
    assert "keyword" in ei.value.message
