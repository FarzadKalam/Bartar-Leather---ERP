import {BrowserRouter,Routes,Route} from 'react-router-dom';
import ProductionGroupOrderWizard from '../../pages/ProductionGroupOrderWizard';
import '../../components/worker/worker.css';
export default function WizardPreview(){return <BrowserRouter><div dir="rtl" className="companion-operation"><Routes><Route path="/production_group_orders/:id" element={<ProductionGroupOrderWizard/>}/><Route path="*" element={<ProductionGroupOrderWizard/>}/></Routes></div></BrowserRouter>}
