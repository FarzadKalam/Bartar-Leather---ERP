import { createRoot } from 'react-dom/client';
import { App, ConfigProvider } from 'antd';
import 'antd/dist/reset.css';
import '../../index.css';
import ReportsPage from '../../pages/ReportsPage';

createRoot(document.getElementById('root')!).render(
  <ConfigProvider direction="rtl">
    <App style={{ height: '100%', overflow: 'auto' }}>
      <ReportsPage />
    </App>
  </ConfigProvider>
);
