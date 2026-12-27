// 授权管理（D1780：按 MS 3.2.9 实测重排为单张授权卡 + 「授权验证」弹窗）。
// MS 实测（1440 档，web/.tmp/r10sys-ms-license-measure.mjs）：卡片 640×418；banner 深紫 140 高；
// 正文 padding 20px 50px；两列表＝左侧标签 240px + 右侧值；卡内左下「授权验证」链接开 720 宽弹窗
// （红色 * + License、上传按钮、License Code 文本域、取消/确定）。
// 口径不变：字段全部转述 GET /system/license/detail，缺省画「—」不推断；更新授权仍走同一组接口
// （validate 不落库 / save 整批校验 / reset 恢复社区版），入口统一收进「授权验证」弹窗。
// 门：读 system:license:read、写 system:license:update（后端还有系统管理员身份门）。
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Alert, Button, Input, Modal, Space, Tag, Typography, Upload, message,
} from "antd";
import { RobotOutlined, UploadOutlined } from "../ui/icons";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import {
  licenseApi, type LicenseDetail, type LicenseValidateResult,
} from "../api/license";
import { useSiteUrl } from "../api/systemParams";
import { can } from "../auth/perms";

const FEATURE_LABEL: Record<string, string> = {
  mock: "Mock", share: "分享", reviews: "评审", functional_cases: "功能用例",
};

// 后端 status 词表（platform_ops validate_license_code / _community_license / _license_out）：
// community / valid / invalid。查不到原样输出原码，不编中文。
const STATUS_LABEL: Record<string, string> = {
  community: "社区版", valid: "有效", invalid: "无效",
};

const statusLabel = (s: string | null | undefined): string =>
  s == null || s === "" ? "—" : (STATUS_LABEL[s] ?? s);

const TEXT_LIMIT = 200_000; // LicenseValidateIn.license_code max_length=200_000（后端逐字同值）

/** 授权卡主表的一行：左标签（240px，MS 实测 th 宽）右值（可换行，长序列号不撑破卡片）。 */
function LicenseRow({ label, testId, children }: {
  label: string; testId: string; children: ReactNode;
}) {
  return (
    <tr>
      <th style={{ width: "45%", textAlign: "left", fontWeight: 700, padding: "1px 0",
        verticalAlign: "top", color: "var(--tp-text-1)" }}>{label}</th>
      <td data-testid={testId} style={{ padding: "1px 0", minWidth: 0, wordBreak: "break-all",
        color: "var(--tp-text-1)" }}>{children}</td>
    </tr>
  );
}

/** 次要判定信息（TP 独有：版别/许可标记/功能开关/备注/更新时间）。 */
function MetaField({ label, testId, children }: {
  label: string; testId: string; children: ReactNode;
}) {
  return (
    <div className="tp-quota-row" style={{ display: "flex", gap: 12, marginBottom: 6 }}>
      <span style={{ width: 110, flex: "0 0 auto", color: "var(--tp-text-3)" }}>{label}</span>
      <span data-testid={testId} style={{ minWidth: 0, wordBreak: "break-all" }}>{children}</span>
    </div>
  );
}

