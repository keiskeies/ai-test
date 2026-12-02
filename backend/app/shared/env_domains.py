"""环境「域名设置」的纯函数（§7.5 分层变量的地址层）。

为什么要有这一层：MeterSphere 的环境配置里，接口路径可以只写 `/login`，真正的主机来自
环境按**模块**配置的域名。此前本仓没有这层，用户只能在每个接口里手写 `${base_url}`，
或者写死主机名——换环境就得逐条改接口，这正是环境配置存在的意义。

口径（三条，都与「不静默改用户的请求」有关）：
- **绝对地址不动**：`http://`、`https://`、任何 `scheme://`、以及以 `${` 或 `$$`（D353 转义符，
  渲染层落成字面 `${`）开头的模板一律原样返回。模板/转义都交给渲染层，绝不能在这里拼接——
  `${base_url}/x` 拼上域名会得到 `http://host/${base_url}/x` 这种谁也没写过的地址；`$$` 那条是
  D353 的同批硬约束（§176），转义没加进来就会把用户想发的字面量拖进「缺域名」桶。
- **模块就近优先**：给定模块链（叶子 → 根），先命中离叶子最近的模块域名；都没有才回落
  「默认域名」（模块键为空串的那条）。顺序不能反——默认域名是兜底，不是首选。
- **相对路径没有可用域名 = 报错，不是照原样发**：原样发的结局是 httpx 抛
  `UnsupportedProtocol`，报告里只剩一句英文异常，用户看不出是环境少配了一条域名。
  这里抛 `DomainMissing`，调用方把它翻成「缺哪条配置」的人话。
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Sequence

_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.\-]*://")


class DomainMissing(ValueError):
    """相对路径 + 环境里没有可用域名。消息直接给人看。"""

    def __init__(self, path: str) -> None:
        super().__init__(
            "请求路径 " + repr(path) + " 是相对路径，但当前环境没有配置匹配的域名："
            "请在环境的「域名设置」里给该接口所属模块（或默认项）配一条地址")
        self.path = path


def is_absolute_url(url: object) -> bool:
    """绝对地址/模板一律不参与域名拼接（见模块 docstring 第一条）。"""
    if not isinstance(url, str):
        return True
    u = url.strip()
    # `${`＝普通模板、`$$`＝D353 的转义符（渲染层落成字面 `${`）：两者都是「用户要的字面量」，
    # 绝不在这拼域名。`$$` 那条是 D353 的同批硬约束（§176）：转义没加进这里时，`$${host}/x` 会被
    # 误判成相对路径、被拼成 `http://env-host/$${host}/x`——把用户想发的字面量拖进「缺域名」桶。
    if not u or u.startswith("${") or u.startswith("$$") or u.startswith("//"):
        return True
    return bool(_SCHEME.match(u))


def _clean_domains(domains: object) -> tuple[dict[str, str], str | None]:
    """config.domains → ({module_id: url}, 默认 url)。

    只认 `[[模块 id 或空串, url], ...]`。同一模块重复出现时保留第一条（界面按顺序展示，
    第一条就是用户看到的那条）；空 url 的行直接丢（界面上是「还没填」的占位行）。
    """
    by_module: dict[str, str] = {}
    default: str | None = None
    if not isinstance(domains, Iterable) or isinstance(domains, (str, bytes, dict)):
        return by_module, default
    for item in domains:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        module_id = str(item[0] or "").strip()
        url = str(item[1] or "").strip()
        if not url:
            continue
        if not module_id:
            if default is None:
                default = url
        elif module_id not in by_module:
            by_module[module_id] = url
    return by_module, default


def pick_domain(domains: object, module_chain: Sequence[str] | None = None) -> str | None:
    """模块链就近取域名，最后回落默认域名；都没有返回 None。"""
    by_module, default = _clean_domains(domains)
    for mid in module_chain or ():
        if mid and mid in by_module:
            return by_module[mid]
    return default


def apply_domain(url: object, domains: object,
                 module_chain: Sequence[str] | None = None) -> str:
    """相对路径 → 域名 + 路径；绝对地址/模板原样返回。

    拼接只补一个斜杠：`/login` 与 `login` 都得到 `<domain>/login`；空路径返回域名本身。
    """
    if is_absolute_url(url):
        return str(url or "")
    path = str(url or "").strip()
    domain = pick_domain(domains, module_chain)
    if not domain:
        raise DomainMissing(path)
    base = domain.rstrip("/")
    if path in ("", "/"):
        return base
    return base + "/" + path.lstrip("/")


def default_domain(domains: object) -> str | None:
    """只有默认域名（模块键为空串）——UI 用例的 base_url 兜底只用这一条。"""
    return _clean_domains(domains)[1]


__all__ = ["DomainMissing", "apply_domain", "default_domain", "is_absolute_url", "pick_domain"]
