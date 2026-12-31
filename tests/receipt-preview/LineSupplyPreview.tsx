import { createRoot } from 'react-dom/client';
import { App, ConfigProvider } from 'antd';
import 'antd/dist/reset.css';
import '../../index.css';
import { OrderSupplyDetails, OrderSupplyPanel } from '../../components/production/LineSupplyPlan';

createRoot(document.getElementById('root')!).render(
  <ConfigProvider direction="rtl">
    <App style={{ height: '100%', overflow: 'auto', padding: 12 }}>
      {location.search==='?detail' ? <OrderSupplyDetails orderId="order-new"/> : <OrderSupplyPanel orderIds={['order-new']} />}
    </App>
  </ConfigProvider>
);
