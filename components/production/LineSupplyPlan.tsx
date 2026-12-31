import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Spin} from 'antd';
import {lineQuantity,loadSupplyOverview,unavailableDetails,type LineStock,type SupplyOverview} from '../../utils/lineStock';
import {lineSupplyPlans,type LinePlan} from '../../utils/lineSupplyPlan';
import {legacyOrdersWithoutRoutes,type VisibleSupplyOrder} from '../../utils/legacyOrderSupply';
import {receiptChangedEvent} from '../../utils/productionReceipts';
import type {ReceiptSupplyItem} from '../../utils/stageSupply';
import './lineSupply.css';

type PlanData={plans:Map<string,LinePlan>;missing:SupplyOverview['missing']};
type Report={key:string;data?:PlanData;error?:string};

export function useOrderSupply(orderIds:string[],active:boolean,orders:VisibleSupplyOrder[]=[]) {
  const legacy=active?legacyOrdersWithoutRoutes(orderIds,orders):[];
  const excluded=new Set(legacy.map(o=>o.id));
  const key=active?[...new Set(orderIds.filter(id=>id&&!excluded.has(id)))].sort().join(','):'';
  const overlap=JSON.stringify([...new Set(legacy.flatMap(o=>o.productIds))].sort());
  const signature=key+'|'+overlap;
  const [report,setReport]=useState<Report>();
  const serial=useRef(0);
  const refresh=useCallback(async()=>{
    const n=++serial.current;
    setReport(undefined);
    if(!key)return;
    try {
      const {items,missing}=await loadSupplyOverview({order_keys:key.split(',')});
      if(n!==serial.current)return;
      const unknown=new Set(missing.flatMap(entry=>entry.product_id?[entry.product_id]:[]));
      for(const id of JSON.parse(overlap) as string[])unknown.add(id);
      const plans=lineSupplyPlans(items);
      for(const id of unknown){const plan=plans.get(id);if(plan)plan.incomplete=true;}
      setReport({key:signature,data:{plans,missing}});
    } catch(e) {
      if(n===serial.current)setReport({key:signature,error:e instanceof Error?e.message:'محاسبهٔ نیاز از انبار انجام نشد.'});
    }
  },[key,overlap,signature]);
  useEffect(()=>{
    void refresh();
    if(!key)return;
    const changed=()=>void refresh();
    const visible=()=>{if(!document.hidden)changed();};
    window.addEventListener(receiptChangedEvent,changed);
    document.addEventListener('visibilitychange',visible);
    return ()=>{
      serial.current++;
      window.removeEventListener(receiptChangedEvent,changed);
      document.removeEventListener('visibilitychange',visible);
    };
  },[key,refresh]);
  const current=report?.key===signature?report:undefined;
  return {enabled:!!key||legacy.length>0,legacy,hasRoutedOrders:!!key,loading:!!key&&!current,data:current?.data,error:current?.error,refresh};
}

export function SupplyHeader({report}:{report:ReturnType<typeof useOrderSupply>}) {
  if(!report.enabled)return null;
  return <div className="supply-intro" dir="rtl">
    <div><strong>نیاز به تحویل از انبار</strong>
      {report.hasRoutedOrders&&<Button size="small" onClick={()=>void report.refresh()} loading={report.loading}>تازه‌سازی موجودی</Button>}
    </div>
    {report.legacy.map(order=><Alert key={order.id} type="warning" showIcon
      message={<>حواله‌های قدیمی <bdi>{order.label}</bdi> را پیش از درخواست دوباره بررسی کنید.</>}
      description={<>
        <p>در این سفارش مسیر تأمین مواد ثبت نشده است. مقدارهای زیر از حواله‌های سفارش خوانده شده‌اند. تأیید دریافت و ماندهٔ واقعی قفسه را بررسی کنید.</p>
        {order.materials.map((row,i)=><p key={i}>{row.name} · مقدار حواله <b>{row.quantity.toLocaleString('fa-IR',{maximumFractionDigits:6})} {row.unit}</b></p>)}
        <p>تا بررسی حواله‌ها و تعیین مسیر تأمین، نیاز خالص این سفارش مشخص نیست. برای این اقلام درخواست تکراری ثبت نکنید.</p>
      </>}/>)}
    {report.hasRoutedOrders&&<p>ماندهٔ آزاد فقط در همان مرحله و قفسه قابل تخصیص است. این برآورد رزرو ایجاد نمی‌کند. مقدار تحویل واقعی می‌تواند کمتر یا بیشتر باشد.</p>}
    {report.loading&&<Spin size="small" aria-label="محاسبهٔ نیاز از انبار"/>}
    {report.error&&<Alert type="warning" message={report.error} description="نیاز خالص مشخص نیست. پیش از تصمیم‌گیری، موجودی را تازه کنید."/>}
    {!!report.data?.missing.length&&<Alert type="warning" message="برای بعضی اقلام نیاز خالص مشخص نیست."
      description={report.data.missing.map((m,i)=><div key={i}>{m.order_name} <bdi>{m.order_code}</bdi> · {m.name||'مادهٔ نامشخص'} — {m.selected_hidden?'کالای انتخاب‌شده در محدودهٔ این گزارش در دسترس نیست.':m.product_id?'مسیر، مرحله و قفسه را بررسی کنید.':'کالای دقیق را در شناسنامه انتخاب کنید.'}</div>)}/>}
  </div>;
}

