# Dubbo 直连 + hessian2 技术验证（D406 spike）

> 计划出处：`docs/2026-12-05-multiprotocol-rollout-plan.md` §4.3 / §9。
> 该节写明 Dubbo **先做独立 spike，再决定是否立项**，因为「Python 侧无成熟稳定客户端」。
> 这份文档就是那个结论。日期：2026-12-06。

## 1. 结论

**可行，且比计划预估的便宜。** 一个约 150 行的纯 Python 客户端（`dubbo` 协议帧 + `hessian2`
编解码）已经打通真实 Java provider 的两种调用方式：

| 调用方式 | 说明 | 实测 |
|---|---|---|
| 强类型调用 | 客户端给出 JVM 描述符（`Ljava/lang/String;I`） | 3/3 通过 |
| **泛化调用**（`$invoke`） | 客户端只给 `java.lang.String` / `int` / `java.util.Map` 这类**类型名**，不需要描述符 | 3/3 通过 |

单次往返 0–31 ms（每次新建 TCP 连接，未做连接复用）。

**因此建议立项批 D**，但范围按下面收紧（§6），不要按初稿的「注册中心三选一」铺开。

## 2. 验证环境

| 项 | 值 |
|---|---|
| JDK | 21.0.10（`java -version`） |
| Maven | 3.8.7，本地仓库 `D:\maven_file`（`dubbo-3.2.10.jar` 及传递依赖已在库） |
| Provider | `spike/dubbo-spike`（Java，`dubbo 3.2.10`，`protocol=dubbo`，`serialization=hessian2`，**无注册中心**：`RegistryConfig.NO_AVAILABLE`） |
| 暴露服务 | `com.example.spike.DemoService:1.0.0`，`group=spike`，端口 20880 |
| 探针方法 | `String sayHello(String)` / `int add(int,int)` / `Map<String,String> echoMap(Map)` |
| 客户端 | `spike/dubbo-spike/spike_client.py`（纯标准库 + `hessian2==0.2.1`，cp312 win_amd64 wheel） |

复现：`mvn -q package` → `java -cp "target/classes;$(cat cp.txt)" com.example.spike.Provider`
→ `python spike_client.py`（最后一行 `RESULT ALL_OK` 即通过）。

## 3. 实测输出

```
OK   sayHello(world) -> 'hello world'  [16 ms]
OK   add(20, 22) -> 42  [14 ms]
OK   echoMap({'a': '1', 'b': '2'}) -> {'a': '1', 'b': '2', 'echoed': 'true'}  [0 ms]
-- 泛化调用（$invoke，用户只给 java 类型名，不需要 JVM 描述符）--
OK   $invoke sayHello(generic) -> 'hello generic'
OK   $invoke add(20, 22) -> 42
OK   $invoke echoMap({'k': 'v'}) -> {'k': 'v', 'echoed': 'true'}
RESULT ALL_OK
```

## 4. 协议细节（落地时必须照这个写）

### 4.1 帧头 16 字节

```
magic(2)=da bb | flag(1) | status(1) | requestId(8, 大端) | bodyLen(4, 大端)
flag: bit7=request, bit6=twoway, 低 5 位=序列化 id（hessian2 = 2）
      请求 = 0x80|0x40|0x02 = 0xC2；响应 = 0x02
status: 请求恒 0；响应 20 = OK，40 = BAD_REQUEST，其他见 Dubbo 常量
```

### 4.2 请求体（依次，全部 hessian2 值）

```
"2.0.2" | path | version | method | 参数类型描述符 | 各参数… | attachments(Map<String,String>)
```

- `path` = 接口全名；`version` / `group` 必须与 provider 的 `ServiceConfig` 一致，否则 provider
  回「Not found exported service」。
- 参数类型描述符是 **JVM 那套**：`Ljava/lang/String;`、`I`、`[Ljava/lang/String;`、`Ljava/util/Map;`。
- attachments 至少要有 `path` / `interface` / `version` / `group` / `timeout` / `generic`；
  provider 靠 `path` 找 exporter，靠 `interface`+`group`+`version` 算 service key。
- 字符串编码就是 hessian2 的短串格式（`0x0b` + 11 字节），与 Java `writeString` 一致。

### 4.3 响应体：**不是「裸字节 + 值」**

