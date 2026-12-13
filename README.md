# Multi Profile Browser

Ứng dụng desktop (Electron + React + TypeScript) quản lý nhiều profile trình duyệt Chromium tách biệt, mỗi profile có proxy riêng, và mở API cục bộ để điều khiển bằng Playwright/Puppeteer. Ưu tiên Windows, chạy được cả macOS/Linux.

## Tính năng (MVP)

- **Profile tách biệt:** mỗi profile là một tiến trình Chromium với thư mục dữ liệu riêng (`--user-data-dir`), nên cookie, localStorage, lịch sử, tiện ích không lẫn nhau. Đóng mở lại vẫn giữ đăng nhập.
- **Proxy riêng từng profile:** HTTP/HTTPS hoặc SOCKS5, có tài khoản/mật khẩu. Ứng dụng chạy một proxy chuyển tiếp cục bộ cho mỗi profile (Chromium không nhận mật khẩu proxy qua dòng lệnh và không hỗ trợ SOCKS5 có mật khẩu). WebRTC bị giữ trong proxy để không lộ IP thật. Có nút **Kiểm tra proxy** hiện IP ra ngoài.
- **Lưu trữ mã hóa:** danh sách profile nằm trong SQLite (`sql.js`, không cần build native). Mật khẩu proxy được mã hóa bằng Electron `safeStorage` (Windows DPAPI / macOS Keychain).
- **Xuất/nhập phiên đăng nhập:** xuất cookie của profile ra tệp `.mpbsession` mã hóa AES-256-GCM (khóa sinh từ mật khẩu bằng scrypt), nhập lại vào profile khác hoặc máy khác.
- **API REST cục bộ + CDP:** `http://127.0.0.1:35400`, xác thực bằng API key (xem trong Cài đặt). Mở profile trả về `wsEndpoint` để `chromium.connectOverCDP()`.
- **Nhận dạng khớp proxy:** múi giờ, ngôn ngữ (cả `navigator.language`, `Intl` và header `Accept-Language`) và vị trí GPS tự đặt theo IP ra ngoài của proxy (tra qua ipwho.is / ipinfo.io, đi qua chính proxy đó). Có thể chọn cố định hoặc theo máy. Nếu không tra được vị trí thì chặn GPS và báo cảnh báo.
- **Bảo vệ vân tay theo profile:** nhiễu nhỏ cho Canvas, WebGL `readPixels` và Audio, ẩn tên GPU thật, số nhân CPU/RAM báo ra giá trị phổ biến. Nhiễu sinh từ "hạt giống" riêng của từng profile: ổn định trong profile, khác giữa các profile. Có thể bật/tắt từng mục và tạo vân tay mới.
- Các thiết lập trên áp dụng qua CDP cho mọi tab, iframe và worker trước khi script của trang chạy.
- Nhóm, ghi chú, trang mở đầu, tìm kiếm, nhân bản profile (bản sao có vân tay riêng).

Giới hạn: lớp bảo vệ vân tay tương tự Brave, không che giấu việc API đã bị chỉnh sửa, nên các hệ thống chống gian lận mạnh vẫn có thể nhận ra. Không có kỹ thuật nhắm riêng vào Cloudflare/Akamai hay giải CAPTCHA. Đồng bộ nhóm, chia sẻ profile, automation không cần code để giai đoạn 2.

## Chạy thử

Cần Node.js 22+ và Chrome/Edge/Chromium đã cài trên máy (ứng dụng tự tìm; có thể chọn đường dẫn khác trong Cài đặt).

```bash
npm install
npm run dev        # chạy chế độ phát triển
npm test           # unit test + test tích hợp với Chromium thật
npm run dist:win   # đóng gói bộ cài Windows (NSIS) vào dist/
```

Test tích hợp tự bỏ qua nếu không tìm thấy Chromium; đặt `MPB_BROWSER=<đường dẫn>` để chỉ định.

## API cục bộ

Mọi request gửi kèm header `x-api-key: <key>` (hoặc `?key=`). Chỉ lắng nghe trên `127.0.0.1`.

| Method | Đường dẫn | Mô tả |
|---|---|---|
| GET | `/api/profiles` | Danh sách profile kèm trạng thái đang mở |
| POST | `/api/profiles` | Tạo profile: `{ name, group?, notes?, startUrl?, proxy? \| proxyString? }` |
| GET | `/api/profiles/:id` | Chi tiết một profile |
| PATCH | `/api/profiles/:id` | Sửa profile |
| DELETE | `/api/profiles/:id` | Xóa profile và toàn bộ dữ liệu trình duyệt |
| POST | `/api/profiles/:id/start` | Mở profile: `{ headless?, args? }` → `{ pid, debugPort, wsEndpoint }` |
| POST | `/api/profiles/:id/stop` | Đóng profile |
| GET | `/api/running` | Các profile đang mở |
| POST | `/api/proxy/test` | Kiểm tra proxy: `{ proxyString }` |

`proxyString` nhận dạng `host:port:user:pass` hoặc `socks5://user:pass@host:port`. Mật khẩu proxy không bao giờ trả về qua API (hiện `***`).

Ví dụ Playwright: [`examples/playwright-connect.mjs`](examples/playwright-connect.mjs).

```js
const { wsEndpoint } = await (await fetch(`http://127.0.0.1:35400/api/profiles/${id}/start`, {
  method: 'POST', headers: { 'x-api-key': KEY }
})).json()
const browser = await chromium.connectOverCDP(wsEndpoint)
```

## Cấu trúc

```
src/main/         tiến trình chính Electron
  store.ts          SQLite: profile + cài đặt
  browserManager.ts mở/đóng Chromium cho từng profile, cổng CDP
  proxyForwarder.ts proxy chuyển tiếp cục bộ (HTTP/SOCKS5 có xác thực)
  sessionVault.ts   xuất/nhập cookie mã hóa
  identity.ts       múi giờ/ngôn ngữ/vị trí theo proxy, áp dụng qua CDP
  fingerprintScript.ts  script bảo vệ vân tay chèn vào trang
  geo.ts            tra vị trí IP qua proxy
  api.ts            API REST (Hono)
src/preload/      cầu nối IPC an toàn (contextIsolation)
src/renderer/     giao diện React + Ant Design
tests/            vitest (có test tích hợp với Chromium thật)
```

Dữ liệu nằm trong thư mục userData của Electron (Windows: `%APPDATA%\multi-profile-browser`): `profiles.db` và `profiles/<id>/`.
