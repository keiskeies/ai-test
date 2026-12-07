# ADB 设备接入全面化计划：USB / 无线调试 / 多 Android 版本（2026-12-06）

> 状态：**批 A–E 全部落盘**（2026-12-07 对盘：D401/D403/D407/D408/D409-a·b·c/D410/D411/D412/
> D413/D414/D415/D416 都能在 `git log` 与 `backend/tests/` 里点到各自的文件与测试）。
> **只剩 §11 的「收口」行**：① 全量 + ⑦ e2e 双证 + 台账纯追加一节。本文其余部分描述的是
> 要做的事、每步落在哪个文件的哪个位置、怎么验收——**读的时候按"已实现"读，别再当成待办清单**。
> D412 是对 1D 计划 D14「USB 写入口一期 422」的**正式翻案**，属口径变更而非顺手修：
> 按 2026-11-19 起的授权口径由我裁定（理由见 §3 的 D412-a），此处**留痕而不挂待裁**——
> 业主若要翻回，划掉 §3 的 D412-a 即可，影响面只有 C 批。
>
> **卡号改号留痕（2026-12-06）**：本文原用 D402/D404/D405 指 transport 建模 / 心跳重写 / USB 解禁，
> 与同仓另一条线**已提交**的多协议批次（`docs/2026-12-05-multiprotocol-rollout-plan.md`：
> D400 WebSocket / **D402 SSH** / **D404 MQTT** / **D405 AMQP**）撞号——同一号在两处各指一物，
> 后来人 grep 到的是别人的卡。已提交的一方不动，本文与未提交代码全部改成空号：
> **D402→D410、D404→D411、D405→D412**（D401/D403/D406/D407/D408/D409 未撞，保持原号）。
> `tests/test_d402_connect_plan.py` 随之更名 `tests/test_d410_connect_plan.py`。
> **下一张新卡从 D413 起**（D410–D412 已被本文占用）。
>
> **第二批改号留痕（2026-12-06，开工配对卡时）**：上面那句「D406 未撞，保持原号」**是错的**。
> 第一次改号只拿**文档对文档**（查的是那份多协议计划），没拿**代码对代码**，而
> `tests/test_dubbo_codec.py`、`test_dubbo_exec.py`、`test_dubbo_step.py`、`tests/dubbo_targets.py`
> 的**卡头第一行**写的就是「D406 = Dubbo」，`test_d399_protocols.py:64`、
> `test_engine_handlers.py:144`、`test_scenario_graph.py:125` 三处门也在数这枚号。
> 「grep 到的是别人的卡」这件事只有真正动手写那张卡的人才会撞上——所以判撞号的分母
> 是**全仓代码 + 测试 + 文档**，不是文档目录。
> ⇒ 本文的配对卡 **D406 → D413**，本文内所有 D413-a/b/c 子裁同步跟着换号。
> 顺手核实另两枚：D415 = 排错知识库（原编号 D407，`shared/adb_errors.py:1` 已改号留痕）、
> 添加弹窗分通路表单（`b62aefb`）**没有自己的卡号**，它是 D412-a 的前端半边——
> 上一轮我把它误记成 D413 占用者，据此一度取 D416 避让，核实提交信息后已改回低空号。
> **下一张新卡从 D414 起**（D413 = 本文配对卡，D415 = 排错知识库）。

## 0. 结论

当前设备接入**只有一条通路**：人手填 `ip:port` → `adb connect` 验证 → 入库，之后靠心跳跑
`adb devices` 判在线。四个结构性缺口（全部有代码证据，见 §1）：

| # | 缺口 | 证据 | 后果 |
|---|---|---|---|
| 1 | **USB 完全不可用** | `device_services.py:203-205` 对 `connect_type=usb` 硬 422；`adb_core.py:588` 每次执行**无条件** `adb_connect(serial)` | 传了 USB 串号也建不了档；即使绕过写入口，执行核对 USB 串号做的是「把它当主机名 connect」——必然失败 |
| 2 | **没有 Android 11+ 无线调试配对** | `adb_cli.py` 11 个动词（`:93-150`）无 `pair`/`mdns`/`discover` | 新机型（A11+）在「无线调试」页给的配对码无处可输；只能靠先 `adb tcpip` 这条老路，而老路要 root/USB 且重启即失效 |
| 3 | **设备状态被压成二值** | `heartbeat.py:67-70` 只认 `device` 行，其余一律 `online=False` | 官方状态有 11 种（源码 `adb.cpp to_string()`）。**`unauthorized`（该点"允许"了）和 `offline`（该重连了）在界面上长得一模一样**，用户永远不知道点哪里 |
| 4 | **adb 授权 7 天自动过期，平台不重放连接** | 心跳只读 `adb devices`，从不 `adb connect`（`heartbeat.py:66`） | adb server **不持久化远程设备清单**，且同机 IDE 会后台 `kill-server`；一被冲掉，无线设备集体"离线"，只有人手点重连才回来 |

落地批次与理由：

| 批次 | 卡片 | 一句话理由 |
|---|---|---|
| **A 底座** | D401 平台自检 · D410 transport 建模（迁移 0091）· D409-b adb server 端点可配置 | 先让平台知道"我这台机器上 adb 是什么版本、能不能配对、mDNS 通不通、连的是哪台 adb server"——**不先做这条，后面每张卡都在猜**，而猜错的表现是"配不上对但不知道为什么" |
| **B 状态** | D403 枚举与发现 · D411 心跳重写（含 D409-c 推送式枚举） | 状态机不修，USB/无线做出来也是"绿的全是绿的、红的全看不出为什么" |
| **C USB** | D412 解除 D14 | 批 A/B 就绪后这是纯接线 |
| **D 无线** | D413 `adb pair` + 端口刷新 · D409-a `wireless_mdns` 寻址 | 依赖 D401 的版本闸门与 D410 的 transport |
| **E 收尾** | D407 版本路由与排错知识库 · D408 安全收口 | 把 §2 的错误原文表变成用户看得见的处置建议 |

**不做的事**（§12）：多执行机注册表与跨机调度、scrcpy/minicap 实时投屏、`adb root`/`remount`/
`disable-verity`、免弹窗授权预置（需自研 ROM 或解锁设备）、设备农场式物理槽位管理。

---

## 1. 现状基线（已有什么，在哪）

### 1.1 ADB 链路的全部触点

| 层 | 位置 | 现状 |
|---|---|---|
| adb 二进制定位 | `backend/app/modules/execution/adb_path.py:71-82` | `TP_ADB_PATH` → PATH → SDK 常见路径；缺位抛 `RuntimeError` 带 `ADB_INSTALL_HINT`（`:85-88`） |
| adb 动词层 | `execution/adb_cli.py:93-157` | **11 个**：devices/connect/disconnect/getprop/screencap/shell/push/pull/install/shell_spawn + `adb_executable`。list-form 铁律、bytes 通道、硬超时、**绝不抛** |
| 执行核建连 | `execution/adb_core.py:581-597` | 两道闸门（adb 缺位 / 连接失败）后 `adb_connect(serial)` → u2 或 dump 模式；`:575` 声明 26 型全实现 |
| 设备服务面 | `adb_test/device_services.py` | create 先 `connect` 验证（`:173-191` `_connect_verify`）；USB 422（`:203-205`）；PATCH 拒改 serial（`:393-396`）；test/reconnect/force-release/purge |
| 心跳 | `adb_test/heartbeat.py:49-108` | 15s；一次 `adb devices` + **每台在线设备再 3 次** subprocess（getprop×2 + dumpsys battery）；离线帧保留上帧机型 |
| 设备锁 | `execution/adb_lock.py:38-40`、`:147-173` | Redis `adb.dev.{serial}`（**键的宿主是 serial**，见 `:150-157` 的命名警告）+ FIFO 队列 + WATCH/MULTI 事务 |
| 模型 | `adb_test/models.py:33`、`:49-51` | `CONNECT_TYPES=("wifi","usb")`；`serial`/`connect_type`/`wifi_addr`/`last_state` JSON |
| 建表迁移 | `migrations/versions/0020_adb.py` | `connect_type` 默认 `wifi` |
| 配置 | `core/config.py:87-93` | `adb_path` / `adb_command_timeout_ms=10000` / `adb_default_max_runtime_ms=300000` |
| 假设备地基 | `backend/scripts/fake_device/fake_adb.py:16-27` | **argv 状态机 + 跨进程状态文件**（`FAKE_ADB_STATE`），已支持 devices/connect_fail/getprops/dump_xml/file_root/battery/install_fail 等键 |
| 前端设备页 | `web/src/pages/adbDevices.tsx:249-306` | 添加弹窗只有 名称 + WiFi 地址 + 「测试连接并添加」；`:269` 必填提示；testid `adb-device-add-serial`(`:293`)、`adb-device-add-echo`(`:305`) |
| API 客户端 | `web/src/api/adb.ts`（142 行，`adbApi` 单对象导出 11 个端点 `:79-141`） | 与后端手写镜像，无 codegen |

### 1.2 门禁与契约（改这批必须知道的既有硬门）

| 门 | 位置 | 对本批的约束 |
|---|---|---|
| import-linter 契约 1 | `backend/pyproject.toml:110-131` | `adb_test` 与其余领域模块 independence（零横向 import），新模块**必须显式登记**，漏登记＝静默不扫 |
| import-linter 契约 4 | `pyproject.toml:239-243` | `execution` 禁止 import 任何 `app.modules.*` → **新增的 adb 动词只能进 `execution/adb_cli.py`** |
| 依赖边界测试 | `backend/tests/test_adb_deps.py:1-35` | uiautomator2>=3.0；adb 缺位必须响亮；假设备夹具三平台可执行。**全部不接触真设备** |
| 链头 pin（6 处） | `test_adb_models.py:203`、`test_d187_defect_models.py:246`、`test_role_services.py:380`、`test_schedule_models.py:203`、`test_ui_models.py:205`、`test_d410_connect_plan.py:922` | 见 §1.3 |
| 凭据扫描 | `backend/tests/test_no_hardcoded_credentials.py` | 台账/文档/测试里的明文口令会触红（D393 栽过一次）→ 本文与错误表**不写含口令的连接串** |
| 管理员身份 census | `backend/tests/test_d372_no_fabricated_admin.py` | 新增测试若给真人行硬写 `is_system_admin=True` 会双红；照 `conftest.py:176` 的「照行读」惯法（fixture 本身就用 `is_system_admin=admin` 传真实值） |
| 编码卫生 | `backend/tests/test_d369_encoding_hygiene.py` | `tests/` 全树 AST 解析不许落进吞 `SyntaxError` 的 try；新测试文件读盘用 `utf-8-sig` |
| 前端契约门 | `web/src/product.contract.test.ts`、`pageLayout/cardSeparators/fillHeight/navTargets.contract.test.ts` | 行操作走 `ui/RowActions`、批量走 `ui/BulkBar`、空态走 `ui/EmptyState`（禁 antd 默认 `<Empty>`） |
| 版式几何 | AGENTS.md §6 | 布局改动**必须真浏览器量**（jsdom 无排版引擎）；首屏可见列 ≤8、横向溢出必须为 0 |
| 诚实口径 | AGENTS.md §6 | 「共 N 条」「当前筛选下没有 X」这类数据口径句子与 `data-testid` **一字不动** |

