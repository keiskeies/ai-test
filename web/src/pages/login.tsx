// 登录页（2026-12-03 产品化改版）：≥1024 左右分栏——左品牌、右表单。
//
// 为什么要分栏：登录是全站唯一"没有数据、只有品牌"的页面，单卡居中读起来像模板。
// 左侧只放定位句与三条能力，不做营销大图；右侧仍是原来那四个行为（必填/提交/落地/失败），
// testid 与提交形状一个字不动（login.test.tsx 钉着）。
//
// 2026-12-17 W2（G24 认证源）：表单下方加「企业账号登录」入口（SSO）。口径（业主裁定 A 变体）：
// - 入口按钮一进来就渲染（login-sso-toggle），**渲染绝不触发任何 fetch**——冻结测试
//   login.test.tsx 钉着「空表提交零请求」（:83）与「提交成功恰 1 次 fetch」（:95），
//   挂载时拉 /auth/login-options 会把两条都打爆；
// - 点击入口才 GET /auth/login-options 拉 provider 列表（用户交互，不在冻结断言窗口内）；
// - 一期后端适配器是 stub（authenticate 返回 None），所以 provider 按钮点击只给诚实提示，
//   不假装能登录（D10 不许撒谎 UI）。
import { useEffect, useState } from "react";
import { Button, Card, Form, Input, Space, Typography, message } from "antd";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";
import { get } from "../api/client";

/** GET /auth/login-options 的一条入口（后端 schemas.LoginOptionItem 的形状；不跑 gen:api，手写补）。 */
type LoginOption = { provider_type: string; name: string; sort_order: number };

type SsoState = "idle" | "loading" | "ready" | "error";

export default function LoginPage() {
  const [loading, setLoading] = useState(false);
  const login = useAuth((s) => s.login);
  const nav = useNavigate();
  useEffect(() => { document.title = "登录 · TestPilot"; }, []);

  // SSO 入口（A 变体）：入口常显，点击才拉列表——挂载零 fetch，冻结测试原样过。
  const [ssoOpen, setSsoOpen] = useState(false);
  const [ssoState, setSsoState] = useState<SsoState>("idle");
  const [ssoEntries, setSsoEntries] = useState<LoginOption[]>([]);

  async function loadSsoOptions(): Promise<void> {
    setSsoState("loading");
    try {
      // silent：失败由下面的 error 态自己说（带重试），不再叠一条 client toast。
      const out = await get<{ entries: LoginOption[] }>("/auth/login-options", { silent: true });
      setSsoEntries(out.entries ?? []);
      setSsoState("ready");
    } catch {
      setSsoState("error");
    }
  }

  function onToggleSso(): void {
    if (ssoOpen) { setSsoOpen(false); return; }
    setSsoOpen(true);
    if (ssoState === "idle") void loadSsoOptions();
  }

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
              {/* D721 文案对齐：MS 3.2.9 登录页 placeholder 为 ID or email / Password，提交钮 Sign In
                  （见 docs/ms-3.2.9-live-evidence/AUDIT-DOM.md §1 登录页）；校验话术保留中文。 */}
              <Input data-testid="login-account" placeholder="ID or email" autoComplete="username" className="tp-login-input" autoFocus />
            </Form.Item>
            <Form.Item name="password" rules={[{ required: true, message: "请输入密码" }]} style={{ marginBottom: 24 }}>
              <Input.Password data-testid="login-password" placeholder="Password" autoComplete="current-password" className="tp-login-input" />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={loading} data-testid="login-submit" className="tp-login-submit">
              Sign In
            </Button>
          </Form>
          <p className="tp-login-foot">没有账号？请联系管理员开通（平台不开放注册）</p>

          {/* SSO 入口：常显按钮，点击才拉列表（渲染零 fetch，冻结测试钉着）。 */}
          <div className="tp-login-sso" style={{ marginTop: 16 }}>
            <Button block data-testid="login-sso-toggle" onClick={onToggleSso}
              loading={ssoState === "loading" && ssoOpen}>
              企业账号登录
            </Button>
            {ssoOpen && (
              <div data-testid="login-sso-panel" style={{ marginTop: 12 }}>
                {ssoState === "ready" && ssoEntries.length === 0 && (
                  <Typography.Text type="secondary" data-testid="login-sso-empty">
                    暂无可用的企业登录方式，请联系管理员在「认证源」中配置。
                  </Typography.Text>
                )}
                {ssoState === "ready" && ssoEntries.map((e) => (
                  <Button key={e.provider_type} block data-testid={"login-sso-" + e.provider_type}
                    style={{ marginBottom: 8 }}
                    onClick={() => message.info("SSO 登录一期未接通：认证源配置已保存，但登录尚未对接真实认证服务器，请联系管理员。")}>
                    {e.name}
                  </Button>
                ))}
                {ssoState === "error" && (
                  <Space size={8} data-testid="login-sso-error">
                    <Typography.Text type="danger">企业登录方式没取到</Typography.Text>
                    <Button size="small" onClick={() => void loadSsoOptions()}>重试</Button>
                  </Space>
                )}
              </div>
            )}
          </div>
        </Card>
      </main>
    </div>
  );
}
