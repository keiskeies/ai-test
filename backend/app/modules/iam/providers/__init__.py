"""IAM 认证提供者子模块（0116，缺口 G24，设计 §4.3）。

每个认证提供者一个文件，文件尾 import 触发 @register_provider 登记
（注册表本体在 ../auth_providers.py，避免循环 import 放这里 import）。

一期全部是 stub：authenticate() 返回 None、validate_config() 返回 True、
sync_users() 返回 []，零外呼。接口形状完整是为二期接真平台时不改调用方。
"""