export default function LicenseTab({ perms }: { perms: string[] }) {
  const canRead = can(perms, "system:license:read");
  const canUpdate = can(perms, "system:license:update");
  const siteName = useSiteUrl((s) => s.siteName || "TestPilot");
  const [detail, setDetail] = useState<LicenseDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<LicenseValidateResult | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async (): Promise<void> => {
    if (!canRead) return;
    setLoading(true);
    try {
      const d = await licenseApi.detail();
      if (!alive.current) return;
      setDetail(d);
      setErr(null);
    } catch (e) {
      if (!alive.current) return;
      // 取不到就如实说没取到，不拿社区版当兜底文案
      setErr(e instanceof ApiErr ? e.message : "授权信息没取到");
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [canRead]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  if (!canRead) return null;

  const validate = async (): Promise<void> => {
    const raw = code.trim();
    if (!raw) { message.warning("先粘贴或上传授权文本"); return; }
    setChecking(true);
    setCheckErr(null);
    try {
      const r = await licenseApi.validate(raw);
      if (alive.current) setCheckResult(r);
    } catch (e) {
      if (alive.current) {
        setCheckResult(null);
        setCheckErr(e instanceof ApiErr ? e.message : "校验请求没成功");
      }
    } finally {
      if (alive.current) setChecking(false);
    }
  };

  const save = async (): Promise<void> => {
    const raw = code.trim();
    if (!raw) { message.warning("先粘贴或上传授权文本"); return; }
    setSaving(true);
    try {
      const d = await licenseApi.save(raw);
      if (!alive.current) return;
      setDetail(d);
      setErr(null);
      setCode("");
      setCheckResult(null);
      setVerifyOpen(false);
      message.success("授权已保存");
    } catch { /* client 已 toast 后端中文 message（非法 422 原话） */ }
    finally { if (alive.current) setSaving(false); }
  };

  const reset = (): void => {
    Modal.confirm({
      centered: true,
      title: "恢复社区版授权？",
      content: "将清除已上传的授权文本，按社区版默认口径运行；本版本不因许可拦截任何功能，不影响现有数据。",
      okText: "重置", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setResetting(true);
        try {
          const d = await licenseApi.reset();
          if (!alive.current) return;
          setDetail(d);
          setErr(null);
          message.success("已恢复社区版授权");
        } catch { /* client 已 toast */ }
        finally { if (alive.current) setResetting(false); }
      },
    });
  };

  const onPickFile = (file: File): void => {
    if (file.size > TEXT_LIMIT) {
      message.error("授权文本不能超过 200000 字符");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setCode(String(reader.result ?? ""));
      setCheckResult(null);
      setCheckErr(null);
    };
    reader.onerror = () => message.error("文件读取失败，可直接粘贴授权文本");
    reader.readAsText(file);
  };

  const openVerify = (): void => {
    setCheckResult(null);
    setCheckErr(null);
    setVerifyOpen(true);
  };

  return (
    <div data-testid="tab-license" className="tp-fill-tab">
      {err && <Alert type="error" showIcon data-testid="license-error" style={{ marginBottom: 12 }}
        message={err} action={<Button size="small" onClick={() => void load()}>重试</Button>} />}
      {!err && !detail && (
        <Typography.Text type="secondary" data-testid="license-loading">
          {loading ? "读取中…" : "—"}
        </Typography.Text>
      )}
      {detail && (
        <div data-testid="license-detail"
          style={{
            // MS 实测：宽 640、居中、圆角卡 + 细边；窄于 640 时占满可用宽度
            width: "100%", maxWidth: 640, margin: "0 auto", overflow: "hidden",
            background: "var(--tp-bg-container)", border: "1px solid var(--tp-border)",
            borderRadius: "var(--tp-radius-lg)", boxShadow: "var(--tp-shadow-s1)",
          }}>
          <div data-testid="license-banner"
            style={{
              // MS 实测：banner 高 140，深紫底；这里用 primary-700 + 反向字色，深浅主题成对翻转
              height: 140, display: "flex", alignItems: "center", justifyContent: "center", gap: 12,
              background: "var(--tp-primary-700)", color: "var(--tp-bg-container)",
            }}>
            <RobotOutlined aria-hidden="true" size="var(--tp-fs-display)" />
            <span style={{ fontSize: "var(--tp-fs-display)", fontWeight: 700, letterSpacing: 1 }}>{siteName}</span>
          </div>
          {/* MS 实测：卡片正文内边距 20px 50px（.license-content） */}
          <div style={{ padding: "20px 50px" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "var(--tp-fs-base)",
              lineHeight: 1.6 }}>
              <tbody>
                <LicenseRow label="序列号" testId="license-field-serial-no">{detail.serial_no || "—"}</LicenseRow>
                <LicenseRow label="客户名称" testId="license-field-corporation">{detail.corporation || "—"}</LicenseRow>
                <LicenseRow label="授权时间" testId="license-field-expires">
                  {detail.expires_at ?? "无（不设到期）"}
                </LicenseRow>
                <LicenseRow label="产品名称" testId="license-field-product">{detail.product || "—"}</LicenseRow>
                {/* 后端 LicenseOut 没有「产品版本」字段（只有 license_version 授权版本），不编造该行。 */}
                <LicenseRow label="授权版本" testId="license-field-license-version">{detail.license_version || "—"}</LicenseRow>
                <LicenseRow label="授权数量" testId="license-field-count">
                  {detail.count == null ? "—" : String(detail.count)}
                </LicenseRow>
                <LicenseRow label="授权状态" testId="license-field-status">{statusLabel(detail.status)}</LicenseRow>
              </tbody>
            </table>
            <div style={{ marginTop: 18, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <Tag color="blue" data-testid="license-edition">{detail.edition}</Tag>
              <Tag color={detail.licensed ? "green" : "default"} data-testid="license-licensed">
                {detail.licensed ? "已授权" : "未授权"}
              </Tag>
              <Tag color={detail.has_license ? "geekblue" : "default"} data-testid="license-has">
                {detail.has_license ? "已上传授权" : "未上传授权"}
              </Tag>
              {/* enforced=false 的准确说法是「不校验、不因许可拒绝功能」——不是「试用中」 */}
              <Tag color={detail.enforced ? "orange" : "default"} data-testid="license-enforced">
                {detail.enforced ? "按许可限制功能" : "不校验许可、不限功能"}
              </Tag>
            </div>
            <div style={{ marginTop: 12, color: "var(--tp-text-2)" }}>
              <MetaField label="校验结果" testId="license-field-valid">
                {detail.valid == null ? "—" : (detail.valid ? "有效" : "无效")}
              </MetaField>
              <MetaField label="功能" testId="license-features">
                {Object.entries(detail.features ?? {}).length === 0 ? "—" : (
                  <Space size={4} wrap>
                    {Object.entries(detail.features).map(([k, on]) => (
                      <Tag key={k} color={on ? "green" : "default"}>
                        {(FEATURE_LABEL[k] ?? k) + (on ? "可用" : "不可用")}
                      </Tag>
                    ))}
                  </Space>
                )}
              </MetaField>
              <MetaField label="备注" testId="license-field-remark">{detail.remark || "—"}</MetaField>
              <MetaField label="更新时间" testId="license-field-updated">
                {fmtTime(detail.updated_at) ?? "—"}
              </MetaField>
            </div>
            {(detail.errors ?? []).length > 0 && (
              <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="license-detail-errors"
                message="授权校验提示" description={(detail.errors ?? []).join("；")} />
            )}
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="license-note"
              style={{ display: "block", marginTop: 8 }}>
              {detail.note}
            </Typography.Text>
            {canUpdate ? (
              <Button type="link" data-testid="license-open" onClick={openVerify}
                style={{ padding: 0, marginTop: 12, fontSize: "var(--tp-fs-lg)", height: "auto" }}>
                授权验证
              </Button>
            ) : (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="license-readonly"
                style={{ display: "block", marginTop: 12 }}>
                当前账号只读：更新授权需要 system:license:update 权限。
              </Typography.Text>
            )}
          </div>
        </div>
      )}
      {canUpdate && (
        <Modal open={verifyOpen} onCancel={() => setVerifyOpen(false)} footer={null}
          // MS 实测弹窗宽 720（1440 档 .el-dialog 宽 50%），无标题、右上角关闭
          width={720} title={null} centered destroyOnHidden>
          <div data-testid="license-editor" style={{ paddingTop: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <span aria-hidden="true" style={{ color: "var(--tp-func-error)" }}>*</span>
              <span style={{ color: "var(--tp-text-1)" }}>License</span>
              <Upload accept=".lic,.json,.txt" maxCount={1} showUploadList={false}
                beforeUpload={(file) => { onPickFile(file as unknown as File); return false; }}>
                <Button icon={<UploadOutlined />} data-testid="license-upload">点击上传</Button>
              </Upload>
            </div>
            <Input.TextArea
              data-testid="license-input"
              placeholder="License Code"
              value={code}
              onChange={(e) => { setCode(e.target.value); setCheckResult(null); setCheckErr(null); }}
              autoSize={{ minRows: 7, maxRows: 12 }}
              maxLength={TEXT_LIMIT}
            />
            <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block", marginTop: 6 }}>
              粘贴授权文本（原始 JSON 或 Base64(JSON)），或点击上传。校验只检查结构与有效期、不落库；
              保存由后端整批校验，非法时整批拒绝。
            </Typography.Text>
            {checkErr && <Alert type="error" showIcon style={{ marginTop: 12 }}
              data-testid="license-validate-error" message={checkErr} />}
            {checkResult && (
              <Alert
                style={{ marginTop: 12 }}
                type={checkResult.valid ? "success" : "error"}
                showIcon
                data-testid="license-validate-result"
                message={checkResult.valid
                  ? "授权码校验通过（尚未保存）"
                  : "授权码校验未通过"}
                description={(
                  <div>
                    {checkResult.errors.length > 0 && (
                      <div data-testid="license-validate-errors">{checkResult.errors.join("；")}</div>
                    )}
                    <div>
                      版本：{checkResult.edition ?? "—"} · 主体：{checkResult.corporation ?? "—"}
                      {" "}· 到期：{checkResult.expires_at ?? "无（不设到期）"}
                      {checkResult.expired ? "（已过期）" : ""}
                    </div>
                  </div>
                )}
              />
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
              <Button loading={checking} data-testid="license-validate"
                onClick={() => void validate()}>校验</Button>
              <Button type="link" danger loading={resetting} data-testid="license-reset"
                onClick={reset} style={{ paddingInline: 4 }}>恢复社区版</Button>
              <span style={{ flex: 1 }} />
              <Button data-testid="license-cancel" onClick={() => setVerifyOpen(false)}>取消</Button>
              <Button type="primary" loading={saving} data-testid="license-save"
                onClick={() => void save()}>确定</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