function ReservationDetails({stock}:{stock:LineStock}) {
  const fmt=(value:number)=>lineQuantity(value,stock);
  const reserved=stock.reservations.filter(row=>row.reserved>0);
  return <>
    {reserved.map((row,i)=><p key={i}>
      {row.order_name||row.order_code?<><strong>{row.order_name}</strong> <bdi dir="ltr">{row.order_code}</bdi></>:'سفارش دیگر'}
      {' · '}{row.stage} — {fmt(row.reserved)} رزرو شده است.
    </p>)}
    {unavailableDetails(stock).map((text,i)=><p key={i}>{text}</p>)}
    {!!stock.quarantine_stock&&<p>در قرنطینهٔ کیفیت {fmt(stock.quarantine_stock)} است و تا تأیید سلامت قابل استفاده نیست.</p>}
    {stock.transit_stock>0&&<p>در راه برای همهٔ سفارش‌ها {fmt(stock.transit_stock)} است و در موجودی خط شمرده نشده است.</p>}
  </>;
}

function LegacyReview({item}:{item:Partial<SupplyItem>}) {
  const qty=(value:number)=>item.stock?lineQuantity(value,item.stock):value.toLocaleString('fa-IR',{maximumFractionDigits:6})+' '+(item.unit||'');
  return <div dir="rtl" className="supply-explanation" role="status">
    <strong className="supply-low">حوالهٔ قدیمی دارد. درخواست تکراری ثبت نکنید.</strong>
    <p><bdi>{item.order_code}</bdi> {item.stage}
      {item.required!=null&&<> · نیاز شناسنامه <b>{qty(item.required)}</b></>}
      {item.legacy_quantity!=null&&<> · مقدار حواله <b>{qty(item.legacy_quantity)}</b></>}
    </p>
    {item.stock&&<p>موجودی انبار {qty(item.stock.warehouse_stock)} · کل موجودی خط {qty(item.stock.line_stock)}</p>}
    <p>این حواله در موجودی تأییدشدهٔ این کار محاسبه نشده است. قبل از درخواست دوباره، دریافت و ماندهٔ قفسه را بررسی کنید.</p>
  </div>;
}

