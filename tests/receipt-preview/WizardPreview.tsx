import {BrowserRouter,Routes,Route} from 'react-router-dom';
import ProductionGroupOrderWizard from '../../pages/ProductionGroupOrderWizard';
import CompanionOperationLayout from '../../components/worker/CompanionOperationLayout';

export default function WizardPreview() {
  return <BrowserRouter>
    <CompanionOperationLayout>
      <Routes>
        <Route path="/production_group_orders/:id" element={<ProductionGroupOrderWizard/>}/>
        <Route path="*" element={<ProductionGroupOrderWizard/>}/>
      </Routes>
    </CompanionOperationLayout>
  </BrowserRouter>;
}