### 1.3 开工前置：一处既存红灯（**已兑现**，2026-12-06 Batch A）

立项时的事实：`migrations/versions/0090_api_definition_protocol.py:22` 的
`down_revision = "0089"`，即真链头是 **0090**；但 §1.2 列的五处断言仍写
`assert heads == {"0089"}`，且没有 `assert parents["0090"] == "0089"`。这五处在门禁 ①
（全量 pytest）上是红的，来源是多协议批次（0090 加列时没同步推 pin）。

**现状（Batch A `9d163d6` 之后，本轮对盘核过）**：本批迁移 0091 落地时按"一次改全"的
house 口径推齐，五处 + D410 自己的门全部为

    assert parents["0091"] == "0090" / assert heads == {"0091"}

`grep -rn 'parents\["0091"\]' tests/*.py` 命中 6 处
（`test_adb_models.py:203`、`test_d187_defect_models.py:246`、`test_d410_connect_plan.py:922`、
`test_role_services.py:380`、`test_schedule_models.py:203`、`test_ui_models.py:205`）。
**下一枚迁移落地时这六处一次改全**，别留红灯给门禁 ①。

### 1.4 本轮新查出的两个"静默假绿"陷阱（改这批随时会再撞上）

这两个都不是本批引入的，但都是**绿灯骗人**级别的，写在这里省得下一个工具重新推导一遍。

| 陷阱 | 根因 | 症状 | 现在的门 |
|---|---|---|---|
| **caplog 整进程失明** | `migrations/env.py` 的 `fileConfig(config_file_name)` 用默认 `disable_existing_loggers=True`，而 `alembic.ini` 的 `[loggers] keys` 只有 `root,sqlalchemy,alembic` | 凡 `"testpilot"` logger 在 session 夹具跑 `command.upgrade` **之前**已存在，就被永久 `disabled=True`；之后全进程 `caplog.records` **恒空**——`at_level` 照设级别、`logging.disable` 读数正常，只有 `isEnabledFor()` 是 False。**同一测试单跑必绿，排在别人后面就红** | `tests/test_log_capture_hygiene.py`（静态 + 真 ini 行为 + 变异自证） |
| **假 adb 状态文件被踩** | 状态文件有**两个写者**（测试进程 `set_state`、假 adb 子进程 `connect`/`disconnect` 回写）加**一个读者**（每次 adb 调用 `_load_state`）。旧写法两边共用一枚临时名 `state.json.tmp`，且读者窗口会让 Windows 的 `os.replace` 被拒 | `PermissionError [WinError 5] …state.json -> state.json` **偶发红**（实测：并发读者下 139/300 次换名失败；读者攥着句柄时 50/50）。读者侧更坏：旧 `_load_state` 把"打不开"咽成 `{}` ＝ 骗产品"一台设备都没有" | `tests/test_fake_adb_state_write.py`（真交错 + 复刻旧形状必须炸 + 重试/读侧确定性对照） |

两条常驻口径顺带被证实：**"0 发现"在植入正对照打红之前只是对尺子的假设**（上面两个门
都配了"把旧形状复刻一遍必须红"的腿），以及**分母要能自证**（并发腿一开始只读到 13 次，
绿得毫无意义，改成紧循环才有 12812 次的分母）。

---

## 2. 调研结论（外部事实与来源）

调研方式：官方文档（developer.android.com / source.android.com 及其 CN 镜像）+ **AOSP adb 源码**
（android.googlesource.com，经 GitHub 官方 mirror）+ platform-tools 发布说明 + scrcpy /
DeviceFarmer-STF / adbutils 官方文档。本机实测：`adb 1.0.41 / Version 37.0.0-14910828`，
路径 `C:\Users\Administrator\AppData\Local\Android\Sdk\platform-tools\adb.exe`；
`~/.android/` 下已有 `adbkey`、`adbkey.pub`、`adb_known_hosts.pb`。

### 2.1 三条通路的真实协议

| 通路 | 建连动作 | 硬前置 | 适用 Android | 失效条件 |
|---|---|---|---|---|
| **USB** | **不需要 connect**：`adb devices` 枚举到 serial 即可直接用 | USB 调试开 + 宿主机驱动 + 已授权 | 全部（授权对话框 4.2.2/API17 起） | 拔线、`adb root`、`adb tcpip`（**这两个都会重启 adbd、杀掉 USB transport**） |
| **经典 TCP/IP** | `adb tcpip <端口>` → `adb connect ip:端口`。**现代版本端口必带**（源码 `tcpip requires an argument`），"不带参数走 5555"是 ≤29 的遗留口径 | **必须当时已有一条可用 transport**（USB 或既有 TCP）；非 root 即可，不需要 su | 全版本；**A≤10 只有这条路** | **设备重启即失效**（属性不持久）；写 `persist.adb.tcp.port` 需 root/shell，**"无 root 改 persist 实现开机 TCP"不成立** |
| **无线调试（TLS）** | `adb pair ip:配对端口 六位码` **一次** → 成功后客户端**自动 connect**；之后靠 `adb connect ip:连接端口` | **platform-tools ≥ 30.0.0**（`adb pair` 引入版本）；A11+ | **A11 起**；TV/Wear **A13 起** | **授权默认 7 天过期**；换网络要重新确认；**连接端口是随机高位端口且每次重启都变** ⇒ **"登记固定 host:port"对无线调试设备根本不成立**，必须配 mDNS 或每次回开发者选项读新端口 |

关键源码级事实（不是二手转述）：

- **`adb pair HOST[:PORT] [CODE]` 是位置参数**，口令可省略转交互式 stdin 读取。
  **没有 `--connect-target`、没有 `ADBpair` 标志**（源码全文无此拼写）。
  → 平台可以把配对做成服务端自动化，不必让用户在命令行敲。
- **`adb discover -s` 不存在**（A11 到 main 的源码与文档均无此命令，**系中文博客讹传**）。
  真实命令只有 `adb mdns services` / `adb mdns check`（§2.9）。
- **配对端口与连接端口是两个不同端口、出现在设备端两个不同界面**：
  mDNS 类型分别是 `_adb-tls-pairing._tcp`（"使用配对码配对设备"对话框）与
  `_adb-tls-connect._tcp`（无线调试主页的 IP:端口，官方示例端口形如 `37895`）。
- **配对码随设备端对话框关闭即失效**（`WirelessDebuggingFragment` dismiss 时销毁对话框实例）。
- **两条 TCP 通路的安全模型不同**：经典 tcpip 是**明文 TCP + RSA AUTH**
  （`register_socket_transport(use_tls=false)`，仅设备侧 offer 时升 STLS）；
  A11 无线调试**强制 TLS + pairing**（`persist.adb.tls_server.enable` 控）。
  ⇒ 这既是 CVE-2026-0073 的风险差，也是"能不能在不可信网段跑"的判据。
- **`adb connect` 是幂等的**：已连时返回 `already connected to <addr>` 且 **exit 0** ⇒ 重放可安全重试。
  但**半开连接必须显式 `disconnect` 再 `connect`**（scrcpy 为此专门做 `--tcpip=+ip` 的 `+` 前缀强制重连）。
- 主机侧配对凭据落 **`~/.android/adb_known_hosts.pb`**（protobuf，按 guid）——本机实测该文件存在。
- adbd 启动监听优先级（源码 `daemon/main.cpp`）：`service.adb.listen_addrs` →
  `service.adb.tcp.port` → `persist.adb.tcp.port`；三者皆无且无 USB 时**回退监听 5555**。
- **`settings put global adb_wifi_enabled 1` 真实有效**（`Settings.Global.ADB_WIFI_ENABLED`，A11 即有），
  之后 **`getprop service.adb.tls.port` 读连接端口**。`cmd adb` 只有只读子命令
  `is-wifi-supported` / `is-wifi-qr-supported`，**没有 enable 命令**。
  → **零接触不可能**（配对码必须有人在设备前点一次），但**"USB 引导一次 → 之后无线自愈"完全可脚本化**，
  这应该是本项目 CI 的主路径。
- **adb 授权 7 天过期**：源码常量 `DEFAULT_ADB_ALLOWED_CONNECTION_TIME = 604800000`。
- Android 17 + PT 37.0.0 引入 **adb Wi-Fi 2.0**（可信网络自动回连、不可信网络自动禁用）；
  `adb pair --qr` 是 **PT 37.0.3**。本机 PT 37.0.0 → **`--qr` 不可用**。

### 2.2 设备状态全集（源码 `adb.cpp to_string()` 精确枚举）

`offline` / `bootloader` / `device` / `host` / `recovery` / `rescue` / `sideload` /
`unauthorized` / `authorizing` / `connecting` / `detached`，加 Linux 特有的
`no permissions (…)`。STF 的对外状态机是 6 档：`offline / unauthorized / online / connecting /
authorizing / error`——**本批采 STF 六档**（11 种里 recovery/sideload/bootloader/host/rescue/detached
对测试平台无操作意义，归 `error` 并在原文里留着）。

`adb devices -l` 行格式（`transport.cpp append_transport`）：
`serial(22 字符左对齐) 状态 [usb:<路径>] product: model: device: transport_id:N`，
**任一字段缺失就不输出该字段**，无序列号时输出 `(no serial number)`。

> **陷阱（决定身份键设计）**：**Windows 内置 adb 后端 `devpath=nullptr`——`adb devices -l`
> 在 Windows 上没有 `usb:` 字段**（`usb_windows.cpp:595`）。Linux legacy 是 `usb:1-2`、
> libusb 是 `usb:bus-port.port`、macOS 是 `usb:<locationId>X`。
> ⇒ `usb:` **不能当跨平台可靠键**，只能当"能拿到就更好"的辅助信息。本机是 Windows，正好命中。

