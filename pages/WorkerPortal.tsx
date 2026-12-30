import { useEffect, useMemo, useState } from 'react';
import { workerHomeGateway } from '../utils/workerHomeData';
import { Alert, Button, Spin } from 'antd';
import { Navigate } from 'react-router-dom';
import { supabase } from '../supabaseClient';
import WorkerPortalView, { type WorkerGateway } from '../components/worker/WorkerPortalView';
import { receiptError, receiptChangedEvent } from '../utils/productionReceipts';
import {loadStageSupply,allocateStageSupply,receiptSupplyGateway} from '../utils/stageSupply';

const gateway: WorkerGateway = {
  receiptSupply:receiptSupplyGateway,
  loadSupply:loadStageSupply,allocateSupply:allocateStageSupply,
  async submitBatch(commands,operation){const {error}=await supabase.rpc('production_receipt_batch',{commands,operation});if(error)throw receiptError(error);window.dispatchEvent(new Event(receiptChangedEvent));},
  async loadHistory(page) {
    const {data,error}=await supabase.rpc('my_worker_history',{page_number:page});if(error)throw receiptError(error);return data;
  },
  async loadReceivedHistory(page) {
    const {data,error}=await supabase.rpc('my_worker_received_history',{page_number:page});if(error)throw receiptError(error);return data;
  },
  async loadTask(taskId) {
    const {data,error}=await supabase.rpc('my_worker_task',{task_id:taskId});if(error)throw receiptError(error);return data;
  },
  async submitOutput(command) {
    const {data,error}=await supabase.rpc('submit_worker_output',{command});if(error)throw receiptError(error);
    window.dispatchEvent(new Event(receiptChangedEvent));return data;
  },
  async load(page) {
    const { data, error } = await supabase.rpc('my_worker_portal', { page_number: page });
    if (error) {
      if (error.code === 'PGRST202') throw new Error('پنل همراه هنوز روی این پایگاه فعال نشده است؛ با مدیر سیستم تماس بگیرید.');
      throw receiptError(error);
    }
    return data;
  },
  async submit(command) {
    const { error } = await supabase.rpc('production_receipt_action', { command });
    if (error) throw receiptError(error);
    window.dispatchEvent(new Event(receiptChangedEvent));
  },
};

// Keep the worker entry independent of the desktop module registry and layout.
// RPCs enforce authentication, module permissions and receipt ownership on the server.
export default function WorkerPortal() {
  const [person, setPerson] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const personalGateway=useMemo(()=>({...gateway,home:person?workerHomeGateway(person):undefined}),[person]);
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'همراه من | مهربانو';
    return () => { document.title = previousTitle; };
  }, []);
  useEffect(() => {
    let active = true, authVersion = 0;
    setError('');
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      authVersion++;
      if (active) { setPerson(session?.user.id || null); setError(''); }
    });
    const version = authVersion;
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active || version !== authVersion) return;
      if (sessionError) setError('بررسی ورود انجام نشد. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.');
      else setPerson(data.session?.user.id || null);
    }).catch(() => { if (active && version === authVersion) setError('بررسی ورود انجام نشد. دوباره تلاش کنید.'); });
    return () => { active = false; subscription.subscription.unsubscribe(); };
  }, [attempt]);

  async function logout() {
    try {
      const { error: logoutError } = await supabase.auth.signOut();
      if (logoutError) throw logoutError;
    } catch { setError('خروج از حساب انجام نشد. اتصال اینترنت را بررسی کنید.'); }
  }
  if (person === null) return <Navigate to="/login?portal=work" replace />;
  if (error) return <main dir="rtl" className="worker-app"><Alert type="error" message={error} /><Button onClick={()=>setAttempt(value=>value+1)}>تلاش دوباره</Button></main>;
  if (person === undefined) return <main className="worker-app"><Spin tip="در حال بررسی ورود" fullscreen /></main>;
  return <WorkerPortalView key={person} gateway={personalGateway} onLogout={()=>void logout()} />;
}
