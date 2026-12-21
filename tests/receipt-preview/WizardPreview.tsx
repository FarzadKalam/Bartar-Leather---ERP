import {BrowserRouter,Routes,Route} from 'react-router-dom';
import ProductionGroupOrderWizard from '../../pages/ProductionGroupOrderWizard';
import CompanionOperationLayout from '../../components/worker/CompanionOperationLayout';
import WorkerPreview from './WorkerPreview';

export default function WizardPreview() {
  return <BrowserRouter>
    <Routes>
      <Route path="/work" element={<WorkerPreview/>}/>
      <Route path="/production_group_orders/:id" element={<CompanionOperationLayout><ProductionGroupOrderWizard/></CompanionOperationLayout>}/>
      <Route path="*" element={<CompanionOperationLayout><ProductionGroupOrderWizard/></CompanionOperationLayout>}/>
    </Routes>
  </BrowserRouter>;
}
