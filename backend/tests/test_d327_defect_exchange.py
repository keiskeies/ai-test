"""D327 判据刀（审计 A8）：缺陷 Excel 模板/解析的纯函数层。

这一层没有 HTTP、没有 DB，所以每条断言都是「这一列写错了会怎样」的直接证据：

1. **模板列头** = 固定列 + 当前模板自定义字段（必填带 `*`），带「填写说明」页；
   说明页的**状态词表用调用方传进来的那份**（项目定制过状态图时不能还是默认五态）。
2. **标签↔码**：严重程度/状态在 Excel 里写中文、在库里存码；两种写法都要认，
   认不出必须行级报错而不是静默降级（「处理人写错就不指派」是这类导入最常见的静默丢数据）。
3. **空值语义**：优先级留空 = P2；严重程度/状态留空 = None（未评估/落起始态），不编默认值。
4. **上限与坏文件**：超过 MAX_ROWS 行报错带行号；非 xlsx 字节报人话，不是抛 openpyxl 栈。
5. **前后端同一份严重程度词表**：后端 `SEVERITY_LABELS` 与前端 `SEVERITY_META` 的
   label 逐字相等（第 11 道差集：同一枚举两端手写、无人比对）。
"""

from __future__ import annotations

import re
from io import BytesIO
from pathlib import Path

import openpyxl
import pytest

from app.modules.defect.exchange import (
    FIXED_HEADERS,
    MAX_ROWS,
    SEVERITY_LABELS,
    ImportError_,
    export_bytes,
    headers_for,
    parse_workbook,
    severity_to_label,
    template_bytes,
)
from app.modules.defect.models import DEFECT_SEVERITIES

_STATUS = {"new": "新建", "in_process": "处理中", "closed": "已关闭"}
_HANDLERS = {"张伟": "u-1", "zhangwei": "u-1", "李娜": "u-2"}


class _Opt:
    def __init__(self, label: str, value: str):
        self.label = label
        self.value = value


class _Field:
    """最小字段替身：exchange 层只读 name/required/type/options/field_id。"""

    def __init__(self, field_id: str, name: str, ftype: str = "input",
                 required: bool = False, options: list[_Opt] | None = None):
        self.field_id = field_id
        self.name = name
        self.type = ftype
        self.required = required
        self.options = options or []


def _workbook(rows: list[list[object]], headers: list[str], sheet: str = "缺陷") -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _parse(rows: list[list[object]], fields: list[_Field] | None = None,
           headers: list[str] | None = None) -> list[dict]:
    return parse_workbook(
        _workbook(rows, headers or headers_for(fields or [])),
        fields or [],
        status_labels=_STATUS,
        handler_lookup=_HANDLERS,
    )


def _ws(data: bytes, name: str):
    return openpyxl.load_workbook(BytesIO(data))["填写说明" if name == "help" else "缺陷"]


def test_template_headers_are_fixed_plus_template_fields() -> None:
    fields = [_Field("f1", "复现概率", "select", required=True,
                     options=[_Opt("高", "high"), _Opt("低", "low")])]
    data = template_bytes(fields, status_labels=_STATUS)
    row1 = [c.value for c in _ws(data, "sheet")[1]]
    assert row1 == [*FIXED_HEADERS, "复现概率*"]
    # 「*」是给人看的必填标记，导入时必须能容忍有无星号两种列头
    assert "复现概率" in headers_for(fields)[len(FIXED_HEADERS)]


def test_help_sheet_lists_the_effective_status_vocabulary() -> None:
    """说明页的词表必须是传进来的那份：定制过状态图的项目不能拿默认五态的模板。"""
    data = template_bytes([], status_labels={"triaged": "已分诊", "fixing": "修复中"})
    text = "\n".join(str(c.value) for r in _ws(data, "help").iter_rows() for c in r if c.value)
    assert "已分诊" in text and "修复中" in text
    assert "新建" not in text and "处理中" not in text, "状态词表被写死成默认图了"
    # 严重程度也走说明页（默认那份）
    for label in SEVERITY_LABELS.values():
        assert label in text


def test_parse_maps_labels_to_codes_and_keeps_blank_semantics() -> None:
    rows = _parse([["", "登录报 500", "复现步骤", "P0", "致命", "处理中", "张伟", "线上, 紧急"]])
    assert len(rows) == 1
    r = rows[0]
    assert r["row"] == 2  # Excel 行号 1 基，列头占第 1 行
    assert r["title"] == "登录报 500" and r["description"] == "复现步骤"
    assert r["priority"] == "P0"
    assert r["severity"] == "critical"
    assert r["status"] == "in_process"
    assert r["handle_user_id"] == "u-1"
    assert r["tags"] == ["线上", "紧急"]


def test_parse_accepts_codes_and_blank_optional_columns() -> None:
    """码原文也收（导出→改→再导入的回环）；留空 ≠ 未填默认值。"""
    rows = _parse([["", "只有标题", None, None, None, None, None, None]])
    r = rows[0]
    assert r["priority"] == "P2", "优先级留空按 P2（与 defect_create 同口径）"
    assert r["severity"] is None and r["status"] is None
    assert r["handle_user_id"] is None and r["tags"] == []
    rows = _parse([["", "码写法", "", "P1", "major", "closed", "zhangwei", ""]])
    assert rows[0]["severity"] == "major"
    assert rows[0]["status"] == "closed"
    assert rows[0]["handle_user_id"] == "u-1", "账号也认（姓名重名时账号是唯一出路）"


