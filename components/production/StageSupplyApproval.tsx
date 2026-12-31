import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Input} from 'antd';
import {workerNumber} from '../../utils/workerPortal';
import {receiptSupplyGateway,type ReceiptSupplyGateway,type ReceiptSupplyItem} from '../../utils/stageSupply';
import {ItemSupplyExplanation} from './LineSupplyPlan';

type Props = {
  receiptId:string;
  manager:boolean;
  disabled:boolean;
  gateway?:ReceiptSupplyGateway;
  onReady?:(id:string,ready:boolean)=>void;
  refreshKey?:number;
};

// A zero shortage is a known route. Only a missing requirement still needs a manager.
const needsApproval = (item:ReceiptSupplyItem) => item.shortage==null;
const aboveShortage = (item:ReceiptSupplyItem) =>
  !item.legacy_review && item.shortage!=null && item.requested>item.shortage+1e-9;
const pending = (item:ReceiptSupplyItem) => needsApproval(item) && !(item.approved>=item.requested);

export default function StageSupplyApproval({
  receiptId,manager,disabled,gateway=receiptSupplyGateway,onReady,refreshKey
}:Props){
  const [items,setItems]=useState<ReceiptSupplyItem[]>([]);
  const [reasons,setReasons]=useState<Record<string,string>>({});
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(true);
  const generation=useRef(0);
  const flight=useRef(false);

  const refresh=useCallback(async()=>{
    const gen=++generation.current;
    onReady?.(receiptId,false);
    setBusy(true);
    setError('');
    try {
      const rows=await gateway.load(receiptId);
      if(gen!==generation.current)return;
      if(!rows.length)throw new Error('ردیف تأمین این رسید پیدا نشد. فهرست را تازه کنید.');
      setItems(rows);
      onReady?.(receiptId,!rows.some(pending));
    } catch(e:any) {
      if(gen===generation.current){setItems([]);setError(e.message);}
    } finally {
      if(gen===generation.current)setBusy(false);
    }
  },[receiptId,gateway,onReady]);

  useEffect(()=>{
    setItems([]);
    setReasons({});
    void refresh();
    return ()=>{generation.current++;};
  },[refresh,refreshKey]);

  async function approve(item:ReceiptSupplyItem){
    const reason=reasons[item.product_id]?.trim();
    if(flight.current||busy||disabled||!manager||!pending(item)||!reason||reason.length<5)return;
    flight.current=true;
    const gen=generation.current;
    setBusy(true);
    setError('');
    try{
      await gateway.approve(receiptId,item.product_id,reason);
      if(gen===generation.current)await refresh();
    }catch(e:any){
      if(gen===generation.current){setError(e.message);setBusy(false);}
    }finally{flight.current=false;}
  }

  const compact=!!onReady;
  const visible=compact?items.filter(item=>item.legacy_review||item.stock||needsApproval(item)||aboveShortage(item)):items;
  return <div className="space-y-2" aria-live="polite">
    {busy&&<p>در حال بررسی نیاز مرحله…</p>}
    {error&&<Alert type="error" message={error}/>}
    {!items.some(item=>item.legacy_review)&&items.some(aboveShortage)&&<Alert type="info" message="تحویل بیش از کسری مجاز است."
      description="پس از تأیید دریافت، مقدار تحویلی به موجودی مرحله اضافه می‌شود. مصرف جداگانه ثبت می‌شود و ماندهٔ آزاد را می‌توانید به سفارش بعدی اختصاص دهید."/>}
    {visible.map(item=><div className="rounded border p-3" key={item.product_id}>
      <strong>{item.name}</strong>
      <ItemSupplyExplanation item={item}/>
      <p>مقدار رسید {workerNumber(item.requested)} {item.unit}</p>
      {!item.legacy_review&&(item.shortage!=null?(!item.stock&&<p>کسری فعلی مرحله {workerNumber(item.shortage)} {item.unit}</p>)
        :<p>نیاز این ماده از مسیر سفارش قابل محاسبه نیست. شناسنامه را بررسی کنید.</p>)}
      {item.shortage!=null&&aboveShortage(item)&&<p>بیش از کسری {workerNumber(item.requested-item.shortage)} {item.unit}</p>}
      {!item.legacy_review&&item.required!=null&&!item.stock&&<details>
        <summary>جزئیات محاسبهٔ کسری</summary>
        <p>نیاز کل {workerNumber(item.required)} · نیاز باقی‌مانده {workerNumber(item.remaining??0)}</p>
        {item.consumed!=null&&<p>مصرف ثبت‌شده {workerNumber(item.consumed)} {item.unit}</p>}
        <p>موجودی سفارش {workerNumber(item.own_stock??0)} · قابل تخصیص از خط {workerNumber(item.reusable_stock??0)}</p>
        <p>در راه {workerNumber(item.in_transit??0)} · پیش‌نویس‌های دیگر {workerNumber(item.drafted??0)}</p>
      </details>}
      {needsApproval(item)&&(!pending(item)
        ?<Alert type="success" message="مدیر مقدار این رسید را تأیید کرده است. تأیید ارسال جداگانه لازم است."/>
        :<>
          <Alert type="warning" message="برای ارسال، مسیر ماده را اصلاح کنید یا تأیید مدیر بگیرید."/>
          {manager&&<>
            <label>دلیل تأیید تحویل برای {item.name}
              <Input.TextArea value={reasons[item.product_id]||''} disabled={busy||disabled}
                onChange={e=>setReasons({...reasons,[item.product_id]:e.target.value})}/>
            </label>
            <Button block={compact} style={{height:'auto',whiteSpace:'normal'}}
              disabled={busy||disabled||(reasons[item.product_id]||'').trim().length<5}
              onClick={()=>void approve(item)}>تأیید مدیریتی {workerNumber(item.requested)} {item.unit} از {item.name}</Button>
          </>}
        </>)}
    </div>)}
    {items.some(pending)&&!manager&&<p>مدیر می‌تواند در بخش رسیدهای سفارش تولید، مقدار هر قلم را جداگانه تأیید کند. سپس وضعیت را تازه کنید.</p>}
    {(visible.length>0||error)&&<Button disabled={busy||disabled} onClick={()=>void refresh()}>تازه‌سازی وضعیت تأمین</Button>}
  </div>;
}
