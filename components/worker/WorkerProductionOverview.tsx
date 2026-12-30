import {useEffect, useState} from 'react';
import {DownOutlined} from '@ant-design/icons';
import {supabase} from '../../supabaseClient';
import {workerDueLabel, workerNumber} from '../../utils/workerPortal';
import './workerOverview.css';

const orderLimit = 30;
const stageLimit = 40;
const categories = [
  {id: 'active', label: 'در حال تولید'},
  {id: 'waiting', label: 'در انتظار'},
  {id: 'stopped', label: 'متوقف'},
] as const;
type Category = typeof categories[number]['id'];
type Order = {
  id: string; name: string | null; system_code: string | null; quantity: number | null;
  status: string; production_on_hold: boolean;
};
type Stage = {id: string; name: string | null; status: string | null; due_date: string | null};

function category(order: Order): Category {
  // A paused order also has status "pending".
  if (order.production_on_hold || order.status === 'on_hold') return 'stopped';
  return order.status === 'pending' ? 'waiting' : 'active';
}

function StageRow({stage}: {stage: Stage}) {
  const finished = stage.status === 'completed' || stage.status === 'done';
  const state = finished ? 'کار انجام‌شده' : stage.status === 'review' ? 'در بازبینی'
    : stage.status === 'in_progress' ? 'در حال انجام' : 'در نوبت';
  const due = workerDueLabel(stage.due_date);
  const late = !finished && due === 'عقب‌افتاده';
  return <li>
    <span>{stage.name || 'مرحلهٔ بدون نام'}</span>
    <span>{state}
      {!finished && stage.due_date && <span className={late ? 'wo-late' : undefined}>
        {' · '}{late ? `موعد گذشته · ${new Date(stage.due_date).toLocaleDateString('fa-IR')}` : due}
      </span>}
    </span>
  </li>;
}

function OrderStages({orderId, revision}: {orderId: string; revision: number}) {
  const [rows, setRows] = useState<Stage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      setFailed(false);
      try {
        const {data, error} = await supabase.from('tasks')
          .select('id,name,status,due_date').eq('related_production_order', orderId)
          .or('status.is.null,status.not.in.(canceled,cancelled)')
          .order('sort_order', {ascending: true, nullsFirst: false}).order('id').limit(stageLimit + 1);
        if (error) throw error;
        if (active) setRows(data ?? []);
      } catch {
        if (active) { setRows(null); setFailed(true); }
      }
    }
    void load();
    return () => {active = false;};
  }, [orderId, revision, retry]);

  if (failed) return <button type="button" className="wo-retry" onClick={() => setRetry(n => n + 1)}>
    مراحل خوانده نشدند · تلاش دوباره
  </button>;
  if (!rows) return <p role="status">در حال دریافت مراحل…</p>;
  if (!rows.length) return <p>مرحله‌ای برای نمایش در دسترس نیست.</p>;
  return <div className="wo-stages">
    <ul aria-label="وضعیت کارها و موعد مراحل">
      {rows.slice(0, stageLimit).map(stage => <StageRow key={stage.id} stage={stage}/>)}
    </ul>
    {rows.length > stageLimit && <small>فقط {workerNumber(stageLimit)} مرحلهٔ اول نمایش داده می‌شود.</small>}
  </div>;
}

export default function WorkerProductionOverview({revision}: {revision: number}) {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<Category | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    async function load() {
      setFailed(false);
      try {
        const {data, error} = await supabase.from('production_orders')
          .select('id,name,system_code,status,quantity,production_on_hold')
          .in('status', ['pending', 'in_progress', 'in_production', 'on_hold'])
          .order('created_at', {ascending: false, nullsFirst: false}).order('id').limit(orderLimit + 1);
        if (error) throw error;
        if (active) setOrders(data ?? []);
      } catch {
        if (active) { setOrders(null); setFailed(true); }
      }
    }
    void load();
    return () => {active = false;};
  }, [revision, retry]);

  const recent = orders?.slice(0, orderLimit) ?? [];
  const visible = recent.filter(order => category(order) === selected);
  return <section className="worker-overview" aria-label="پیگیری تولید">
    <div className="wo-title">
      <h2>پیگیری تولید</h2>
      {!!orders?.length && <span>{workerNumber(recent.length)} سفارش باز{orders.length > orderLimit ? ' اخیر' : ''}</span>}
    </div>
    {failed ? <button type="button" className="wo-retry" onClick={() => setRetry(n => n + 1)}>
      سفارش‌ها خوانده نشدند · تلاش دوباره
    </button> : !orders ? <p role="status">در حال دریافت سفارش‌ها…</p>
      : !orders.length ? <p>سفارش بازی برای نمایش ندارید.</p>
      : <div className="wo-filters">
        {categories.map(({id, label}) => {
          const count = recent.filter(order => category(order) === id).length;
          return <button key={id} type="button" disabled={!count}
            aria-expanded={selected === id && !!count}
            onClick={() => {setSelected(selected === id ? null : id); setOpenId(null);}}>
            <strong>{workerNumber(count)}</strong>
            <span>{label}{!!count && <DownOutlined aria-hidden/>}</span>
          </button>;
        })}
      </div>}
    {visible.map(order => <div className="wo-order" key={order.id}>
      <button type="button" aria-expanded={openId === order.id}
        onClick={() => setOpenId(openId === order.id ? null : order.id)}>
        <span>
          <strong>{order.name || 'سفارش تولید'}</strong>
          {order.system_code && <bdi dir="ltr">{order.system_code}</bdi>}
        </span>
        {order.quantity != null && <span>{workerNumber(order.quantity)} عدد</span>}
        <DownOutlined aria-hidden/>
      </button>
      {openId === order.id && <OrderStages orderId={order.id} revision={revision}/>}
    </div>)}
  </section>;
}