这是最容易踩的坑。`DubboCodec.encodeResponseData` 用 `Hessian2ObjectOutput.writeByte(...)`
写响应类型，而这个方法在 Dubbo 里映射到 **hessian int**，所以：

```
body = hessian(4) hessian("hello world") hessian({"dubbo":"2.0.2"})
     = 94 0b 68 65 6c 6c 6f ... 48 05 ...
```

按「第 1 字节 = 类型，剩下 = 值」解析会得到 `DecodeError: trailing data`。
正确做法：`hessian2.loads_many(body)` → `[flag, 值?, attachments?]`。

| flag | 含义 | 载荷 |
|---|---|---|
| 0 | 异常 | 异常对象 |
| 1 | 正常值 | 值 |
| 2 | null | — |
| 3 | 异常 + attachments | 异常对象、Map |
| 4 | 正常值 + attachments | 值、Map |
| 5 | null + attachments | Map |

Dubbo 3.2 默认走 4（带 attachments），所以 body 恒为 `[4, 值, {"dubbo":"2.0.2"}]`。

### 4.4 泛化调用只能用 **3 参** `$invoke`

```
method  = "$invoke"
desc    = "Ljava/lang/String;[Ljava/lang/String;[Ljava/lang/Object;"
args    = [目标方法名, ["java.lang.String"], ["world"]]
attachments.generic = "true"
```

**4 参重载（末尾再带一个 `Map` attachments）实测失败**：provider 回 `status=40`，
`Fail to decode request due to: RpcInvocation [methodName=$invoke, parameterTypes=null]`。
换成 3 参立即通过，`generic` 用 `"true"` / `"false"` 都能通（provider 侧对 `$invoke` 走
GenericFilter，是否泛化由方法名决定）。

## 5. 依赖与成本

| 项 | 结论 |
|---|---|
| 客户端库 | 无成熟库，但**不需要**：协议 + hessian2 共约 150 行，纯 `socket` + `struct` |
| hessian2 | PyPI `hessian2==0.2.1`，有 cp312 win_amd64 wheel（也提供 sdist）；API 是 `dumps/loads/loads_many` |
| Java 侧 | 只在测试里需要：`dubbo 3.2.10` + JDK 17/21，`mvn -o` 可直接用本地仓库 |
| 运行时依赖面 | 新增 1 个（hessian2），比计划预估的「hessian2 + 注册中心客户端」小一半 |

## 6. 立项范围（收紧后的批 D）

**做**：

1. 直连 `dubbo://host:port`（请求里写 host/port，或环境 `dubbo` 段给一组连接 id）。
2. **泛化调用为默认**（用户给 `interface` / `method` / `parameter_types`（java 类型名）/ `args`），
   强类型描述符作为高级选项（`parameter_types_mode: "jvm"`）。
3. `group` / `version` / `timeout_ms` / attachments（字符串键值）。
4. 结果映射：返回值 → `body_text`（JSON 文本）；`status=200` 恒成立，业务异常另说（见 §8）。

**不做**（明确出界，避免范围失控）：

- 注册中心（zookeeper / nacos）：spike 未验证，且引入新依赖与新故障面。需要时另开一批。
- `tri`（Triple/gRPC）协议：与 `dubbo` 协议是两套线格式，不能复用这份实现。
- `nativejava` 泛化（Pojo 反序列化）：需要 Java 类元数据，先只支持 String/数字/布尔/Map/List。
- 连接池与长连接复用：一次调用一次连接，先对齐 TCP/WS 的「一次往返」口径。

## 7. 落地触点（复用前四批的地基）

| 层 | 落点 | 说明 |
|---|---|---|
| 执行器 | `shared/dubbo_exec.py` | 帧编解码 + 泛化调用；`DubboExecError`；惰性 import hessian2 |
| 请求模型 | `protocol_schemas.DubboRequest` / `DubboOverlay` | `extra="forbid"`；`connection` 只填环境连接 id（同 SQL/SSH/MQTT） |
| 环境段 | `env.dubbo.connections[]` | `{id,name,host,port,group,version,token?}`；token 走 `_seal_conns`（`_BROKER_SECRETS` 同款） |
| 执行核 | `execution/protocols._run_dubbo` | 成功恒 `status=200`，真实信息进 `x-dubbo-*` 头 |
| 场景 | `dubbo_request` kind（22 → 23） | handler 复用 `run_protocol` |
| 前端 | 编辑器 dubbo 字段组、环境「Dubbo 连接」Tab、投影 `conn_id interface#method` | `parameter_types` 用 csv 字段 |
| 测试 | `tests/test_dubbo_codec.py`（纯函数，无 Java）+ `tests/test_dubbo_exec.py`（起 Java provider，缺 Java 则 skip） | 见 §8 |

