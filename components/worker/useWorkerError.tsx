import { useEffect, useRef, useState } from 'react';
import { Alert } from 'antd';

/** An attempted submit can fail twice with the same text, even within one React batch. */
export function useWorkerError(description?: string) {
  const [failure, setFailure] = useState<{message: string} | null>(null);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!failure || !container.current) return;
    container.current.focus({preventScroll:true});
    container.current.scrollIntoView({block:'start'});
  }, [failure]);
  const setError = (message: string) => setFailure(message ? {message} : null);
  const alert = failure && (
    <div ref={container} tabIndex={-1} style={{scrollMarginTop:16}}>
      <Alert role="alert" type="error" showIcon style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}}
        message={failure.message} description={description}/>
    </div>
  );
  return [alert, setError] as const;
}
