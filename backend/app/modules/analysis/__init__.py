"""分析域（D343 / 审计 A2）：只读聚合四条端点 + 存配置不存数据的报表存档。

MS `report-stat` 整域（测试分析 + 用例数交叉分析 + 历史报表存档）的对位面。
本仓此前全仓 `测试分析|analysis` 零命中（审计 §2）。composition 层：只正向读
functional / testplan 领域模型，跨模块取数走表名反射，不横向 import 领域模块
（与 workbench 同族，见台账 §139.4）。
"""
