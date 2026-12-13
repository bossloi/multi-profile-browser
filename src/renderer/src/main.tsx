import { createRoot } from 'react-dom/client'
import { App as AntApp, ConfigProvider } from 'antd'
import viVN from 'antd/locale/vi_VN'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <ConfigProvider locale={viVN} theme={{ token: { colorPrimary: '#1f6feb', borderRadius: 6 } }}>
    <AntApp>
      <App />
    </AntApp>
  </ConfigProvider>
)
