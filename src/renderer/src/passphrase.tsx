import { Input, Typography } from 'antd'
import type { HookAPI } from 'antd/es/modal/useModal'
import type { MessageInstance } from 'antd/es/message/interface'

/** Prompts for a passphrase; resolves null if cancelled. */
export function askPassphrase(
  modal: HookAPI,
  message: MessageInstance,
  title: string,
  confirm: boolean
): Promise<string | null> {
  return new Promise((resolve) => {
    let pass = ''
    let pass2 = ''
    modal.confirm({
      title,
      icon: null,
      okText: 'Tiếp tục',
      cancelText: 'Hủy',
      content: (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          <Typography.Text type="secondary">
            {confirm
              ? 'Tệp phiên chứa cookie đăng nhập và được mã hóa AES-256-GCM bằng mật khẩu này. Hãy giữ kỹ mật khẩu, mất là không mở được.'
              : 'Nhập mật khẩu đã dùng khi xuất tệp phiên.'}
          </Typography.Text>
          <Input.Password placeholder="Mật khẩu" onChange={(e) => (pass = e.target.value)} />
          {confirm && <Input.Password placeholder="Nhập lại mật khẩu" onChange={(e) => (pass2 = e.target.value)} />}
        </div>
      ),
      onOk: () => {
        // Rejecting keeps the dialog open so the user can fix the input.
        const err = pass.length < 6 ? 'Mật khẩu cần ít nhất 6 ký tự' : confirm && pass !== pass2 ? 'Mật khẩu nhập lại không khớp' : ''
        if (err) {
          message.error(err)
          return Promise.reject(new Error(err))
        }
        resolve(pass)
        return undefined
      },
      onCancel: () => resolve(null)
    })
  })
}