**枚举有两种取法，官方推荐的是推送不是轮询**：`adb track-devices` 是一条**长驻命令**，
连接不断就一直往 stdout 吐"整份设备清单快照"，清单不变就不吐——`adb devices` 每跑一次本质是
"开一条 track 流读一帧再关"。两条含义：① 轮询是它的退化用法，30 台设备每 15s 一次 `devices` 是
**在重造一个更差的 track 流**；② 窄格式只给 `serial state`，**没有 `product/model/transport_id`**
（`-l` 有，见下），所以推送流负责"变了没"、`devices -l` 负责"变成的那台长什么样"，
两者是分工不是二选一（§6 步骤 1）。

> **本机 PT 37.0.0 逐帧实测更正（2026-12-06，各自全新的私有 `-P` 端口，不碰 IDE 的 5037）**。
> 这一节早先按二手描述写过三句，全部被实测推翻，因为消费侧代码就是照这三句写的：
>
> | 早先那句 | 实测 | 写错的代价 |
> |---|---|---|
> | "逐行吐，每行 `serial state`" | **分帧**：每台设备一枚 `四位十六进制长度 + payload`（长度**含** payload 自己的 `\r`），一份快照以一枚裸 `0000` 收尾。`devices -l` 的 stdout **不是**分帧格式，只有 `track-devices` 是 | 按行切会把 serial 里出现的 `\n`、把跨 TCP 分片的半帧读成"一行"；`devices` 那边套分帧解析则永远读不出东西 |
> | "清单不变也每约 1.25s 重发同一份" | **变化驱动、没有 keepalive**。2026-12-06 复测：0 台设备的 server，8s 窗口里总共只到 **5 字节**（就是开场那枚 `0000`），0 枚 keepalive；更早的 6s/16s 两个窗口同样。当时看到的"1.25s 一份"是一台 `offline` 模拟器在反复掉线/回来（`-l` 帧里 transport_id 1362→1366 一路在变，窄帧字节却相同），server 每次都如实广播 | 拿"每轮都该有新帧"当流存活判据 ⇒ **空闲期天天误报流死**，心跳永远在重启 + 补全量枚举，D409-c 想省的 subprocess 一个没省 |
> | "流断的官方结束标记是序列号 `__exit__` 那一行" | adb.exe 里 `__exit__` **0 命中**（扫串）。真机流断＝EOF/进程退 | 拿"读到 `__exit__`"当 EOF，就永远等不到那条分支 |
> | （没写过，但必须钉）"attach 后第一帧是当前清单" | 开场**恒为一枚裸 `0000`＝server 的初始快照，恒空**。0 台时整场只有这一枚；插着设备时也是先 `0000`、清单随后作为**第一次变化**才推来（当日一次取证里第二帧在 +91ms，**这条毫秒数本次没复测**——手上没设备可插，见 §13） | "扔掉第一帧"会让"一台都没插"与"这条流没建立"字节相同；"把开场帧当清单"会在设备其实存在时先判一次 **0 台**，症状是「设备明明在，界面说没有」，而且只在机器快的时候出现 |
>
> 由此定下消费侧四个互不合并的出口（`TrackSnapshot`）：`rows`（含**合法的空清单**）、
> `timed_out`（建流后一帧都没收到）、`stale`（读数旧了，只提示"去交叉核对一次"）、
> `ended`（EOF）。**沉默在物理上无法区分"server 卡住"和"今天没人动设备"**，
> 所以它只能导出"再核一次 `devices -l`"，永远不许导出任何掉线结论。

### 2.3 错误原文表（源码字面量，可直接精确匹配）

| 原文（或其稳定前缀） | 真实成因 | 该给用户的话 |
|---|---|---|
| `device unauthorized.` + `check for a confirmation dialog on your device` | 主机 RSA 密钥未被设备接受（首次插/授权过期/被撤销） | 点亮屏幕，在"允许 USB 调试"上点允许；A11+ 可能是 7 天到期，需重新授权 |
| `device still authorizing` | 授权协商中 | 等 2–5s 再刷新，别急着重连 |
| `device offline` | transport 在但 adbd 未就绪 / TCP 半开 | 先 `adb reconnect`；不行拔插线或重启 adbd |
| `no permissions (` 前缀 | **宿主机缺驱动或 udev 权限**（Linux plugdev 组/udev 规则；Windows 缺 OEM 驱动） | 这是**运维问题不是设备问题**，`diagnose_usb.cpp` 原文会带具体缺哪样 |
| `Failed: Wrong password or connection was dropped.` | **配对码错或已失效**（对话框被关） | 在设备上重新打开"使用配对码配对设备"取新码 |
| `Failed: unable to create pairing client.` / `Failed: Unable to start pairing client.` | 配对端口不通（不同 Wi-Fi / AP 隔离 / 防火墙 / 对话框已关） | 确认手机与本机同网段、配对对话框还开着 |
| `failed to authenticate to <addr>` | 已建 transport 但设备侧未弹/已拒授权框 | 看设备屏幕是否有确认框 |
| `adb server version (%d) doesn't match this client (%d); killing...` | 同机混装多版本 adb **互相踢 server**（client 会自行杀 server 重启） | 固定一个 platform-tools（本项目的 `TP_ADB_PATH`）；关掉 IDE 的 adb；或按 §2.10 做端口隔离 |
| `connection refused` | 对端端口**根本没在监听**：`adb tcpip` 没开 / 设备重启复位 / 端口填错 | 明确告诉用户"端口没人听"，与"连上了但没授权"是两件事 |
| `failed to connect to <addr>` | socket 层失败（不可达 / 跨网段 / AP 隔离 / 防火墙） | 先 `adb mdns check` 与 ping，再怀疑设备 |
| `already connected to <addr>` | **幂等成功，exit 0** | 不是错误；重放逻辑**不许**把它记成失败（否则会累加退避把在线设备判死） |
| `no such device '<x>'` | 该 server 的 transport 表里没有这个 serial（≠ 设备坏了，≈ 还没 connect 或被 kill-server 冲掉） | 走重放（§6 步骤 4），别直接报"设备不存在" |
| `protocol fault (couldn't read status` | **对端不是 adb server**（5037/目标端口被别的进程占了），或配对流程被打断（PT 34.0.4 起配对失败即此文案 + exit 1） | 归 `error_kind="host"`：这是宿主机端口冲突，与设备无关 |
| `more than one device/emulator` | 选择器歧义 | 内部错误（我们永远带 `-s`），出现即产品 bug |

#### 2.3.1 本机实测：失败原文落在**哪条流**、**退出码是几**（2026-12-06，PT 37.0.0-14910828）

§2.3 是从源码字面量推的**原文**，没写「这句走 stdout 还是 stderr、rc 是几」。这个缺口不是学术问题——
本仓 `AdbResult.ok = rc==0`、展示位一律 `error or text`，两条口径都**默认了「失败＝rc≠0＋原文在
stderr」**。实测证明这个默认对 `connect` 与 `reconnect` 是错的：

| 命令（`-P 5039` 专属 server，测后 `kill-server`，未碰 IDE 的 5037） | rc | 原文所在流 | 原文 |
|---|---|---|---|
| `adb connect 127.0.0.1:59999`（无人监听） | **0** | **stdout**（stderr 0 B） | `cannot connect to 127.0.0.1:59999: 由于目标计算机积极拒绝，无法连接。 (10061)` |
| `adb connect R58NOSUCHSERIAL`（串号被当主机名） | **0** | **stdout** | `cannot resolve host 'R58NOSUCHSERIAL' and port 5555: 不知道这样的主机。 (11001)` |
| `adb disconnect 127.0.0.1:59999`（表里没这条） | 1 | stderr | `error: no such device '127.0.0.1:59999'` |
| `adb -s NOSUCHSERIAL get-state` | 1 | stderr | `error: device 'NOSUCHSERIAL' not found` |
| `adb -s NOSUCHSERIAL reconnect device` | **0** | **零输出**（stdout/stderr 皆 0 B） | — |
| `adb -s NOSUCHSERIAL reconnect`（不带目标） | **0** | **stdout** | `device 'NOSUCHSERIAL' not found` |

两个后果，都已按实测改码（不是待办）：

1. **`connect` 失败被报成成功**。按 rc 判连接的地方（建档验证 `_connect_verify`、执行核
   `ensure_transport`、`run_adb` 的 `connect` 步骤）在真机上会把连不通的地址**建档成功、步骤跑绿**，
   第一条真正碰设备的指令才炸，而报错指向设备。修法是 `AdbResult.action_succeeded`：rc 之外再核
   adb 的**失败**原话（`execution/adb_cli.py` 的 `_CONNECT_FAIL_MARKERS`）。刻意列**失败**词而不是
   成功词——两者判错的代价不对称：成功文案换说法被误判成失败＝把一台好设备挡在门外；失败文案新增
   一档没进表＝这一格退化成「rc 0 当成功」，而 `VERBS` 里 connect 之后**必跟 get-state**，假成功当场
   被状态读数纠正。**宁可漏判，不可错挡。**
2. **展示位全是死代码**。`AdbResult.error` 在 rc≠0 时永不为空（会兜一句我们编的「adb 命令退出码 N」），
   所以 `error or text` 永远接不到 stdout 上的原话——rc=0 失败接不到（error 是空串走 text，那一格倒还
   看得见），rc≠0 反而**看不见 adb 的原话**、只看见我们编的那句。修法是 `AdbResult.verbatim`
   （stderr → stdout → 退出码兜底，**不设 ok 闸门**），已替换 adb_core / platform_services /
   `parse_get_state` 的展示位。

`adb.exe` 字面量扫描（同一份 PT 37.0.0，供 D415 词表用，别照抄二手文案）：
`cannot connect to` 5、`failed to connect to` 2、`unable to connect` 3、`cannot resolve host` 1、
`already connected to` 1、`connected to %s` 1、`reconnecting` 1、`successfully connected` **0**、
**`unable to reconnect` 0**。reconnect 一族只有：`attempting to reconnect %s`、
`attempting to reconnect %s failed`、`reconnection to %s succeeded`、`usage: adb reconnect`。
⇒ 假设备原先那句 `adb: unable to reconnect <s>` 是编的，已换成二进制真字面量；测试里钉的期望同步改了。
**教训：fake 与测试各钉一句编的原文，两边互相印证，就把「假设有 stderr 原文」这个错误前提续了两期。**

### 2.4 必须自存设备清单并重放连接

官方运维文档明确：**adb server 不持久化远程设备列表**，且 Android Studio 会后台
`kill-server` 导致已 connect 的 TCP 设备全部丢失。STF 的做法是 provider 30s 心跳超时回收 +
**跨重启 2 分钟保留所有权**。对照本仓：`heartbeat.py:66` 只读不 connect——**缺的不是探测，是重放**。