export function SupplyExplanation({plan,title=false}:{plan:LinePlan;title?:boolean}) {
  const review=plan.rows.filter(item=>item.legacy_review);
  if(review.length)return <section dir="rtl">
    {title&&<strong>{plan.name}</strong>}
    {review.map((item,i)=><LegacyReview key={item.task_id||i} item={item}/>)}
    {plan.rows.length>1&&<p>جمع درخواست این ماده برای همهٔ خطوط پس از بررسی حواله مشخص می‌شود.</p>}
  </section>;
  const stock=plan.rows[0]?.stock;
  if(!stock||plan.incomplete)return <div className="supply-explanation" dir="rtl">
    {title&&<strong>{plan.name}</strong>} برای محاسبهٔ نیاز از انبار، کالا، مسیر، مرحله و قفسهٔ همهٔ خطوط را بررسی کنید.
  </div>;
  const fmt=(value:number)=>lineQuantity(value,stock);
  const replacement=plan.rows.reduce((sum,item)=>sum+Number(item.replacement_material??0),0);
  const reserved=stock.reservations.filter(row=>row.reserved>0);
  const one=reserved.length===1?reserved[0]:null;
  return <article className="supply-explanation" dir="rtl">
    {title&&<strong className="supply-name">{plan.name}</strong>}
    <div className="supply-result">
      <span>نیاز شناسنامه <b>{fmt(plan.required-replacement)}</b></span>
      {replacement>0&&<span>مواد جایگزینی ضایعات <b>{fmt(replacement)}</b></span>}
      <span>تأمین از ماندهٔ آزاد <b>{fmt(plan.allocatable)}</b></span>
      <span>درخواست تازه از انبار <b>{fmt(plan.shortage)}</b></span>
    </div>
    <p>موجودی انبار <b>{fmt(stock.warehouse_stock)}</b> · موجودی خط <b>{fmt(stock.line_stock)}</b></p>
    {stock.reserved_stock>0&&<p>
      {fmt(stock.reserved_stock)} برای {one&&(one.order_name||one.order_code)
        ?<>سفارش <strong>{one.order_name}</strong> <bdi dir="ltr">{one.order_code}</bdi></>
        :'نیاز سفارش‌ها'} رزرو است.
    </p>}
    <p>از کل خط <b>{fmt(stock.free_stock)}</b> آزاد است.
      {stock.unavailable_stock>0&&<> {fmt(stock.unavailable_stock)} قابل تخصیص نیست.</>}
      {plan.allocatable>0&&<> پیش از مصرف، {fmt(plan.allocatable)} را در کارِ مرحله تخصیص دهید.</>}
    </p>
    {replacement>0&&<p>نیاز کل با احتساب جایگزینی ضایعات قطعی {fmt(plan.required)} است.</p>}
    {plan.remaining!==plan.required&&<p>ماندهٔ نیاز پس از مصرف {fmt(plan.remaining)}</p>}
    {plan.covered>0&&<p>از موجودی خود سفارش {fmt(plan.covered)} تأمین می‌شود.</p>}
    {(plan.transit>0||plan.drafts>0)&&<p>برای همین نیاز {fmt(plan.transit)} در راه و {fmt(plan.drafts)} در پیش‌نویس است. این مقدارها از درخواست تازه کم شده‌اند و هنوز تحویل گرفته نشده‌اند.</p>}
    {plan.shortage>stock.warehouse_stock&&<p className="supply-low">موجودی ثبت‌شدهٔ انبار برای تأمین درخواست تازه کافی نیست.</p>}
    <details>
      <summary>جزئیات رزرو و محاسبهٔ نیاز</summary>
      <ReservationDetails stock={stock}/>
      {plan.rows.map((item,i)=><div key={item.task_id||i}>
        <p>{item.order_name} <bdi dir="ltr">{item.order_code}</bdi> {item.stage} · مصرف ثبت‌شده {fmt(item.consumed)} · ماندهٔ نیاز {fmt(item.remaining)}</p>
        {!!item.supplemental_consumed && <p>مصرف اضافه‌تولید و محصول جانبی {fmt(item.supplemental_consumed)} {item.unit}</p>}
        {!!item.supplemental_pending && <p>مازاد در انتظار تأیید مدیر {fmt(item.supplemental_pending)} {item.unit}</p>}
        <p>موجودی این کار {fmt(item.own_stock)} · مازاد این کار {fmt(item.own_free)} · آزاد از سایر کارهای همین قفسه {fmt(item.reusable_stock)}</p>
        {(item.in_transit>0||item.drafted>0)&&<p>کل در راه {fmt(item.in_transit)} · پیش‌نویس {fmt(item.drafted)}</p>}
      </div>)}
      {plan.rows.length>1&&<p>ماندهٔ آزاد مشترک بین خطوط فقط یک بار از جمع نیاز کم شده است.</p>}
      {stock.display_unit!==stock.unit&&<p>درخواست تازه به واحد اصلی {lineQuantity(plan.shortage,{unit:stock.unit,display_unit:stock.unit,display_factor:1})}
        {stock.unit.includes('مربع')&&stock.display_unit.includes('طول')&&' · طول معادل با عرض کامل محاسبه شده است.'}</p>}
    </details>
  </article>;
}

// Both the receipt and the worker use the same projection. The older gateway
// may only provide the existing supply numbers when stock access is restricted.
export function ItemSupplyExplanation({item}:{item:ReceiptSupplyItem|SupplyItem}) {
  if(item.legacy_review)return <LegacyReview item={item}/>;
  if(!item.stock||item.required==null||item.shortage==null)return null;
  const plan=lineSupplyPlans([item as SupplyItem]).get(item.product_id);
  return plan?<SupplyExplanation plan={plan}/>:null;
}
type SupplyItem=SupplyOverview['items'][number];

export function OrderSupplyPanel({orderIds,orders}:{orderIds:string[];orders?:VisibleSupplyOrder[]}) {
  const report=useOrderSupply(orderIds,true,orders);
  const plans=useMemo(()=>Array.from(report.data?.plans.values()||[]),[report.data]);
  if(!report.enabled)return null;
  return <section className="supply-overview" dir="rtl">
    <SupplyHeader report={report}/>
    {report.data&&!plans.length&&!report.data.missing.length&&<p>نیاز باز برای محاسبه پیدا نشد. وضعیت سفارش و شناسنامهٔ مواد را بررسی کنید.</p>}
    <div className="supply-cards">{plans.map(plan=>{
      const stock=plan.rows[0]?.stock;
      if(plans.length<=2||!stock||plan.incomplete)
        return <SupplyExplanation key={plan.productId} plan={plan} title/>;
      return <details className="supply-material" key={plan.productId}>
        <summary>{plan.name} · درخواست از انبار <b>{lineQuantity(plan.shortage,stock)}</b></summary>
        <SupplyExplanation plan={plan}/>
      </details>;
    })}</div>
  </section>;
}

// Keep a closed order detail lightweight and refresh its figures on every open.
export function OrderSupplyDetails({orderId,order}:{orderId:string;order?:VisibleSupplyOrder}) {
  const [expanded,setExpanded]=useState(false);
  return <details className="supply-material" dir="rtl" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>موجودی خط و نیاز این سفارش از انبار</summary>
    {expanded&&<OrderSupplyPanel orderIds={[orderId]} orders={order?[order]:[]}/>}
  </details>;
}
