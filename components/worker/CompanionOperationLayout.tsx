import type {ReactNode} from 'react';
import {useLocation} from 'react-router-dom';
import {Button} from 'antd';
import Layout from '../Layout';
import './worker.css';
export default function CompanionOperationLayout({children}:{children:ReactNode}){
 const location=useLocation();
 if(new URLSearchParams(location.search).get('companion')!=='1')return <Layout isDarkMode={false} toggleTheme={()=>{}}>{children}</Layout>;
 return <div dir="rtl" className="companion-operation"><header><strong>مهربانو · سفارش و انبار</strong><Button href="/work">بازگشت به همراه من</Button></header>{children}</div>;
}