### 2.5 身份键：serial 会漂移

- **serial 会重复**：量产机型存在相同序列号（社区通行案例，STF 显式过滤 `????????????` 未就绪态）。
- **无线 serial（`ip:port`）会变**：**连接端口是随机高位端口且每次重启都变**（§2.1），
  开关无线调试/换网络同样换端口。这不是边缘情况，是无线调试设备的**默认形态**。
- 模拟器 serial 规则固定为 `emulator-<console_port>`（console 偶数 5554–5584，adb 端口 = console+1）。

⇒ **设备身份 = `serial` + `hw_serial`（`getprop ro.serialno` 的一次性快照）+ transport**，
serial 为空或 `????????????` 视为"未就绪"而非新设备（§4）。

### 2.6 授权与安全（决定哪些能力不能对 user 版机型承诺）

- **商用 user 版机型没有任何免弹窗绕过**。官方给的批量预置手段全部要求解锁或 debuggable 构建：
  `PRODUCT_ADB_KEYS`+`ADB_VENDOR_KEYS`（仅 debuggable 镜像）、`ro.adb.secure=0`
  （**仅解锁或 debuggable 时被读取**）。⇒ UI 不许承诺"批量自动授权"。
- 恢复出厂后免重授权的正道：**`cmd testharness enable`**（A10+，重置时保留当前工作站 RSA key）。
- **`~/.android/adbkey` 泄露 ≡ 授权泄露**（挑战-应答机制），属**执行机级机密**：
  不许进日志、不许进诊断文本、`/adb-platform/status` 只报"存在与否"不报内容。
- **CVE-2026-0073**（adbd TLS 认证绕过，2026-05 补丁）：已配对设备 + TCP 5555 可无交互绕过。
  ⇒ 对 A11+ 且仍走 `tcpip:5555` 的设备，卡片给一条黄条建议改用无线调试（§9）。
- 「撤销 USB 调试授权」按钮官方成文，但**具体进入哪个版本官方未写**（社区经验 9/10 起）→ 标"因设备而异"。

### 2.7 环境变量：存在 / 不存在（避免写进错的设计）

**存在**：`ADB_TRACE`、`ADB_VENDOR_KEYS`、`ANDROID_SERIAL`、`ADB_MDNS_AUTO_CONNECT`、
`ADB_LIBUSB`、`ADB_SERVER_SOCKET`、`ANDROID_ADB_SERVER_PORT/ADDRESS`、`ADB_REJECT_KILL_SERVER`、
`ADB_TCP_KEEPALIVE_INTERVAL`、`ADB_USB=0`、`ADB_EMU=0`；PT 37.0.1+ 新增 `ADB_USB_LEGACY`、
`ADB_USB_LINUX_POLL_INTERVAL_MS`。
**不存在**：`ADB_TIMEOUT`（源码 0 命中）——**超时只能我们自己实现**（本仓 `adb_cli.py` 已有硬超时）。
`ADB_LOCAL_TRANSPORT_MAX_PORT` 存在但**只管模拟器扫描上限（默认 5585），与 USB 无关**——不要写进 USB 设计。

### 2.8 platform-tools 版本节点（连接相关）

| PT | 与连接相关的变化 | 对本批的影响 |
|---|---|---|
| 30.0.0 | 引入 `adb pair`、无线调试 | 无线调试配对的**最低闸门** |
| 30.0.2 | 引入 `transport_id`（root/unroot/reboot 后安全等待） | 解析 `-l` 时的可选字段 |
| 31.0.1 | 缩短 TCP keepalive | 无线掉线更早被发现 |
| 34.0.4 | 修好 `-a` 未传给 fork 出的 server 子进程的 bug；配对失败返回 `protocol fault` + exit 1 | 排错表按版本区分（§2.3） |
| 34.0.5 | 配对失败返回错误码 1 | 配对结果判定不只看 stderr 文本 |
| 35.0.0 → 36.0.2 | Linux USB 后端 libusb 化后**因掉线回退 legacy** | Linux 执行机别默认换后端 |
| 35.0.2 | mDNS 默认内嵌 openscreen（**Linux 不再需要 Avahi**） | Linux 执行机发现层零外部依赖 |
| 37.0.0 | libadbmdns 默认 + adb Wi-Fi 2.0 | `adb server-status` 可报 `mdns_backend` |
| 37.0.1 | mDNS 只剩 libadbmdns，`ADB_MDNS_OPENSCREEN` **作废** | 别再往配置里写这个变量 |
| 37.0.3 | `adb pair --qr` | 本机 37.0.0 **不可用** |

### 2.9 mDNS 发现层（以及它在服务器上为什么经常是瞎的）

| 事实 | 依据 | 对设计的影响 |
|---|---|---|
| 真实命令只有 `adb mdns services` 与 `adb mdns check`；**`adb discover -s` 不存在** | A11→main 源码与文档均无（**中文博客讹传**） | 发现层不许出现 `discover`；`adb_cli` 只加 `mdns_services`/`mdns_check` |
| 服务类型三类：`_adb._tcp`、`_adb-tls-connect._tcp`（无线连接口）、`_adb-tls-pairing._tcp`（配对口） | `adb_mdns.h` / `daemon/mdns.cpp` | 自动连接**默认只连 `_adb-tls-connect._tcp`**（`ADB_MDNS_AUTO_CONNECT` 可调 `0`/`all`）——**我们不许开 `all`**，否则会把"正在配对"的端口当连接口去连 |
| **serial 位可以填 dns-sd 实例名**，`socket_spec_connect` 解析成 ip:port **并在重连时跟随地址变化** | `socket_spec.cpp` | **这是无线设备端口漂移的正解**：库里存实例名而非死 `ip:port`，端口变化由 adb 自己跟 ⇒ 新增 `transport=wireless_mdns`（§4.1、§5） |
| **经典 `adb tcpip` 模式不广播 mDNS**（只注册安全连接服务） | `daemon/mdns.cpp` | 老设备**只能人工登记 `ip:port`**——发现层对 tcpip 设备无用，UI 不许承诺"自动发现所有设备" |
| mDNS 走 UDP 5353 **组播**：Docker NAT、云 VPC、企业交换机 IGMP 隔离下**全瞎** | 社区一致经验（多播可达性是硬前提） | 发现层必须是**可选增强**：`mdns check` 不通就退回人工登记 + 已存清单重放；自检页必须直报 mDNS 可用性（D401） |
| PT ≥ 35.0.2 在 Linux 上不再需要 Avahi，但**容器仍需 host 网络或多播反射** | PT release notes | 本仓 worker 若容器化，发现层默认按"不可用"设计 |

### 2.10 多 adb server：端口隔离是官方支持的正路

- client → server（默认 127.0.0.1:5037）→ adbd 三层；server 由 client 自动 fork；
  **默认只绑 127.0.0.1，`-a` 才监听 0.0.0.0**。
- **`-H <host> -P <port>` / `-L tcp:host:port` 全部健在、未被移除**（man page + `commandline.cpp`）。
  优先级：显式 `-H/-P/-L` > `ADB_SERVER_SOCKET=tcp:host:port` >
  `ANDROID_ADB_SERVER_ADDRESS` + `ANDROID_ADB_SERVER_PORT` > 默认 `localhost:5037`。
  （**反向纠正一处常见误传**：`ANDROID_ADB_SERVER_ADDRESS` 确实存在，没被移除。）
- **一台机器可以跑多个 server**：各占一口 `adb -P <n> server nodaemon`，各调用方用
  `ADB_SERVER_SOCKET=tcp:127.0.0.1:<n>` 指过去；`adb -P 5038 kill-server` **只杀该端口**。
  STF 的 provider 就是这么做的（`createClient({host, port})` 起独立 server）。
- 两个直接含义：
  1. **§2.3 的"IDE 互踢"有官方解**：给平台一个**专属 adb server 端口**，而不是和 IDE 抢 5037。
     这比"要求用户关掉 IDE 的 adb"可靠得多，也是 §14 那条风险的真正缓解手段。
  2. **跨网段的官方姿势**是"在每个能直达设备网段的机器上跑一台 adb server，worker 用
     `ADB_SERVER_SOCKET` 指过去"（或 `ssh -L` / `socat` / `iptables DNAT` 做端口映射）。
     ⇒ 本批**仍不做多执行机**（§12），但**必须把 adb server 端点做成可配置项**，
     否则将来接第二台设备机时要回头改每一个 adb 调用点。
- **`kill-server` 的影响半径 = 该端口上全部设备 + 全部在途会话**（logcat/shell/forward 全断）
  ——再次确认服务面不许持有这个按钮（§6）。

---

## 3. 设计裁定（本轮我定，附理由）

> 按 2026-11-19 的授权口径，这些归我裁；每条给判别理由，业主若要翻只需划掉某条。