## 8. 测试策略与已知风险

**测试分两层**（避免「没 Java 就整组跳过」）：

1. **编解码单测（无外部依赖）**：帧头字节、请求体自解码、响应体 `[4, 值, attachments]`
   三种形态（值/null/异常）、字符串/整数/Map 的 hessian 往返。这层在任何机器上都能跑。
2. **端到端（需要 Java）**：`spike/dubbo-spike` 的 provider 作为靶子，`java -cp …` 起在随机端口，
   缺 `java`/`dubbo jar` 时 `pytest.skip` 并写明起法（同 AMQP 的口径，不假绿）。

**风险**：

| 风险 | 影响 | 处置 |
|---|---|---|
| 注册中心不可用 | 用户实际环境多为注册中心 | 明确写「本批只支持直连」，界面提示如何从注册中心拿到地址 |
| 泛化类型映射 | `int` vs `java.lang.Integer`、数组/枚举/自定义 Pojo | 首批只支持基础类型 + Map/List；遇到 Pojo 报「需要 nativejava，本批不支持」 |
| provider 抛异常 | 响应体是 hessian 对象，Python 侧解不出 Java 异常类 | 只取「可读前缀」+ 原始 hex，断言按 `x-dubbo-exception` 头判断，不假装能还原堆栈 |
| 大报文 | 帧长 4 字节上限（2GB）足够，但 hessian 解码全量进内存 | 与 TCP 一致：超 `max_bytes` 截断并标记 |
| 每次新建连接 | 高频调用慢 | 先接受（与 WS/SSH 同口径），需要时另开连接复用 |

## 9. 对计划 §4.3 的修订

原文把 Dubbo 的风险定在「低成熟度 + 注册中心三选一 + 可能转 sidecar」。spike 之后修订为：

- **成熟度风险已消除**（协议本身稳定，20 年老协议；hessian2 有可用 wheel）。
- **注册中心风险仍在**，但已通过「只做直连」隔离，不影响本批立项。
- **sidecar 方案不再需要**：直连 + 泛化调用已覆盖「调一个已知 Dubbo 服务」的主场景。

## 10. 落地回执（2026-12-06，批 D 完成）

按 §6 的收紧范围实现，全部触点见计划 §11.6。与本文档的四处差异，如实记录：

| 本文档的写法 | 实际落地 | 原因 |
|---|---|---|
| §6 建议 `parameter_types_mode: "jvm"` 作高级选项 | **未做**，只保留泛化调用 | 计划 §1.3 登记的请求键里没有这个键，加键是独立一刀；强类型路径只在编解码单测里钉住 |
| §8 风险表：provider 抛异常「只取可读前缀 + 原始 hex」 | 做到了「类名 + 消息」，堆栈被砍掉 | `hessian2.loads_many(body, unknown_class="dict")` 能把 `GenericException` 解成字段字典 |
| 未提及 | **provider 侧必须带两个 `--add-opens`：`java.base/java.lang=ALL-UNNAMED` + `java.base/java.math=ALL-UNNAMED`** | 前者供 hessian 反射 `Throwable.detailMessage`，缺则 `status=50`「Failed to send response」；后者供 `SerializerFactory` 静态初始化 `BigIntegerDeserializer`，缺则打一屏非致命 `InaccessibleObjectException` 栈 |
| 未提及 | **空 `service_version`/`group` → `status=40` + `parameterTypes=null`** | 真实原因是服务键对不上；执行器已把发出的 group/version 摊进错误句 |

测试现状：`test_dubbo_codec.py` 24 例（无 Java）、`test_dubbo_exec.py` 12 例（真 provider）、
`test_dubbo_step.py` 15 例（其中 2 例真往返）全绿。靶子 `backend/tests/dubbo_targets.py`
随机端口起本目录的 provider，缺 JDK/编译产物时显式 skip 并写明补法。
