import { createRoot } from 'react-dom/client';
import { App, ConfigProvider } from 'antd';
import 'antd/dist/reset.css';
import '../../index.css';
import ProductionReceiptBoard from '../../components/production/ProductionReceiptBoard';

createRoot(document.getElementById('root')!).render(
  <ConfigProvider direction="rtl"><App>
    <ProductionReceiptBoard orderIds={['quality-desktop']} taskId="packing" direction="incoming"/>
  </App></ConfigProvider>,
);
