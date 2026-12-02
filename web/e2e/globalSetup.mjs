// e2e 前置闸门：先确认 dist/ 是**带夹具页**的那份构建，再开跑。
//
// 为什么要有这个文件：playwright 的 5173 是 `vite preview` 直接吃现成 dist/，而
// probe.html（editor.spec 的靶页）现在只在 `vite build --mode e2e` 里进构建入口
// ——生产构建不带它（否则调试页会跟着发布）。于是「先 pnpm build 再 npx playwright test」
// 这种很自然的顺序会让 editor.spec 挂在一次 page.goto 超时上，看起来像编辑器坏了，
// 实际是构建模式不对。缺文件就当场说人话，比让人猜 60 秒便宜得多。
import { existsSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { E2E_DB_URL } from "./dbEnv.mjs";

// D387 卡墙收口：model_config 是**全局表**（model_cfg/models.py:10，无 project_id），
// /models 卡墙把它**全量无分页**渲染（ModelTab.tsx:363 items.map）。e2e 库 testpilot_e2e
// 常驻且本闸门只 `alembic upgrade head`（不 wipe），两个 seed spec（settingsTabs /
// pilotCards）每跑一次就漏一批 name 带 `e2e` 前缀的卡、从不回收 ⇒ 卡墙随行数无界增长
// （实测 ~208 张），把 settingsTabs:56 那个默认 5s 的过滤断言拖垮。这里在开跑前把
// 上轮残留的 `e2e%` 模型行清掉（合法的 lifespan 种子叫 seed-*，永不吃 e2e 前缀，不会误删），
// 把卡墙钉回小体量——根因是「常驻 e2e 库 + 无界卡墙渲染」，不是单条断言超时。
const PRUNE_MODEL_PY = `
import json, sys
from urllib.parse import urlsplit
import pymysql

db = json.loads(sys.argv[1])["db"]
u = urlsplit(db.replace("+asyncmy", "+asyncmy"))  # keep netloc parse（照 insertRunDirect）
conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                       password=u.password, database=u.path.lstrip("/"), autocommit=True)
pruned = 0
try:
    with conn.cursor() as cur:
        cur.execute("DELETE FROM model_config WHERE name LIKE %s", ("e2e%",))
        pruned = cur.rowcount or 0
except pymysql.err.OperationalError as e:
    # 首跑的全新 e2e 库：model_config 表还没建（webServer 的 alembic upgrade 才会建）⇒ 跳过。
    if e.args and e.args[0] == 1146:
        pruned = 0
    else:
        raise
conn.close()
print(json.dumps({"pruned_model_config": pruned}))
`;

function pruneLeakedModelCards() {
  const here = import.meta.dirname;
  const backendDir = path.resolve(here, "..", "..", "backend");
  const py = process.env.TP_PYTHON ?? path.join(backendDir, ".venv", "Scripts", "python.exe");
  const spec = JSON.stringify({ db: E2E_DB_URL });
  const out = execFileSync(py, ["-c", PRUNE_MODEL_PY, spec], {
    cwd: backendDir, encoding: "utf8",
  });
  const r = JSON.parse(out.trim().split("\n").pop());
  if (r.pruned_model_config > 0) {
    console.log(`[e2e globalSetup] 清理上轮残留 e2e 模型卡 ${r.pruned_model_config} 张（防卡墙无界增长）`);
  }
}

export default function globalSetup() {
  const dist = path.resolve(import.meta.dirname, "..", "dist");
  const missing = ["index.html", "probe.html"].filter((f) => !existsSync(path.join(dist, f)));
  if (missing.includes("index.html")) {
    throw new Error("e2e 需要先构建前端：cd web && pnpm build:e2e（dist/ 下没有 index.html）");
  }
  if (missing.length) {
    throw new Error("dist/ 里没有 probe.html：编辑器回归需要一个带夹具页的构建。"
      + "请用 pnpm build:e2e（或 pnpm e2e，它已包含这一步），不要用 pnpm build。");
  }
  // 收口在 dist 校验之后：dist 不对就当场死，别让模型清理这条副作用在半截跑起来。
  pruneLeakedModelCards();
}
