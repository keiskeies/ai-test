
import asyncio, redis.asyncio as r
async def main():
    c = r.from_url('redis://:123456@192.168.1.5:16379/6')
    print(await c.ping())
    print(await c.info('server')  and (await c.info())['redis_version'])
    await c.set('tp:probe','1', ex=30)
    print(await c.get('tp:probe'))
    await c.aclose()
asyncio.run(main())
