"""一次性变异实验台（用完即删）：每个语义/兜底点手动改坏生产字节，跑 tests/performance
收集"哪些测试先红"，再把开工时的原字节逐字节复原并 md5 校验。

约束：绝不跑 git 写命令；不用 git checkout（core.autocrlf 会改写行尾）；原字节在内存里，
复原 = 写回原 bytes + md5 对基线。services.py 是 CRLF，锚点按文件行尾构造。
"""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # backend/
B = ROOT / "app/modules/performance"

FILES = {
    "em": B / "executor_map.py",   # LF
    "sv": B / "services.py",       # CRLF
    "jx": B / "jmx.py",            # LF
}
BASELINE_MD5 = {
    "em": "ccefccf7a1b72faa6c4ad8c10256b411",
    "sv": "c1c1a5f1c2c7d37f72f30dae55e9f0e3",
    "jx": "f6689965ea9c60f09911c47d6fe676fb",
}


def lf(s: str) -> bytes:
    return s.encode()


def crlf(s: str) -> bytes:
    return s.replace("\n", "\r\n").encode()


# 每个变异：(键, 文件, 原文, 变异后)。原文必须恰好出现一次。
MUTATIONS: list[tuple[str, str, bytes, bytes]] = [
    # executor_map：loops 轮顶门摘除（回退"只按时长"）
    ("M1_em_loops_gate_removed", "em",
     lf("                    if loops > 0 and iteration >= loops:\n                        return\n"),
     lf("")),
    # executor_map：记录闸挪到 append 之后（stoptestnow 丢不到在途，还会误伤语义）
    ("M2_em_gate_after_append", "em",
     lf("                        if stop_now:\n                            return\n"
        "                        async with lock:\n"
        "                            records.append((bucket, elapsed, kind))\n"),
     lf("                        async with lock:\n"
        "                            records.append((bucket, elapsed, kind))\n"
        "                        if stop_now:\n                            return\n")),
    # executor_map：stoptest 分支摘除（优雅停不再触发）
    ("M3_em_stoptest_branch_off", "em",
     lf('                        if kind != "success":\n'
        '                            if policy in ("stoptest", "stoptestnow"):\n'),
     lf('                        if kind != "success":\n'
        '                            if policy in ("__none__",):\n')),
    # executor_map：stoptestnow 只留 stoptest（立即停退化成优雅停）
    ("M4_em_stoptestnow_off", "em",
     lf('if policy in ("stoptest", "stoptestnow"):'),
     lf('if policy in ("stoptest",):')),
    # executor_map：stopthread 分支摘除（出错线程不再被单独掐）
    ("M5_em_stopthread_off", "em",
     lf('                            if policy == "stopthread":\n'
        "                                return  # 只结束这个 worker（线程），其他 worker 无感知\n"),
     lf("")),
    # executor_map：startnextloop 的 break 改成 continue 语义
    ("M6_em_snl_no_break", "em",
     lf('                            if policy == "startnextloop":\n'
        "                                break  # 本轮剩余 sampler 放弃，直接进下一轮\n"),
     lf('                            if policy == "__none__":\n'
        "                                break\n")),
    # executor_map：缺 loops 兜底从 -1 改 0（字段撒谎；行为仍"无限"）
    ("M7_em_loops_none_to_zero", "em",
     lf('loops=int(g.get("loops") if g.get("loops") is not None else -1),'),
     lf('loops=int(g.get("loops") if g.get("loops") is not None else 0),')),
    # executor_map：词表守卫摘除（词表外值直灌 pydantic Literal 字段）
    ("M8_em_ose_guard_off", "em",
     lf('on_sample_error=raw_ose if raw_ose in ON_SAMPLE_ERRORS else "continue",  # type: ignore[arg-type]'),
     lf("on_sample_error=raw_ose,  # type: ignore[arg-type]")),
    # services：记录闸挪到 append 之后
    ("M9_sv_gate_after_append", "sv",
     crlf("                if stop_now:\n                    return\n"
          "                async with records_lock:\n"
          "                    records.append((bucket, elapsed, kind))\n"),
     crlf("                async with records_lock:\n"
          "                    records.append((bucket, elapsed, kind))\n"
          "                if stop_now:\n                    return\n")),
    # services：stoptest 分支摘除
    ("M10_sv_stoptest_off", "sv",
     crlf('                if kind != "success":\n'
          '                    if policy == "stoptest":\n'),
     crlf('                if kind != "success":\n'
          '                    if policy == "__none__":\n')),
    # services：stopthread 分支摘除
    ("M11_sv_stopthread_off", "sv",
     crlf('                    if policy == "stopthread":\n'
          "                        return  # 只结束这个 worker，其他 worker 无感知\n"),
     crlf("")),
    # services：stoptestnow 分支摘除（立即停只剩优雅停）
    ("M12_sv_stoptestnow_off", "sv",
     crlf('                    if policy == "stoptestnow":\n'
          "                        request_stop(policy)\n                        return\n"),
     crlf("")),
    # services：词表兜底摘除（原值直灌——对照"守卫是否只是装饰"）
    ("M16_sv_fallback_off", "sv",
     crlf('policy = on_sample_error if on_sample_error in ON_SAMPLE_ERRORS else "continue"'),
     crlf("policy = on_sample_error")),
    # jmx：词表外偏移说明静默（第六值悄悄 continue，用户看不见）
    ("M13_jx_shift_silent", "jx",
     lf('    return "continue", (f"on_sample_error 原值「{raw_s}」不在五值词表"\n'
        "                        f\"（{ '/'.join(ON_SAMPLE_ERRORS) }），按 JMeter 运行期兜底行为视作 continue\")\n"),
     lf('    return "continue", None\n')),
    # jmx：大小写归一化不记偏移（归一化了但不说）
    ("M14_jx_shift_on_case_off", "jx",
     lf("        if low != raw_s:\n"),
     lf("        if False:\n")),
    # jmx：continue_forever 判定取反（forever 组按数字 loops 收）
    ("M15_jx_forever_flip", "jx",
     lf('loops = -1 if props.get("LoopController.continue_forever") == "true" else int(_num(props.get("LoopController.loops"), -1))'),
     lf('loops = -1 if props.get("LoopController.continue_forever") == "false" else int(_num(props.get("LoopController.loops"), -1))')),
]

