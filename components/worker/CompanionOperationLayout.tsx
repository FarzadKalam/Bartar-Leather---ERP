import { lazy, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import CompanionLinkButton from './CompanionLinkButton';
import './worker.css';

const Layout = lazy(() => import('../Layout'));

export default function CompanionOperationLayout({ children }: { children: ReactNode }) {
  const { search } = useLocation();
  if (new URLSearchParams(search).get('companion') !== '1') {
    return <Layout isDarkMode={false} toggleTheme={() => {}}>{children}</Layout>;
  }
  return (
    <div dir="rtl" className="companion-operation" role="region" aria-label="سفارش و انبار" tabIndex={0}>
      <header>
        <strong>مهربانو · سفارش و انبار</strong>
        <CompanionLinkButton href="/work">بازگشت به همراه من</CompanionLinkButton>
      </header>
      {children}
    </div>
  );
}
