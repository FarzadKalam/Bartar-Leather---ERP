import type { ReactNode } from 'react';
import { Button } from 'antd';
import { useLinkClickHandler } from 'react-router-dom';

// Preserve real links and modified clicks while keeping ordinary taps in the current app.
export default function CompanionLinkButton({ href, block, type, children }: {
  href: string;
  block?: boolean;
  type?: 'primary' | 'default';
  children: ReactNode;
}) {
  const follow = useLinkClickHandler<HTMLElement>(href);
  return <Button block={block} type={type} href={href} onClick={follow}>{children}</Button>;
}
