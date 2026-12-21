import HandoverAmountSummary from './HandoverAmountSummary';
import QrScanPopover from '../QrScanPopover';
import {resolveQrOption} from '../../utils/qrSelection';
import { getHandoverCurrentQuantity } from '../../utils/productionHandoverSummary';
import './deliveryModal.css';
import ResizableTable from '../ResizableTable';
import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input, InputNumber, Modal, Popover, Radio, Segmented, Select, Tag } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, CheckOutlined, CopyOutlined, DeleteOutlined, FileTextOutlined, PlusOutlined, RightOutlined, SaveOutlined, SwapOutlined } from '@ant-design/icons';
import DateObject from 'react-date-object';
import persian from 'react-date-object/calendars/persian';
import persianFa from 'react-date-object/locales/persian_fa';
import gregorian from 'react-date-object/calendars/gregorian';
import gregorianEn from 'react-date-object/locales/gregorian_en';
import { toPersianNumber } from '../../utils/persianNumberFormatter';
import { HARD_CODED_UNIT_OPTIONS } from '../../utils/unitConversions';
import { CREATE_NEW_BUNDLE_VALUE, USE_SOURCE_BUNDLE_VALUE, isCreateNewBundleValue } from '../../utils/productionBundles';
import DeliveryProgressBar from './DeliveryProgressBar';
import {
  type DeliveryType,
  type RemainderMode,
  calculatePieceQuantity,
  computeConvertedSubQuantity,
  getDeliveryMainQuantity,
  resolveDeliveryType,
  resolveStageRemainderState,
} from '../../utils/productionDeliveryRows';
import { useDeliveryBundleLabels } from './useDeliveryBundleLabels';
import UnitCalculatorButton from './UnitCalculatorButton';
import type { DestinationBundleOption } from '../../utils/destinationBundleOptions';

export type StageHandoverPiece = {
  key: string;
  name: string;
  length: number;
  width: number;
  quantity: number;
  totalQuantity: number;
  mainUnit: string;
  subUnit: string;
  subUsage: number;
  sourceQty: number;
  handoverQty?: number;
};

export type StageHandoverDeliveryRow = {
  key: string;
  deliveryType?: DeliveryType;
  pieceKey?: string;
  name?: string;
  length?: number;
  width?: number;
  conversionWidthMm?: number;
  quantity?: number;
  mainUnit: string;
  subUnit: string;
  mainQuantity: number;
  subQuantity: number;
  deliveredQty: number;
  sourceBundleId?: string | null;
  sourceShelfId?: string | null;
  sourceBundleLabel?: string | null;
  targetBundleId?: string | null;
  targetBundleLabel?: string | null;
  /** توضیح تحویل‌دهنده برای همین ردیف. */
  giverNote?: string;
};

export type StageHandoverGroup = {
  key: string;
  rowIndex: number;
  categoryLabel: string;
  selectedProductId: string | null;
  selectedProductName: string;
  selectedProductCode: string;
  sourceShelfId: string | null;
  sourceBundleId?: string | null;
  targetShelfId: string | null;
  deliveryType?: DeliveryType;
  productWidthMm?: number | null;
  pieces: StageHandoverPiece[];
  orderPieces: StageHandoverPiece[];
  deliveryRows: StageHandoverDeliveryRow[];
  totalSourceQty: number;
  totalOrderQty: number;
  totalHandoverQty: number;
  collapsed: boolean;
  isConfirmed: boolean;
  previousDeliveryRows?: StageHandoverDeliveryRow[];
  previousDeliveredQty?: number;
  previousWasteQty?: number;
  remainderMode?: RemainderMode;
  wasteQty?: number;
  wasteBundleId?: string | null;
};

export type StageHandoverConfirm = {
  confirmed: boolean;
  userName?: string | null;
  userId?: string | null;
  at?: string | null;
};

export type StageHandoverTrafficType = 'incoming' | 'outgoing';

export type StageHandoverTaskOption = {
  value: string;
  label: string;
  shelfId?: string | null;
  shelfLabel?: string | null;
};

export type StageHandoverBundleOption = {
  value: string;
  label: string;
  shelfId?: string | null;
  stock?: number;
  disabled?: boolean;
};

interface TaskHandoverModalProps {
  open: boolean;
  loading: boolean;
  error?: string;
  locked?: boolean;
  legacy?: boolean;
  taskName: string;
  sourceStageName: string;
  nextStageName?: string | null;
  giverName: string;
  receiverName: string;
  trafficType: StageHandoverTrafficType;
  trafficTypeEditable: boolean;
  sourceStageValue: string | null; // "__central__" for central warehouse
  destinationStageId: string | null;
  stageOptions: StageHandoverTaskOption[];
  bundleOptionsByProduct?: Record<string, StageHandoverBundleOption[]>;
  destinationBundleOptions?: DestinationBundleOption[];
  /** Legacy shelf props are accepted for callers with persisted/read-only forms;
   * shelf selection is no longer rendered and package rows determine source shelf. */
  sourceShelfId?: string | null;
  centralSourceShelfOptions?: StageHandoverTaskOption[];
  shelfOptions?: StageHandoverTaskOption[];
  targetShelfId?: string | null;
  groups: StageHandoverGroup[];
  giverConfirmation: StageHandoverConfirm;
  receiverConfirmation: StageHandoverConfirm;
  canEditGiverNotes?: boolean;
  onCancel: () => void;
  onSave: () => void;
  onTrafficTypeChange: (nextType: StageHandoverTrafficType) => void;
  onSourceStageChange: (value: string | null) => void;
  onDestinationStageChange: (taskId: string | null) => void;
  onToggleGroup: (groupIndex: number, collapsed: boolean) => void;
  onDeliveryTypeChange?: (groupIndex: number, deliveryType: DeliveryType) => void;
  onAddAllBomPieces?: (groupIndex: number) => void;
  onRemainderChange?: (
    groupIndex: number,
    patch: Partial<Pick<StageHandoverGroup, 'remainderMode' | 'wasteQty' | 'wasteBundleId'>>
  ) => void;
  onConfirmGroup: (groupIndex: number) => void;
  onDeliveryRowAdd: (groupIndex: number) => void;
  onDeliveryRowsDelete: (groupIndex: number, rowKeys: string[]) => void;
  onDeliveryRowsTransfer: (
    sourceGroupIndex: number,
    rowKeys: string[],
    targetGroupIndex: number,
    mode: 'copy' | 'move'
  ) => void;
  onDeliveryRowFieldChange: (
    groupIndex: number,
    rowKey: string,
    field: keyof Omit<StageHandoverDeliveryRow, 'key'>,
    value: any
  ) => void;
  onSourceShelfChange?: (shelfId: string | null) => void;
  onTargetShelfChange?: (shelfId: string | null) => void;
  onTargetShelfScan?: (shelfId: string) => void;
  onConfirmGiver: () => void;
  onConfirmReceiver: () => void;
}

