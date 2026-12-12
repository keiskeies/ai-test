// 个人中心（D198；7.2/G17 起收成四页签）：个人设置 / API Keys / 修改密码 / UI 设置。
// 个人面不按项目角色门控；API Key 明文只在创建时显示一次。
//
// 四页签的诚实边界（C1 源码门同源）：这里只放**有真实消费方**的设置。
// · 资料（名称/邮箱）→ PATCH /personal/profile 落库，登录态当场刷新；
// · 主题 → themeMode（localStorage tp_theme + <html data-theme>），与顶栏开关同一个状态源；
// · API Key → 明文只在签发回执里出现一次，列表只有前缀（后端 test_d198 钉着）；
// · 修改密码 → 复用 layout/ChangePasswordModal（shell 头像菜单同一个组件，不抄第二份表单），
//   它头注里写明裁决依据：改密不吊销任何既有令牌（无状态 JWT，security.py 口径）。
// 曾经的「语言」选择器与写进用户档偏好里的浏览器默认值都是死控件/无消费方写入，
// 一律不放进来（me.test.tsx 的 C1 源码门会把它们钉红）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, Select, Space, Table, Tabs, Tag, Typography, message,
} from "antd";
import { PlusOutlined } from "../ui/icons";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import {
  ASSET_LABELS, ROLE_LABELS, personalApi,
  type ApiKey, type Profile, type RecentProject,
} from "../api/personal";
import PageHead from "../ui/PageHead";
import ChangePasswordModal from "../layout/ChangePasswordModal";
import EmptyState from "../ui/EmptyState";
import SectionCard from "../ui/SectionCard";
import StatBlock from "../ui/StatBlock";
import { fmtTime } from "../shared/timefmt";
import { useTheme } from "../ui/themeMode";
import type { ThemePref } from "../ui/themeMode";
import ModalShell from "../ui/ModalShell";

