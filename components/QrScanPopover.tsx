import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Input, Button } from 'antd';
import type { ButtonProps } from 'antd';
import { QrcodeOutlined } from '@ant-design/icons';
import type { Html5Qrcode } from 'html5-qrcode';

interface QrScanResult {
  raw: string;
  moduleId?: string;
  recordId?: string;
}

interface QrScanPopoverProps {
  onScan: (result: QrScanResult) => void | Promise<void>;
  label?: string;
  buttonClassName?: string;
  buttonProps?: ButtonProps;
  popupContainer?: HTMLElement | null;
  popupZIndex?: number;
}

const SCAN_CONFIG = { fps: 10, aspectRatio: 1, qrbox: (width: number, height: number) => {
  const side = Math.floor(Math.min(width, height) * 0.9);
  return {width: side, height: side};
} };

const pickPreferredCamera = async (reader: typeof Html5Qrcode) => {
  const cameras = await reader.getCameras();
  if (!cameras.length) return null;

  const preferredCamera = cameras.find((camera) => /back|rear|environment|traseira|trasera/i.test(camera.label));
  return preferredCamera ?? cameras[0];
};

const startScannerWithFallback = async (
  scanner: Html5Qrcode,
  reader: typeof Html5Qrcode,
  cancelled: () => boolean,
  onSuccess: (decodedText: string) => void,
) => {
  const onError = () => undefined;

  try {
    await scanner.start(
      { facingMode: { exact: 'environment' } },
      SCAN_CONFIG,
      onSuccess,
      onError,
    );
    return;
  } catch (primaryError) {
    if (cancelled()) return;
    const fallbackCamera = await pickPreferredCamera(reader);
    if (cancelled()) return;
    if (!fallbackCamera) {
      throw primaryError;
    }

    await scanner.start(
      fallbackCamera.id,
      SCAN_CONFIG,
      onSuccess,
      onError,
    );
  }
};

const parseQr = (raw: string): QrScanResult => {
  const trimmed = raw.trim();
  try {
    const url = new URL(trimmed, window.location.origin);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return { raw: trimmed, moduleId: parts[0], recordId: parts[1] };
    }
  } catch {
    // fallthrough
  }
  return { raw: trimmed };
};

const QrScanPopover: React.FC<QrScanPopoverProps> = ({
  onScan,
  label = 'اسکن',
  buttonClassName,
  buttonProps,
  popupContainer,
  popupZIndex,
}) => {
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const scanPending = useRef(false);
  const scanHandler = useRef(onScan);
  scanHandler.current = onScan;
  const mergedClassName = [buttonProps?.className, buttonClassName].filter(Boolean).join(' ');
  const scannerId = useMemo(() => `qr-reader-${Math.random().toString(36).slice(2)}`, []);
  const cameraTask = useRef(Promise.resolve());
  const [cameraError, setCameraError] = useState<string | null>(null);
  const resolvedPopupContainer = popupContainer ?? (typeof document !== 'undefined' ? document.body : null);
  const resolvedPopupZIndex = popupZIndex ?? 16000;

  const acceptScan = async (raw: string) => {
    if (!raw.trim() || scanPending.current) return;
    scanPending.current = true;
    setSubmitting(true);
    setCameraError(null);
    try {
      await scanHandler.current(parseQr(raw));
      setValue('');
      setOpen(false);
    } catch (error: any) {
      setCameraError(error?.message || 'کد انتخاب نشد؛ دوباره بررسی کنید.');
    } finally {
      scanPending.current = false;
      setSubmitting(false);
    }
  };
  const handleSubmit = () => { void acceptScan(value); };

  useEffect(() => {
    if (!open) {
      setCameraError(null);
      return;
    }

    let cancelled = false;
    let scanner: Html5Qrcode | undefined;
    const startScanner = async () => {
      if (cancelled) return;
      try {
        const hostname = window.location.hostname;
        const isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
        if (!window.isSecureContext && !isLocalhost) {
          setCameraError('دسترسی به دوربین فقط روی HTTPS یا localhost فعال است. باز کردن برنامه با IP و HTTP روی موبایل معمولاً اجازه دوربین نمی‌دهد.');
          return;
        }

        if (!navigator.mediaDevices?.getUserMedia) {
          setCameraError('مرورگر یا آدرس فعلی دسترسی به دوربین را پشتیبانی نمی‌کند.');
          return;
        }

        const { Html5Qrcode } = await import('html5-qrcode').catch(() => {
          throw new Error('اسکنر دوربین بارگیری نشد. کد را دستی وارد کنید یا پس از بررسی اتصال دوباره تلاش کنید.');
        });
        if (cancelled || !document.getElementById(scannerId)) return;
        scanner = new Html5Qrcode(scannerId);
        await startScannerWithFallback(
          scanner,
          Html5Qrcode,
          () => cancelled,
          (decodedText) => {
            if (cancelled) return;
            void acceptScan(decodedText);
          }
        );
      } catch (err: any) {
        if (cancelled) return;
        setCameraError(err?.message || 'دسترسی به دوربین ممکن نیست');
      }
    };

    // A quick close / reopen must not let an old camera session clear the new one.
    const timer = window.setTimeout(() => {
      cameraTask.current = cameraTask.current.then(startScanner);
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      cameraTask.current = cameraTask.current.then(async () => {
        if (!scanner) return;
        try {
          if (scanner.isScanning) await scanner.stop();
          scanner.clear();
        } catch {
          // The camera or its container may already be gone.
        }
      });
    };
  }, [open, scannerId]);

  return (
    <>
    <Modal
      title="اسکن QR کالا یا بسته"
      open={open}
      forceRender
      onCancel={() => setOpen(false)}
      footer={null}
      width={520}
      style={{maxWidth:'calc(100vw - 16px)',top:16}}
      getContainer={() => resolvedPopupContainer || document.body}
      zIndex={resolvedPopupZIndex}
    >
        <div style={{width:'100%'}}>
          <div className="rounded-lg overflow-hidden border border-gray-200 bg-black/90">
            <div id={scannerId} style={{width:'100%',aspectRatio:'1 / 1',overflow:'hidden'}} />
          </div>
          {cameraError && (
            <div className="mt-2 text-xs text-red-500">{cameraError}</div>
          )}
          <div className="mt-3">
            <Input
              placeholder="اگر لازم شد، کد را دستی وارد کنید..."
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onPressEnter={handleSubmit}
            />
            <div className="mt-2 flex justify-end">
              <Button size="small" type="primary" loading={submitting} onClick={handleSubmit}>تایید</Button>
            </div>
          </div>
        </div>
    </Modal>
      <Button icon={<QrcodeOutlined />} {...buttonProps} onClick={() => setOpen(true)} className={mergedClassName}>
        {label}
      </Button>
    </>
  );
};

export default QrScanPopover;
