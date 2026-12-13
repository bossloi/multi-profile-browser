import { useState } from 'react'
import { App as AntApp, AutoComplete, Button, Checkbox, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Typography } from 'antd'
import { DEFAULT_IDENTITY, type IdentitySettings, type Profile, type ProfileInput, type ProxyConfig } from '../../shared/types'
import { cleanError } from './util'

interface Props {
  profile: Profile | null
  groups: string[]
  onClose: () => void
  onSaved: () => void
}

interface FormValues {
  name: string
  group: string
  notes: string
  startUrl: string
  proxyType: ProxyConfig['type']
  proxyHost?: string
  proxyPort?: number
  proxyUser?: string
  proxyPass?: string
  proxyPaste?: string
  timezone: string
  language: string
  geolocation: IdentitySettings['geolocation']
  fpCanvas: boolean
  fpWebgl: boolean
  fpAudio: boolean
  fpHardware: boolean
}

const TIMEZONES: string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []
const LANGUAGES = [
  'vi-VN', 'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-SG', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW', 'th-TH', 'id-ID',
  'ms-MY', 'fr-FR', 'de-DE', 'es-ES', 'es-MX', 'pt-BR', 'it-IT', 'nl-NL', 'pl-PL', 'ru-RU', 'tr-TR'
]

function toProxy(v: FormValues): ProxyConfig {
  if (v.proxyType === 'none') return { type: 'none' }
  return { type: v.proxyType, host: v.proxyHost, port: v.proxyPort, username: v.proxyUser, password: v.proxyPass }
}

/** Accepts "host:port:user:pass" or "socks5://user:pass@host:port". */
function parsePaste(s: string): Partial<FormValues> | null {
  const str = s.trim()
  const m = str.match(/^(https?|socks5h?):\/\/(?:([^:@]*)(?::([^@]*))?@)?([^:/]+):(\d+)/i)
  if (m) {
    return {
      proxyType: m[1].toLowerCase().startsWith('socks') ? 'socks5' : 'http',
      proxyUser: m[2] ? decodeURIComponent(m[2]) : undefined,
      proxyPass: m[3] ? decodeURIComponent(m[3]) : undefined,
      proxyHost: m[4],
      proxyPort: Number(m[5])
    }
  }
  const parts = str.split(':')
  if (parts.length >= 2 && /^\d+$/.test(parts[1])) {
    return { proxyHost: parts[0], proxyPort: Number(parts[1]), proxyUser: parts[2], proxyPass: parts[3] }
  }
  return null
}

