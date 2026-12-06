package com.example.spike;

import org.apache.dubbo.config.ApplicationConfig;
import org.apache.dubbo.config.ProtocolConfig;
import org.apache.dubbo.config.RegistryConfig;
import org.apache.dubbo.config.ServiceConfig;

/**
 * 直连 provider（无注册中心）：spike 只验证「Python 能不能说 dubbo 协议 + hessian2」。
 * 端口取 args[0]（缺省 20880），起来后打印 PROVIDER_READY，便于外部脚本等它就绪。
 * 端口参数是给 tests/test_dubbo_exec.py 用的：测试要随机端口，不能跟本机别的进程抢。
 */
public class Provider {
    public static void main(String[] args) throws Exception {
        int port = args.length > 0 ? Integer.parseInt(args[0]) : 20880;
        System.setProperty("dubbo.application.qos-enable", "false");
        System.setProperty("dubbo.application.logger", "slf4j");

        ApplicationConfig app = new ApplicationConfig("dubbo-spike-provider");
        app.setQosEnable(false);

        // N/A = 不连注册中心，consumer 直接按 dubbo://127.0.0.1:port 连
        RegistryConfig registry = new RegistryConfig(RegistryConfig.NO_AVAILABLE);

        ProtocolConfig protocol = new ProtocolConfig("dubbo", port);
        protocol.setSerialization("hessian2");

        ServiceConfig<DemoService> service = new ServiceConfig<>();
        service.setApplication(app);
        service.setRegistry(registry);
        service.setProtocol(protocol);
        service.setInterface(DemoService.class);
        service.setRef(new DemoServiceImpl());
        service.setVersion("1.0.0");
        service.setGroup("spike");
        service.export();

        System.out.println("PROVIDER_READY dubbo://127.0.0.1:" + port
                + "/com.example.spike.DemoService:1.0.0 group=spike");
        System.out.flush();
        Thread.sleep(Long.MAX_VALUE);
    }
}