def test_parse_rejects_unknown_vocabulary_with_row_numbers() -> None:
    """三种「写错了但会被静默吞掉」的写法必须逐行报错——静默降级比报错更糟。"""
    with pytest.raises(ImportError_) as e:
        _parse([["", "甲", "", "", "阻塞", "", "", ""], ["", "乙", "", "", "", "", "", ""]])
    assert e.value.row == 2 and "严重程度" in e.value.message
    with pytest.raises(ImportError_) as e:
        _parse([["", "甲"], ["", "乙", "", "", "", "已完成", "", ""]])
    assert e.value.row == 3 and "状态" in e.value.message, "第二行才是出错行"
    with pytest.raises(ImportError_) as e:
        _parse([["", "甲", "", "", "", "", "王强", ""]])
    assert "处理人" in e.value.message and "王强" in e.value.message
    with pytest.raises(ImportError_) as e:
        _parse([["", "甲", "", "P4", "", "", "", ""]])
    assert "优先级" in e.value.message


def test_parse_rejects_missing_title_and_bad_files() -> None:
    # 标题空白但同一行别处填了东西 = 人漏填，必须点名行号；整行全空是「删掉的行」，跳过
    # （见 test_parse_skips_trailing_blank_rows_and_custom_columns）
    with pytest.raises(ImportError_) as e:
        _parse([["", "   ", "有描述所以这行不是空行"]])
    assert e.value.row == 2 and "标题" in e.value.message
    with pytest.raises(ImportError_) as e:
        parse_workbook("这不是 xlsx".encode(), [], status_labels=_STATUS, handler_lookup=_HANDLERS)
    assert e.value.row == 0 and ".xlsx" in e.value.message
    with pytest.raises(ImportError_) as e:
        parse_workbook(_workbook([], ["编号", "用例名称"]), [],
                       status_labels=_STATUS, handler_lookup=_HANDLERS)
    assert "标题" in e.value.message, "列头认不出标题 = 用错了模板，得说清楚"
    with pytest.raises(ImportError_) as e:
        parse_workbook(_workbook([[None] * 8], headers_for([])), [],
                       status_labels=_STATUS, handler_lookup=_HANDLERS)
    assert "没有解析到" in e.value.message


def test_parse_enforces_row_and_length_limits() -> None:
    with pytest.raises(ImportError_) as e:
        _parse([["", "t" + str(i)] for i in range(MAX_ROWS + 1)])
    assert str(MAX_ROWS) in e.value.message
    with pytest.raises(ImportError_) as e:
        _parse([["", "标" * 256]])
    assert "255" in e.value.message
    with pytest.raises(ImportError_) as e:
        _parse([["", "标题", "字" * 5001]])
    assert "5000" in e.value.message


def test_parse_skips_trailing_blank_rows_and_custom_columns() -> None:
    fields = [_Field("f1", "复现概率", "select", options=[_Opt("高", "high")]),
              _Field("f2", "影响面", "multiple_select"),
              _Field("f3", "发现时间", "date")]
    h = headers_for(fields)
    rows = parse_workbook(
        _workbook([["", "甲", "", "", "", "", "", "", "高", "线上, 回归", "2026-11-28"],
                   [None] * len(h)], h),
        fields, status_labels=_STATUS, handler_lookup=_HANDLERS)
    assert len(rows) == 1, "尾随空行是 Excel 常态，不能算一行数据"
    assert rows[0]["custom"] == {"f1": "high", "f2": ["线上", "回归"], "f3": "2026-11-28"}


def test_export_round_trips_through_parse() -> None:
    """导出写中文，再导入回到码——回环断了就是「导出能用、导入猜谜」。"""
    fields = [_Field("f1", "复现概率", "select", options=[_Opt("高", "high")])]
    data = export_bytes([[101, "甲", "描述", "P1", severity_to_label("major"),
                          _STATUS["new"], "张伟", "线上", "高"]],
                        fields, status_labels=_STATUS)
    got = parse_workbook(data, fields, status_labels=_STATUS, handler_lookup=_HANDLERS)
    assert len(got) == 1
    r = got[0]
    # 「编号」列只读：导入忽略它，外部系统的 ID 不会污染本项目取号
    assert r["title"] == "甲" and r["severity"] == "major" and r["status"] == "new"
    assert r["handle_user_id"] == "u-1" and r["custom"] == {"f1": "high"}


def test_severity_labels_match_the_frontend_wordlist() -> None:
    """后端这份中文标签与前端 SEVERITY_META 逐字相等（两端手抄，无人比对迟早分叉）。"""
    src = (Path(__file__).resolve().parents[2] / "web" / "src" / "api" / "defect.ts").read_text(
        encoding="utf-8")
    block = src.split("SEVERITY_META", 1)[1].split("};", 1)[0]
    found = dict(re.findall(r'(\w+):\s*\{\s*label:\s*"([^"]+)"', block))
    assert found == SEVERITY_LABELS, (
        f"严重程度标签前后端分叉：后端 {SEVERITY_LABELS} vs 前端 {found}")
    assert tuple(SEVERITY_LABELS) == DEFECT_SEVERITIES, "码的顺序/集合与模型词表不一致"