const toEnglishDigits = (value: any) =>
  String(value ?? '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

const normalizeNumberInput = (value: any) =>
  toEnglishDigits(value).replace(/,/g, '').replace(/\u066C/g, '').trim();

const addCommas = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const formatGroupedInput = (value: any) => {
  const raw = normalizeNumberInput(value);
  if (!raw) return '';
  const sign = raw.startsWith('-') ? '-' : '';
  const unsigned = raw.replace(/-/g, '');
  const [intPartRaw, decimalPart] = unsigned.split('.');
  const intPart = (intPartRaw || '0').replace(/^0+(?=\d)/, '');
  const grouped = addCommas(intPart || '0');
  const withDecimal = decimalPart !== undefined ? `${grouped}.${decimalPart}` : grouped;
  return toPersianNumber(`${sign}${withDecimal}`);
};

const parseNumberInput = (value: any) => {
  const normalized = normalizeNumberInput(value);
  if (!normalized) return 0;
  const parsed = parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
};

const toQty = (value: number) => {
  const rounded = Math.round((value || 0) * 100) / 100;
  return formatGroupedInput(rounded);
};

const calcDeliveredQty = getDeliveryMainQuantity;

const getUnitSummaryLabel = (units: Array<string | null | undefined>) => {
  const unique = Array.from(
    new Set(
      units
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    )
  );
  if (!unique.length) return '';
  if (unique.length === 1) return unique[0];
  return 'واحدهای مختلف';
};

const formatDateTime = (raw: string | null | undefined) => {
  if (!raw) return '-';
  try {
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return '-';
    return new DateObject({
      date,
      calendar: gregorian,
      locale: gregorianEn,
    })
      .convert(persian, persianFa)
      .format('YYYY/MM/DD HH:mm');
  } catch {
    return '-';
  }
};

const TaskHandoverModal: React.FC<TaskHandoverModalProps> = ({
  open,
  loading,
  locked = false,
  error = '',
  taskName,
  sourceStageName,
  nextStageName = null,
  giverName,
  receiverName,
  trafficType,
  trafficTypeEditable,
  sourceStageValue,
  destinationStageId,
  stageOptions,
  bundleOptionsByProduct = {},
  destinationBundleOptions = [],
  targetShelfId = null,
  groups,
  giverConfirmation,
  receiverConfirmation,
  canEditGiverNotes = false,
  legacy = false,
  onCancel,
  onSave,
  onTrafficTypeChange,
  onSourceStageChange,
  onDestinationStageChange,
  onToggleGroup,
  onDeliveryTypeChange,
  onAddAllBomPieces,
  onRemainderChange,
  onConfirmGroup,
  onDeliveryRowAdd,
  onDeliveryRowsDelete,
  onDeliveryRowsTransfer,
  onDeliveryRowFieldChange,
  onConfirmGiver,
  onConfirmReceiver,
}) => {
  const [selectedRowKeysByGroup, setSelectedRowKeysByGroup] = useState<Record<string, string[]>>({});
  const bundleLabels = useDeliveryBundleLabels(open, groups);
  const [transferDialog, setTransferDialog] = useState<{
    sourceGroupIndex: number;
    rowKeys: string[];
    mode: 'copy' | 'move';
  } | null>(null);
  const [transferTargetGroupIndex, setTransferTargetGroupIndex] = useState<number | null>(null);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    setSelectedRowKeysByGroup((prev) => {
      const next: Record<string, string[]> = {};
      groups.forEach((group) => {
        const allowed = new Set((group.deliveryRows || []).map((row) => String(row.key)));
        const current = prev[group.key] || [];
        const filtered = current.filter((key) => allowed.has(String(key)));
        if (filtered.length > 0) next[group.key] = filtered;
      });
      return next;
    });
  }, [groups]);

  const hasSameShelfRoute = !locked && Boolean(targetShelfId && groups.some((group) =>
    (group.deliveryRows || []).some((row) => row.sourceShelfId && String(row.sourceShelfId) === String(targetShelfId))
  ));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobile(window.innerWidth < 768);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const stageOptionMap = useMemo(() => {
    const map = new Map<string, StageHandoverTaskOption>();
    (stageOptions || []).forEach((option) => {
      map.set(String(option.value), option);
    });
    return map;
  }, [stageOptions]);

  const destinationStageOption = useMemo(() => {
    if (!destinationStageId) return null;
    return stageOptionMap.get(String(destinationStageId)) || null;
  }, [destinationStageId, stageOptionMap]);

  const transferTargets = useMemo(
    () => groups.map((group, index) => ({
      value: index,
      label: `${group.selectedProductName || '-'}${group.selectedProductCode ? ` (${group.selectedProductCode})` : ''}`,
    })),
    [groups]
  );

  const giverNotes = useMemo(() => Array.from(new Set(
    groups.flatMap((group) => (group.deliveryRows || [])
      .map((row) => String(row?.giverNote || '').trim())
      .filter(Boolean))
  )), [groups]);

  const getSelectedRowKeys = (groupKey: string) => selectedRowKeysByGroup[groupKey] || [];

  const setSelectedRowKeys = (groupKey: string, rowKeys: string[]) => {
    setSelectedRowKeysByGroup((prev) => ({ ...prev, [groupKey]: rowKeys }));
  };

  const openTransferDialog = (sourceGroupIndex: number, rowKeys: string[], mode: 'copy' | 'move') => {
    if (!rowKeys.length || locked) return;
    setTransferDialog({ sourceGroupIndex, rowKeys, mode });
    setTransferTargetGroupIndex(sourceGroupIndex);
  };

  const confirmTransferRows = () => {
    if (!transferDialog) return;
    if (transferTargetGroupIndex === null || transferTargetGroupIndex < 0) return;
    onDeliveryRowsTransfer(
      transferDialog.sourceGroupIndex,
      transferDialog.rowKeys,
      transferTargetGroupIndex,
      transferDialog.mode
    );
    const sourceGroup = groups[transferDialog.sourceGroupIndex];
    if (sourceGroup) {
      setSelectedRowKeys(sourceGroup.key, []);
    }
    setTransferDialog(null);
    setTransferTargetGroupIndex(null);
  };

  const handleDeliveryRowKeyDown = (e: React.KeyboardEvent<HTMLElement>, groupIndex: number) => {
    if (locked) return;
    const isSaveShortcut = e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey;
    if (isSaveShortcut) {
      e.preventDefault();
      e.stopPropagation();
      onConfirmGroup(groupIndex);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const key = groups[groupIndex]?.key;
      if (key) setSelectedRowKeys(key, []);
      onToggleGroup(groupIndex, true);
    }
  };

  const handleDeliveryNumericKeyDown = (e: React.KeyboardEvent<HTMLElement>, groupIndex: number) => {
    if (!(e.ctrlKey || e.metaKey || e.altKey)) {
      const allowedKeys = new Set([
        'Backspace',
        'Delete',
        'Tab',
        'Enter',
        'Escape',
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        '.',
        ',',
        '-',
      ]);
      const key = e.key;
      const isDigit = /^[0-9]$/.test(key) || /^[۰-۹]$/.test(key) || /^[٠-٩]$/.test(key);
      if (!isDigit && !allowedKeys.has(key)) {
        e.preventDefault();
      }
    }
    handleDeliveryRowKeyDown(e, groupIndex);
  };

  return (
    <Modal
      title="فرم تحویل کالا"
      width={1440}
      className="production-delivery-modal"
      zIndex={11000}
      open={open}
      onCancel={onCancel}
      confirmLoading={loading}
      destroyOnHidden
      styles={{ body: { overflowY: 'auto', overflowX: 'hidden' } }}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          انصراف
        </Button>,
        !legacy && <Button key="save" type="primary" loading={loading} onClick={onSave}>
          ذخیرهٔ پیش‌نویس تحویل
        </Button>,
      ]}
    >
      <div className="production-delivery-content space-y-4" dir="rtl">
        {error && <div role="alert" className="whitespace-pre-line break-words rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">{error}</div>}
        <div className="rounded-lg bg-amber-50 p-3 text-sm">{legacy
          ? 'سابقهٔ ثبت‌شده: موجودی این فرم قبلاً منتقل شده است. تأیید فقط امضای مسئول را ثبت می‌کند؛ اصلاح مقدار به بررسی مغایرت نیاز دارد.'
          : 'ذخیرهٔ این فرم موجودی را تغییر نمی‌دهد. سپس در بخش «ارسال و دریافت مواد»، تحویل‌دهنده ارسال و تحویل‌گیرنده مقدار واقعی را جداگانه تأیید می‌کنند.'}</div>
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-3">
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => onTrafficTypeChange('incoming')}
                disabled={!trafficTypeEditable || locked}
                className={`rounded-xl border-2 p-3 text-right transition-all ${trafficType === 'incoming' ? 'border-green-500 bg-green-50 shadow-sm' : 'border-gray-200 bg-white hover:border-green-300'} disabled:cursor-not-allowed disabled:opacity-60`}
              >
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-green-100 text-green-700">
                    <ArrowDownOutlined className="text-xl" />
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-gray-800">ورود به مرحله</span>
                    <span className="block text-xs text-gray-500">{taskName}</span>
                  </span>
                </div>
              </button>
              <button
                type="button"
                onClick={() => onTrafficTypeChange('outgoing')}
                disabled={!trafficTypeEditable || locked}
                className={`rounded-xl border-2 p-3 text-right transition-all ${trafficType === 'outgoing' ? 'border-red-500 bg-red-50 shadow-sm' : 'border-gray-200 bg-white hover:border-red-300'} disabled:cursor-not-allowed disabled:opacity-60`}
              >
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-red-100 text-red-700">
                    <ArrowUpOutlined className="text-xl" />
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-gray-800">خروج از مرحله</span>
                    <span className="block text-xs text-gray-500">{taskName}</span>
                  </span>
                </div>
              </button>
            </div>

            {trafficType === 'incoming' ? (
              <>
                <div>
                  <div className="text-xs text-gray-500 mb-1">ورود از مرحله</div>
                  <Select
                    value={sourceStageValue || '__central__'}
                    onChange={(value) => onSourceStageChange(value || null)}
                    disabled={!trafficTypeEditable || locked}
                    options={[
                      { value: '__central__', label: 'انبار مرکزی' },
                      ...(stageOptions || []).map((option) => ({ value: option.value, label: option.label })),
                    ]}
                    className="w-full"
                    getPopupContainer={() => document.body}
                    showSearch
                    optionFilterProp="label"
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <div className="text-xs text-gray-500 mb-1">تحویل به مرحله</div>
                  <Select
                    value={destinationStageId}
                    onChange={(value) => onDestinationStageChange(value || null)}
                    disabled={!trafficTypeEditable || locked}
                    options={(stageOptions || []).map((option) => ({ value: option.value, label: option.label }))}
                    optionRender={(option) => <div className="whitespace-normal leading-6">{option.label}</div>}
                    title={stageOptions.find((option) => option.value === destinationStageId)?.label}
                    className="w-full"
                    getPopupContainer={() => document.body}
                    showSearch
                    optionFilterProp="label"
                    placeholder="انتخاب مرحله مقصد"
                  />
                </div>
              </>
            )}
            {hasSameShelfRoute ? (
              <div role="alert" className="text-xs font-medium text-amber-700">قفسه مبدأ و مقصد یکسان است؛ مرحله یا قفسه مقصد را تغییر دهید.</div>
            ) : null}
          </div>
        </div>

        {groups.length === 0 ? (
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs text-gray-500">
            موردی برای تحویل ثبت نشده است.
          </div>
        ) : (
          groups.map((group, groupIndex) => {
            const selectedRowKeys = getSelectedRowKeys(group.key);
            const bundleOptions = group.selectedProductId
              ? (bundleOptionsByProduct[String(group.selectedProductId)] || [])
              : [];
            const groupDeliveryType = resolveDeliveryType(group);
            const consumptionUnitLabel = getUnitSummaryLabel((group.pieces || []).map((piece) => piece.mainUnit));
            const previousDeliveryRows = Array.isArray(group.previousDeliveryRows) ? group.previousDeliveryRows : [];
            const previousDeliveredQty = Math.max(
              0,
              parseNumberInput(
                group.previousDeliveredQty
                  ?? previousDeliveryRows.reduce(
                    (sum, row) => sum + calcDeliveredQty(row, row?.deliveryType ? resolveDeliveryType(row) : groupDeliveryType),
                    0
                  )
              )
            );
            const currentDeliveredQty = getHandoverCurrentQuantity(group);
            const totalDeliveredWithHistory = previousDeliveredQty + currentDeliveredQty;
            const requiredOrderQty = Math.max(0, parseNumberInput(group.totalOrderQty || group.totalSourceQty));
            const currentSubQuantity = (group.deliveryRows || []).reduce(
              (sum, row) => sum + Math.max(0, parseNumberInput(row?.subQuantity)),
              0
            );
            const previousSubQuantity = previousDeliveryRows.reduce(
              (sum, row) => sum + Math.max(0, parseNumberInput(row?.subQuantity)),
              0
            );
            const totalSubQuantity = previousSubQuantity + currentSubQuantity;
            const requiredSubQuantity = (group.pieces || []).reduce(
              (sum, piece) => sum + Math.max(0, parseNumberInput((piece as any)?.subUsage ?? (piece as any)?.sub_usage)),
              0
            );
            const subUnitLabel = getUnitSummaryLabel([
              ...(group.deliveryRows || []).map((row) => row.subUnit),
              ...previousDeliveryRows.map((row) => row.subUnit),
              ...(group.pieces || []).map((piece) => piece.subUnit),
            ]);
            const deliveryUnitLabel = getUnitSummaryLabel([
              ...(group.deliveryRows || []).map((row) => row.mainUnit),
              ...previousDeliveryRows.map((row) => row.mainUnit),
            ]) || consumptionUnitLabel;
            const headerToneClass = 'bg-[#1f4534] text-white shadow-sm border-b border-[#17372a]';
            const headerButtonClass = '!text-white hover:!text-white/90';
            const containerClass = 'rounded-xl border border-gray-200 bg-white';
            const headerMetaClass = 'text-white/90';

            return (
              <div key={group.key} className={containerClass}>
                <div className={`px-3 py-2 flex items-center justify-between gap-2 ${headerToneClass}`}>
                  <div className="min-w-0">
                    <div className="text-xs">دسته‌بندی: {group.categoryLabel || '-'}</div>
                    <div className="text-base sm:text-lg leading-6 font-bold whitespace-normal break-words">
                      محصول: {group.selectedProductName || '-'}
                      {group.selectedProductCode ? ` (${group.selectedProductCode})` : ''}
                    </div>
                    <div className={`text-[11px] mt-0.5 ${headerMetaClass}`}>
                      مورد نیاز کل سفارش: <span className="font-semibold">{toQty(requiredOrderQty)}</span>
                      {consumptionUnitLabel ? <span className="font-semibold mr-1">{consumptionUnitLabel}</span> : null}
                      <span className="mx-1">|</span>
                      مقدار این فرم: <span className="font-semibold">{toQty(currentDeliveredQty)}</span>
                      {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                      {subUnitLabel ? (
                        <>
                          <span className="mx-1">/</span>
                          <span className="font-semibold">{toQty(currentSubQuantity)}</span>
                          <span className="font-semibold mr-1">{subUnitLabel}</span>
                        </>
                      ) : null}
                    </div>
                    <DeliveryProgressBar
                      delivered={currentDeliveredQty}
                      required={requiredOrderQty}
                      className="max-w-md text-white/90"
                    />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="text"
                      size="small"
                      className={headerButtonClass}
                      icon={<SaveOutlined />}
                      onClick={() => onConfirmGroup(groupIndex)}
                      disabled={locked}
                    />
                    {group.isConfirmed && (
                      <span className="text-[11px] bg-white/20 rounded px-2 py-0.5">{legacy ? 'ثبت شده' : 'آمادهٔ ذخیرهٔ پیش‌نویس'}</span>
                    )}
                    <Button
                      type="text"
                      size="small"
                      className={headerButtonClass}
                      icon={<RightOutlined className={`transition-transform ${group.collapsed ? '' : 'rotate-90'}`} />}
                      onClick={() => onToggleGroup(groupIndex, !group.collapsed)}
                    />
                  </div>
                </div>

                {!group.collapsed && (
                  <div className="p-3">
                    <div className="mt-3 rounded-lg border border-[#c9b29a] bg-[#f7f1ea] p-3 space-y-3">
                      <div className="text-xs font-medium text-[#17372a]">
                        {trafficType === 'incoming'
                          ? `از مرحله "${sourceStageName}" به مرحله "${taskName}" چه مقدار تحویل می‌دهید؟`
                          : `از مرحله "${taskName}" به مرحله "${destinationStageOption?.label || nextStageName || 'مرحله مقصد'}" چه مقدار تحویل می‌دهید؟`}
                      </div>

                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-medium text-[#17372a]">نوع تحویل:</span>
                          <Segmented
                            size="small"
                            value={group.deliveryType || 'bulk'}
                            onChange={(val) => onDeliveryTypeChange?.(groupIndex, val as DeliveryType)}
                            disabled={locked}
                            options={[
                              { label: 'تحویل فله‌ای', value: 'bulk' },
                              { label: 'تحویل قطعه‌ای', value: 'piece' },
                            ]}
                          />
                        </div>
                        {resolveDeliveryType(group) === 'piece' && ((group.pieces && group.pieces.length > 0) || (group.orderPieces && group.orderPieces.length > 0)) ? (
                          <Button
                            size="small"
                            type="link"
                            disabled={locked}
                            icon={<PlusOutlined />}
                            onClick={() => onAddAllBomPieces?.(groupIndex)}
                            className="!text-[#17372a] hover:!text-[#1f4534] text-xs p-0"
                          >
                            بارگذاری همه قطعات مرحله
                          </Button>
                        ) : null}
                      </div>

                      {previousDeliveryRows.length > 0 ? (
                        <div className="rounded-lg border border-blue-100 bg-blue-50 p-2">
                          <div className="text-[11px] text-blue-800 mb-1">
                            مقادیر تحویل‌شده قبلی (غیرقابل تغییر)
                          </div>
                          <ResizableTable
                            size="small"
                            pagination={false}
                            dataSource={previousDeliveryRows}
                            rowKey="key"
                            scroll={{ x: true }}
                            columns={[
                              {
                                title: 'نوع تحویل',
                                key: 'deliveryType',
                                width: 90,
                                render: (_: any, record: StageHandoverDeliveryRow) => (
                                  <Tag color={resolveDeliveryType(record) === 'piece' ? 'purple' : 'cyan'}>
                                    {resolveDeliveryType(record) === 'piece' ? 'قطعه‌ای' : 'فله‌ای'}
                                  </Tag>
                                ),
                              },
                              {
                                title: 'نام قطعه',
                                dataIndex: 'name',
                                key: 'name',
                                width: 160,
                                render: (value: string, record: StageHandoverDeliveryRow) => (
                                  <span className="font-medium">{resolveDeliveryType(record) === 'piece' ? (value || '-') : 'تحویل فله‌ای'}</span>
                                ),
                              },
                              {
                                title: 'طول',
                                dataIndex: 'length',
                                key: 'length',
                                width: 80,
                                render: (value: number, record: StageHandoverDeliveryRow) => (resolveDeliveryType(record) === 'piece' && value ? toQty(value) : '-'),
                              },
                              {
                                title: 'عرض',
                                dataIndex: 'width',
                                key: 'width',
                                width: 80,
                                render: (value: number, record: StageHandoverDeliveryRow) => (resolveDeliveryType(record) === 'piece' && value ? toQty(value) : '-'),
                              },
                              {
                                title: 'تعداد',
                                dataIndex: 'quantity',
                                key: 'quantity',
                                width: 80,
                                render: (value: number, record: StageHandoverDeliveryRow) => (resolveDeliveryType(record) === 'piece' && value ? toQty(value) : '-'),
                              },
                              {
                                title: 'واحد اصلی',
                                dataIndex: 'mainUnit',
                                key: 'mainUnit',
                                width: 100,
                                render: (value: string) => <span className="text-gray-700">{value || '-'}</span>,
                              },
                              {
                                title: 'واحد فرعی',
                                dataIndex: 'subUnit',
                                key: 'subUnit',
                                width: 100,
                                render: (value: string) => <span className="text-gray-700">{value || '-'}</span>,
                              },
                              {
                                title: 'مقدار واحد فرعی',
                                dataIndex: 'subQuantity',
                                key: 'subQuantity',
                                width: 120,
                                render: (value: number) => <span className="font-semibold text-[#17372a]">{toQty(value)}</span>,
                              },
                              {
                                title: 'مقدار واحد اصلی',
                                dataIndex: 'mainQuantity',
                                key: 'mainQuantity',
                                width: 120,
                                render: (_value: number, record: StageHandoverDeliveryRow) => (
                                  <span className="font-semibold text-[#17372a]">
                                    {toQty(calcDeliveredQty(record, record?.deliveryType ? resolveDeliveryType(record) : groupDeliveryType))}
                                  </span>
                                ),
                              },
                            ]}
                          />
                          <div className="mt-2 text-[11px] text-blue-900">
                            جمع مقادیر تحویل شده قبلی: <span className="font-semibold">{toQty(previousDeliveredQty)}</span>
                            {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex items-center gap-2 flex-wrap">
                        <Button type="dashed" icon={<PlusOutlined />} onClick={() => onDeliveryRowAdd(groupIndex)} disabled={locked}>
                          افزودن ردیف تحویل
                        </Button>
                        <Button
                          icon={<DeleteOutlined />}
                          danger
                          disabled={locked || selectedRowKeys.length === 0}
                          onClick={() => onDeliveryRowsDelete(groupIndex, selectedRowKeys)}
                        >
                          حذف
                        </Button>
                        <Button
                          icon={<CopyOutlined />}
                          disabled={locked || selectedRowKeys.length === 0}
                          onClick={() => openTransferDialog(groupIndex, selectedRowKeys, 'copy')}
                        >
                          کپی
                        </Button>
                        <Button
                          icon={<SwapOutlined />}
                          disabled={locked || selectedRowKeys.length === 0}
                          onClick={() => openTransferDialog(groupIndex, selectedRowKeys, 'move')}
                        >
                          جابجایی
                        </Button>
                      </div>

                      {(() => {
                        const isPiece = resolveDeliveryType(group) === 'piece';
                        const hasStageNamedPieces = Array.isArray(group.pieces) && group.pieces.some(
                          (p) => (Number(p?.length) > 0 || Number(p?.width) > 0)
                            || (String(p?.name || '').trim() !== '' && String(p?.name || '').trim() !== 'تحویل فله‌ای')
                        );
                        const availablePieces = hasStageNamedPieces
                          ? group.pieces
                          : ((group.orderPieces && group.orderPieces.length > 0) ? group.orderPieces : (group.pieces || []));

                        const pieceColumns = [
                          {
                            title: 'نام قطعه',
                            dataIndex: 'name',
                            key: 'name',
                            width: isMobile ? 180 : 150,
                            render: (value: string, record: StageHandoverDeliveryRow) => {
                              const uniquePieces = Array.from(
                                (availablePieces || []).reduce((map, p) => {
                                  const k = String(p.name || p.key || '').trim();
                                  if (!k) return map;
                                  const existing = map.get(k);
                                  if (!existing) {
                                    map.set(k, { ...p });
                                  } else {
                                    map.set(k, {
                                      ...existing,
                                      totalQuantity: (existing.totalQuantity || existing.quantity || 0) + (p.totalQuantity || p.quantity || 0),
                                      subUsage: (existing.subUsage || 0) + (p.subUsage || 0),
                                      sourceQty: (existing.sourceQty || 0) + (p.sourceQty || 0),
                                      handoverQty: (existing.handoverQty || 0) + (p.handoverQty || 0),
                                    });
                                  }
                                  return map;
                                }, new Map<string, StageHandoverPiece>()).values()
                              );
                              const pieceOptions = uniquePieces.map((p) => ({
                                label: `${p.name} (${toQty(p.length || 0)}×${toQty(p.width || 0)})`,
                                value: p.name,
                              }));
                              if (locked) {
                                return <span className="font-semibold text-gray-800">{value || '-'}</span>;
                              }
                              return (
                                <Select
                                  value={value || undefined}
                                  placeholder="انتخاب از قطعات"
                                  allowClear
                                  showSearch
                                  options={pieceOptions}
                                  className="w-full min-w-0"
                                  getPopupContainer={() => document.body}
                                  onSearch={(text) => {
                                    if (text && !pieceOptions.some((o) => o.value === text)) {
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'name', text);
                                    }
                                  }}
                                  onChange={(pieceName) => {
                                    const found = uniquePieces.find((p) => p.name === pieceName);
                                    onDeliveryRowFieldChange(groupIndex, String(record.key), 'name', pieceName || '');
                                    if (found) {
                                      const pieceCount = found.totalQuantity || found.quantity || 1;
                                      const resolvedMainUnit = found.mainUnit || record.mainUnit;
                                      const resolvedSubUnit = found.subUnit || record.subUnit;
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'pieceKey', found.key);
                                      if (found.mainUnit) onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainUnit', found.mainUnit);
                                      if (found.subUnit) onDeliveryRowFieldChange(groupIndex, String(record.key), 'subUnit', found.subUnit);
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'length', found.length || 0);
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'width', found.width || 0);
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'quantity', pieceCount);
                                      const pQty = calculatePieceQuantity(
                                        found.length,
                                        found.width,
                                        pieceCount,
                                        (found as any).totalUsage ?? found.handoverQty ?? found.sourceQty
                                      );
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainQuantity', pQty);
                                      const convertedSub = computeConvertedSubQuantity({
                                        mainQuantity: pQty,
                                        subQuantity: found.subUsage ?? record.subQuantity,
                                        mainUnit: resolvedMainUnit,
                                        subUnit: resolvedSubUnit,
                                        conversionWidthMm: record.conversionWidthMm,
                                        productWidthMm: group.productWidthMm,
                                      });
                                      onDeliveryRowFieldChange(
                                        groupIndex,
                                        String(record.key),
                                        'subQuantity',
                                        convertedSub !== null ? convertedSub : (Number(found.subUsage) || 0)
                                      );
                                    }
                                  }}
                                />
                              );
                            },
                          },
                          {
                            title: 'طول',
                            dataIndex: 'length',
                            key: 'length',
                            width: isMobile ? 110 : 85,
                            render: (value: number, record: StageHandoverDeliveryRow) => (
                              <InputNumber
                                value={value}
                                className="w-full persian-number"
                                stringMode
                                formatter={(v) => formatGroupedInput(v)}
                                parser={(v) => parseNumberInput(v)}
                                onChange={(nextVal) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'length', nextVal)}
                                onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                disabled={locked}
                              />
                            ),
                          },
                          {
                            title: 'عرض',
                            dataIndex: 'width',
                            key: 'width',
                            width: isMobile ? 110 : 85,
                            render: (value: number, record: StageHandoverDeliveryRow) => (
                              <InputNumber
                                value={value}
                                className="w-full persian-number"
                                stringMode
                                formatter={(v) => formatGroupedInput(v)}
                                parser={(v) => parseNumberInput(v)}
                                onChange={(nextVal) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'width', nextVal)}
                                onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                disabled={locked}
                              />
                            ),
                          },
                          {
                            title: 'تعداد قطعه',
                            dataIndex: 'quantity',
                            key: 'quantity',
                            width: isMobile ? 110 : 85,
                            render: (value: number, record: StageHandoverDeliveryRow) => (
                              <InputNumber
                                value={value}
                                className="w-full persian-number"
                                stringMode
                                formatter={(v) => formatGroupedInput(v)}
                                parser={(v) => parseNumberInput(v)}
                                onChange={(nextVal) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'quantity', nextVal)}
                                onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                disabled={locked}
                              />
                            ),
                          },
                        ];

                        const bundleColumns = [
                          {
                            title: 'بسته برداشت',
                            dataIndex: 'sourceBundleId',
                            key: 'sourceBundleId',
                            width: isMobile ? 220 : 180,
                            render: (value: string | null | undefined, record: StageHandoverDeliveryRow) => {
                              const sourceOption = bundleOptions.find((option) => String(option.value) === String(value || ''));
                              const sourceLabel = bundleLabels[String(value || '')] || record.sourceBundleLabel || sourceOption?.label || (value ? 'در حال دریافت شماره بسته…' : 'ثبت نشده');
                              if (locked) {
                                return <span className="block rounded-md border border-gray-300 bg-gray-100 px-2 py-1.5 text-sm font-semibold text-gray-800">{sourceLabel}</span>;
                              }
                              return (
                                <div><QrScanPopover label="اسکن QR بسته برداشت" onScan={scan=>onDeliveryRowFieldChange(groupIndex,String(record.key),'sourceBundleId',resolveQrOption(scan,'product_bundles',bundleOptions))}/><Select
                                  value={value || undefined}
                                  placeholder="انتخاب بسته"
                                  options={value && !bundleOptions.some((option) => String(option.value) === String(value))
                                    ? [{ label: sourceLabel, value }, ...bundleOptions]
                                    : bundleOptions}
                                  showSearch
                                  optionFilterProp="label"
                                  className="w-full"
                                  getPopupContainer={() => document.body}
                                  onChange={(bundleId) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'sourceBundleId', bundleId || null)}
                                  disabled={locked}
                                /></div>
                              );
                            },
                          },
                          {
                            title: 'بسته تحویل مقصد',
                            dataIndex: 'targetBundleId',
                            key: 'targetBundleId',
                            width: isMobile ? 260 : 200,
                            render: (value: string | null | undefined, record: StageHandoverDeliveryRow) => {
                              const selectValue = value && String(value) === String(record.sourceBundleId || '')
                                ? USE_SOURCE_BUNDLE_VALUE
                                : (value || CREATE_NEW_BUNDLE_VALUE);
                              const sourceBundleOption = bundleOptions.find((option) => String(option.value) === String(record.sourceBundleId || ''));
                              const isPartialSourceBundle = Number(sourceBundleOption?.stock || 0) > calcDeliveredQty(record, groupDeliveryType) + 0.000001;
                              const destinationOptions = [
                                { label: 'ساخت بسته جدید', value: CREATE_NEW_BUNDLE_VALUE },
                                {
                                  label: isPartialSourceBundle ? 'همان بسته محصول مبدأ (فقط در انتقال کامل بسته)' : 'همان بسته محصول مبدأ',
                                  value: USE_SOURCE_BUNDLE_VALUE,
                                  disabled: !record.sourceBundleId || isPartialSourceBundle,
                                },
                                ...destinationBundleOptions
                                  .filter((option) => String(option.value) !== String(record.sourceBundleId || ''))
                                  .map((option) => ({
                                    ...option,
                                    disabled: Boolean(option.disabled || (option.stock && option.stock > 0 && targetShelfId && option.shelfId && String(option.shelfId) !== String(targetShelfId))),
                                  })),
                              ];
                              if (value && String(value) !== String(record.sourceBundleId || '')
                                && !destinationOptions.some((option) => String(option.value) === String(value))) {
                                destinationOptions.push({ label: record.targetBundleLabel || 'بسته بدون شماره', value } as any);
                              }
                              const sourceLabel = bundleLabels[String(record.sourceBundleId || '')] || record.sourceBundleLabel || sourceBundleOption?.label || 'ثبت نشده';
                              const selectedTargetOption = destinationOptions.find((option) => String(option.value) === String(value || ''));
                              const targetLabel = bundleLabels[String(value || '')] || record.targetBundleLabel
                                || (value === USE_SOURCE_BUNDLE_VALUE || String(value || '') === String(record.sourceBundleId || '') ? sourceLabel : selectedTargetOption?.label)
                                || (isCreateNewBundleValue(value) ? 'بسته جدید' : (value ? 'در حال دریافت شماره بسته…' : 'ثبت نشده'));
                              if (locked) {
                                return <span className="block rounded-md border border-gray-300 bg-gray-100 px-2 py-1.5 text-sm font-semibold text-gray-800">{targetLabel}</span>;
                              }
                              return (
                                <Select
                                  value={selectValue}
                                  placeholder="انتخاب بسته مقصد"
                                  options={destinationOptions}
                                  showSearch
                                  optionFilterProp="label"
                                  className="w-full"
                                  getPopupContainer={() => document.body}
                                  onChange={(bundleId) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'targetBundleId', bundleId)}
                                  disabled={locked}
                                />
                              );
                            },
                          },
                        ];

                        const quantityColumns = [
                          {
                            title: 'واحد اصلی',
                            dataIndex: 'mainUnit',
                            key: 'mainUnit',
                            width: isMobile ? 180 : 120,
                            render: (value: string, record: StageHandoverDeliveryRow) => (
                              <Select
                                value={value || null}
                                options={HARD_CODED_UNIT_OPTIONS as any}
                                onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainUnit', nextValue)}
                                className="w-full"
                                getPopupContainer={() => document.body}
                                onKeyDown={(e) => handleDeliveryRowKeyDown(e, groupIndex)}
                                disabled={locked}
                              />
                            ),
                          },
                          {
                            title: isPiece ? 'مقدار کل قطعه' : 'مقدار واحد اصلی',
                            dataIndex: 'mainQuantity',
                            key: 'mainQuantity',
                            width: isMobile ? 220 : 190,
                            render: (value: number, record: StageHandoverDeliveryRow) => (
                              <div className="flex gap-1 items-center">
                                <InputNumber
                                  value={value}
                                  aria-label="مقدار واحد اصلی تحویل"
                                  className="w-full persian-number"
                                  stringMode
                                  formatter={(v) => formatGroupedInput(v)}
                                  parser={(v) => parseNumberInput(v)}
                                  onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainQuantity', nextValue)}
                                  onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                  disabled={locked}
                                />
                                <UnitCalculatorButton
                                  sourceQty={record.mainQuantity}
                                  pairedQty={record.subQuantity}
                                  sourceUnit={record.mainUnit}
                                  targetUnit={record.subUnit}
                                  direction="main_to_sub"
                                  record={{
                                    ...record,
                                    conversion_width_mm: record.conversionWidthMm ?? group.productWidthMm ?? null,
                                  }}
                                  widthMm={record.conversionWidthMm ?? group.productWidthMm ?? null}
                                  disabled={locked}
                                  onConvert={(converted, nextW) => {
                                    onDeliveryRowFieldChange(groupIndex, String(record.key), 'subQuantity', converted);
                                    if (nextW) {
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'conversionWidthMm', nextW);
                                    }
                                  }}
                                  onReverseConvert={(converted, nextW) => {
                                    onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainQuantity', converted);
                                    if (nextW) {
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'conversionWidthMm', nextW);
                                    }
                                  }}
                                />
                              </div>
                            ),
                          },
                          {
                            title: 'واحد فرعی',
                            dataIndex: 'subUnit',
                            key: 'subUnit',
                            width: isMobile ? 180 : 120,
                            render: (value: string, record: StageHandoverDeliveryRow) => (
                              <Select
                                value={value || null}
                                options={HARD_CODED_UNIT_OPTIONS as any}
                                onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'subUnit', nextValue)}
                                className="w-full"
                                getPopupContainer={() => document.body}
                                onKeyDown={(e) => handleDeliveryRowKeyDown(e, groupIndex)}
                                disabled={locked}
                              />
                            ),
                          },
                          {
                            title: 'مقدار واحد فرعی',
                            dataIndex: 'subQuantity',
                            key: 'subQuantity',
                            width: isMobile ? 220 : 190,
                            render: (value: number, record: StageHandoverDeliveryRow) => (
                              <div className="flex gap-1 items-center">
                                <InputNumber
                                  value={value}
                                  className="w-full persian-number"
                                  stringMode
                                  formatter={(v) => formatGroupedInput(v)}
                                  parser={(v) => parseNumberInput(v)}
                                  onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'subQuantity', nextValue)}
                                  onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                  disabled={locked}
                                />
                                <UnitCalculatorButton
                                  sourceQty={record.subQuantity}
                                  pairedQty={record.mainQuantity}
                                  sourceUnit={record.subUnit}
                                  targetUnit={record.mainUnit}
                                  direction="sub_to_main"
                                  record={{
                                    ...record,
                                    conversion_width_mm: record.conversionWidthMm ?? group.productWidthMm ?? null,
                                  }}
                                  widthMm={record.conversionWidthMm ?? group.productWidthMm ?? null}
                                  disabled={locked}
                                  onConvert={(converted, nextW) => {
                                    onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainQuantity', converted);
                                    if (nextW) {
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'conversionWidthMm', nextW);
                                    }
                                  }}
                                  onReverseConvert={(converted, nextW) => {
                                    onDeliveryRowFieldChange(groupIndex, String(record.key), 'subQuantity', converted);
                                    if (nextW) {
                                      onDeliveryRowFieldChange(groupIndex, String(record.key), 'conversionWidthMm', nextW);
                                    }
                                  }}
                                />
                              </div>
                            ),
                          },
                          {
                            title: '',
                            key: 'actions',
                            width: isMobile ? 96 : 78,
                            render: (_value: any, record: StageHandoverDeliveryRow) => (
                              <div className="flex items-center gap-0.5 task-handover-row-actions">
                                <Popover
                                  title="توضیحات تحویل‌دهنده"
                                  trigger="click"
                                  content={(
                                    <Input.TextArea
                                      value={record.giverNote || ''}
                                      placeholder="توضیحات این ردیف (اختیاری)"
                                      autoSize={{ minRows: 3, maxRows: 6 }}
                                      className="w-64"
                                      readOnly={!canEditGiverNotes || locked}
                                      onChange={(event) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'giverNote', event.target.value)}
                                    />
                                  )}
                                >
                                  <Button
                                    type="text"
                                    size="small"
                                    className={`!w-6 !h-6 !p-0 ${record.giverNote ? '!text-leather-700' : ''}`}
                                    title={canEditGiverNotes && !locked ? 'ویرایش توضیحات تحویل‌دهنده' : 'مشاهده توضیحات تحویل‌دهنده'}
                                    icon={<FileTextOutlined />}
                                  />
                                </Popover>
                                <Button
                                  type="text"
                                  size="small"
                                  className="!w-6 !h-6 !p-0"
                                  icon={<CopyOutlined />}
                                  onClick={() => onDeliveryRowsTransfer(groupIndex, [String(record.key)], groupIndex, 'copy')}
                                  disabled={locked}
                                />
                                <Button
                                  type="text"
                                  size="small"
                                  className="!w-6 !h-6 !p-0"
                                  icon={<SwapOutlined />}
                                  onClick={() => openTransferDialog(groupIndex, [String(record.key)], 'move')}
                                  disabled={locked}
                                />
                                <Button
                                  type="text"
                                  size="small"
                                  className="!w-6 !h-6 !p-0"
                                  danger
                                  icon={<DeleteOutlined />}
                                  onClick={() => onDeliveryRowsDelete(groupIndex, [String(record.key)])}
                                  disabled={locked}
                                />
                              </div>
                            ),
                          },
                        ];

                        const activeColumns = isPiece
                          ? [...bundleColumns, ...pieceColumns, ...quantityColumns]
                          : [...bundleColumns, ...quantityColumns];

                        return (
                          <ResizableTable
                            size={isMobile ? 'middle' : 'small'}
                            pagination={false}
                            dataSource={group.deliveryRows || []}
                            rowKey="key"
                            className="task-handover-delivery-table w-full"
                            tableLayout="fixed"
                            scroll={{ x: 'max-content' }}
                            rowSelection={{
                              selectedRowKeys,
                              columnWidth: isMobile ? 40 : 34,
                              onChange: (keys) => setSelectedRowKeys(group.key, keys.map((k) => String(k))),
                              getCheckboxProps: () => ({ disabled: locked }),
                            }}
                            columns={activeColumns}
                          />
                        );
                      })()}

                      {(() => {
                        const comparisonQty = trafficType === 'incoming' ? requiredOrderQty : Math.max(0, parseNumberInput(group.totalSourceQty));
                        const diff = totalDeliveredWithHistory - comparisonQty;
                        const subDiff = totalSubQuantity - requiredSubQuantity;
                        const diffClass =
                          diff > 0 ? 'text-green-700 font-semibold' : diff < 0 ? 'text-red-700 font-semibold' : 'text-gray-700 font-medium';
                        const remainderSummary = resolveStageRemainderState({
                          totalSourceQty: group.totalSourceQty,
                          currentDeliveredQty,
                          previousDeliveredQty,
                          previousWasteQty: group.previousWasteQty ?? 0,
                          remainderMode: group.remainderMode,
                          requestedWasteQty: group.wasteQty,
                        });
                        const resolvedWasteBundleId =
                          group.wasteBundleId
                          || group.deliveryRows?.find((row) => row.sourceBundleId)?.sourceBundleId
                          || (bundleOptions.length === 1 ? bundleOptions[0].value : null);
                        const stageOwnerLabel = trafficType === 'outgoing' ? `مرحله «${taskName}»` : `مبدأ «${sourceStageName}»`;

                        return (
                          <div className="text-xs flex flex-col gap-2 text-gray-700">
                            <div className="flex flex-col sm:flex-row gap-4 flex-wrap">
                              <span>
                                جمع مقدار این فرم: <span className="font-semibold">{toQty(currentDeliveredQty)}</span>
                                {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                              </span>
                              <span>
                                جمع مقادیر تحویل شده قبلی: <span className="font-semibold">{toQty(previousDeliveredQty)}</span>
                                {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                              </span>
                              <span>
                                مجموع این فرم و تحویل‌های قبلی: <span className="font-semibold">{toQty(totalDeliveredWithHistory)}</span>
                                {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                              </span>
                              <span className={diffClass}>
                                {trafficType === 'incoming' ? 'اختلاف با مقدار مورد نیاز سفارش: ' : 'اختلاف با ورودی این مرحله: '}{toQty(diff)}
                                {deliveryUnitLabel ? <span className="mr-1">{deliveryUnitLabel}</span> : null}
                              </span>
                              {subUnitLabel && requiredSubQuantity > 0 ? (
                                <span className={subDiff > 0 ? 'text-green-700 font-semibold' : subDiff < 0 ? 'text-red-700 font-semibold' : 'text-gray-700 font-medium'}>
                                  اختلاف با مقدار مرجع (واحد فرعی): {toQty(subDiff)}
                                  <span className="mr-1">{subUnitLabel}</span>
                                </span>
                              ) : null}
                              <span>
                                حالت تحویل:{' '}
                                <span className="font-semibold text-[#17372a]">
                                  {resolveDeliveryType(group) === 'piece'
                                    ? `قطعه‌ای (${toPersianNumber((group.deliveryRows || []).reduce((s, r) => s + (Number(r.quantity) || 0), 0))} قطعه)`
                                    : 'فله‌ای'}
                                </span>
                              </span>
                            </div>

                            {onRemainderChange && Number(group.totalSourceQty || 0) > 0 && (remainderSummary.remainingAvailable > 0 || remainderSummary.wasteQty > 0) ? (
                              <div className="pt-2 border-t border-[#e5d9cb] space-y-2">
                                <div className="flex items-center justify-between flex-wrap gap-2">
                                  <span className="font-medium text-[#17372a]">
                                    تعیین تکلیف باقیمانده ({toQty(remainderSummary.remainingAvailable)}{deliveryUnitLabel ? ` ${deliveryUnitLabel}` : ''}):
                                  </span>
                                  <span className="text-[11px] text-gray-600">
                                    {remainderSummary.mode === 'waste'
                                      ? `موجودی باقی‌مانده در ${stageOwnerLabel}: ${toQty(remainderSummary.remainingStageStock)}${deliveryUnitLabel ? ` ${deliveryUnitLabel}` : ''}`
                                      : `به عنوان موجودی فعلی ${stageOwnerLabel} باقی می‌ماند`}
                                  </span>
                                </div>
                                <Radio.Group
                                  size="small"
                                  value={remainderSummary.mode}
                                  disabled={locked}
                                  onChange={(e) => {
                                    const nextMode = e.target.value as RemainderMode;
                                    const firstSourceBundleId =
                                      group.wasteBundleId
                                      || group.deliveryRows?.find((row) => row.sourceBundleId)?.sourceBundleId
                                      || (bundleOptions.length === 1 ? bundleOptions[0].value : null);
                                    onRemainderChange(groupIndex, {
                                      remainderMode: nextMode,
                                      wasteQty: nextMode === 'waste' ? remainderSummary.remainingAvailable : 0,
                                      wasteBundleId: nextMode === 'waste' ? firstSourceBundleId : null,
                                    });
                                  }}
                                >
                                  <Radio value="keep">ثبت به عنوان موجودی فعلی مرحله</Radio>
                                  <Radio value="waste">ثبت به عنوان ضایعات</Radio>
                                </Radio.Group>
                                {remainderSummary.mode === 'waste' ? (
                                  <div className="flex items-center flex-wrap gap-2 pt-1">
                                    <span className="text-[11px] text-gray-600">مقدار ضایعات:</span>
                                    <InputNumber
                                      size="small"
                                      min={0}
                                      max={remainderSummary.remainingAvailable}
                                      value={group.wasteQty ?? remainderSummary.wasteQty}
                                      disabled={locked}
                                      className="w-28 persian-number"
                                      stringMode
                                      formatter={(v) => formatGroupedInput(v)}
                                      parser={(v) => parseNumberInput(v)}
                                      onChange={(val) => {
                                        onRemainderChange(groupIndex, {
                                          remainderMode: 'waste',
                                          wasteQty: Math.min(remainderSummary.remainingAvailable, Math.max(0, parseNumberInput(val))),
                                        });
                                      }}
                                    />
                                    {deliveryUnitLabel ? <span className="text-[11px] text-gray-600">{deliveryUnitLabel}</span> : null}
                                    {bundleOptions.length > 0 ? (
                                      <>
                                        <span className="text-[11px] text-gray-600 mr-2">از بسته:</span>
                                        <Select
                                          size="small"
                                          value={resolvedWasteBundleId || undefined}
                                          placeholder="انتخاب بسته"
                                          disabled={locked}
                                          options={bundleOptions.map((option) => ({ value: option.value, label: option.label }))}
                                          className="min-w-[180px]"
                                          getPopupContainer={() => document.body}
                                          onChange={(bundleId) => onRemainderChange(groupIndex, { wasteBundleId: bundleId || null })}
                                        />
                                      </>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        <div className="rounded-lg border border-gray-200 bg-white p-3 space-y-3">
          <div className="text-xs text-gray-700">
            تحویل‌دهنده: <span className="font-medium">{giverName || '-'}</span>
          </div>
          {giverNotes.length > 0 ? (
            <div className="rounded-md border border-amber-100 bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
              <span className="font-medium">توضیحات تحویل‌دهنده:</span>{' '}
              {giverNotes.join(' — ')}
            </div>
          ) : null}
          <div className="text-xs text-gray-700">
            تحویل‌گیرنده: <span className="font-medium">{receiverName || '-'}</span>
          </div>
          <HandoverAmountSummary groups={groups} draft={!legacy} giverConfirmed={giverConfirmation.confirmed} receiverConfirmed={receiverConfirmation.confirmed} />
          {legacy && <div className="flex flex-col md:flex-row gap-2">
            {giverConfirmation.confirmed ? (
              <div className="text-xs rounded border border-green-200 bg-green-50 text-green-700 px-3 py-2">
                {giverConfirmation.userName || 'کاربر'} مقادیر فوق را در {toPersianNumber(formatDateTime(giverConfirmation.at || null))} تحویل داده است.
              </div>
            ) : (
              <Button icon={<CheckOutlined />} onClick={onConfirmGiver} loading={loading}>
                مقادیر فوق را تحویل دادم
              </Button>
            )}
            {receiverConfirmation.confirmed ? (
              <div className="text-xs rounded border border-blue-200 bg-blue-50 text-blue-700 px-3 py-2">
                {receiverConfirmation.userName || 'کاربر'} مقادیر فوق را در {toPersianNumber(formatDateTime(receiverConfirmation.at || null))} تحویل گرفته است.
              </div>
            ) : (
              <Button type="primary" icon={<CheckOutlined />} onClick={onConfirmReceiver} loading={loading}>
                مقادیر فوق را تحویل گرفتم
              </Button>
            )}
          </div>}
        </div>
      </div>
      <style>{`
        .task-handover-delivery-table .ant-input[disabled],
        .task-handover-delivery-table .ant-input-number-disabled .ant-input-number-input,
        .task-handover-delivery-table .ant-select-disabled .ant-select-selection-item {
          color: #1f2937 !important;
          -webkit-text-fill-color: #1f2937 !important;
          opacity: 1;
        }
        .task-handover-row-actions .ant-btn .anticon {
          font-size: 12px;
        }
        @media (max-width: 768px) {
          .task-handover-delivery-table .ant-table-cell {
            padding: 10px 8px !important;
          }
          .task-handover-delivery-table .ant-input,
          .task-handover-delivery-table .ant-input-number,
          .task-handover-delivery-table .ant-select,
          .task-handover-delivery-table .ant-select-selector {
            min-height: 42px !important;
            font-size: 15px !important;
            min-width: 120px !important;
          }
          .task-handover-delivery-table .ant-input-number,
          .task-handover-delivery-table .ant-input-number-input {
            font-size: 15px !important;
            height: 40px !important;
          }
        }
      `}</style>
      <Modal
        title={transferDialog?.mode === 'copy' ? 'کپی ردیف های تحویل' : 'جابجایی ردیف های تحویل'}
        open={!!transferDialog}
        onCancel={() => {
          setTransferDialog(null);
          setTransferTargetGroupIndex(null);
        }}
        onOk={confirmTransferRows}
        okText={transferDialog?.mode === 'copy' ? 'کپی' : 'جابجایی'}
        cancelText="انصراف"
        okButtonProps={{ disabled: transferTargetGroupIndex === null }}
        destroyOnHidden
      >
        <div className="space-y-2">
          <div className="text-xs text-gray-600">محصول مقصد را انتخاب کنید:</div>
          <Select
            className="w-full"
            value={transferTargetGroupIndex}
            onChange={(val) => setTransferTargetGroupIndex(val)}
            options={transferTargets}
            getPopupContainer={() => document.body}
          />
        </div>
      </Modal>
    </Modal>
  );
};

export default TaskHandoverModal;
