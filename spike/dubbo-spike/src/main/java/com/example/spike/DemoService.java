package com.example.spike;

import java.util.Map;

/**
 * 探针接口：四个方法覆盖「字符串 / 基本类型 / 集合 / 业务异常」四种 hessian2 载荷。
 *
 * <p>为什么要有 {@link #boom(String)}：provider 抛业务异常时 Dubbo 回的是
 * `status=20` + 响应类型 0（异常对象在 body 里），跟「RPC 层失败」（status=70/40）
 * 是两条完全不同的路径。客户端必须两条都验过，否则报告里「服务报错」会被写成
 * 「网络失败」。
 */
public interface DemoService {
    String sayHello(String name);

    int add(int a, int b);

    Map<String, String> echoMap(Map<String, String> in);

    /** 恒抛业务异常：给客户端验证「异常也是响应」这条路。 */
    String boom(String reason);
}
