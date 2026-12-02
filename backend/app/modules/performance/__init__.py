"""性能测试用例/执行/报告模块（D293）。

与 MS(JMeter) 的差异写在 services.py 文件头：本模块是**本进程内 httpx 真实并发 HTTP
压测**，不接 JMeter 引擎、不启 JVM、不读 .jmx——因此不存在 JMeter 的线程组/定时器/
监听器概念，采样桶与分位数由本进程现算并落 perf_run_sample。
"""
