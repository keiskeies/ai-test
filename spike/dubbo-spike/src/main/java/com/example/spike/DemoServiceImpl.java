package com.example.spike;

import java.util.LinkedHashMap;
import java.util.Map;

public class DemoServiceImpl implements DemoService {
    @Override
    public String sayHello(String name) {
        return "hello " + name;
    }

    @Override
    public int add(int a, int b) {
        return a + b;
    }

    @Override
    public Map<String, String> echoMap(Map<String, String> in) {
        Map<String, String> out = new LinkedHashMap<>();
        if (in != null) {
            out.putAll(in);
        }
        out.put("echoed", "true");
        return out;
    }

    @Override
    public String boom(String reason) {
        throw new IllegalStateException("boom: " + reason);
    }
}
