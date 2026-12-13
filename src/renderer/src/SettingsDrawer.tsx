import { useEffect, useState } from 'react'
import { Alert, App as AntApp, AutoComplete, Button, Drawer, Form, Input, InputNumber, Space, Switch, Typography } from 'antd'
import type { AppSettings } from '../../shared/types'
import { cleanError } from './util'

type Loaded = AppSettings & { detectedBrowsers: string[]; apiError: string }

export default function SettingsDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp()
  const [form] = Form.useForm<AppSettings>()
  const [data, setData] = useState<Loaded | null>(null)

  const load = async () => {
    const s = await window.mpb.getSettings()
    setData(s)
    form.setFieldsValue(s)
  }

  useEffect(() => {
    if (open) load()
  }, [open])

  const save = async () => {
    try {
      const v = await form.validateFields()
      await window.mpb.saveSettings({ browserPath: v.browserPath ?? '', apiEnabled: v.apiEnabled, apiPort: v.apiPort })
      message.success('Đã lưu cài đặt')
      load()
    } catch (e) {
      message.error(cleanError(e))
    }
  }

  const apiKey = Form.useWatch('apiKey', form)
  const apiPort = Form.useWatch('apiPort', form)

  return (
    <Drawer title="Cài đặt" width={520} open={open} onClose={onClose} extra={<Button type="primary" onClick={save}>Lưu</Button>}>
      <Form form={form} layout="vertical">
        <Form.Item
          name="browserPath"
          label="Trình duyệt Chromium"
          extra={data?.detectedBrowsers.length ? 'Để trống để dùng trình duyệt tìm thấy đầu tiên.' : 'Không tìm thấy Chrome/Edge trên máy, hãy chọn tệp chrome.exe.'}
        >
          <AutoComplete
            options={data?.detectedBrowsers.map((b) => ({ value: b }))}
            placeholder={data?.detectedBrowsers[0] ?? 'C:\\...\\chrome.exe'}
          />
        </Form.Item>
        <Button
          style={{ marginTop: -12, marginBottom: 16 }}
          onClick={async () => {
            const p = await window.mpb.pickBrowserPath()
            if (p) form.setFieldValue('browserPath', p)
          }}
        >
          Chọn tệp…
        </Button>

        <Typography.Title level={5}>API cục bộ</Typography.Title>
        {data?.apiError && <Alert type="error" showIcon message={data.apiError} style={{ marginBottom: 12 }} />}
        <Space align="start">
          <Form.Item name="apiEnabled" label="Bật API" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="apiPort" label="Cổng">
            <InputNumber min={1024} max={65535} />
          </Form.Item>
        </Space>
        <Form.Item name="apiKey" label="API key">
          <Input.Password
            readOnly
            addonAfter={
              <a
                onClick={async () => {
                  const k = await window.mpb.regenerateApiKey()
                  form.setFieldValue('apiKey', k)
                  message.success('Đã tạo API key mới')
                }}
              >
                Tạo lại
              </a>
            }
          />
        </Form.Item>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          Ví dụ mở profile rồi điều khiển bằng Playwright:
        </Typography.Paragraph>
        <Typography.Paragraph copyable code style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>
          {`curl -X POST -H "x-api-key: ${apiKey ?? ''}" http://127.0.0.1:${apiPort ?? ''}/api/profiles/<id>/start
// trả về wsEndpoint, rồi:
const browser = await chromium.connectOverCDP(wsEndpoint)`}
        </Typography.Paragraph>
      </Form>
    </Drawer>
  )
}
