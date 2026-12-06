"""子进程编排脚本：让两个写者**确定性地**在状态文件上交错（配合 test_fake_adb_state_write.py）。

单独成文件（不是 `python -c` 内联）是为了能读、能断点；形状与仓内
`tests/routing_probe.py`、`tests/mcp_fake_server.py` 同一类：tests/ 下的非测试 helper。

用法：`python tests/fake_adb_write_child.py <state> <payload_file> <flags_dir> [hold|loop:<n>]`

  - `hold`：把 `os.replace` 换成"先举旗 `temp_written`、再等 `go` 放行"的版本，然后调**真的**
    `atomic_write`。换的只是时序闸门，写文件的那段逻辑一行都不重写——重写就等于
    把被测函数复制进测试里，绿了也只证明我抄得对。
  - `loop:<n>`：连写 n 次，每次换 payload；任何一次抛异常就非零退出并把异常打到 stderr。
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.fake_device.fake_adb import atomic_write  # noqa: E402  （要先塞 sys.path 才能 import 包）


def main() -> int:
    state = Path(sys.argv[1])
    payload = Path(sys.argv[2]).read_text(encoding="utf-8")
    flags = Path(sys.argv[3])
    mode = sys.argv[4]

    if mode.startswith("loop:"):
        rounds = int(mode.split(":", 1)[1])
        body = str(payload)
        for i in range(rounds):
            atomic_write(state, body.replace('"n": 0', f'"n": {i}'))
        print("ok")
        return 0

    real_replace = os.replace

    def gated(src, dst, **kw):  # noqa: ANN001 - 转发 os.replace 的形状
        Path(flags / "temp_written").write_text("1", encoding="utf-8")
        deadline = time.time() + 30.0
        while not (flags / "go").exists():
            if time.time() > deadline:
                raise TimeoutError("等 go 放行超时，父进程没按计划走")
            time.sleep(0.01)
        return real_replace(src, dst, **kw)

    os.replace = gated          # 进程内打补丁：atomic_write 里的 os.replace 一起生效
    try:
        atomic_write(state, payload)
    finally:
        os.replace = real_replace
    print("ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
