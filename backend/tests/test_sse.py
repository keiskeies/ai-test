"""T9 事件总线 + SSE 游标续传（Review Focus 2：重放与直播同一信封，不重不漏）。"""
from __future__ import annotations

import asyncio
import json

import pytest


def env(seq: int, typ: str = "TEXT") -> dict:
    return {"seq": seq, "ts": "2026-11-14T00:00:%02d+00:00" % seq, "type": typ, "payload": {"text": "e" + str(seq)}}


async def _fake_redis():
    import fakeredis.aioredis

    return fakeredis.aioredis.FakeRedis(decode_responses=True)


@pytest.fixture
async def bus():
    from app.core.eventbus import init_bus

    r = await _fake_redis()
    b = init_bus(client=r)
    yield b
    await b.aclose()


def _frames(text: str) -> list[dict]:
    out = []
    for blk in text.strip().split("\n\n"):
        if not blk.strip():
            continue
        cur: dict = {}
        for line in blk.split("\n"):
            if line.startswith("id: "):
                cur["id"] = line[4:]
            elif line.startswith("event: "):
                cur["event"] = line[7:]
            elif line.startswith("data: "):
                cur["data"] = json.loads(line[6:])
        out.append(cur)
    return out


async def _read_frames(resp, n: int, timeout: float = 5.0) -> list[dict]:
    """从 StreamingResponse 的迭代器读 n 帧（读满即关流，避免悬挂）。"""
    frames: list[dict] = []
    buf = ""
    it = resp.body_iterator

    async def _go():
        nonlocal buf
        async for chunk in it:
            buf += chunk
            frames.clear()
            frames.extend(_frames(buf))
            if len(frames) >= n:
                return

    try:
        await asyncio.wait_for(_go(), timeout)
    finally:
        try:
            await it.aclose()
        except Exception:
            pass
    return frames[:n]


async def test_pubsub_roundtrip(bus) -> None:
    got: list[dict] = []

    async def sub():
        async for ev in bus.subscribe("chan.a"):
            got.append(ev)
            if len(got) >= 2:
                return

    t = asyncio.create_task(sub())
    await asyncio.sleep(0.05)
    await bus.publish("chan.a", env(1))
    await bus.publish("chan.a", env(2))
    await asyncio.wait_for(t, 5)
    assert [e["seq"] for e in got] == [1, 2]
    assert set(got[0]) == {"seq", "ts", "type", "payload"}


async def test_sse_replay_cursor(bus) -> None:
    """cursor=0 收全 5；cursor=3 只收 4,5 —— 重放与直播同信封不重不漏【RF2】。"""
    from app.core.sse import sse_response

    store = [env(i) for i in range(1, 6)]
    replay = lambda cur: [e for e in store if e["seq"] > cur]  # noqa: E731

    req = _fake_request()
    resp = sse_response(req, "chan.b", replay, cursor=0)
    frames = await _read_frames(resp, 5)
    assert [f["data"]["seq"] for f in frames] == [1, 2, 3, 4, 5]
    assert all(f["event"] == f["data"]["type"] and f["id"] == str(f["data"]["seq"]) for f in frames)

    resp2 = sse_response(_fake_request(), "chan.b", replay, cursor=3)
    frames2 = await _read_frames(resp2, 2)
    assert [f["data"]["seq"] for f in frames2] == [4, 5]


async def test_sse_replay_then_live_no_dup(bus) -> None:
    """重放 1..3，直播 2..5（2、3 是竞态重复）→ 输出 1,2,3,4,5 恰好一次。"""
    from app.core.sse import sse_response

    store = [env(i) for i in range(1, 4)]
    replay = lambda cur: [e for e in store if e["seq"] > cur]  # noqa: E731

    async def pump():
        await asyncio.sleep(0.1)
        for i in (2, 3, 4, 5):
            await bus.publish("chan.c", env(i))

    t = asyncio.create_task(pump())
    resp = sse_response(_fake_request(), "chan.c", replay, cursor=0)
    frames = await _read_frames(resp, 5)
    await t
    assert [f["data"]["seq"] for f in frames] == [1, 2, 3, 4, 5]


async def test_last_event_id_header(bus) -> None:
    from app.core.sse import sse_response

    store = [env(i) for i in range(1, 6)]
    replay = lambda cur: [e for e in store if e["seq"] > cur]  # noqa: E731

    req = _fake_request(headers=[(b"last-event-id", b"4")])
    resp = sse_response(req, "chan.d", replay, cursor=None)
    frames = await _read_frames(resp, 1)
    assert frames[0]["data"]["seq"] == 5


def _fake_request(headers=None):
    from starlette.requests import Request

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/x",
        "query_string": b"",
        "headers": headers or [],
        "client": ("127.0.0.1", 1234),
        "scheme": "http",
        "server": ("test", 80),
        "root_path": "",
    }

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    return Request(scope, receive)
