"""执行机侧的 adb 资产（D401 自检 / D408-a 凭据口径）：只判存在，永不读内容。

为什么单独一个文件：`~/.android/adbkey` 是**挑战-应答的私钥**，泄露 ≡ 授权泄露
（计划 §2.6）。这条边界一旦含糊，最可能的走样方式是"自检页顺手把文件头贴出来好排查"——
所以这里刻意**只有 is_file()，没有任何 read**：想读内容必须先新增一个函数，评审看得见。

`ANDROID_HOST_DIR` 的支持刻意**不做**：它不在计划 §2.7 那份"逐条在真机二进制/文档里
取证过"的存在清单里，本机也没有取到它生效的证据（二进制 grep 对字符串字面量不是一手
证据——本仓已因把 grep 阴性当证明栽过）。既然没取证，就不给它写"看着能配"的配置项：
本仓口径是未取证的能力要明说不支持，不许装懂。
"""
from __future__ import annotations

from pathlib import Path

# adb 主机侧目录：官方实现取 `HOME`/`USERPROFILE` 下的 `.android`（本机实测密钥就在那）。
_ANDROID_DIRNAME = ".android"

# 两个要报存在性的文件，语义各不相同（自检页两句话不能混成一句）：
# - adbkey：本工作站的私钥。第一次跑任何 adb 命令时自动生成。
# - adb_known_hosts.pb：**已配对设备**的公钥台账（Android 11+ 无线调试配对成功才会写）。
#   它不在＝这台机器从未成功配对过，和"没私钥"是两件不同的事。
ADBKEY = "adbkey"
ADB_KNOWN_HOSTS = "adb_known_hosts.pb"


def android_host_dir() -> Path:
    """adb 的主机侧目录（不保证存在——存在性由调用方判）。"""
    return Path.home() / _ANDROID_DIRNAME


def file_exists(name: str) -> bool:
    """只回答"在不在"。不跟读内容、不报大小、不报 mtime（大小/时间也是侧信道）。"""
    try:
        return (android_host_dir() / name).is_file()
    except OSError:
        # 路径本身问不出结果（异常的家目录配置）＝未知，按"没有"处理并让调用方的
        # 人话提示覆盖这种情况；这里不许抛穿成一个 500 的自检页。
        return False
