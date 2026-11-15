import asyncio, os
os.environ.setdefault("TP_SECRET_KEY","test-secret-key-0123456789abcdef")
async def m():
    from app.main import create_app
    create_app()
    from app.core.registry import REGISTRY
    for t in sorted(REGISTRY.all(), key=lambda t: t.name):
        print(t.name, t.effect, t.perm, "tool=" + str(t.tool))
asyncio.run(m())