FAILED_RE = re.compile(r"^FAILED (\S+)", re.M)


def main() -> int:
    only = set(sys.argv[1:])
    originals = {k: p.read_bytes() for k, p in FILES.items()}
    for k, md5 in BASELINE_MD5.items():
        got = hashlib.md5(originals[k]).hexdigest()
        assert got == md5, f"开工基线对不上 {k}: {got} != {md5}，中止（现场被谁动过？）"
    try:
        for key, fid, old, new in MUTATIONS:
            if only and key not in only:
                continue
            src = originals[fid]
            if src.count(old) != 1:
                print(f"### {key}: SKIP anchor count={src.count(old)}")
                continue
            FILES[fid].write_bytes(src.replace(old, new, 1))
            try:
                r = subprocess.run(
                    [sys.executable, "-m", "pytest", "tests/performance", "-v",
                     "--color=no", "--no-header", "-p", "no:cacheprovider"],
                    cwd=ROOT, capture_output=True, text=True, timeout=900)
            finally:
                FILES[fid].write_bytes(originals[fid])
                back = hashlib.md5(FILES[fid].read_bytes()).hexdigest()
                assert back == BASELINE_MD5[fid], f"RESTORE FAIL {fid} {back}"
            reds = FAILED_RE.findall(r.stdout)
            tail = [x for x in r.stdout.splitlines() if " passed" in x or " failed" in x
                    or "error" in x.lower()]
            print(f"### {key}: rc={r.returncode} red={len(reds)} | {tail[-1] if tail else '?'}")
            for t in reds:
                print(f"    RED {t}")
            if not reds:
                print("    *** 全绿——这条变异没有测试能杀（等价变异/装饰性代码） ***")
    finally:
        for k, p in FILES.items():
            p.write_bytes(originals[k])
        for k, p in FILES.items():
            got = hashlib.md5(p.read_bytes()).hexdigest()
            print(f"RESTORED {k} md5={got} ok={got == BASELINE_MD5[k]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
