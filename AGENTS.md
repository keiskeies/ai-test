# 协作规矩（多个 AI 编码工具同仓开发必读）

这个仓库同时会有**多个 AI 编码工具**和一个人来改。历史上踩过的坑几乎都来自同一件事：
**大家各自起一套服务、各自看自己那份代码、改动长期不落提交。**
下面这些不是风格建议，是避免互相摧毁的硬规则。

## 1. 唯一工作区：`D:/item/ai-test`，分支 `main`

- **不要创建 git worktree，不要开 slot。** 仓库外的 `D:/item/ai-test-wt/wt.sh` 与
  `DSH-SLOT-BRIEF.md` 是早期并行方案，**已退役**（2026-12-04 业主裁定并删除了 wt1/wt2）。
  它们留下的分支 `wt/slot1`、`wt/slot2` 是一条与 main 无共同祖先的 11-15 断头历史，已删。
- 所有改动落在 main 的工作区里。**并行写同一批文件要靠"小步提交 + 改前重读文件"协调**，
  不是靠复制目录。

## 2. 端口与进程归属（一个资源只有一个主人）

| 资源 | 唯一主人 | 规矩 |
|---|---|---|
| **5173** | main 的 `vite dev` | **全局只许一个。** 已经活着就复用，**禁止再起第二个** |
| **8000** | main 的后端 | 只能用 `backend/scripts/dev_backend.py` 起（见下） |
| 8321 + `testpilot_e2e` | Playwright e2e | 由 `playwright.config.ts` 的 webServer 自起自收 |
| `testpilot_pytest` | pytest | conftest 会话开始 DROP+CREATE，结束删 |
| 9999 | e2e 靶子应用 `scripts/target_app.py` | 同上 |

**为什么"复用"而不是"各起一个"**：vite dev 读磁盘源码，任何一个工具改了 `.tsx`，
那**一个** server 都会 HMR 推给浏览器。但如果每个工具各起一个，它们各自持有独立的模块图
和 HMR 连接，而浏览器只连得上其中一个——**其他工具改的东西你永远刷不出来**。
2026-12-04 实测到同时有 4 个 dev 进程（两个抢 5173、两个退到 5178，吃的都是同一份
`web/`），这就是"我改了但你看不到"的真实成因。

**后端同理**：`uvicorn --reload` 是 reloader 父 + worker 子两层，父进程被杀（关终端、IDE 停止）
时 worker 会带着已 bind 的 socket 变成孤儿继续服务**旧代码**；Windows 的 SO_REUSEADDR 又允许
第二个进程绑同一端口，于是两个后端同时服务、请求随机分发。`scripts/dev_backend.py` 会先清场、
再把进程树关进 Job Object（父死子必死）、启动后数监听者，多于一个就报错。**只用它，别手敲 uvicorn。**

## 3. 提交纪律

- **改完就提交，小步走。** 一次留几百个未提交文件 = 其他工具读到的是旧世界，
  它会基于旧代码改并覆盖你的改动。
- 提交前至少跑：`cd web && npx tsc -b && npx vitest run`（后端改动加 `pytest`）。
- **提交前必须 `git status` 看清都进了什么。** 本仓曾有 30 个历史 docs 被整目录删除、
  `.idea/`/`.trae/` 等 IDE 目录混在未跟踪列表里——这类东西不要顺手 `git add -A`。
- 一次 push 之前，提交信息按**领域分组**（视觉底座 / 交互原语 / 某几个列表 / 测试），
  不要把 200 个文件塞进一个 commit。

## 4. 破坏性动作一律先问

`DROP DATABASE`、删库/删文件、`git reset --hard`、`git checkout --`、杀**不是自己起的**进程、
push、建/删 worktree——这些都要先取得业主同意。删库前先 dry-run 列出名单并校验内容。

`192.168.1.5` 上这些**不属于本项目**，永远别碰：`kbook-dev`（3.0 GB，演示工程「KBook 书评社区」
的**靶子应用自己的库**，删了演示就废）、`metersphere_dev`、`ziyou_*`、`talking_mouse`、
`sa_probe`、`media`。本项目只拥有：`testpilot`（dev）、`testpilot_e2e`、`testpilot_pytest`。

## 5. 本机环境已知事实（别再重新推导）

- **杀软（360 卸载后残留的孤儿 minifilter）按进程镜像名拦 `esbuild.exe` 写文件。**
  直接 `npx vite` 会在几十秒内带 242 条 `Access is denied` 自杀。起 dev 必须带：

  ```
  ESBUILD_BINARY_PATH=D:/item/ai-test/web/.tmp/toolchain/esb.exe \
    npx vite --host 127.0.0.1 --port 5173 --strictPort
  ```

  `.tmp/toolchain/esb.exe` 不在版本库里（`.tmp/` 被 gitignore），丢了就重建：
  `cp node_modules/.pnpm/@esbuild+win32-x64@0.21.5/node_modules/@esbuild/win32-x64/esbuild.exe .tmp/toolchain/esb.exe`
  （md5 前 8 位 `84a44459`）。
- **`vite preview` 也占 5173**，而且吃 `dist/` 快照。跑 e2e 前必须 `pnpm build:e2e`
  （`probe.html` 夹具页只在 e2e mode 进构建入口），且要先把 dev 让开端口。
  **在 5173 上看到"旧界面"时，先确认那个端口是 dev 还是 preview、dist 时间戳新不新。**
- 后端配置只从 `backend/.env` 读（`TP_DB_URL` 指向 192.168.1.5:3306/testpilot，
  Redis 在 192.168.1.5:16379）。代码里**不许出现真口令**，也不给"看着能连"的假默认值。

## 6. 前端改动的验收口径

- **布局类改动必须在真浏览器里量，不能只靠测试。** vitest 跑在 jsdom——**没有排版引擎**，
  列被挤爆、横向溢出、文字竖排，jsdom 里全是绿的。
- 量的是**容器宽度**，不是列数：`可见列宽合计 ≤ .ant-table-content 的 clientWidth` ⇒ 横向溢出必须为 0；
  首屏可见列（含勾选列与操作列）≤ 8。
- 行操作统一走 `ui/RowActions.tsx`（1 个主操作 + `⋯`，危险项置底）；批量条统一 `ui/BulkBar.tsx`；
  空态统一 `ui/EmptyState.tsx`，**不许用 antd 默认 `<Empty>`**。这三条都有会红的契约门
  （`web/src/product.contract.test.ts`）。
- **诚实口径的句子与 `data-testid` 一字不动。** 改版式时"共 N 条""当前筛选下没有 X"这类
  说明数据口径的文案，以及测试锚点 id，都是冻结的。
- 写中文文件后检查 `grep -c $'\ufffd' <文件>` 必须为 0（本仓出现过静默 U+FFFD 损坏）。
