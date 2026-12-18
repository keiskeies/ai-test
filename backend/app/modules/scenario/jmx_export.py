"""P1⑥ 场景 JMX 导出：场景 step_graph → JMeter JMX 文本（只导 HTTP 主干，其余如实降级）。

为什么只做 JMX、不做「MS 私有格式」：MS clone 源码核对（ApiScenarioService.exportJmx:1707 /
ApiScenarioExportJmxDTO 仅 name/jmx/version 三字段）证实 MS 场景导出只有两种——JSON 备份
（本平台已有 D74 scenario_export）+ JMX。「MS 私有格式」不存在，做了是死代码。

为什么 v1 只导 HTTP 主干（业主裁定，与 ⑤ 同口径）：场景步骤 29 种 kind，JMeter 的 JMX
只有 HTTP 取样器语义能被 importer_jmeter 吃回（它对非 HTTP Sampler 直接报 errors）。
所以：
- **导得出且无损**：http_direct（→HTTPSamplerProxy，复用 shared.jmx.build_sampler）；
- **导得出但降级**：容器 loop/foreach/if/group/transaction/customize（→JMeter 控制器，
  importer 只计数降级、其下取样器照常抽出）、sleep（→固定等待器）、assert（→断言元件）；
- **导不出、如实点名**：sql/tcp/ws/mqtt/amqp/dubbo/ssh（非 HTTP 取样器，JMX 无对应或导入会报错）、
  ui_case/adb_case（JMeter 无 UI/设备元件）、api_case/ui_case/adb_case 引用（平台 id 指针，
  JMX 无法内联解析）、scenario 子场景（跨图引用）、script/extract/set_var/break/continue
  （JMX 无对应元件或语义属场景编排）。

降级 notes 逐条点名 kind 与原因（业主裁定「降级要诚实到每一条」），不笼统报「部分降级」。

往返自证判据（业主裁定）：导出 JMX 喂 importer_jmeter.parse 零 errors + http_direct 步骤
method/url/body/断言深比对无损。不要求整棵 29-kind 图往返（JMX 表达不了全集）。
"""
from __future__ import annotations

from typing import Any

from lxml import etree

from app.modules.scenario.graph import CONTAINER_KINDS
from app.shared import jmx

# 导不出、必须逐条点名的 kind → 原因（业主裁定：降级要诚实到每一条）。
# 键序 = notes 里点名的展示顺序（固定，保证预览可钉）。
_UNEXPORTABLE: dict[str, str] = {
    "sql_request": "JMX 无本平台数据源语义的取样器（数据源是环境内 id，JMX 无法内联）",
    "tcp_request": "JMeter 的 TCP 取样器与本平台 TCP 步骤语义不符，且导入器只认 HTTP",
    "ws_request": "JMeter 无 WebSocket 取样器对应元件",
    "ssh_request": "JMeter 无 SSH 取样器对应元件",
    "mqtt_request": "JMeter 无 MQTT 取样器对应元件",
    "amqp_request": "JMeter 无 AMQP 取样器对应元件",
    "dubbo_request": "JMeter 无 Dubbo 取样器对应元件",
    "ui_case": "JMeter 无 UI/浏览器元件",
    "adb_case": "JMeter 无 Android 设备元件",
    "api_case": "跨域资产引用是平台 id 指针，JMX 无法内联解析",
    "scenario": "子场景是跨图引用，JMX 无法内联展开",
    "script": "JMeter 的 JSR223 脚本元件与本平台脚本语义不符，导入器会跳过",
    "extract": "提取规则属场景编排语义，JMX 无对应元件",
    "set_var": "变量赋值属场景编排语义，JMX 无对应元件",
    "break": "break/continue 属场景编排控制流，JMX 无对应元件",
    "continue": "break/continue 属场景编排控制流，JMX 无对应元件",
    "jdbc_pre": "JDBC 前置是场景编排语义，JMX 无对应元件",
    "jdbc_post": "JDBC 后置是场景编排语义，JMX 无对应元件",
    "jsr223_pre": "JSR223 前置脚本语义不符，导入器会跳过",
    "jsr223_post": "JSR223 后置脚本语义不符，导入器会跳过",
}

# 容器 kind → JMeter 控制器元件名（importer 对 Controller 只计数降级、其下取样器照常抽出）。
CONTAINER_TAG = {
    "loop": "LoopController",
    "foreach": "LoopController",
    "if": "IfController",
    "group": "SimpleController",
    "transaction": "TransactionController",
    "customize": "GenericController",
}


def _node_name(node: dict, kind: str, fallback: str) -> str:
    """步骤展示名：name 字段优先，缺了用 kind + 兜底名（JMX testname 不许空）。"""
    nm = str(node.get("name") or "").strip()
    return nm or (fallback + "·" + kind)