export default function MePage() {
  const { user, refreshProject } = useAuth();
  // 主题的唯一状态源是 themeMode.ts（localStorage tp_theme），与 shell 顶栏的 ThemeToggle 同源。
  const { pref: theme, setPref: setTheme } = useTheme();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [assets, setAssets] = useState<Record<string, number>>({});
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [err, setErr] = useState<string | null>(null);
  // 取数失败与「保存资料失败」共用 err 这一条横幅，但空态不能跟着一起改口：
  // Key 表说「没取到」必须只在真的没取到时说（规范 §6.5 归因要读对来源）。
  const [loadFailed, setLoadFailed] = useState(false);
  // D-3：资产条的失败单独归因。原来四请求捆在一条 Promise.all 里，my-assets 挂了
  // 会把 Key 表也带成「没取到」（其实 Key 是好的），而资产六张卡集体显示 0 ——
  // 0 是陈述"你真的一个都没有"，没取到时说它就是撒谎。
  const [assetsFailed, setAssetsFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);

  const [keyOpen, setKeyOpen] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyExpires, setKeyExpires] = useState("");
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);

  // D-3：my-assets 单独一条腿。它失败只归因到资产块，不再连坐资料/项目/Key
  // （Promise.all 是最紧的一荣俱荣一损俱损，四个互不依赖的读接口不该捆在一起）。
  const loadAssets = useCallback(async () => {
    try {
      const a = await personalApi.myAssets();
      setAssets(a.counts);
      setAssetsFailed(false);
    } catch {
      setAssetsFailed(true);
    }
  }, []);

  const load = useCallback(async () => {
    void loadAssets();
    try {
      const [p, r, k] = await Promise.all([
        personalApi.profile(),
        personalApi.recentProjects(), personalApi.keys(),
      ]);
      setProfile(p); setName(p.name); setEmail(p.email ?? "");
      setProjects(r.items); setKeys(k.items);
      setErr(null); setLoadFailed(false);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "个人中心加载失败");
      setLoadFailed(true);
    }
  }, [loadAssets]);
  useEffect(() => { void load(); }, [load]);

  async function saveProfile(): Promise<void> {
    setBusy(true); setErr(null);
    try {
      const p = await personalApi.updateProfile({
        name: name.trim() || undefined, email: email.trim(),
      });
      setProfile(p);
      message.success("资料已保存");
      void refreshProject();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  async function createKey(): Promise<void> {
    if (!keyName.trim()) { message.warning("Key 名称必填"); return; }
    setKeyBusy(true);
    try {
      const out = await personalApi.createKey({
        name: keyName.trim(),
        expires_at: keyExpires ? new Date(keyExpires).toISOString() : null,
      });
      setCreatedKey(out.key);
      setKeyOpen(false); setKeyName(""); setKeyExpires("");
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "签发失败");
    } finally { setKeyBusy(false); }
  }

  return (
    <div data-testid="page-me" className="tp-fill-stack">
      <PageHead title="个人中心" desc="自己的资料、API Key、密码与界面主题；这几项只认你本人，跟在哪个项目里是什么角色无关。" />
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 12 }} />}

      <Tabs data-testid="me-tabs"
        items={[
          {
            key: "profile", label: "个人设置", children: (<>
              <SectionCard title="资料">
                <Space direction="vertical" size={10} style={{ width: "100%", maxWidth: 520 }}>
                  <div>
                    <Typography.Text strong>账号</Typography.Text>
                    <Input value={profile?.account ?? user?.account ?? ""} disabled />
                  </div>
                  <div>
                    <Typography.Text strong>名称</Typography.Text>
                    <Input data-testid="me-name" maxLength={128} value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div>
                    <Typography.Text strong>邮箱</Typography.Text>
                    <Input data-testid="me-email" maxLength={255} value={email} onChange={(e) => setEmail(e.target.value)} />
                  </div>
                  <Button type="primary" loading={busy} onClick={() => void saveProfile()}>保存资料</Button>
                </Space>
              </SectionCard>

              {/* 资产是一排同权重的数：走指标条（竖线分隔），不再是一串等距 Statistic——
                  后者 28px 间距在窄屏折行后与上一行左缘对不齐。
                  D-3 取数失败时整块换成 error 空态 + 重试，而不是七张卡各画一个 0：
                  0 是"你真的没有"的陈述，没取到时说它就是撒谎；而七排「—」也只是
                  把页面变成墓碑——整块换成一句"没取到"+重试按钮，用户才有下一步。
                  （真实的全 0 仍照旧画 0，"没取到"与"真的没有"是两句话。） */}
              <SectionCard title="我的资产" className="mt-16">
                {assetsFailed ? (
                  <EmptyState variant="error" compact testId="me-assets-error"
                    title="我的资产没取到"
                    desc="资料、最近项目与 API Key 不受影响；重试只拉这一份数。"
                    primary={<Button size="small" data-testid="me-assets-retry"
                      onClick={() => void loadAssets()}>重试</Button>} />
                ) : (
                  <div className="tp-statstrip" data-testid="me-assets">
                    {Object.entries(ASSET_LABELS).map(([k, label]) => (
                      <StatBlock key={k} size="md" label={label} value={assets[k] ?? 0} />
                    ))}
                  </div>
                )}
              </SectionCard>

              <SectionCard title="最近项目" className="mt-16">
                {projects.length === 0
                  ? <EmptyState compact title="还没有加入项目" />
                  : (
                  <Space direction="vertical" size={4}>
                    {projects.map((p) => (
                      <Space key={p.id} size={8}>
                        <Typography.Text>{p.name}</Typography.Text>
                        <Tag>{ROLE_LABELS[p.role_code] ?? p.role_code}</Tag>
                        <Typography.Text type="secondary" className="tp-text-sm">
                          {fmtTime(p.updated_at, { seconds: false }) ?? "—"}
                        </Typography.Text>
                      </Space>
                    ))}
                  </Space>
                )}
              </SectionCard>
            </>),
          },
          {
            key: "keys", label: "API Keys", children: (
              <SectionCard title="API Key" flush
                actions={<Button size="small" icon={<PlusOutlined />} data-testid="me-key-new"
                  onClick={() => setKeyOpen(true)}>签发 Key</Button>}>
                <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ padding: "12px 16px 0" }}>
                  明文只在签发成功的那一次显示；列表里只有前缀，丢了只能吊销重签。
                </Typography.Paragraph>
                <Table rowKey="id" size="small" pagination={false} dataSource={keys}
                  locale={{ emptyText: <EmptyState variant={loadFailed ? "error" : "first"}
                    title={loadFailed ? "API Key 没取到，以上方的错误提示为准" : "还没有 API Key"} /> }}
                  columns={[
                    { title: "名称", dataIndex: "name" },
                    { title: "前缀", dataIndex: "prefix", width: 150, render: (v: string) => <Typography.Text code>{v}…</Typography.Text> },
                    { title: "创建时间", key: "c", width: 150, render: (_, k) => fmtTime(k.created_at) ?? "—" },
                    { title: "最近使用", key: "u", width: 150, render: (_, k) => fmtTime(k.last_used_at) ?? "—" },
                    { title: "过期", key: "e", width: 150, render: (_, k) => fmtTime(k.expires_at) ?? "永不过期" },
                    { title: "状态", key: "s", width: 90, render: (_, k) => k.revoked_at
                      ? <Tag>已吊销</Tag> : <Tag color="green">有效</Tag> },
                    { title: "", key: "ops", width: 90, render: (_, k) => (
                      !k.revoked_at && (
                        <Button size="small" danger data-testid="me-key-revoke" onClick={async () => {
                          await personalApi.revokeKey(k.id); message.success("已吊销");
                          await load();
                        }}>吊销</Button>
                      )) },
                  ]} />
              </SectionCard>
            ),
          },
          {
            key: "password", label: "修改密码", children: (
              <SectionCard title="修改密码">
                <Space direction="vertical" size={10} style={{ width: "100%", maxWidth: 520 }}>
                  <Typography.Text type="secondary">
                    平台只存密码哈希，不保存明文。修改后旧密码立即失效（登录接口用旧密码会直接被拒），
                    但已签发的登录令牌与 API Key 不吊销——access 是无状态 JWT，现有浏览器会话
                    保持到有效期结束；要立刻踢掉旧会话只能等它过期，API Key 可在「API Keys」页逐个吊销。
                  </Typography.Text>
                  {/* 表单与错误面上屏口径全部复用 shell 头像菜单那一份弹窗（同一个组件、
                      同一句诚实文案），这里只是第二个入口，不再抄一份校验。 */}
                  <Button type="primary" data-testid="me-pwd-open" onClick={() => setPwdOpen(true)}>
                    修改密码
                  </Button>
                </Space>
              </SectionCard>
            ),
          },
          {
            key: "ui", label: "UI 设置", children: (
              <SectionCard title="界面">
                <Space direction="vertical" size={10} style={{ width: "100%", maxWidth: 520 }}>
                  <div>
                    <Typography.Text strong>主题</Typography.Text>
                    <Select<ThemePref> data-testid="me-theme" style={{ width: 140 }} value={theme}
                      onChange={(v) => setTheme(v)}
                      options={[{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" },
                        { value: "dark", label: "深色" }]} />
                  </div>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    主题只存本机浏览器，换设备不跟随；与顶栏的日/夜开关是同一个设置。
                  </Typography.Text>
                </Space>
              </SectionCard>
            ),
          },
        ]} />

      <ModalShell open={keyOpen} onCancel={() => setKeyOpen(false)} centered size="sm"
        title="签发 API Key" okText="签发" cancelText="取消"
        okButtonProps={{ loading: keyBusy, "data-testid": "me-key-ok" }} onOk={() => void createKey()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Input placeholder="名称（如 CI）" value={keyName} onChange={(e) => setKeyName(e.target.value)} />
          <Input type="datetime-local" value={keyExpires} onChange={(e) => setKeyExpires(e.target.value)} />
          <Typography.Text type="secondary" className="tp-text-sm">不填过期时间 = 永不过期；明文只在签发后显示一次。</Typography.Text>
        </Space>
      </ModalShell>

      <ModalShell open={createdKey !== null} onCancel={() => setCreatedKey(null)} centered size="md"
        title="API Key 已签发（只显示这一次）" footer={(
          <Button onClick={() => { void navigator.clipboard?.writeText(createdKey ?? ""); message.success("已复制"); }}>
            复制
          </Button>
        )}>
        <Typography.Paragraph type="warning">关闭后无法再次查看明文；丢失请吊销重签。</Typography.Paragraph>
        <Typography.Paragraph code copyable={{ text: createdKey ?? "" }} data-testid="me-key-plain">
          {createdKey}
        </Typography.Paragraph>
      </ModalShell>

      <ChangePasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
    </div>
  );
}