| # | 裁定 | 理由 |
|---|---|---|
| **D410-a** | `connect_type`（`wifi`/`usb`）**保留不动**，新增 `transport` 列承担精确通路 | `connect_type` 是用户可见粗分类，且 AGENTS.md 冻结诚实口径与既有 testid；`transport` 是机器可执行细分（`tcpip`/`wireless_tls`/`usb`）。**一列两义是 §13 纪律 1 的镜像违例** |
| **D410-b** | `transport` 默认 `tcpip`，`connect_type=usb` 的历史行（0 行）不动 | 现存数据全是 wifi；默认值取"当前唯一真通路"，迁移零回填 |
| **D412-a** | **推翻 1D 的 D14**，USB 写入口开放，但**必须枚举命中 + 授权态 `ready` 才允许入库** | D14 当年是"枚举/UI 都没做"的临时封锁；现在批 B 把枚举与授权态做出来了，封锁的理由消失。**"先 connect 再入库"对 USB 是错的验证动作**，换成"枚举命中即已验证" |
| **D412-b** | 执行核建连按 `transport` 分支；**USB 绝不调 `adb_connect`** | `adb connect <USB 串号>` 会把它当主机名解析，必失败（§0 缺口 1） |
| **D412-c** | 不做 `adb root`/`remount`/`disable-verity` | 与"跑测试"无关，且会把 transport 打死（官方：`adb root` 写 `service.adb.root` 后 `exit(3)` 由 init 重拉）——引入一类我们解释不了的掉线 |
| **D411-a** | 心跳改「**推送式枚举 + 分类 + 重放 + 退避**」（枚举形态见 D409-c）；机型/电量从每轮 3 次降到每 4 轮 1 次 | 30 台设备现状 ≈ 91 次 subprocess/15s；改后稳态只剩常驻流 + 采样轮 30 次 |
| **D411-b** | 心跳对**无线设备**在"不在 devices 里"时**先 `adb connect` 重放再判离线** | §2.4：server 不持久化远程清单，不重放＝假离线 |
| **D403-a** | 状态采 STF 六档 `ready/authorizing/unauthorized/connecting/offline/error`，**原始 state 与 adb 原文一并存进 `last_state`** | 判定用粗六档、排错用原文；不丢信息才敢收档 |
| **D413-a** | 配对是**设备接入期动作**，不是用例步骤：新增端点，**不进 26 型步骤词表** | 配对凭据落主机侧 `adb_known_hosts.pb`，是执行机资产；进步骤词表等于把一次性配置变成每跑必做 |
| **D413-b** | 配对会话状态放 **Redis（EventBus）**，不建新表、不加迁移 | 配对码分钟级即废，落库只会留一堆垃圾行；EventBus 已有 `tp.` 前缀与 TTL 语义 |
| **D413-c** | PT < 30.0.0 时 `wireless_tls` 写入口 **422 且说清版本闸门**（不静默降级成 tcpip） | 静默降级是 §13 纪律 1 违例，也与 D14 当年的教训同形 |
| **D407-a** | 版本→能力表是**代码内 tuple**，不进 kv_setting、不做运行时配置 | 参照 D343 的 `analysis.enable` 零迁移口径；能力由 adb/Android 决定，不是用户偏好 |
| **D407-b** | 不承诺"批量自动免弹窗授权" | §2.6：官方对 user 版无任何手段。承诺了就是假绿 |
| **D408-a** | 新增 `GET /adb-platform/status` 只报 adb 版本/mDNS/凭据**存在性**，绝不回显密钥内容 | §2.6 凭据即授权 |
| **D408-b** | 对 A11+ 且走 `tcpip:5555` 的设备给一条卡片黄条（建议迁移到无线调试） | §2.6 CVE-2026-0073。**只提示不阻断**——老设备只有这条路 |
| **D409-a** | 新增 `transport=wireless_mdns`：库里存 dns-sd 实例名，端口漂移交给 adb 自己跟 | §2.9：`socket_spec.cpp` 原生支持实例名并跟随地址变化——这是无线端口每次重启即变的**官方解**，比"心跳猜新端口再重放"可靠。代价是依赖组播可达，故为**可选增强、非默认**。**实现前置＝§13 第 9 条实机验完**（`-s <实例名>` 选择器路径未取证），验不过就只做 §5 矩阵里那格的降级版（存实例名但每次 connect 前自己解析），不阻塞其余各批 |
| **D409-b** | adb server 端点做成配置项（`TP_ADB_SERVER_HOST` / `TP_ADB_SERVER_PORT`，落 `adb_cli` 一个构造点），默认 `127.0.0.1:5037` | §2.10：①给平台**专属 server 端口**才是"IDE 互踢"的真缓解（`adb -P <n> kill-server` 只杀该端口）；②将来跨网段/第二台设备机靠 `ADB_SERVER_SOCKET` 指过去，不做配置项就要回头改每个调用点。**成本是一个函数，收益是不返工** |
| **D409-c** | 心跳枚举改**推送式** `adb track-devices`（常驻读 + 断线重连），每轮枚举的 `get-state` 只对可疑行做二次确认 | §2.2：`track-devices` 是 adb 官方的设备清单推送协议，轮询 `devices` 是它的退化用法。**但常驻子进程要管生命周期**（Job Object 已保证父死子死），所以它跟着心跳重写那张卡走（批 B 的 D411），不塞进批 A 的底座 |
| **口径-1** | 添加设备弹窗按 transport 分支换必填提示（原「WiFi 地址必填（ip:port）」只在 tcpip 分支保留），**`data-testid` 全部沿用、新增项用新名** | AGENTS.md §6 冻结的是**数据口径**句子（"共 N 条"这类）；"WiFi 地址必填"在 USB 分支下是**错话**，留着一字不动就是装死。这是新增口径、不是改旧口径 |

---

## 4. 数据模型与迁移

### 4.1 `adb_device` 加两列（迁移 **0091**）

`backend/migrations/versions/0091_adb_transport.py`，`down_revision = "0090"`：

| 列 | 类型 | 语义 | 为什么必须是列（而非塞 JSON） |
|---|---|---|---|
| `transport` | `String(16) NOT NULL default "tcpip"` | `tcpip` / `wireless_tls` / `wireless_mdns` / `usb` | 执行核每条命令前都要按它选连接计划，且 `ADB_DEVICE_LIST_FILTER` 要能筛「连接方式」 |
| `hw_serial` | `String(64) NULL index` | `getprop ro.serialno` 的一次性快照 | 无线换端口后要靠它把新 `ip:port` 认领回同一台设备（§2.5），要能 join 查询 |

`models.py` 侧同步：`CONNECT_TYPES` 不动，新增
`TRANSPORTS = ("tcpip", "wireless_tls", "wireless_mdns", "usb")`。

**`serial` 列的取值域按 transport 变**（列宽 `String(64)` 够用，无需改类型）：
`tcpip`/`wireless_tls` 存 `ip:port`；`usb` 存设备串号；**`wireless_mdns` 存 dns-sd 实例名**
（§2.9：`socket_spec.cpp` 会把它解析成 `ip:port` 并在重连时跟随地址变化）。这不是"另一种写法"，
而是**端口漂移的官方解**——`wireless_tls` 存死 `ip:port` 每次设备重启都要人工刷新地址，
`wireless_mdns` 让 adb 自己跟。代价是它依赖组播可达（§2.9：Docker NAT / 云 VPC 下全瞎），
所以它是**可选增强通路，不是默认**；`mdns check` 不通时 UI 明示"该设备请用无线调试（存地址）"。

`serial` 冲突检测（§4.3）因此**不能跨 transport 判等**：同一台物理设备的
`192.168.1.50:40001`（tcpip）与 `Pixel-3a-_adb-tls-connect._tcp.`（mdns）字面不同但会抢同一枚锁。
检测口径＝**先看 `hw_serial` 是否相同，再看 serial 字面是否相同**，任一命中即 409。

**不加**的列及理由：`auth_state`/`last_error`/`sdk_int` 全进 `last_state` JSON 帧（沿用
`device_services._state_frame` 的既有帧形状扩展，`:143-150`），因为它们**只读不筛**、且心跳每 15s
重写；`pair_addr` 不进库（分钟级即废，见 D413-b）。

### 4.2 `last_state` 帧扩展（向后兼容）

```python
{"model": str|None, "os": str|None, "online": bool, "battery_level": int|None,
 "last_check_at": iso8601,
 # ↓ 新增，全部可缺省（老帧读得到就不能炸）
 "auth_state": "ready|authorizing|unauthorized|connecting|offline|error|unknown",
 "raw_state": "device|unauthorized|offline|…",   # adb 原文，排错用
 "last_error": str|None,                          # adb 原话，截断
 "error_kind": "credential|permission|pairing|network|host|unknown|None",
 "sdk": int|None, "hw_serial": str|None, "transport_id": int|None}
```

**兼容性铁律**：读侧一律 `.get(...)` + 缺省，**不许**假设新键存在——老行的心跳没跑到就有洞。
`online` 与 `auth_state` 的关系必须钉死（会互相打架的两个字段）：
`online = (auth_state == "ready")`，**其他五档一律 `online=False`**。卡片三档筛选
（`state=offline/occupied/idle`，`device_services.py:44-51` 的白名单注释）语义不变，
`offline` 档现在包含"未授权/授权中/连接中"，靠 `auth_state` 在明细里区分。

### 4.3 设备身份与唯一性

- 唯一键仍只押 `(project_id, name)`（`models.py:45` 的既有裁定不动）。
- **`create` / `import` / `pair` 三个写入口都要做 serial 冲突检测**：同项目内同一台设备已存在
  （含回收站）→ 409 `conflict`，并把已存在行的 id 放进 details 供前端给"改已有的"入口。
  "同一台"的判据按 §4.1：**`hw_serial` 相同或 serial 字面相同**（`hw_serial` 为 NULL 时退化成只看字面）。
  现状**完全没有这道检测**（`device_services.py:206-210` 只查 name）。serial 漂移（§2.5）会让
  同一台物理设备在一个项目里堆出多行，然后**互相抢同一枚按 serial 命名的执行锁**
  （`adb_lock.py:38-40`）——这是必须拦的实质故障，不是洁癖。

---

## 5. 连接编排：`transport` × 版本的连接计划矩阵

新增 `execution/adb_connect.py`（**必须在 `execution/` 内**：契约 4 `pyproject.toml:239-243`
禁 `execution` import `app.modules.*`，而 `adb_test` 与执行核都要用它）：

```python
def connect_plan(transport: str, serial: str, sdk: int | None, *, mdns_ok: bool) -> Plan:
    """返回这台设备「现在该怎么连上」——唯一决策点，服务面与执行核共用。

    `mdns_ok` 由调用方从 `adb mdns check` 的缓存读数传入（不让本函数自己发 subprocess：
    它是纯决策函数，才能零 mock 地逐格断言，§10「连接计划」那一层的测试就是这么钉的）。
    """
```

| transport | 建连动作 | 幂等重连 | 版本闸门 |
|---|---|---|---|
| `usb` | `get-state`（或 `-l` 命中）**不 connect** | `adb reconnect device` | 无 |
| `tcpip` | `adb connect serial` | `disconnect` → `connect` | 无 |
| `wireless_tls` | `adb connect serial`（凭据已在 `adb_known_hosts.pb`） | `disconnect` → `connect` → 刷新地址（§7 `refresh-addr`） | **PT ≥ 30 且 SDK ≥ 30** |
| `wireless_mdns` | `adb connect <实例名>`（adb 自己解析并跟随地址，§2.9） | `disconnect` → `connect`（同一实例名，无需人工刷地址） | **不写版本号**：以 `adb mdns check` 探活为准，不通即 422 引导改用 `wireless_tls` |

`wireless_mdns` 与 `wireless_tls` 是**同一件事的两种寻址方式**（都走无线调试的 TLS 端口），
差别只在库里存的是实例名还是 `ip:port`。所以两者共用配对口（`adb pair`）与授权语义，
`connect_plan` 里也共用凭据前置检查——**只有建连动作与重连策略不同**。

版本→能力表（D407-a，代码内 tuple，`shared/adb_flavor.py`）：

| SDK | 能力位 |
|---|---|
| ≤ 29（A10-） | `tcpip_only`；`wireless_tls=False`；UI 引导"先插 USB 一次" |
| 30–32（A11–12L） | `wireless_tls=True`；`qr_pairing=False`（扫码 UI 从 A12 才有，但 `adb pair` 口令路径全支持） |
| 33+（A13+） | 同上 + `tv_wear_wireless=True` |
| 36/37 + PT ≥ 37 | `adb_wifi2_auto_reconnect=True`（心跳可放宽重放频率） |

