import {useEffect, useRef, useState} from 'react';
import {Alert, Button, Select, Spin, Switch} from 'antd';
import {
  bundleLabels, loadStationWorkspace, stationMaterialsForTask, stationScan, writeStationMaterial,
  type StationLot, type StationWorkspace, type VisibleMaterial,
} from '../../utils/workerMaterialCases';
import {receiptChangedEvent} from '../../utils/productionReceipts';
import {workerNumber} from '../../utils/workerPortal';
import LegacyMaterialCaseHistory from './LegacyMaterialCaseHistory';
import QrScanPopover from '../QrScanPopover';
import StationMaterialRequest, {LotDescription} from './StationMaterialRequest';
import StationBatchHistory from './StationBatchHistory';

type Selection = {shelf:string; product:string; lot?:StationLot; key:number};
type Props = {taskId?:string; online?:boolean};
type WriteAction = Parameters<typeof writeStationMaterial>[0];

export default function WorkerMaterialCases({taskId, online=true}:Props) {
  const [manage,setManage] = useState(false);
  return <StationInventory key={JSON.stringify([manage,taskId])} taskId={taskId} online={online} manage={manage} setManage={setManage}/>;
}

function StationInventory({taskId,online,manage,setManage}:Props & {manage:boolean; setManage:(m:boolean)=>void}) {
  const [data,setData] = useState<StationWorkspace>();
  const [shelf,setShelf] = useState<string>();
  const [selection,setSelection] = useState<Selection>();
  const [error,setError] = useState(''), [success,setSuccess] = useState('');
  const [busy,setBusy] = useState(false), [loading,setLoading] = useState(false);
  const [revision,setRevision] = useState(0);
  const flight = useRef(false), generation = useRef(0), selectionKey = useRef(0);
  const retry = useRef<{signature:string; command:Record<string,unknown>}>();
  const visible = stationMaterialsForTask(data?.materials || [],taskId);
  const stations = data?.stations.filter(s => !taskId || visible.some(m => m.shelf_id===s.id));
  const materials = visible.filter(m => m.shelf_id===shelf);
  const selected = materials.find(m => m.product_id===selection?.product && m.shelf_id===selection.shelf);
  const history = data?.history.filter(b=>!taskId || b.source_lot?.task_id===taskId) || [];
  const historyLabels = bundleLabels([
    ...visible.flatMap(m=>m.lots),
    ...history.flatMap(b=>b.source_lot && b.source_bundle ? [{bundle_id:b.source_lot.bundle_id,bundle:b.source_bundle}] : []),
  ]);

  async function refresh() {
    const gen = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const next = await loadStationWorkspace(manage);
      if (gen !== generation.current) return;
      const available = stationMaterialsForTask(next.materials,taskId);
      setData(next);
      setShelf(prev => available.some(m => m.shelf_id===prev) ? prev : available[0]?.shelf_id);
      setSelection(prev => available.some(m => m.shelf_id===prev?.shelf && m.product_id===prev.product) ? prev : undefined);
    } catch (e:any) {
      if (gen === generation.current) {
        setData(undefined);
        setSelection(undefined);
        setError(e.message);
      }
    } finally {
      if (gen === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    const changed = () => {if (!flight.current) void refresh();};
    window.addEventListener(receiptChangedEvent,changed);
    return () => {generation.current++; window.removeEventListener(receiptChangedEvent,changed);};
  },[manage,taskId]);

  async function write(name:WriteAction, doc:Record<string,unknown>) {
    if (flight.current || !online || loading) return;
    const signature = JSON.stringify([name,doc]);
    if (retry.current?.signature !== signature) retry.current = {signature,command:{...doc,request_key:crypto.randomUUID()}};
    flight.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await writeStationMaterial(name,retry.current.command);
      retry.current = undefined;
      setSuccess('ثبت شد. نتیجه در سوابق زیر نمایش داده می‌شود.');
      if (name==='submit_station_material_batch') setSelection(undefined);
      await refresh();
      setRevision(r => r+1);
    } catch (e:any) {
      setError(e.message);
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }

  function choose(material:VisibleMaterial,lot?:StationLot) {
    setError('');
    setSuccess('');
    setSelection({shelf:material.shelf_id,product:material.product_id,lot,key:++selectionKey.current});
  }
  const disabled = busy || loading || !online;

  return <section dir="rtl" className="worker-card" aria-label="موجودی و برگشت ایستگاه">
    <h2>موجودی ایستگاه، برگشت و مغایرت</h2>
    <p>{taskId ? 'فقط بسته‌های تحویل‌گرفته‌شده برای همین کار نمایش داده می‌شوند.' :
      'برای ثبت ضایعات یا شمارش، بستهٔ همان سفارش را انتخاب یا اسکن کنید.'}</p>
    {(manage || data?.manager) && <label><Switch checked={manage} disabled={busy} onChange={setManage}/>
      {taskId ? ' نمای مدیریتی این کار' : ' نمای مدیریتی همه ایستگاه‌ها'}</label>}
    <div className="worker-toolbar" style={{flexWrap:'wrap'}}>
      <Button disabled={busy||!online} loading={loading} onClick={()=>void refresh()}>تازه‌سازی موجودی</Button>
      <QrScanPopover label="اسکن QR کالا یا بسته" buttonProps={{disabled:disabled||!data}} onScan={scan=>{
        setSelection(undefined);
        const match = stationScan(materials,scan);
        choose(match.material,match.lot);
      }}/>
    </div>
    {error && <Alert type="error" message={error}/>}
    {success && <Alert type="success" role="status" message={success}/>}
    <Spin spinning={loading}>
      {!!stations?.length && <label>ایستگاه
        <Select aria-label="ایستگاه" className="w-full" value={shelf} disabled={busy||loading}
          onChange={v=>{setShelf(v);setSelection(undefined);}}
          options={stations.map(s=>({value:s.id,label:s.label}))}/>
      </label>}
      {materials.map(m=><article className="worker-line" key={m.product_id}>
        <strong>{m.name}</strong>
        <p>موجودی ثبت‌شده{taskId?' برای این کار':''} {workerNumber(m.stock)} {m.unit}</p>
        <details>
          <summary>بسته‌ها و سفارش‌های تشکیل‌دهنده</summary>
          {m.lots.map(l=><LotDescription key={l.task_id+l.bundle_id} lot={l} unit={m.unit}/>)}
        </details>
        <Button disabled={busy||loading} onClick={()=>choose(m)}>{m.shared?'ثبت ضایعات یا شمارش':'ثبت برگشت، ضایعات یا شمارش'}</Button>
        {selection && selected===m && data && <StationMaterialRequest key={selection.key} initialLot={selection.lot}
          material={m} data={data} manage={manage} taskId={taskId} disabled={disabled}
          onSubmit={doc=>void write('submit_station_material_batch',doc)}/>}
      </article>)}
      {!materials.length && !loading && <p>موجودی تحویل‌گرفته‌شده‌ای برای این ایستگاه در دسترس نیست.</p>}
      <h3>سوابق موجودی ایستگاه</h3>
      {history.map(b=>
        <StationBatchHistory key={b.id} batch={b} manager={manage&&!!data?.manager} disabled={disabled}
          bundleLabel={b.source_lot && historyLabels.get(b.source_lot.bundle_id)}
          onDecide={doc=>void write('decide_station_material_batch',doc)}/>)}
    </Spin>
    <LegacyMaterialCaseHistory key={revision} taskId={taskId} manage={manage} online={online}/>
  </section>;
}
