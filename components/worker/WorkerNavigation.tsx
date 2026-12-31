import { AppstoreOutlined, CheckSquareOutlined, DownSquareOutlined, UpSquareOutlined, HistoryOutlined,
  UserOutlined, ReloadOutlined, LogoutOutlined, QrcodeOutlined, ShopOutlined, ReconciliationOutlined, LeftOutlined } from '@ant-design/icons';
import { workerNumber } from '../../utils/workerPortal';
import type { WorkerAccess, WorkerTab } from '../../utils/workerHome';

type Navigate = (tab:WorkerTab)=>void;
export function WorkerHeader({name,role,refresh,busy,account,detail}:{name?:string;role?:string;refresh?:()=>void;busy:boolean;account?:()=>void;detail:boolean}){
  return <header className={'wh-header'+(detail?' wh-header-small':'')}>
    <div className="wh-brand"><svg aria-hidden="true" width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <path d="M5 8h14l2 12H3ZM8 10V7a4 4 0 0 1 8 0v3M5 10l5 4h4l5-4M11 14v2h2v-2"/>
    </svg>مهربانو<span>همراه من</span></div>
    <div className="wh-controls">
      {refresh&&<button type="button" aria-label="تازه‌سازی" disabled={busy} onClick={refresh}><ReloadOutlined spin={busy}/></button>}
      {account&&<button type="button" aria-label="حساب من" onClick={account}><UserOutlined/></button>}
    </div>
    <h1>{name?'سلام، '+name:'همراه من'}</h1>
    {role&&!detail&&<span className="wh-role">{role}</span>}
  </header>;
}

export function WorkerNav({tab,navigate,incoming,outgoing,more}:{tab:WorkerTab;navigate:Navigate;incoming:number;outgoing:number;more:boolean}){
  const active=tab==='receivedHistory'?'history':['account','commerce','operations','materials','quality','rework','supplemental'].includes(tab)?'services':tab;
  const pages=[
    {key:'tasks',label:'کارهای من',Icon:CheckSquareOutlined,count:0},
    {key:'receive',label:'دریافت',Icon:DownSquareOutlined,count:incoming},
    {key:'send',label:'ارسال',Icon:UpSquareOutlined,count:outgoing},
    {key:'history',label:'سوابق',Icon:HistoryOutlined,count:0},
    {key:'services',label:'خدمات',Icon:AppstoreOutlined,count:0}
  ] as const;
  return <nav className="wh-nav" aria-label="بخش‌های همراه">
    {pages.map(({key,label,Icon,count})=>{
      const badge=count?workerNumber(count)+(more?'+':''):'';
      return <button key={key} type="button" onClick={()=>navigate(key)} aria-current={key===active?'page':undefined}
        aria-label={badge?label+' ('+badge+')':label}>
        <span className="wh-nav-icon"><Icon/>{badge&&<b dir="ltr">{badge}</b>}</span>{label}
      </button>;
    })}
  </nav>;
}

export function ServiceIcon({tab}:{tab:WorkerTab}){
  const Icon=tab==='commerce'?QrcodeOutlined:tab==='operations'?ShopOutlined:tab==='account'?UserOutlined:ReconciliationOutlined;
  return <span className="wh-icon"><Icon/></span>;
}

export function WorkerServices({access,navigate,canReviewQuality,hasRework}:{access?:WorkerAccess;navigate:Navigate;canReviewQuality?:boolean;hasRework?:boolean}){
  const links:{tab:WorkerTab;label:string}[]=[{tab:'materials',label:'برگشت، ضایعات و تسویه'}];
  links.push({tab:'supplemental',label:'اضافه‌تولید و محصول جانبی'});
  if(hasRework) links.push({tab:'rework',label:'دوباره‌کاری‌های من'});
  if(canReviewQuality)links.push({tab:'quality',label:'کنترل کیفیت و قرنطینه'});
  if(access?.commerce?.length!==0)links.push({tab:'commerce',label:'خرید و فروش با QR'});
  if(access?.operations?.length!==0)links.push({tab:'operations',label:'سفارش‌گذاری و تحویل انبار'});
  links.push({tab:'account',label:'حساب و نصب برنامه'});
  return <section className="wh-panel wh-services">
    <h2>خدمات من</h2>
    {links.map(link=><button type="button" key={link.tab} aria-label={link.label} onClick={()=>navigate(link.tab)}>
      <ServiceIcon tab={link.tab}/>{link.label}<LeftOutlined/>
    </button>)}
  </section>;
}

export function WorkerAccount({role,name,onLogout}:{role?:string;name?:string;onLogout?:()=>void}){
  return <section className="wh-panel wh-account">
    <h2>{name||'حساب من'}</h2>{role&&<p>{role}</p>}
    <h3>نصب روی گوشی</h3><p>از منوی مرورگر «افزودن به صفحهٔ اصلی» را انتخاب کنید. ثبت تأییدها به اینترنت نیاز دارد.</p>
    {onLogout&&<button type="button" className="wh-logout" aria-label="خروج" onClick={onLogout}><LogoutOutlined/>خروج</button>}
  </section>;
}
