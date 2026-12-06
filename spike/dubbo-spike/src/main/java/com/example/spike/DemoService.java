package com.example.spike;

import java.util.Map;

/** 探针接口：三个方法覆盖「字符串 / 基本类型 / 集合」三种 hessian2 载荷。 */
public interface DemoService {
    String sayHello(String name);

    int add(int a, int b);

    Map<String, String> echoMap(Map<String, String> in);
}
