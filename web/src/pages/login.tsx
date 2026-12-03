// 登录页（2026-12-03 产品化改版）：≥1024 左右分栏——左品牌、右表单。
//
// 为什么要分栏：登录是全站唯一"没有数据、只有品牌"的页面，单卡居中读起来像模板。
// 左侧只放定位句与三条能力，不做营销大图；右侧仍是原来那四个行为（必填/提交/落地/失败），
// testid 与提交形状一个字不动（login.test.tsx 钉着）。
import { useEffect, useState } from "react";
import { Button, Card, Form, Input, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";

export default function LoginPage() {
  const [loading, setLoading] = useState(false);
  const login = useAuth((s) => s.login);
  const nav = useNavigate();
  useEffect(() => { document.title = "登录 · TestPilot"; }, []);

  async function onFinish(v: { account: string; password: string }) {
    setLoading(true);
    try {
      await login(v.account, v.password);
      nav("/", { replace: true });
    } catch {
      /* client 已 toast（401 走统一登出路径，这里保持停留在登录页） */
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="tp-login">
      <aside className="tp-login-brandpane" aria-hidden>
        <div className="tp-login-brandtop">
          <span className="tp-login-mark">TP</span>
          <span className="tp-login-wordmark">TestPilot</span>
        </div>
        <h1 className="tp-login-lead">自托管智能测试平台</h1>
        <p className="tp-login-pitch">接口、UI、ADB 与性能，从接入到回归的一站式工作台。</p>
        <ul className="tp-login-points">
          <li>接口文档导入即成用例</li>
          <li>场景编排与批量回归</li>
          <li>失败定位到步骤与断言</li>
        </ul>
      </aside>

      <main className="tp-login-formpane">
        <Card className="tp-login-card">
          <h2 className="tp-login-formtitle">登录</h2>
          <div className="tp-login-brand">
            <span className="tp-login-mark" aria-hidden>TP</span>
            <Typography.Title level={3} className="tp-login-title" data-testid="login-heading">
              TestPilot
            </Typography.Title>
            <span className="tp-login-sub">自托管智能测试平台</span>
          </div>
          <Form onFinish={onFinish} layout="vertical" className="tp-login-form">
            <Form.Item name="account" rules={[{ required: true, message: "请输入账号" }]} style={{ marginBottom: 16 }}>
              <Input data-testid="login-account" placeholder="账号" autoComplete="username" className="tp-login-input" autoFocus />
            </Form.Item>
            <Form.Item name="password" rules={[{ required: true, message: "请输入密码" }]} style={{ marginBottom: 24 }}>
              <Input.Password data-testid="login-password" placeholder="密码" autoComplete="current-password" className="tp-login-input" />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={loading} data-testid="login-submit" className="tp-login-submit">
              登录
            </Button>
          </Form>
          <p className="tp-login-foot">没有账号？请联系管理员开通（平台不开放注册）</p>
        </Card>
      </main>
    </div>
  );
}
