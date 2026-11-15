"""事件总线：Redis pub/sub 加速器（seq 真相在库，重放与直播同一信封）。

设计（§9.9）：
- 事件信封 {seq, ts, type, payload}，seq 会话内单调；
- pub/sub 只负责"快"，SSE 侧以 seq 去重合并重放流；
- 测试注入 fakeredis client（init_bus(client=...)）。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

_CHANNEL_PREFIX = "tp"


class EventBus:
    def __init__(self, client: Any) -> None:
        self._r = client

    @staticmethod
    def channel(name: str) -> str:
        return _CHANNEL_PREFIX + "." + name

    async def publish(self, channel: str, event: dict) -> None:
        await self._r.publish(self.channel(channel), json.dumps(event, ensure_ascii=False, default=str))

    async def subscribe(self, channel: str) -> AsyncIterator[dict]:
        ps = self._r.pubsub()
        await ps.subscribe(self.channel(channel))
        try:
            async for msg in ps.listen():
                if msg.get("type") != "message":
                    continue
                try:
                    yield json.loads(msg["data"])
                except (KeyError, TypeError, ValueError):
                    continue
        finally:
            try:
                await ps.unsubscribe()
                await ps.aclose()
            except Exception:  # pragma: no cover
                pass

    async def lock(self, key: str, ttl: int = 300) -> bool:
        """进程间互斥（SETNX + TTL）：agent.lock.{sid} 防双实例。"""
        return bool(await self._r.set(self.channel("lock." + key), "1", nx=True, ex=ttl))

    async def unlock(self, key: str) -> None:
        await self._r.delete(self.channel("lock." + key))

    # ---- 键级原语（1B T6）：取消旗标与运行租约要带 TTL 的读写，pub/sub 承载不了 ----

    async def set_key(self, key: str, value: str, ttl: int | None = None) -> bool:
        res = await self._r.set(self.channel(key), value, ex=ttl)
        return bool(res)

    async def get_key(self, key: str) -> str | None:
        return await self._r.get(self.channel(key))

    async def del_key(self, key: str) -> int:
        return int(await self._r.delete(self.channel(key)))

    async def exists_key(self, key: str) -> bool:
        return bool(await self._r.exists(self.channel(key)))

    async def ttl_key(self, key: str) -> int:
        """剩余秒数；-1=键存在但无过期，-2=键不存在（Redis 原生语义，调用方按此判）。"""
        return int(await self._r.ttl(self.channel(key)))


    async def aclose(self) -> None:
        await self._r.aclose()


_bus: EventBus | None = None


def init_bus(client: Any | None = None, url: str | None = None) -> EventBus:
    global _bus
    if client is None:
        import redis.asyncio as aioredis

        from app.core.config import get_settings

        u = url or get_settings().redis_url
        client = aioredis.from_url(u, decode_responses=True)
    _bus = EventBus(client)
    return _bus


def get_bus() -> EventBus:
    global _bus
    if _bus is None:
        init_bus()
    return _bus
