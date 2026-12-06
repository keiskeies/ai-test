# Dubbo spike（D406）：Python ↔ Java Dubbo 直连

只验证「Python 能不能直接说 dubbo 协议 + hessian2」。结论与协议细节见
`docs/2026-12-06-dubbo-spike-report.md`；这里只放可复现的最小工程。

## 跑

```bash
mvn -q package
mvn -q dependency:build-classpath -Dmdep.outputFile=cp.txt
java -cp "target/classes;$(cat cp.txt)" com.example.spike.Provider   # 打印 PROVIDER_READY
python spike_client.py                                               # 最后一行 RESULT ALL_OK
```

`Provider` 用 `RegistryConfig.NO_AVAILABLE`（无注册中心）+ 端口 20880，服务
`com.example.spike.DemoService:1.0.0`、`group=spike`、`serialization=hessian2`。

## 这不是产品代码

产品实现会落在 `backend/app/shared/dubbo_exec.py`；本目录只用于「靶子 + 协议验证」，
也是未来 `tests/test_dubbo_exec.py` 的端到端靶子来源。