`wireless_mdns` **不进这张表**：它的能力位由**主机侧** mDNS 可达性决定（组播能不能通），
与设备 SDK 无关，因此运行时探活（`mdns check`），不写静态版本闸门。

`adb_core.py:581-597` 的建连段改成按 `connect_plan` 分派；两道闸门的**两种病历必须继续分开**
（`:577-580` 的原注释是口径来源，不许合并成一句"设备连不上"）。

---

## 6. 心跳与状态机（D411）

`adb_test/heartbeat.py:49-108` 重写为六步，保持既有三条纪律不变（缺 adb / 无设备 = 一次性
warning 后静默；帧形状与建连首帧同一；周期任务永不外抛）：

1. **枚举改推送（D409-c）**：起一路常驻 `adb_cli.adb_track_devices()`（`adb track-devices -l`，
   一份快照一次推送，D403 的解析器复用），**代替每 15s 一次 `adb devices`**：无变化即无输出，
   也就**一个 subprocess 都不起**；只在收到帧（清单变了）的那一轮补跑一次 `adb devices -l`
   拿 `product/model/usb`（§2.2 的分工）。
   **流断只能由 EOF / 进程退出判定**（§2.2 更正：这条流**没有 keepalive**，2026-12-06 复测
   0 台设备 8s 窗口只到开场那 5 字节）。早先这里写的"超 2×周期无帧即判流断"是把被证伪的
   keepalive 当成活判据，照它实现会在**每一个空闲期**误报流死、心跳永远在重启 + 补全量枚举。
   代替它的是 `stale`：读数超过 `_TRACK_STALE_S` 没更新只置一个提示位，本轮**顺路**跑一次
   `devices -l` 交叉核对（核对完必须拨回新鲜度时钟，否则兜底变成常态轮询），
   **任何情况下都不许由"沉默"直接导出掉线**。
   **未知 state 归 `error` 并保留原文**（§2.2 有 11 种，硬编码白名单会漏）。
2. **认领**：按 `hw_serial` 把漂移的新 `ip:port` 认领回既有行，并**更新 serial**——
   执行锁按 serial 命名（`adb_lock.py:38-40`），**换 serial 必须把锁与队列键一起搬**
   （`adb_lock.py:150-157` 明确警告锁键宿主是 serial）。被占用中的设备**本轮不换 serial**，
   留到下轮空闲再搬，避免锁分裂。`transport=wireless_mdns` 的行**不参与认领**（实例名不漂，
   漂的是它解析出的地址，adb 自己跟，§2.9）。
3. **二次确认**：只对"上一轮在、这一轮不在"或落 `offline` 的行做一次 `adb get-state`
   （最廉价的单台探活），确认后才降级为离线——防的是枚举与推送流的**瞬时错位**，
   不是设备的真实状态。
4. **重放**：库里 `transport ∈ {tcpip, wireless_tls, wireless_mdns}` 且确认不在枚举里的 →
   `adb_connect` 重放（§2.4），重放成功下一轮自然命中；`wireless_tls` 且重放失败 →
   走 §7 `refresh-addr` 的取新端口逻辑（mDNS 可用则用，不可用只记 `last_error`，
   **不许瞎猜端口**）。
5. **分类**：每台落 `auth_state` + `raw_state` + `last_error`（§2.3 原文分类）。
6. **采样降频**：`model/os/battery` 每 4 轮（≈60s）一次，其余轮只更状态。
   退避：同一设备连续失败计数 → 30/60/120s 上限，成功即复位。

**adb server 端点（D409-b）进 `adb_path.py`**：与 `adb_path` 同一个构造点拼
`-P <port>` / `-H <host>`（或统一注入 `ADB_SERVER_SOCKET=tcp:host:port` 到子进程 env，
二者取一、写死一种，**不许两处都设**）。理由见 §2.10：专属端口才是"IDE 互踢"的真缓解，
也是将来跨网段的唯一不留返工的口子。**默认 `127.0.0.1:5037` 不变**（现有部署零影响）。

**新增 `adb_cli` 动词**（全部进 `adb_cli.py` 并补进 `:153-157` 的 `__all__`，保持
list-form / 不抛 / 硬超时三条既有契约）：`adb_get_state`、`adb_reconnect(target)`、
`adb_pair(addr, code)`、`adb_mdns_services`、`adb_mdns_check`、`adb_version`、
`adb_server_status`、`adb_devices_detailed`。
**`adb_track_devices` 是唯一的例外**：它是常驻读流，不适用"硬超时"，契约照 `adb_shell_spawn`
那一档（`:137-150`，本仓唯一的"起进程而不是跑命令"先例：不等待、不收管道、由调用方负责收尸），
由心跳持有并在退出时重启。
**`kill-server` / `start-server` 明确不做**——影响半径是该 server 端口上全部设备与全部在途会话
（logcat/shell/forward 全断），服务面不许持有这种按钮（§2.10 再次确认）。

---

## 7. 服务面（新端点与权限）

全部走 `@service` 五路同生。**新模块进 `adb_test/`，`adb_test` 已在契约 1 清单
（`pyproject.toml:129-131`），登记不用改；但 `execution/` 新增的 `adb_connect.py`
必须只依赖 stdlib + `app.core` + 同包**（契约 4）。

| 端点 | 权限 | 新文件 | 行为要点 |
|---|---|---|---|
| `GET /adb-platform/status` | `adb:device:read` | `adb_test/platform_services.py` | `adb_path` 与**版本**（`adb version` 解析 `1.0.41` + `37.0.0-…`）、**实际生效的 adb server 端点**（D409-b）、`pt_gte_30`、`mdns.check/services` 可用性、`adbkey`/`adb_known_hosts.pb` **存在性布尔**、能力位、人话 hints。**绝不回显密钥内容**（D408-a） |
| `GET /adb-devices/discover` | `adb:device:read` | `adb_test/discover_services.py` | 枚举 + mDNS 两路合并，每项带 `registered_device_id|None`、`hw_serial`、`auth_state`；**纯读、不写库** |
| `POST /adb-devices/import` | `adb:device:create` | 同上 | 从发现结果一键入库（名称可自动生成），走与 create 同一套验证与冲突检测 |
| `POST /adb-devices`（改） | `adb:device:create` | `device_services.py:194-220` | 接 `transport`；`usb` **解除 D14**（删 `:203-205` 的 422），验证动作按 `connect_plan`；`wireless_tls` 未配对 → 422 引导走 pair |
| `POST /adb-devices/pair` | `adb:device:create` | `adb_test/pair_services.py` | `adb pair addr code` → 成功即尝试 connect+getprop → 落表；失败 422 带**原文 + `error_kind`**；会话态进 Redis TTL 900s |
| `POST /adb-devices/{id}/refresh-addr` | `adb:device:update` | 同上 | 无线端口漂移专用：mDNS 优先、手填兜底、可走 USB `getprop service.adb.tls.port`；**重验后才改 serial**（PATCH 仍拒改 serial，`:393-396` 不动） |
| `POST /adb-devices/{id}/test`（改） | `adb:device:read` | `device_services.py:406-431` | 按 transport 分支；USB 不再 connect；回显 `auth_state`；失败原文照旧**原样回显**（口径出处：`:186` 的「connect 的 stderr/stdout 原样回显 + 排错提示」与 `:408` 端点描述） |
| `POST /adb-devices/{id}/reconnect`（改） | `adb:device:update` | `device_services.py:434-451` | 按 transport 分支；USB 用 `reconnect device`；加"连续失败退避"读数 |

`ADB_DEVICE_LIST_FILTER`（`device_services.py:52-66`）加 `transport` 枚举筛；
`hw_serial` 与 `last_state` **不进白名单**（前者是裸标识符没人按它筛、后者是 JSON 帧，
沿用 `:44-51` 那四条"刻意不进"的写法逐条写理由）。

---

## 8. 前端

| 页面/组件 | 改动 |
|---|---|
| `web/src/api/adb.ts` | 新增 6 个手写镜像函数（该文件无 codegen，照现有 11 端点的 `adbApi` 对象风格 `:79-141`） |
| `pages/adbDevices.tsx` 添加弹窗（`:249-306`） | 顶部加通路四选（无线调试·存地址 / 无线调试·自动发现 / 网络 adb tcpip / USB 线），**分通路表单**：pair 要配对地址+六位码+连接地址；`wireless_mdns` 从 discover 结果选实例名；usb 只要"从已发现的选"+设备名。testid `adb-device-add-serial`(`:293`) **沿用给 tcpip 分支**，新增 `adb-device-add-pair-addr`/`-pair-code`/`-transport`/`-mdns-instance` |
| 设备卡片（`:666` `adb-device-dot` 一带） | 状态点从二值 → 六档着色；`unauthorized` 卡片**必须有主操作**（"去看授权引导"），不许只有一片灰 |
| 排错抽屉 | 新增：`last_error` 原文（`<pre>` 不吞不译，沿用 `adb-echo-text` `:215` 的口径）+ 按 `error_kind` 的处置清单 + 该设备能力位（能不能无线、PT 够不够） |
| 新页 `/adb/platform` | ADB 环境自检 + 发现设备列表（`GET /adb-platform/status`、`/adb-devices/discover`）；导航进 `layout/navMenu.tsx`（与 `/adb/devices` 同组） |
| `web/src/adb/StepParams.tsx` | `connect` 步骤的 `addr` 提示补一句"USB 设备请留空走默认设备"（步骤词表 26 型**不增不改**，D413-a）**｜已落地，但句子改了（2026-12-06 我裁，理由见 `StepParams.tsx` 的 `FIELD_HINT` 头注）**：原文兑现不了——`addr` 在 `commands.ts` 与 `commands.py` 两张同源的表里都是 `!addr` 必填，「请留空」当场撞必填校验；执行核对 USB 的实话在 `adb_core.py:332`（串号被 adb 当主机名解析、必然失败），处置是「**删掉这一步**」。界面按执行核的实话写，因为给的是能照着做且做了就好的动作；照原文写＝界面先说可以留空、用户留空、撞 422 |

**版式硬约束**（AGENTS.md §6 + 前端契约门）：新页必须走 `PageHead`+`EmptyState`（禁 antd
`<Empty>`）、行操作走 `ui/RowActions`（1 主操作 + `⋯`）、批量走 `ui/BulkBar`；
**首屏可见列 ≤ 8、`.ant-table-content` 横向溢出必须为 0**；改完**必须真浏览器量**（jsdom 无排版引擎）。
`5173` 只有一个 dev（AGENTS.md §2），起法照 §5 的 `ESBUILD_BINARY_PATH` 口径。

