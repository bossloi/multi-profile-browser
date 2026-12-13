import { useCallback, useEffect, useMemo, useState } from 'react'
import { App as AntApp, Badge, Button, Dropdown, Input, Layout, Select, Space, Table, Tag, Tooltip, Typography } from 'antd'
import {
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ExportOutlined,
  ImportOutlined,
  MoreOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  SettingOutlined,
  StopOutlined
} from '@ant-design/icons'
import type { Profile, RunningInfo } from '../../shared/types'
import ProfileForm from './ProfileForm'
import SettingsDrawer from './SettingsDrawer'
import { askPassphrase } from './passphrase'
import { cleanError } from './util'

const { Header, Content } = Layout

function proxyLabel(p: Profile): string {
  if (p.proxy.type === 'none') return 'Không'
  return `${p.proxy.type.toUpperCase()} ${p.proxy.host}:${p.proxy.port}`
}

function formatTime(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString('vi-VN') : '—'
}

function IdentityTip({ r }: { r: RunningInfo }) {
  const i = r.identity
  const geo = i.geolocation === 'block' ? 'chặn' : i.geolocation ? `${i.geolocation.latitude.toFixed(2)}, ${i.geolocation.longitude.toFixed(2)}` : 'theo máy'
  return (
    <div style={{ fontSize: 12 }}>
      {i.exitIp && <div>IP ra ngoài: {i.exitIp}</div>}
      <div>Múi giờ: {i.timezone ?? 'theo máy'}</div>
      <div>Ngôn ngữ: {i.language ?? 'theo máy'}</div>
      <div>Vị trí: {geo}</div>
      <div>
        Bảo vệ vân tay:{' '}
        {i.fingerprint
          ? [i.fingerprint.canvas && 'Canvas', i.fingerprint.webgl && 'WebGL', i.fingerprint.audio && 'Audio', i.fingerprint.hardware && 'CPU/RAM']
              .filter(Boolean)
              .join(', ')
          : 'tắt'}
      </div>
      {i.warning && <div style={{ color: '#ffb4a9' }}>⚠ {i.warning}</div>}
      <div style={{ opacity: 0.7, marginTop: 4, wordBreak: 'break-all' }}>CDP: {r.wsEndpoint}</div>
    </div>
  )
}

