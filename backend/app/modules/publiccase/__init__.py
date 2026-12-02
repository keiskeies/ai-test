"""跨项目公共用例库（D294）。

库是跨项目资产；条目是从源项目 functional_case 复制的快照（不持活引用），
复制回当前项目是真实写入 functional_case。跨模块取数走 REGISTRY / 表名反射，
零横向 import（与 functional / review 等域同口径）。
"""
