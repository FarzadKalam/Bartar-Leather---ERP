import {receiptSupplyGateway} from '../../utils/stageSupply';
import { useState } from 'react';
import { BrowserRouter, useInRouterContext } from 'react-router-dom';
import { Alert, Button, Select } from 'antd';
import WorkerPortalView, { type WorkerGateway } from '../../components/worker/WorkerPortalView';
import { api, setActor } from './client';
import { receiptError } from '../../utils/productionReceipts';
import { workerHomeGateway } from '../../utils/workerHomeData';

const deliveryPreview=new URLSearchParams(location.search).has('delivery');
const gateway: WorkerGateway = {
  home:new URLSearchParams(location.search).has('homePreview')?workerHomeGateway('preview'):undefined,
  receiptSupply:deliveryPreview?receiptSupplyGateway:undefined,
  async submitBatch(commands,operation){const r=await api('rpc',{name:'production_receipt_batch',args:{commands,operation}});if(r.error)throw receiptError(r.error);},
  async loadHistory(page) {const r=await api('rpc',{name:'my_worker_history',args:{page_number:page}});if(r.error)throw new Error(r.error.message);return r.data;},
  async loadReceivedHistory(page) {const r=await api('rpc',{name:'my_worker_received_history',args:{page_number:page}});if(r.error)throw new Error(r.error.message);return r.data;},
  async loadTask(taskId) {const result=await api('rpc',{name:'my_worker_task',args:{task_id:taskId}});if(result.error)throw new Error(result.error.message);return result.data;},
  async submitOutput(command) {const result=await api('rpc',{name:'submit_worker_output',args:{command}});if(result.error)throw receiptError(result.error);return result.data;},
  async load(page) {
    const result = await api('rpc', { name: 'my_worker_portal', args: { page_number: page } });
    if (result.error) throw new Error(result.error.message);
    return result.data;
  },
  async submit(command) {
    const result = await api('rpc', { name: 'production_receipt_action', args: { command } });
    if (result.error) throw receiptError(result.error);
  },
};
const supplyGateway:WorkerGateway={...gateway,
 async loadSupply(taskId){const r=await api('rpc',{name:'my_stage_supply',args:{task_key:taskId}});if(r.error)throw new Error(r.error.message);return r.data;},
 async allocateSupply(command){const r=await api('rpc',{name:'allocate_stage_surplus',args:{command}});if(r.error)throw new Error(r.error.message);}
};

export default function WorkerPreview() {
  const routed = useInRouterContext();
  return routed ? <WorkerFixture/> : <BrowserRouter><WorkerFixture/></BrowserRouter>;
}
function WorkerFixture() {
  const [ready, setReady] = useState(false);
  const [actor, selectActor] = useState('sender');
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [flow,setFlow]=useState(false);
  const [supply,setSupply]=useState(false);
  async function startSupply(){setBusy(true);setError('');try{setActor('receiver');selectActor('receiver');const r=await api('stageSupply');if(r.error)throw new Error(r.error.message);setSupply(true);setFlow(false);setReady(true);setRevision(v=>v+1);}catch(e:any){setError(e.message);}finally{setBusy(false);}}
  async function start(useFlow=false) {
    setBusy(true); setError('');
    try {
      setActor(useFlow?'receiver':'sender'); selectActor(useFlow?'receiver':'sender');
      const result = await api(useFlow?'workerFlow':deliveryPreview?'warehouseDraft':'worker',
        deliveryPreview?{scenario:new URLSearchParams(location.search).get('delivery')}:{});
      if (result.error) throw new Error(result.error.message);
      setSupply(false);setFlow(useFlow);setReady(true); setRevision(value => value + 1);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return <>
    <aside dir="rtl" style={{ maxWidth:600, margin:'auto', padding:12 }}>
      <Alert type="info" message="نمونهٔ محلی با دادهٔ ساختگی؛ به موجودی اصلی وصل نیست." />
      {error && <Alert type="error" message={error} />}
      <Button loading={busy} onClick={() => void start()}>آماده‌سازی نمونهٔ موبایل</Button>
      <Button loading={busy} onClick={() => void start(true)}>نمونهٔ گردش کار تولید</Button>
      <Button loading={busy} onClick={() => void startSupply()}>نمونهٔ ماندهٔ مواد در خط</Button>
      {ready && <Select aria-label="حساب آزمایشی" value={actor} style={{ width:170 }} onChange={value=>{setActor(value);selectActor(value);}}
        options={flow?[{value:'sender',label:'برش‌کار'},{value:'receiver',label:'مسئول لیزر'},{value:'skiver',label:'مسئول لویس'},{value:'packer',label:'مسئول بسته‌بندی'}]:[{value:'sender',label:'انباردار'},{value:'receiver',label:'تحویل‌گیرنده'},{value:'other',label:'کاربر دیگر'},{value:'admin',label:'مدیر'}]} />}
    </aside>
    {ready && <WorkerPortalView key={`${revision}:${actor}`} gateway={supply||deliveryPreview?supplyGateway:gateway} />}
  </>;
}