---

## 9. 排错知识库（D415，把 §2.3 变成代码；原编号 D407，见文首改号留痕）

`shared/adb_errors.py`：`{稳定前缀/正则 → (kind, 人话, 建议动作)}`。规则：

1. **匹配键必须逐字来自 §2.3 的源码字面量**，不许自造文案；
2. **未知原文 → `kind="unknown"` 且原文照抄**，**绝不套一个"通用排错建议"**（装了懂比装死更贵，
   与 `commands.py:16-18` "不在保存期装懂"同口径）；
3. 每条给 `where`：`device_ui`（用户能在设备上点）/ `host`（运维/驱动）/ `platform`（我们的 bug）。
   `host` 类（`no permissions (`）与 `platform` 类**必须在 UI 上明说"这不是你的设备的问题"**；
4. A11+ 且 `transport=tcpip` 且端口 5555 → 附加 CVE-2026-0073 黄条（只提示不阻断，D408-b）。

配对专项文案（必须与源码真实文本一致）：
`Failed: Wrong password or connection was dropped.` → "配对码错误或配对对话框已关闭，请在设备上
重新打开『使用配对码配对设备』取新码"；
`unable to create pairing client.` / `Unable to start pairing client.` → "配对端口不可达：
确认手机与本机在同一网段、无 AP 隔离、配对对话框还开着"。

---

## 10. 测试策略：扩假设备夹具，不碰真设备

现有地基（`fake_adb.py:16-27`，argv 状态机 + 跨进程状态文件）已经把 subprocess 层抽走，
产品代码打真机与打假机同一份。**扩状态键即可，不加产品分支**：

```
devices: [{serial, state, usb?, product?, model?, transport_id?}]   # 支持 11 种 state 与缺字段
track_frames: [[{serial, state}, ...] | "@__exit__" | "@__gap__" | "@__raw:<hex>"]
                                                                    # 逐份播快照；播完**沉默不退**
mdns:      {services: [{service, instance, host, port}], check_ok: bool}
pair:      {ok: true|false, fail_text: "..."}                        # adb pair 的回显与 rc
get_state: {serial: "device"|"offline"|None}                          # adb get-state
reconnect_ok: bool
server:    {host: "127.0.0.1", port: 5037}                           # 回显收到的 -P/-H 或 ADB_SERVER_SOCKET
version:   {client: "1.0.41", platform_tools: "37.0.0-14910828"}      # 驱动版本闸门测试
```

`track_frames` 是唯一需要 fake 侧新机制的键：`track-devices` 不是一次性命令，fake 在**同一个进程里**
顺序播完这些帧，然后**保持沉默、进程不退**（§2.2 更正后的真机形状）。早先这里写的是"到尾后退出，
这正是流断→重启那条分支的唯一可测形态"，两处都不成立：到尾退出把"稳态沉默"和"流断了"混成同一种
字节（消费侧就无法分开 `ended` 与"无事发生"这两格），而"播完重复最后一帧"的中间版本更糟——它把
"错位后其实没恢复"洗成绿灯（夹具替产品把坏字节后面又补吐一遍，测的是夹具的循环）。
现在：`@__exit__` 造流断，`@__gap__` 在两份内容之间留一段真实沉默（消费侧一批字节读完后还要宽等
50ms 攒突发，贴着写会落进同一轮读），`@__raw:<hex>` 喂分帧错位的坏字节与回放真机取证字节。
未配 `track_frames` 时是**派生流**：开场恒为一枚裸 `0000`，之后每 `track_interval_s` 轮询状态文件、
**只在清单变了才发**——`track_interval_s` 因此是夹具的轮询周期，不是"帧间隔"。
`server` 让 D409-b 能静态钉住"每个 adb 调用都带了同一枚端点参数"（ argv 断言，不靠真 server）。

**每批的测试分层**（照 `test_adb_device.py:24-47` 的 `fake_adb` 夹具口径，含换 fakeredis 防锁串台）：

| 层 | 文件 | 钉什么 |
|---|---|---|
| 静态/协议 | `tests/test_adb_cli_verbs.py`（新） | 新动词 argv 形状（pair 是**位置参数**、USB 分支**不发 connect**）、不抛、硬超时 |
| 能力路由 | `tests/test_d407_adb_flavor.py`（新） | SDK/PT → 能力位矩阵逐格；PT<30 的 422 闸门 |
| 连接计划 | `tests/test_d410_connect_plan.py`（新） | 矩阵逐格断言"该调哪个动词"，**USB 那一格断言 connect 调用次数 == 0** |
| 状态机 | `tests/test_d403_device_state.py`（新） | 11 种 raw state → 6 档 + 未知态兜底；`online == (ready)`；**阳性对照**：植入一个 `unauthorized` 必须红 |
| 心跳 | `tests/test_d411_heartbeat.py`（扩既有） | 推送帧驱动状态、**流断→兜底枚举+重启流**、重放、认领搬锁、二次确认才降级、退避复位、采样降频计数 |
| 发现寻址 | `tests/test_d409_mdns_transport.py`（新） | `wireless_mdns` 建档存实例名、`connect` 收到的是实例名而非 `ip:port`、`mdns check` 不通→422 不静默降级；冲突检测按 `hw_serial` **且**按字面两判据各一例 |
| server 端点 | `tests/test_adb_cli_verbs.py:185-288`（**2026-12-07 勘误：不是新文件**） | 配置非默认端口时**每个** adb 动词 argv 都带 `-P`（或 env 注入 `ADB_SERVER_SOCKET`，二者取一）；默认配置下**不带**任何端点参数（防"配了个默认值就多一串参数"） |
| 配对 | `tests/test_d413_pairing.py`（新） | pair 成功→落表；`Wrong password`→422+`error_kind=pairing`；PT<30→422；会话 TTL |
| USB | `tests/test_d412_usb_device.py`（新） | 解除 D14 的写入口；未授权/不在枚举 → 422 不入库；执行核 USB 分支 |
| 错误表 | `tests/test_d415_adb_errors.py`（新） | **每条规则都有正/负两对照**；未知原文不得被归类（阴性配阳性，见既有红线） |

> **测试文件名勘误（2026-12-07 对盘）**：上表「server 端点」那行原写 `tests/test_d409b_adb_server_endpoint.py`（新），
> 而盘上没有这个文件——`-P`/`-H` 的 argv 断言与"不配就不带"的阴性腿落在
> **`tests/test_adb_cli_verbs.py`**（`test_endpoint_prefix_on_every_verb` / `test_no_endpoint_args_when_unset` /
> `test_host_only_config_gets_default_port` / `test_flags_helper_three_shapes`）。
> 判据一条没少，只是文件名与计划当初的设想不同 ⇒ 按盘上的读，别再去找那个不存在的文件。

**门禁**：`ruff check` + `mypy`（现状 31/6 基线，不许新增）+ `lint-imports`（4 kept 0 broken）
+ `cd web && npx tsc -b && npx vitest run` + `pytest`（现状基线 2957 passed）+ e2e。
写中文文件后 `grep -c $'\ufffd' <文件>` 必须为 0。

**假绿红线**（本仓反复栽过的）：
① 阴性断言必须配同命名空间的阳性对照；② 计数型门先答"我数的是哪个域"；
③ 引用任何编号/小节号前 grep 被引文件本身；④ ①/⑦ 证书**只有 exit 文件存在才是证**。

---

## 11. 落地顺序与每批验收

| 批 | 卡 | 改哪些格子 | 验收判据 |
|---|---|---|---|
| **前置** | — | 五处链头 pin 0089→0090 + 补 `parents["0090"]=="0089"` | 门禁 ① 转绿（当前 5 条红清零） |
| **A** | D401 | `execution/adb_cli.py`(+`adb_version`/`mdns_*`)、`adb_test/platform_services.py`、`web/src/api/adb.ts`、`pages/adbPlatform.tsx`、`navMenu.tsx` | `/adb-platform/status` 报出本机 `1.0.41 / 37.0.0`、`pt_gte_30=true`、凭据两个存在性布尔为 true（本机实测可复现） |
| **A** | D410 | 迁移 0091（**同步推五处 pin**）、`models.py`、`schemas.py`、`execution/adb_connect.py`、`adb_core.py:581-597` | 连接计划矩阵逐格绿；`connect` 调用计数 USB 格 == 0；迁移带 down 且 `alembic upgrade head` 到 0091 |
| **A** | D409-b | `core/config.py:87-93`、`execution/adb_path.py:71-82`（端点拼在此处）、`execution/adb_cli.py` | 配 `TP_ADB_SERVER_PORT=5038` 后 fake 收到的每个 argv 都带 `-P 5038`；不配时一个都不带；`/adb-platform/status` 回显实际端点 |
| **B** | D403 | `adb_cli.adb_devices_detailed`、`adb_test/discover_services.py`、设备页弹窗、卡片着色 | 11 种 state 解析全绿 + 未知态兜底；discover 认出假设备上未登记那台并给 `import` 入口 |
| **B** | D411 | `heartbeat.py`（含 D409-c `track-devices`）、`adb_lock` 搬锁、`_state_frame` | 30 台假设备**稳态一轮新起 0 个枚举 subprocess**（现状 91）；清单变化那一轮只多 1 次 `devices -l`；`@__exit__` 帧后重启流并补一次全量枚举；被占设备本轮不搬 serial |
| **C** | D412 | `device_services.py:203-205` 删除、`test`/`reconnect` 分支、USB 表单 | USB 假设备端到端建档 + 跑通一步 shell；`connect` 全程未被调用（断言在案） |
| **D** | D413 | `adb_test/pair_services.py`、`adb pair` 动词、pair 表单、`refresh-addr` | 假机下 pair→自动 connect→建档；`Wrong password` 原话可见且 `error_kind=pairing` |
| **D** | D409-a | `models.py` `TRANSPORTS`、`adb_connect.py` 的 `wireless_mdns` 分支、`discover_services.py` 实例名入库、表单第四选项 | 实例名建档→connect 收到实例名；`mdns check` 不通时 422 且不静默改成 `wireless_tls`；该行不参与心跳搬 serial |
| **E** | D407 + D415 | `shared/adb_flavor.py`、`shared/adb_errors.py`、排错抽屉 | 错误表逐条正负对照；未知原文不被归类 |
| **E** | D408 | 凭据存在性口径、CVE 黄条、审计、文档 | `status` 出参 grep 不到任何密钥字节；A11+·tcpip:5555 出黄条 |
| **E** | D414 · D416 | 实施中新开的两枚（**原表没有行，2026-12-07 补记**）：D414 = `shared/adb_risk.py` 的 A11+·tcpip:5555 黄条**判据**（D408-b 的三态不塌腿，`tests/test_d414_adb_risk.py`）；D416 = §8 发现设备清单并入 `/adb/platform` 的一键入库（`2e7d6f4`，带三态与逐项回执） | D414：三种缺失读数各落该落的一格、`sdk=None` 永不塌成"无风险"、`text` 只在 `triggered` 时出现；D416：清单能认出没登记那台并给 `import` 入口，逐项回执不吞失败 |
| **收口** | — | ① 全量 + ⑦ e2e 双证；台账纯追加一节 | 两枚 `.tmp/*.exit` 在盘且 rc=0 |