def _walk_nodes(nodes: list, parent_ht: Any, notes: list[str], where_prefix: str,
                stats: dict[str, int]) -> None:
    """一层节点清单 → 挂进 parent_ht（JMeter 的「元素 + 兄弟 hashTree」配对下钻结构）。

    stats 累计 {kind: 条数} 供调用方汇总「导出了几个、降级几个」。
    """
    for node in nodes:
        if not isinstance(node, dict):
            continue
        kind = str(node.get("kind") or "")
        name = _node_name(node, kind, "步骤")
        where = where_prefix + " / " + name if where_prefix else name
        stats[kind] = stats.get(kind, 0) + 1

        if kind == "http_direct":
            _raw = node.get("config")
            cfg = _raw if isinstance(_raw, dict) else {}
            sampler, sht = jmx.build_sampler(
                name, str(cfg.get("method") or "GET"), str(cfg.get("url") or ""), cfg, notes, where)
            parent_ht.append(sampler)
            parent_ht.append(sht)
            continue

        if kind in CONTAINER_KINDS and kind in CONTAINER_TAG:
            _append_controller(parent_ht, kind, node, notes, where, stats)
            continue

        if kind == "sleep":
            _raw = node.get("config")
            cfg = _raw if isinstance(_raw, dict) else {}
            ms = cfg.get("ms")
            if isinstance(ms, int) and 0 < ms <= 3600000:
                _append_timer(parent_ht, name, ms)
            else:
                notes.append(where + "：sleep 等待时长 " + repr(ms) + " 非法或缺失，未导出")
            continue

        if kind == "assert":
            _raw = node.get("config")
            cfg = _raw if isinstance(_raw, dict) else {}
            _araw = cfg.get("assertions")
            asserts = _araw if isinstance(_araw, list) else []
            if asserts:
                # 断言挂进一个匿名容器（assert 步骤本身不是取样器，JMX 断言必须挂在元件作用域里）
                holder, ht = _holder(name)
                jmx.add_assertions(ht, asserts, where, notes)
                parent_ht.append(holder)
                parent_ht.append(ht)
            else:
                notes.append(where + "：assert 步骤没有断言条目，未导出")
            continue

        reason = _UNEXPORTABLE.get(kind)
        if reason:
            notes.append(where + "（" + kind + "）：" + reason + "，未导出（如实降级）")
        else:
            notes.append(where + "（" + (kind or "未知 kind") + "）：JMX 无对应元件，未导出（如实降级）")


def _holder(name: str) -> tuple[Any, Any]:
    """一个不产生取样器语义的占位元件 + 伴生 hashTree（挂断言/注释用）。"""
    el = jmx.jmx_el(None, "TestElement", None, testclass="TestElement", testname=name, enabled="true")
    return el, etree.Element("hashTree")


def _append_timer(parent_ht: Any, name: str, ms: int) -> None:
    """sleep → ConstantTimer（固定等待；挂在父作用域，对后续取样器生效——JMeter 定时器语义）。"""
    timer = jmx.jmx_el(parent_ht, "ConstantTimer", None, testclass="ConstantTimer",
                       testname=name, enabled="true")
    jmx.jmx_str_prop(timer, "ConstantTimer.delay", str(ms))
    parent_ht.append(timer)
    parent_ht.append(etree.Element("hashTree"))


def _append_controller(parent_ht: Any, kind: str, node: dict, notes: list[str], where: str,
                       stats: dict[str, int]) -> None:
    """容器步骤 → JMeter 控制器 + 伴生 hashTree（children 递归挂进伴生树）。"""
    _raw = node.get("config")
    cfg = _raw if isinstance(_raw, dict) else {}
    name = _node_name(node, kind, "容器")
    tag = CONTAINER_TAG[kind]
    ctrl = jmx.jmx_el(parent_ht, tag, None, testclass=tag, testname=name, enabled="true")
    if kind == "loop":
        # loop 的 max_iter → LoopController.loops；while 模式（有 cond）语义 JMX 表达不了，降级报
        max_iter = cfg.get("max_iter")
        cond = cfg.get("cond")
        if cond:
            notes.append(where + "（loop while 模式）：JMeter 无条件循环控制器对应元件，"
                         "按 max_iter 固定次数导出（语义有损，如实降级）")
        if isinstance(max_iter, int) and max_iter > 0:
            jmx.jmx_str_prop(ctrl, "LoopController.loops", str(max_iter))
            jmx.jmx_bool_prop(ctrl, "LoopController.continue_forever", False)
        else:
            jmx.jmx_str_prop(ctrl, "LoopController.loops", "1")
            jmx.jmx_bool_prop(ctrl, "LoopController.continue_forever", False)
            notes.append(where + "（loop）：max_iter 缺失或非法，按 1 次导出（如实降级）")
    elif kind == "foreach":
        # foreach 的列表迭代 JMeter 无对应控制器（需 CSV/ForEach 控制器 + 变量约定），降级为固定 1 次
        notes.append(where + "（foreach）：JMeter 无本平台列表迭代控制器对应元件，"
                     "其下步骤按执行 1 次导出（语义有损，如实降级）")
        jmx.jmx_str_prop(ctrl, "LoopController.loops", "1")
        jmx.jmx_bool_prop(ctrl, "LoopController.continue_forever", False)
    elif kind == "if":
        _braw = cfg.get("branches")
        branches = _braw if isinstance(_braw, list) else []
        if not branches:
            notes.append(where + "（if）：没有分支条目，导出为空控制器（如实降级）")
        else:
            # if 的多分支语义 JMeter IfController 只认单一条件表达式——取第一个分支条件，
            # 其余分支的步骤一并挂进（语义有损：分支互斥性丢失），逐条如实报。
            first = branches[0] if isinstance(branches[0], dict) else {}
            cond = str(first.get("cond") or "").strip()
            if cond:
                jmx.jmx_str_prop(ctrl, "IfController.condition", cond)
                jmx.jmx_bool_prop(ctrl, "IfController.evaluateAll", False)
                jmx.jmx_bool_prop(ctrl, "IfController.useExpression", True)
            else:
                notes.append(where + "（if）：首分支没有条件，导出为无条件控制器（如实降级）")
            if len(branches) > 1:
                notes.append(where + "（if）：有 " + str(len(branches)) + " 个分支，"
                             "JMeter IfController 只认单一条件，分支互斥性丢失（如实降级）")
    ctrl_ht = etree.Element("hashTree")
    _craw = node.get("children")
    children = _craw if isinstance(_craw, list) else []
    if kind == "if":
        # if 的子步骤在每个分支的 children 里（graph.py:623），不在节点顶层 children
        for bi, br in enumerate(branches):
            if isinstance(br, dict) and isinstance(br.get("children"), list):
                _walk_nodes(br["children"], ctrl_ht, notes, where + "·分支" + str(bi + 1), stats)
    else:
        _walk_nodes(children, ctrl_ht, notes, where, stats)
    parent_ht.append(ctrl)
    parent_ht.append(ctrl_ht)