export default function App() {
  const { message, modal } = AntApp.useApp()
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [running, setRunning] = useState<RunningInfo[]>([])
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [search, setSearch] = useState('')
  const [group, setGroup] = useState<string | undefined>()
  const [editing, setEditing] = useState<Profile | 'new' | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const reload = useCallback(async () => {
    setProfiles(await window.mpb.listProfiles())
    setRunning(await window.mpb.listRunning())
  }, [])

  useEffect(() => {
    reload()
    const offRun = window.mpb.onRunningChanged(setRunning)
    const offProf = window.mpb.onProfilesChanged(reload)
    return () => {
      offRun()
      offProf()
    }
  }, [reload])

  const runningMap = useMemo(() => new Map(running.map((r) => [r.profileId, r])), [running])
  const groups = useMemo(() => [...new Set(profiles.map((p) => p.group).filter(Boolean))].sort(), [profiles])
  const shown = profiles.filter(
    (p) =>
      (!group || p.group === group) &&
      (!search || (p.name + ' ' + p.notes).toLowerCase().includes(search.toLowerCase()))
  )

  const act = async (id: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy((b) => ({ ...b, [id]: true }))
    try {
      await fn()
      if (ok) message.success(ok)
    } catch (e) {
      message.error(cleanError(e))
    } finally {
      setBusy((b) => ({ ...b, [id]: false }))
      reload()
    }
  }

  const onDelete = (p: Profile) =>
    modal.confirm({
      title: `Xóa profile "${p.name}"?`,
      content: 'Toàn bộ dữ liệu trình duyệt (cookie, lịch sử, tiện ích) của profile này sẽ bị xóa vĩnh viễn.',
      okText: 'Xóa',
      okButtonProps: { danger: true },
      cancelText: 'Hủy',
      onOk: () => act(p.id, () => window.mpb.deleteProfile(p.id), 'Đã xóa profile')
    })

  const onExport = async (p: Profile) => {
    const pass = await askPassphrase(modal, message, 'Xuất phiên đăng nhập', true)
    if (!pass) return
    act(p.id, async () => {
      const r = await window.mpb.exportSession(p.id, pass)
      if (r) message.success(`Đã xuất ${r.count} cookie ra ${r.path}`)
    })
  }

  const onImport = async (p: Profile) => {
    const pass = await askPassphrase(modal, message, 'Nhập phiên đăng nhập', false)
    if (!pass) return
    act(p.id, async () => {
      const r = await window.mpb.importSession(p.id, pass)
      if (r) message.success(`Đã nhập ${r.count} cookie`)
    })
  }

  return (
    <Layout style={{ height: '100vh' }}>
      <Header style={{ background: '#fff', display: 'flex', alignItems: 'center', gap: 12, borderBottom: '1px solid #eee' }}>
        <Typography.Title level={4} style={{ margin: 0, flex: 1 }}>
          Multi Profile Browser
        </Typography.Title>
        <Badge count={running.length} color="green" title="Đang mở">
          <Tag>Đang mở</Tag>
        </Badge>
        <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>
          Cài đặt
        </Button>
      </Header>
      <Content style={{ padding: 16, overflow: 'auto' }}>
        <Space style={{ marginBottom: 12 }} wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
            Tạo profile
          </Button>
          <Input.Search
            allowClear
            placeholder="Tìm theo tên, ghi chú"
            style={{ width: 260 }}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            allowClear
            placeholder="Nhóm"
            style={{ width: 180 }}
            value={group}
            onChange={setGroup}
            options={groups.map((g) => ({ value: g, label: g }))}
          />
        </Space>
        <Table<Profile>
          rowKey="id"
          size="middle"
          dataSource={shown}
          pagination={{ pageSize: 50, hideOnSinglePage: true }}
          locale={{ emptyText: 'Chưa có profile nào. Bấm "Tạo profile" để bắt đầu.' }}
          columns={[
            {
              title: 'Tên',
              dataIndex: 'name',
              sorter: (a, b) => a.name.localeCompare(b.name),
              render: (name: string, p) => (
                <Space direction="vertical" size={0}>
                  <Typography.Text strong>{name}</Typography.Text>
                  {p.notes && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{p.notes}</Typography.Text>}
                </Space>
              )
            },
            { title: 'Nhóm', dataIndex: 'group', width: 140, render: (g: string) => (g ? <Tag>{g}</Tag> : '—') },
            { title: 'Proxy', width: 230, render: (_, p) => proxyLabel(p) },
            {
              title: 'Trạng thái',
              width: 150,
              render: (_, p) => {
                const r = runningMap.get(p.id)
                return r ? (
                  <Tooltip title={<IdentityTip r={r} />}>
                    <Badge status={r.identity.warning ? 'warning' : 'processing'} text={`Đang mở · cổng ${r.debugPort}`} />
                  </Tooltip>
                ) : (
                  <Badge status="default" text="Đã đóng" />
                )
              }
            },
            {
              title: 'Mở lần cuối',
              dataIndex: 'lastOpenedAt',
              width: 170,
              sorter: (a, b) => (a.lastOpenedAt ?? 0) - (b.lastOpenedAt ?? 0),
              render: formatTime
            },
            {
              title: '',
              width: 170,
              render: (_, p) => {
                const isRunning = runningMap.has(p.id)
                return (
                  <Space>
                    {isRunning ? (
                      <Button danger icon={<StopOutlined />} loading={busy[p.id]} onClick={() => act(p.id, () => window.mpb.stopProfile(p.id))}>
                        Đóng
                      </Button>
                    ) : (
                      <Button type="primary" icon={<PlayCircleOutlined />} loading={busy[p.id]} onClick={() => act(p.id, () => window.mpb.startProfile(p.id))}>
                        Mở
                      </Button>
                    )}
                    <Dropdown
                      trigger={['click']}
                      menu={{
                        items: [
                          { key: 'edit', icon: <EditOutlined />, label: 'Sửa', onClick: () => setEditing(p) },
                          { key: 'dup', icon: <CopyOutlined />, label: 'Nhân bản', onClick: () => act(p.id, () => window.mpb.duplicateProfile(p.id), 'Đã nhân bản') },
                          { type: 'divider' },
                          { key: 'export', icon: <ExportOutlined />, label: 'Xuất phiên (mã hóa)', onClick: () => onExport(p) },
                          { key: 'import', icon: <ImportOutlined />, label: 'Nhập phiên', onClick: () => onImport(p) },
                          { type: 'divider' },
                          { key: 'del', icon: <DeleteOutlined />, label: 'Xóa', danger: true, onClick: () => onDelete(p) }
                        ]
                      }}
                    >
                      <Button icon={<MoreOutlined />} />
                    </Dropdown>
                  </Space>
                )
              }
            }
          ]}
        />
      </Content>
      {editing && (
        <ProfileForm
          profile={editing === 'new' ? null : editing}
          groups={groups}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            reload()
          }}
        />
      )}
      <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </Layout>
  )
}