export default function ProfileForm({ profile, groups, onClose, onSaved }: Props) {
  const { message } = AntApp.useApp()
  const [form] = Form.useForm<FormValues>()
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string>('')
  const proxyType = Form.useWatch('proxyType', form)

  const initial: FormValues = {
    name: profile?.name ?? '',
    group: profile?.group ?? '',
    notes: profile?.notes ?? '',
    startUrl: profile?.startUrl ?? '',
    proxyType: profile?.proxy.type ?? 'none',
    proxyHost: profile?.proxy.host,
    proxyPort: profile?.proxy.port,
    proxyUser: profile?.proxy.username,
    proxyPass: profile?.proxy.password,
    timezone: (profile?.identity ?? DEFAULT_IDENTITY).timezone,
    language: (profile?.identity ?? DEFAULT_IDENTITY).language,
    geolocation: (profile?.identity ?? DEFAULT_IDENTITY).geolocation,
    fpCanvas: (profile?.identity ?? DEFAULT_IDENTITY).fingerprint.canvas,
    fpWebgl: (profile?.identity ?? DEFAULT_IDENTITY).fingerprint.webgl,
    fpAudio: (profile?.identity ?? DEFAULT_IDENTITY).fingerprint.audio,
    fpHardware: (profile?.identity ?? DEFAULT_IDENTITY).fingerprint.hardware
  }
  const [newSeed, setNewSeed] = useState(false)

  const save = async () => {
    const v = await form.validateFields()
    const input: ProfileInput = { name: v.name, group: v.group ?? '', notes: v.notes ?? '', startUrl: v.startUrl ?? '', proxy: toProxy(v),
      identity: {
        timezone: v.timezone,
        language: v.language,
        geolocation: v.geolocation,
        fingerprint: { canvas: v.fpCanvas, webgl: v.fpWebgl, audio: v.fpAudio, hardware: v.fpHardware },
        ...(newSeed ? { seed: 0 } : {})
      }
    }
    setSaving(true)
    try {
      if (profile) await window.mpb.updateProfile(profile.id, input)
      else await window.mpb.createProfile(input)
      message.success(profile ? 'Đã lưu' : 'Đã tạo profile')
      onSaved()
    } catch (e) {
      message.error(cleanError(e))
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
    setTesting(true)
    setTestResult('')
    try {
      const r = await window.mpb.testProxy(toProxy(form.getFieldsValue()))
      setTestResult(
        r.ok
          ? `✔ IP ${r.ip}${r.city || r.country ? ` · ${[r.city, r.country].filter(Boolean).join(', ')}` : ''}${r.timezone ? ` · ${r.timezone}` : ''} (${r.ms} ms)`
          : `✘ Lỗi: ${r.error}`
      )
    } finally {
      setTesting(false)
    }
  }

  return (
    <Modal
      open
      width={640}
      title={profile ? `Sửa profile: ${profile.name}` : 'Tạo profile mới'}
      onCancel={onClose}
      onOk={save}
      okText={profile ? 'Lưu' : 'Tạo'}
      cancelText="Hủy"
      confirmLoading={saving}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" initialValues={initial}>
        <Row gutter={12}>
          <Col span={14}>
            <Form.Item name="name" label="Tên profile" rules={[{ required: true, whitespace: true, message: 'Nhập tên' }]}>
              <Input autoFocus placeholder="VD: Facebook bán hàng 01" />
            </Form.Item>
          </Col>
          <Col span={10}>
            <Form.Item name="group" label="Nhóm">
              <AutoComplete options={groups.map((g) => ({ value: g }))} placeholder="Không bắt buộc" />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="startUrl" label="Trang mở đầu" rules={[{ type: 'url', message: 'URL không hợp lệ' }]}>
          <Input placeholder="https://..." />
        </Form.Item>
        <Form.Item name="notes" label="Ghi chú">
          <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
        </Form.Item>

        <Typography.Title level={5}>Proxy</Typography.Title>
        <Row gutter={12}>
          <Col span={8}>
            <Form.Item name="proxyType" label="Loại">
              <Select
                options={[
                  { value: 'none', label: 'Không dùng proxy' },
                  { value: 'http', label: 'HTTP / HTTPS' },
                  { value: 'socks5', label: 'SOCKS5' }
                ]}
              />
            </Form.Item>
          </Col>
          {proxyType !== 'none' && (
            <Col span={16}>
              <Form.Item name="proxyPaste" label="Dán nhanh" tooltip="host:port:user:pass hoặc socks5://user:pass@host:port">
                <Input
                  placeholder="host:port:user:pass"
                  onChange={(e) => {
                    const parsed = parsePaste(e.target.value)
                    if (parsed) form.setFieldsValue(parsed)
                  }}
                />
              </Form.Item>
            </Col>
          )}
        </Row>
        {proxyType !== 'none' && (
          <>
            <Row gutter={12}>
              <Col span={16}>
                <Form.Item name="proxyHost" label="Host" rules={[{ required: true, message: 'Nhập host' }]}>
                  <Input />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item name="proxyPort" label="Cổng" rules={[{ required: true, message: 'Nhập cổng' }]}>
                  <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item name="proxyUser" label="Tài khoản">
                  <Input autoComplete="off" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="proxyPass" label="Mật khẩu" tooltip="Được mã hóa bằng Windows DPAPI khi lưu">
                  <Input.Password autoComplete="new-password" />
                </Form.Item>
              </Col>
            </Row>
            <Space>
              <Button onClick={test} loading={testing}>
                Kiểm tra proxy
              </Button>
              <Typography.Text>{testResult}</Typography.Text>
            </Space>
          </>
        )}

        <Typography.Title level={5} style={{ marginTop: 16 }}>
          Nhận dạng (chống phát hiện)
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: -4 }}>
          "Theo IP proxy" tự đặt múi giờ, ngôn ngữ và vị trí khớp với nơi đặt proxy để profile không lộ sự lệch giữa IP và cấu hình máy.
        </Typography.Paragraph>
        <Row gutter={12}>
          <Col span={9}>
            <Form.Item name="timezone" label="Múi giờ">
              <Select
                showSearch
                options={[
                  { value: 'auto', label: 'Theo IP proxy' },
                  { value: 'system', label: 'Theo máy' },
                  ...TIMEZONES.map((t) => ({ value: t, label: t }))
                ]}
              />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item name="language" label="Ngôn ngữ">
              <Select
                showSearch
                options={[
                  { value: 'auto', label: 'Theo IP proxy' },
                  { value: 'system', label: 'Theo máy' },
                  ...LANGUAGES.map((l) => ({ value: l, label: l }))
                ]}
              />
            </Form.Item>
          </Col>
          <Col span={7}>
            <Form.Item name="geolocation" label="Vị trí (GPS)">
              <Select
                options={[
                  { value: 'auto', label: 'Theo IP proxy' },
                  { value: 'block', label: 'Chặn' },
                  { value: 'system', label: 'Theo máy' }
                ]}
              />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item label="Bảo vệ vân tay" style={{ marginBottom: 8 }} tooltip="Thêm nhiễu nhỏ, cố định theo profile, để các profile trên cùng máy không có cùng vân tay">
          <Space wrap>
            <Form.Item name="fpCanvas" valuePropName="checked" noStyle>
              <Checkbox>Canvas</Checkbox>
            </Form.Item>
            <Form.Item name="fpWebgl" valuePropName="checked" noStyle>
              <Checkbox>WebGL (ẩn tên GPU)</Checkbox>
            </Form.Item>
            <Form.Item name="fpAudio" valuePropName="checked" noStyle>
              <Checkbox>Audio</Checkbox>
            </Form.Item>
            <Form.Item name="fpHardware" valuePropName="checked" noStyle>
              <Checkbox>CPU / RAM</Checkbox>
            </Form.Item>
          </Space>
        </Form.Item>
        {profile && (
          <Checkbox checked={newSeed} onChange={(e) => setNewSeed(e.target.checked)}>
            Tạo vân tay mới khi lưu
          </Checkbox>
        )}
      </Form>
    </Modal>
  )
}