def build_scenario_threadgroup(name: str, step_graph: Any, variables: dict | None,
                               notes: list[str]) -> tuple[Any, Any, dict[str, int]]:
    """造一个场景线程组（ThreadGroup 元件 + 伴生 hashTree），填充步骤与变量。

    返回 (tg 元件, tg 伴生 hashTree, {kind: 条数})。调用方把它们挂进 TestPlan 的线程组作用域。
    多场景合并时每个场景一个线程组（线程组 = JMeter 的独立并发/执行单元）。
    """
    where_prefix = "场景「" + (str(name).strip() or "未命名") + "」"
    stats: dict[str, int] = {}
    tg = jmx.jmx_el(None, "ThreadGroup", None, testclass="ThreadGroup",
                    testname=str(name).strip() or "未命名场景", enabled="true")
    jmx.jmx_str_prop(tg, "ThreadGroup.num_threads", "1")
    jmx.jmx_str_prop(tg, "ThreadGroup.ramp_time", "1")
    jmx.jmx_bool_prop(tg, "ThreadGroup.scheduler", False)
    jmx.jmx_str_prop(tg, "ThreadGroup.duration", "")
    jmx.jmx_str_prop(tg, "ThreadGroup.on_sample_error", "continue")
    tg_ht = etree.Element("hashTree")

    graph = step_graph if isinstance(step_graph, dict) else {}
    nodes = graph.get("nodes") if isinstance(graph.get("nodes"), list) else []
    if not nodes:
        notes.append(where_prefix + "：step_graph 没有节点，导出为空线程组（如实报）")
    else:
        _walk_nodes(nodes, tg_ht, notes, where_prefix, stats)

    # 场景变量 → User Defined Variables（JMeter 有对应元件，GUI 可见——场景变量在 JMX 的唯一落点）
    if isinstance(variables, dict) and variables:
        _append_udv(tg_ht, "场景变量", {str(k): str(v) for k, v in variables.items()})

    return tg, tg_ht, stats


def build_scenario_jmx(name: str, step_graph: Any, variables: dict | None,
                       notes: list[str]) -> tuple[str, dict[str, int]]:
    """单场景便捷封装：骨架 + 一个线程组 → JMX 文本。多场景合并在 service 层做。"""
    root, _top_ht, tg_ht = jmx.jmx_root("TestPilot 场景导出")
    tg, tg_child, stats = build_scenario_threadgroup(name, step_graph, variables, notes)
    tg_ht.append(tg)
    tg_ht.append(tg_child)
    return jmx.serialize(root), stats


def _append_udv(parent_ht: Any, name: str, variables: dict[str, str]) -> None:
    """variables → UserDefinedVariables（JMeter 标准元件，GUI 可见）。"""
    udv = jmx.jmx_el(parent_ht, "Arguments", None, testclass="Arguments",
                     testname=name, enabled="true")
    jmx.jmx_bool_prop(udv, "Arguments.terminate_at_eof", False)
    cp = jmx.jmx_el(udv, "collectionProp", None, name="Arguments.arguments")
    for k, v in variables.items():
        item = jmx.jmx_el(cp, "elementProp", None, name=k, elementType="Argument")
        jmx.jmx_str_prop(item, "Argument.name", k)
        jmx.jmx_str_prop(item, "Argument.value", v)
        jmx.jmx_str_prop(item, "Argument.desc", "")
        jmx.jmx_bool_prop(item, "Argument.metadata", False)
    parent_ht.append(udv)
    parent_ht.append(etree.Element("hashTree"))