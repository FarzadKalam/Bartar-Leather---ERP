import { createRoot } from 'react-dom/client';
import { App, ConfigProvider } from 'antd';
import 'antd/dist/reset.css';
import '../../index.css';
import { OrderSupplyDetails, OrderSupplyPanel } from '../../components/production/LineSupplyPlan';

const oldOrder = {
  id: 'legacy-1431', system_code: 'MFG-2611-1431', status: 'in_progress',
  production_stages_draft: [{ name: 'برش لیزر' }],
  grid_materials: [{ header: { selected_product_id: 'pad', selected_product_name: 'قدک ۱۵۰۰' } }],
  production_moves: [{
    client_key: 'group:row', product_id: 'pad', to_shelf_id: 'laser',
    target_bundle_id: 'old-pad', quantity: 1340000, unit: 'میلیمتر مربع',
  }],
};

function Preview() {
  if (location.search === '?detail') return <OrderSupplyDetails orderId="order-new"/>;
  if (location.search === '?legacy') return <OrderSupplyPanel orderIds={[oldOrder.id]} orders={[oldOrder]}/>;
  if (location.search === '?mixed')
    return <OrderSupplyPanel orderIds={[oldOrder.id,'order-new']} orders={[oldOrder]}/>;
  return <OrderSupplyPanel orderIds={['order-new']} />;
}

createRoot(document.getElementById('root')!).render(
  <ConfigProvider direction="rtl">
    <App style={{ height: '100%', overflow: 'auto', padding: 12 }}>
      <Preview/>
    </App>
  </ConfigProvider>
);
