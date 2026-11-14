
import asyncio, asyncmy
async def main():
    conn = await asyncmy.connect(host='192.168.1.5', port=3306, user='root', password='pojienimasiquanjia', autocommit=True)
    async with conn.cursor() as cur:
        await cur.execute('SELECT VERSION()')
        print('version', await cur.fetchall())
        await cur.execute("SHOW VARIABLES LIKE 'lower_case_table_names'")
        print(await cur.fetchall())
        await cur.execute('SHOW DATABASES')
        print([r[0] for r in await cur.fetchall()])
    conn.close()
asyncio.run(main())