每批一枚 commit，批次前缀 `(adb/N)`（照 1D 的 `(1d/tN)` 口径）。

---

## 12. 不做的事（以及什么时候要回头做）

| 不做 | 理由 | 什么时候必须做 |
|---|---|---|
| 多执行机注册表与跨机调度 | 当前部署是单机（AGENTS.md §2：一个 5173、一个 8000），单机上 USB 天然可用；现在加 host 表是给假想需求做抽象。**注意本批已经把"连哪台 adb server"做成配置项**（D409-b），所以届时要做的是注册表与调度，不是回头改 adb 调用点 | **出现第二台接设备的机器时**——USB 设备物理上只能被它插着的那台 worker 看到，届时注册表是 USB 多机的前置 |
| scrcpy / minicap 实时投屏 | 与本批正交；现在 `screencap`（`adb_cli.py:112-114`）+ 录屏够用 | 要做"设备实时预览/远程操作"时 |
| `adb root` / `remount` / `disable-verity` | 与跑测试无关，且会重启 adbd 打死 transport（D412-c） | 永不，除非出现"必须 root 才能测"的需求 |
| 免弹窗批量授权 | 官方对 user 版无任何手段（§2.6） | 只有自研/解锁镜像：`PRODUCT_ADB_KEYS`+`ADB_VENDOR_KEYS` |
| 设备农场物理槽位管理 | 无机架概念 | 上 USB 多机+Hub 时 |

---

## 13. 实机验证清单（调研有缺口，不许当既定事实开工）

以下几条调研**没找到官方来源**，动手前必须真机补验，验完把结果记进台账：

1. `adb shell getprop ro.serialno` 在 **A10+** 经 adb 是否仍可读（Android 10 的序列号隐私限制
   官方只写 App API，未提 adb）→ 决定 `hw_serial` 认领策略是否退化为"仅 mDNS 实例名"。
2. `adb pair` 成功后**不手动 connect** 的自动连接在 PT 37.0.0 上的实际行为与耗时。
3. `unauthorized` 状态在**无线**通路上的真实表现（USB 上明确是 `unauthorized` 行，无线是否同样落行）。
4. A11 机型上 `settings put global adb_wifi_enabled 1` + `getprop service.adb.tls.port` 的
   实际生效与端口稳定度（源码级证据充分，**设备侧行为待实机**）。
5. Windows 上 `adb devices -l` 确实**无 `usb:` 字段**（源码结论，本机可一条命令证）。
6. `adb reconnect` / `reconnect offline` / `reconnect device` 三者在 Windows 上的实际差异。
   **2026-12-06 部分结案**：`reconnect device` 与不带目标的 `reconnect` 都实测 rc=0，且**失败时
   零输出或原话在 stdout**（见 §2.3.1 表）——所以「发完 reconnect 就算重连过」在 Windows 上不可判定，
   在线结论只能来自事后再读一次 `get-state`（本仓 `VERBS[usb] = (get_state, reconnect)` + 调用方
   再确认，口径已如此）。三种目标（无 / `offline` / `device`）在**真机有设备**时的差异仍待验。
7. 重复序列号机型是否真的进本仓测试范围（决定 §4.3 冲突检测要不要扩成"跨项目也告警"）。
8. uiautomator2/atx-agent 在 **A15 16KB page size** 设备上的可用性（NDK 二进制需重编）。
9. **dns-sd 实例名当 `-s` 目标**的确切行为（D409-a 的全部前提）：`adb -s <实例名> shell …` 是否
   每次调用都重新解析、设备换端口后是否**无需**任何客户端动作即跟随、`adb devices` 里这台显示成
   实例名还是 `ip:port`（决定心跳认领时拿哪一边比对）。源码结论是"能解析并跟随"，
   **但 `-s` 选择器路径与 `connect` 路径是否同一解析器未取证**——这条不验完不许开 D409-a 的实现。
   **2026-12-07 结案（裁定，非实机）**：本仓走的是**降级版**，而这条门要防的失效模式正好落在
   降级版不依赖的那一维上。降级版 = 「库里存实例名，`connect` 前自己解析」（`adb_connect.py`
   的 `wireless_mdns` 分支 + `discover_services.py:59` 的取值域注释），所以：
   - 「`-s` 与 `connect` 是否同一解析器」⇒ **对本实现无影响**：`-s` 那条路我们不走，
     心跳搬 serial 那格也明确 `wireless_mdns` **不参与认领**（§6 步骤 5、`adb_connect.py:73`
     的 `RECONNECT_VIA["wireless_mdns"] = "none"`）。⇒ 前置条件对**已落盘的代码**不成立，
     这条从"实现前置"降级为"实机补验"。
   - 「换端口后是否自动跟随」⇒ 降级版**每次 connect 都重解析**，跟随性由"重解析"保证，
     比源码推断更强，不需要实机。
   - 仍然待验的只剩一件：**真机上 `adb devices` 里这台显示成实例名还是 `ip:port`**。
     它不影响建档与连接，只影响将来若要开放"实例名行参与认领"时拿哪一边比对。
   - 本条的教训留痕：门写的是「不验完不许开那张卡的码」，而卡开了、门没结——**门与卡必须
     同批结**，否则文档会长期处于"前置未满足但实现已在盘"的自相矛盾状态。
10. 本仓 worker 若跑在容器/云主机：`adb mdns check` 的实际结果（决定发现层是"可选增强"还是
    "在本部署下等于不存在"，§2.9）。
11. **有设备可插时**补测开场两帧的毫秒差：`0000` 与第一份非空快照之间的间隔（2026-12-06 一次
    取证读到过 +91ms，**当天第二次复测手边没有设备，没复核**）。它决定 `_TRACK_WAIT_S`
    （建流等待窗，现 5s）留多大余量——窗太短会把"设备还在枚举"定档成"0 台"，
    正是 §2.2 更正表最后一行那个最难复现的症状。**空闲零 keepalive 这一条今天已复测**
    （0 台、8s 窗口、总共 5 字节），不需要再验。

---

## 14. 风险

| 风险 | 缓解 |
|---|---|
| **同机 adb 版本互踢**：IDE 自带 adb 与 `TP_ADB_PATH` 不一致 → `adb server version ... doesn't match ...; killing...`，设备被踢到 IDE 的 server 上"凭空消失" | **主缓解＝平台专属 adb server 端口**（D409-b，§2.10：`adb -P <n> kill-server` 只杀该端口，各 server 各版本互不干涉）；`adb-platform/status` 显式报 server 归属与版本；文档仍建议跑测试的机器关 IDE 的 adb（双保险）。**`kill-server` 不给服务面**（§6） |
| **推送式枚举的常驻子进程泄漏/假死**：`track-devices` 流挂住不再吐帧 → 状态"冻在上一轮"，比轮询更难发现 | **不要用"无帧即流断"当看门狗**（§6 步骤 1 更正：这条流没有 keepalive，空闲天天沉默，照此实现只会天天误报）。分两手：① EOF/进程退出才判 `ended` ⇒ 重启流 + 立刻补一次全量 `devices -l`；② 读数超过 `_TRACK_STALE_S` 只置 `stale` ⇒ 本轮顺路跑一次 `devices -l` 交叉核对并拨回时钟，**不由沉默导出掉线**。心跳落 `last_snapshot_at`/`last_byte_at`；进程由 Job Object 收（AGENTS.md §2 的 dev_backend 同款父死子死）。测试用 `@__exit__` 钉 ①、用"播完沉默"钉 ② |
| **mDNS 组播在容器/云上不可达**，`wireless_mdns` 建了档却永远连不上 | 建档前必过 `mdns check`（D409-a）；自检页直报可用性；不可达时 UI 明确指向"用无线调试存地址"。**不把发现层做成默认通路** |
| 心跳重放风暴（30 台全离线时一轮 30 次 connect × 10s 超时） | 并发上限 + 单轮 connect 预算 + 退避（§6） |
| 搬 serial 时锁分裂（旧 serial 锁仍在 TTL 内） | 被占用不搬；搬时同事务锁/队列键一起改；测试专例钉住 |
| 状态档位收细后卡片文案变多，版式炸 | AGENTS.md §6 几何门：首屏 ≤8 列、横向溢出 0，真浏览器量 |
| PT 版本闸门把老环境判死（PT 29 及以下） | 只闸 `wireless_tls`，tcpip/USB 不受影响；`status` 页给升级指引（D413-c） |
| 配对凭据在执行机上，换机/换容器即全体重授权 | 文档明确"adbkey + `adb_known_hosts.pb` 是执行机资产，需持久卷"；`status` 报存在性 |
| 五处链头 pin 每次迁移都要动，漏一处就是多头假绿 | 已有断言 `heads == {唯一}` 兜底；本批把它从"钉 0089"改成**读迁移目录自证**（照 D369 把数文件字面量改读 AST 的同款翻案） |

---

## 15. 开发期环境陷阱（实施中实测，非产品缺陷）

- **`uvicorn --reload` 下 adb 探针类端点整条 500（`NotImplementedError`）**：
  `backend/app/modules/execution/adb_cli.py` 走 `asyncio.create_subprocess_exec`，而
  `--reload` 让 uvicorn 在 Windows 上落在 Selector 事件循环——Selector 不支持子进程。
  同一份 app 不带 `--reload` 起（如临时口 8345）同请求 200，可复现对照。**这不是本批代码的洞**：
  门禁 ①/⑦ 与 `dev_backend.py` 之外的手测路径都会碰到它。处置口径：手测 adb 端点用
  **不带 `--reload`** 的后端；不为此改 `adb_cli.py`（Proactor 是 Windows 默认循环，生产与
  dev_backend 的正常形态本来就是它）。留这条是为了下一个人别把 500 当 D416 的回归查半天。
