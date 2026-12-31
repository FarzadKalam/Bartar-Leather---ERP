import {resolveQrOption} from '../../utils/qrSelection';
import './deliveryModal.css';
import ResizableTable from '../ResizableTable';
import React, { useEffect, useMemo, useState } from 'react';
import { Button, Drawer, Input, InputNumber, Modal, Popover, Segmented, Select, Tag } from 'antd';
import { CopyOutlined, DeleteOutlined, FileTextOutlined, PlusOutlined, RightOutlined, SaveOutlined, SwapOutlined } from '@ant-design/icons';
import QrScanPopover from '../QrScanPopover';
import { toPersianNumber } from '../../utils/persianNumberFormatter';
import { HARD_CODED_UNIT_OPTIONS } from '../../utils/unitConversions';
import { CREATE_NEW_BUNDLE_VALUE, USE_SOURCE_BUNDLE_VALUE } from '../../utils/productionBundles';
import DeliveryProgressBar from './DeliveryProgressBar';
import {SupplyHeader,SupplyExplanation,useOrderSupply} from './LineSupplyPlan';
import type {VisibleSupplyOrder} from '../../utils/legacyOrderSupply';
import {
  type DeliveryType,
  calculatePieceQuantity,
  computeConvertedSubQuantity,
  getDeliveryMainQuantity,
  resolveDeliveryType,
} from '../../utils/productionDeliveryRows';
import UnitCalculatorButton from './UnitCalculatorButton';
import type { DestinationBundleOption } from '../../utils/destinationBundleOptions';

export type StartMaterialPiece = {
  key: string;
  name: string;
  length: number;
  width: number;
  quantity: number;
  totalQuantity: number;
  mainUnit: string;
  subUnit: string;
  subPerItemUsage: number;
  subUsage: number;
  perItemUsage: number;
  totalUsage: number;
};

export type StartMaterialDeliveryRow = {
  key: string;
  deliveryType?: DeliveryType;
  pieceKey?: string;
  sourceBundleId?: string | null;
  sourceShelfId?: string | null;
  sourceBundleLabel?: string | null;
  /** بسته‌ای که موجودی تحویل‌شده در قفسه مقصد داخل آن قرار می‌گیرد. */
  targetBundleId?: string | null;
  targetBundleLabel?: string | null;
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
  targetStageTaskId?: string | null;
  /** توضیح ثبت‌کننده برای همین ردیف تحویل. */
  giverNote?: string;
};

export type StartMaterialOrderRequirement = {
  orderId: string;
  orderName: string;
  orderCode: string;
  rowIndex?: number;
  rowKey?: string;
  pieces: StartMaterialPiece[];
  totalPerItemUsage: number;
  totalUsage: number;
};

export type StartMaterialGroup = {
  key: string;
  rowIndex: number;
  categoryLabel: string;
  selectedProductId: string | null;
  selectedProductName: string;
  selectedProductCode: string;
  sourceShelfId: string | null;
  sourceBundleId?: string | null;
  productionShelfId: string | null;
  deliveryType?: DeliveryType;
  productWidthMm?: number | null;
  pieces: StartMaterialPiece[];
  deliveryRows: StartMaterialDeliveryRow[];
  totalPerItemUsage: number;
  totalUsage: number;
  totalDeliveredQty: number;
  collapsed: boolean;
  isConfirmed: boolean;
  orderRequirements?: StartMaterialOrderRequirement[];
  targetStageTaskId?: string | null;
  previousDeliveryRows?: StartMaterialDeliveryRow[];
  previousDeliveredQty?: number;
};

interface StartProductionModalProps {
  supplyOrderIds?:string[];
  supplyOrders?:VisibleSupplyOrder[];
  open: boolean;
  loading: boolean;
  materials: StartMaterialGroup[];
  inline?: boolean;
  orderName?: string;
  sourceBundleOptionsByProduct: Record<string, {
    label: string;
    value: string;
    stock?: number;
    shelfId?: string | null;
    shelfLabel?: string | null;
    disabled?: boolean;
    sourceDisabled?: boolean;
  }[]>;
  destinationBundleOptions?: DestinationBundleOption[];
  productionShelfOptions: { label: string; value: string }[];
  productionStageOptions?: { label: string; value: string; orderId?: string; shelfId?: string | null; shelfLabel?: string | null }[];
  productionTargetType?: 'shelf' | 'stage';
  readonlyUnitFields?: boolean;
  onCancel: () => void;
  onStart: () => void;
  onToggleGroup: (groupIndex: number, collapsed: boolean) => void;
  onDeliveryTypeChange?: (groupIndex: number, deliveryType: DeliveryType) => void;
  onAddAllBomPieces?: (groupIndex: number) => void;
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
    field: keyof Omit<StartMaterialDeliveryRow, 'key'>,
    value: any
  ) => void;
  onDeliveryRowSourceBundleChange: (groupIndex: number, rowKey: string, bundleId: string | null) => void;
  onProductionShelfChange: (groupIndex: number, shelfId: string | null) => void;
  onProductionStageChange?: (groupIndex: number, rowKey: string, stageTaskId: string | null) => void;
  onConfirmGroup: (groupIndex: number) => void;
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
  const sanitized = normalized.replace(/[^0-9.\-]/g, '');
  if (!sanitized || sanitized === '-' || sanitized === '.' || sanitized === '-.') return 0;
  const parsed = parseFloat(sanitized);
  return Number.isFinite(parsed) ? parsed : 0;
};

const formatQty = (value: number) => {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  return formatGroupedInput(rounded);
};

const calcDeliveredQty = getDeliveryMainQuantity;

const calcSubPerItemUsage = (piece?: Partial<StartMaterialPiece> | null) => {
  const explicitValue = (piece as any)?.subPerItemUsage ?? (piece as any)?.sub_per_item_usage;
  if (explicitValue !== undefined && explicitValue !== null && explicitValue !== '') {
    return Math.max(0, parseNumberInput(explicitValue));
  }

  // سازگاری با فرم‌های قدیمی که فقط مقدار فرعی کل را ذخیره کرده‌اند.
  const totalSubUsage = Math.max(0, parseNumberInput(piece?.subUsage));
  const quantity = Math.max(0, parseNumberInput(piece?.quantity));
  const totalQuantity = Math.max(0, parseNumberInput(piece?.totalQuantity));
  const productionCount = quantity > 0 ? totalQuantity / quantity : 0;
  return productionCount > 0 ? totalSubUsage / productionCount : totalSubUsage;
};

const sumSubPerItemUsage = (pieces?: StartMaterialPiece[] | null) =>
  (Array.isArray(pieces) ? pieces : []).reduce(
    (sum, piece) => sum + calcSubPerItemUsage(piece),
    0
  );

const sumSubUsage = (pieces?: StartMaterialPiece[] | null) =>
  (Array.isArray(pieces) ? pieces : []).reduce(
    (sum, piece) => sum + Math.max(0, parseNumberInput(piece?.subUsage)),
    0
  );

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

const StartProductionModal: React.FC<StartProductionModalProps> = ({
  supplyOrderIds=[],
  supplyOrders,
  open,
  loading,
  materials,
  inline = false,
  orderName,
  sourceBundleOptionsByProduct,
  destinationBundleOptions = [],
  productionShelfOptions,
  productionStageOptions = [],
  productionTargetType = 'shelf',
  readonlyUnitFields = false,
  onCancel,
  onStart,
  onToggleGroup,
  onDeliveryTypeChange,
  onAddAllBomPieces,
  onDeliveryRowAdd,
  onDeliveryRowsDelete,
  onDeliveryRowsTransfer,
  onDeliveryRowFieldChange,
  onDeliveryRowSourceBundleChange,
  onProductionShelfChange,
  onProductionStageChange,
  onConfirmGroup,
}) => {
  const report=useOrderSupply(supplyOrderIds,open,supplyOrders);
  const [selectedRowKeysByGroup, setSelectedRowKeysByGroup] = useState<Record<string, string[]>>({});
  const [transferDialog, setTransferDialog] = useState<{
    sourceGroupIndex: number;
    rowKeys: string[];
    mode: 'copy' | 'move';
  } | null>(null);
  const [transferTargetGroupIndex, setTransferTargetGroupIndex] = useState<number | null>(null);
  const [requirementSectionsExpanded, setRequirementSectionsExpanded] = useState<Record<string, boolean>>({});
  const [requirementsDrawerGroupKey, setRequirementsDrawerGroupKey] = useState<string | null>(null);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    setSelectedRowKeysByGroup((prev) => {
      const next: Record<string, string[]> = {};
      materials.forEach((group) => {
        const allowed = new Set((group.deliveryRows || []).map((row) => String(row.key)));
        const current = prev[group.key] || [];
        const filtered = current.filter((key) => allowed.has(String(key)));
        if (filtered.length > 0) next[group.key] = filtered;
      });
      return next;
    });
  }, [materials]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobile(window.innerWidth < 768);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isRequirementSectionExpanded = (sectionKey: string) => requirementSectionsExpanded[sectionKey] === true;

  const setRequirementSectionExpanded = (sectionKey: string, expanded: boolean) => {
    setRequirementSectionsExpanded((prev) => ({ ...prev, [sectionKey]: expanded }));
  };

  const transferTargets = useMemo(
    () => materials.map((group, index) => ({
      value: index,
      label: `${group.selectedProductName || '-'}${group.selectedProductCode ? ` (${group.selectedProductCode})` : ''}`,
    })),
    [materials]
  );

  const getSelectedRowKeys = (groupKey: string) => selectedRowKeysByGroup[groupKey] || [];

  const setSelectedRowKeys = (groupKey: string, rowKeys: string[]) => {
    setSelectedRowKeysByGroup((prev) => ({ ...prev, [groupKey]: rowKeys }));
  };

  const openTransferDialog = (sourceGroupIndex: number, rowKeys: string[], mode: 'copy' | 'move') => {
    if (!rowKeys.length) return;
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
    const sourceGroup = materials[transferDialog.sourceGroupIndex];
    if (sourceGroup) {
      setSelectedRowKeys(sourceGroup.key, []);
    }
    setTransferDialog(null);
    setTransferTargetGroupIndex(null);
  };

  const handleDeliveryRowKeyDown = (e: React.KeyboardEvent<HTMLElement>, groupIndex: number) => {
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
      const key = materials[groupIndex]?.key;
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

  const bodyContent = (
    <>
      <div className="production-delivery-content space-y-4" dir="rtl">
        <div className="text-sm text-gray-700">
          لطفا مقادیر مواد اولیه تحویل شده به خط تولید را وارد کنید.
        </div>

        <SupplyHeader report={report}/>
        {materials.length === 0 ? (
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-xs text-gray-400">
            موردی ثبت نشده است.
          </div>
        ) : (
          materials.map((group, groupIndex) => {
            const plan=report.data?.plans.get(group.selectedProductId||'');
            const sourceBundleOptions = group.selectedProductId
              ? (sourceBundleOptionsByProduct[group.selectedProductId] || [])
              : [];
            const targetShelfId = productionTargetType === 'stage'
              ? productionStageOptions?.find((option) => String(option.value) === String(
                group.deliveryRows?.find((row) => row.targetStageTaskId)?.targetStageTaskId || ''
              ))?.shelfId || group.productionShelfId
              : group.productionShelfId;
            const selectedRowKeys = getSelectedRowKeys(group.key);
            const consumptionUnitLabel = getUnitSummaryLabel((group.pieces || []).map((piece) => piece.mainUnit));
            const consumptionSubUnitLabel = getUnitSummaryLabel((group.pieces || []).map((piece) => piece.subUnit));
            const totalRequiredSubQuantity = sumSubUsage(group.pieces);
            const totalRequiredPerItemSubQuantity = sumSubPerItemUsage(group.pieces);
            const deliveryUnitLabel = getUnitSummaryLabel((group.deliveryRows || []).map((row) => row.mainUnit)) || consumptionUnitLabel;
            const hasDeliveryRows = Array.isArray(group.deliveryRows) && group.deliveryRows.length > 0;
            const previousDeliveryRows = Array.isArray(group.previousDeliveryRows) ? group.previousDeliveryRows : [];
            const groupDeliveryType = resolveDeliveryType(group);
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
            const totalDeliveredWithHistory = previousDeliveredQty + Math.max(0, parseNumberInput(group.totalDeliveredQty));
            const currentSubQuantity = (group.deliveryRows || []).reduce(
              (sum, row) => sum + Math.max(0, parseNumberInput(row?.subQuantity)),
              0
            );
            const previousSubQuantity = previousDeliveryRows.reduce(
              (sum, row) => sum + Math.max(0, parseNumberInput(row?.subQuantity)),
              0
            );
            const totalSubQuantity = previousSubQuantity + currentSubQuantity;
            const subUnitLabel = getUnitSummaryLabel([
              ...(group.deliveryRows || []).map((row) => row.subUnit),
              ...previousDeliveryRows.map((row) => row.subUnit),
            ]) || consumptionSubUnitLabel;
            const isRequirementsDrawerOpen = requirementsDrawerGroupKey === group.key;

            const headerToneClass = 'bg-[#1f4534] text-white shadow-sm border-b border-[#17372a]';
            const headerButtonClass = '!text-white hover:!text-white/90';
            const containerClass = 'rounded-xl border border-gray-200 bg-white';
            const headerMetaClass = 'text-white/90';

            return (
              <div key={group.key} className={containerClass}>
                <div className={`px-3 py-2 flex items-center justify-between gap-2 ${headerToneClass}`}>
                  <div className="min-w-0">
                    <div className="text-xs">دسته‌بندی: {group.categoryLabel}</div>
                    <div className="text-base sm:text-lg leading-6 font-bold whitespace-normal break-words">
                      محصول انتخاب‌شده: {group.selectedProductName || '-'}
                      {group.selectedProductCode ? ` (${group.selectedProductCode})` : ''}
                    </div>
                    <div className={`text-[11px] mt-0.5 ${headerMetaClass}`}>
                      مصرف کل طبق شناسنامه <span className="font-semibold">{formatQty(group.totalUsage || 0)}</span>
                      {consumptionUnitLabel ? <span className="font-semibold mr-1">{consumptionUnitLabel}</span> : null}
                      {consumptionSubUnitLabel ? (
                        <>
                          <span className="mx-1">/</span>
                          <span className="font-semibold">{formatQty(totalRequiredSubQuantity)}</span>
                          <span className="font-semibold mr-1">{consumptionSubUnitLabel}</span>
                        </>
                      ) : null}
                      <span className="mx-1">|</span>
                      جمع فرم‌ها با این نوبت <span className="font-semibold">{formatQty(totalDeliveredWithHistory)}</span>
                      {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                      {subUnitLabel ? (
                        <>
                          <span className="mx-1">/</span>
                          <span className="font-semibold">{formatQty(totalSubQuantity)}</span>
                          <span className="font-semibold mr-1">{subUnitLabel}</span>
                        </>
                      ) : null}
                    </div>
                    {!report.enabled && <DeliveryProgressBar
                      delivered={totalDeliveredWithHistory}
                      required={Math.max(0, parseNumberInput(group.totalUsage))}
                      className="max-w-md text-white/90"
                    />}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="text"
                      size="small"
                      className={headerButtonClass}
                      icon={<SaveOutlined />}
                      onClick={() => onConfirmGroup(groupIndex)}
                    />
                    {group.isConfirmed && (
                      <span className={`text-[11px] rounded px-2 py-0.5 ${hasDeliveryRows ? 'bg-white/20' : 'bg-[#f7efe7]'}`}>ثبت شده</span>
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

                {plan?<SupplyExplanation plan={plan}/>:report.data&&<p className="p-3 text-sm">
                  نیاز خالص این ماده مشخص نیست. انتخاب کالا و مرحلهٔ دریافت را بررسی کنید.
                </p>}
                {!group.collapsed && (
                  <div className="p-3">
                    {Array.isArray(group.orderRequirements) && group.orderRequirements.length > 0 ? (
                      <Button
                        size="small"
                        className="mb-3"
                        icon={<RightOutlined />}
                        onClick={() => setRequirementsDrawerGroupKey(group.key)}
                      >
                        قطعات سفارش تولید
                      </Button>
                    ) : null}
                    <div className="w-full min-w-0">
                      <Drawer
                        title="قطعات سفارش تولید"
                        placement="left"
                        open={isRequirementsDrawerOpen}
                        onClose={() => setRequirementsDrawerGroupKey(null)}
                        width={isMobile ? '100%' : 680}
                        zIndex={12000}
                        rootStyle={{ zIndex: 12000 }}
                        styles={{ body: { padding: 16 } }}
                      >
                      <div className="space-y-3">
                    <div className="text-xs font-semibold text-[#17372a]">قطعات سفارش تولید:</div>
                    {Array.isArray(group.orderRequirements) && group.orderRequirements.length > 0 && (
                      <div className="mb-4 space-y-3">
                        {group.orderRequirements.map((requirement, reqIndex) => {
                          const reqUnitLabel = getUnitSummaryLabel((requirement.pieces || []).map((piece) => piece.mainUnit));
                          const reqSubUnitLabel = getUnitSummaryLabel((requirement.pieces || []).map((piece) => piece.subUnit));
                          const reqTotalSubPerItemUsage = sumSubPerItemUsage(requirement.pieces);
                          const reqTotalSubUsage = sumSubUsage(requirement.pieces);
                          const requirementSectionKey = `${group.key}_requirement_${reqIndex}`;
                          const requirementExpanded = isRequirementSectionExpanded(requirementSectionKey);
                          return (
                            <div key={`${group.key}_req_${reqIndex}`} className="rounded-lg border border-[#d6e5db] bg-[#f7fbf8] p-2">
                              <div className="mb-2 flex items-center justify-between gap-2">
                                <div className="text-xs font-medium text-[#17372a]">
                                  قطعات مواد اولیه برای سفارش تولید "{requirement.orderName || '-'}{requirement.orderCode ? ` (${requirement.orderCode})` : ''}"
                                </div>
                                <Button
                                  type="text"
                                  size="small"
                                  className="!text-[#17372a] hover:!text-[#1f4534]"
                                  icon={<RightOutlined className={`transition-transform ${requirementExpanded ? 'rotate-90' : ''}`} />}
                                  onClick={() => setRequirementSectionExpanded(requirementSectionKey, !requirementExpanded)}
                                />
                              </div>
                              {requirementExpanded ? (
                                <>
                                  <ResizableTable
                                    size="small"
                                    pagination={false}
                                    dataSource={requirement.pieces || []}
                                    rowKey="key"
                                    scroll={{ x: true }}
                                    columns={[
                                      {
                                        title: 'نام قطعه',
                                        dataIndex: 'name',
                                        key: 'name',
                                        width: 170,
                                        render: (value: string) => <span className="font-medium">{value}</span>,
                                      },
                                      {
                                        title: 'طول',
                                        dataIndex: 'length',
                                        key: 'length',
                                        width: 90,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'عرض',
                                        dataIndex: 'width',
                                        key: 'width',
                                        width: 90,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'تعداد در هر تولید',
                                        dataIndex: 'quantity',
                                        key: 'quantity',
                                        width: 120,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'تعداد کل',
                                        dataIndex: 'totalQuantity',
                                        key: 'totalQuantity',
                                        width: 100,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'واحد اصلی',
                                        dataIndex: 'mainUnit',
                                        key: 'mainUnit',
                                        width: 100,
                                        render: (value: string) => value || '-',
                                      },
                                      {
                                        title: 'واحد فرعی',
                                        dataIndex: 'subUnit',
                                        key: 'subUnit',
                                        width: 100,
                                        render: (value: string) => value || '-',
                                      },
                                      {
                                        title: 'مقدار واحد فرعی',
                                        dataIndex: 'subUsage',
                                        key: 'subUsage',
                                        width: 130,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'مقدار هر تولید',
                                        dataIndex: 'perItemUsage',
                                        key: 'perItemUsage',
                                        width: 130,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'مقدار کل',
                                        dataIndex: 'totalUsage',
                                        key: 'totalUsage',
                                        width: 120,
                                        render: (value: number) => formatQty(value),
                                      },
                                    ]}
                                  />
                                  <div className="mt-2 text-xs text-gray-600 flex flex-col sm:flex-row gap-4">
                                    <span>
                                      جمع مصرف هر تولید: <span className="font-medium">{formatQty(requirement.totalPerItemUsage || 0)}</span>
                                      {reqUnitLabel ? <span className="font-medium mr-1">{reqUnitLabel}</span> : null}
                                      {reqSubUnitLabel ? (
                                        <>
                                          <span className="mx-1">/</span>
                                          <span className="font-medium">{formatQty(reqTotalSubPerItemUsage)}</span>
                                          <span className="font-medium mr-1">{reqSubUnitLabel}</span>
                                        </>
                                      ) : null}
                                    </span>
                                    <span>
                                      جمع مصرف کل: <span className="font-medium">{formatQty(requirement.totalUsage || 0)}</span>
                                      {reqUnitLabel ? <span className="font-medium mr-1">{reqUnitLabel}</span> : null}
                                      {reqSubUnitLabel ? (
                                        <>
                                          <span className="mx-1">/</span>
                                          <span className="font-medium">{formatQty(reqTotalSubUsage)}</span>
                                          <span className="font-medium mr-1">{reqSubUnitLabel}</span>
                                        </>
                                      ) : null}
                                    </span>
                                  </div>
                                </>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {Array.isArray(group.orderRequirements) && group.orderRequirements.length > 1 ? (
                      <div className="rounded-lg border border-[#d6e5db] bg-[#eef7f1] p-2">
                        {(() => {
                          const summarySectionKey = `${group.key}_requirements_summary`;
                          const summaryExpanded = isRequirementSectionExpanded(summarySectionKey);
                          return (
                            <>
                              <div className="mb-2 flex items-center justify-between gap-2">
                                <div className="text-xs font-medium text-[#17372a]">
                                  جمع مقادیر مورد نیاز از این محصول:
                                </div>
                                <Button
                                  type="text"
                                  size="small"
                                  className="!text-[#17372a] hover:!text-[#1f4534]"
                                  icon={<RightOutlined className={`transition-transform ${summaryExpanded ? 'rotate-90' : ''}`} />}
                                  onClick={() => setRequirementSectionExpanded(summarySectionKey, !summaryExpanded)}
                                />
                              </div>
                              {summaryExpanded ? (
                                <>
                                  <ResizableTable
                                    size="small"
                                    pagination={false}
                                    dataSource={group.pieces}
                                    rowKey="key"
                                    scroll={{ x: true }}
                                    columns={[
                                      {
                                        title: 'نام قطعه',
                                        dataIndex: 'name',
                                        key: 'name',
                                        width: 180,
                                        render: (value: string) => <span className="font-medium">{value}</span>,
                                      },
                                      {
                                        title: 'طول',
                                        dataIndex: 'length',
                                        key: 'length',
                                        width: 90,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'عرض',
                                        dataIndex: 'width',
                                        key: 'width',
                                        width: 90,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'تعداد در هر تولید',
                                        dataIndex: 'quantity',
                                        key: 'quantity',
                                        width: 120,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'تعداد کل',
                                        dataIndex: 'totalQuantity',
                                        key: 'totalQuantity',
                                        width: 100,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'واحد اصلی',
                                        dataIndex: 'mainUnit',
                                        key: 'mainUnit',
                                        width: 100,
                                        render: (value: string) => value || '-',
                                      },
                                      {
                                        title: 'واحد فرعی',
                                        dataIndex: 'subUnit',
                                        key: 'subUnit',
                                        width: 100,
                                        render: (value: string) => value || '-',
                                      },
                                      {
                                        title: 'مقدار واحد فرعی',
                                        dataIndex: 'subUsage',
                                        key: 'subUsage',
                                        width: 130,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'مقدار هر تولید',
                                        dataIndex: 'perItemUsage',
                                        key: 'perItemUsage',
                                        width: 130,
                                        render: (value: number) => formatQty(value),
                                      },
                                      {
                                        title: 'مقدار کل',
                                        dataIndex: 'totalUsage',
                                        key: 'totalUsage',
                                        width: 120,
                                        render: (value: number) => formatQty(value),
                                      },
                                    ]}
                                  />
                                  <div className="mt-2 text-xs text-gray-600 flex flex-col sm:flex-row gap-4">
                                    <span>
                                      جمع مصرف مورد نیاز هر تولید: <span className="font-medium">{formatQty(group.totalPerItemUsage || 0)}</span>
                                      {consumptionUnitLabel ? <span className="font-medium mr-1">{consumptionUnitLabel}</span> : null}
                                      {consumptionSubUnitLabel ? (
                                        <>
                                          <span className="mx-1">/</span>
                                          <span className="font-medium">{formatQty(totalRequiredPerItemSubQuantity)}</span>
                                          <span className="font-medium mr-1">{consumptionSubUnitLabel}</span>
                                        </>
                                      ) : null}
                                    </span>
                                    <span>
                                      جمع مصرف مورد نیاز کل: <span className="font-semibold">{formatQty(group.totalUsage || 0)}</span>
                                      {consumptionUnitLabel ? <span className="font-semibold mr-1">{consumptionUnitLabel}</span> : null}
                                      {consumptionSubUnitLabel ? (
                                        <>
                                          <span className="mx-1">/</span>
                                          <span className="font-semibold">{formatQty(totalRequiredSubQuantity)}</span>
                                          <span className="font-semibold mr-1">{consumptionSubUnitLabel}</span>
                                        </>
                                      ) : null}
                                    </span>
                                  </div>
                                </>
                              ) : null}
                            </>
                          );
                        })()}
                      </div>
                    ) : null}
                      </div>
                      </Drawer>

                    <div className="w-full min-w-0 rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-3">
                      <div className="text-xs font-semibold text-[#17372a]">{group.categoryLabel === 'چرم' && resolveDeliveryType(group) === 'bulk' ? 'تحویل چرم خام از انبار' : 'قطعات تحویل شده'}</div>
                      <div className="text-xs text-gray-600 flex flex-col sm:flex-row gap-4">
                        <span>
                          جمع مصرف مورد نیاز هر تولید: <span className="font-medium">{formatQty(group.totalPerItemUsage)}</span>
                          {consumptionUnitLabel ? <span className="font-medium mr-1">{consumptionUnitLabel}</span> : null}
                          {consumptionSubUnitLabel ? (
                            <>
                              <span className="mx-1">/</span>
                              <span className="font-medium">{formatQty(totalRequiredPerItemSubQuantity)}</span>
                              <span className="font-medium mr-1">{consumptionSubUnitLabel}</span>
                            </>
                          ) : null}
                        </span>
                        <span className="text-[#1f4534] font-semibold">
                          جمع مصرف مورد نیاز کل: <span className="font-bold">{formatQty(group.totalUsage)}</span>
                          {consumptionUnitLabel ? <span className="font-bold mr-1">{consumptionUnitLabel}</span> : null}
                          {consumptionSubUnitLabel ? (
                            <>
                              <span className="mx-1">/</span>
                              <span className="font-bold">{formatQty(totalRequiredSubQuantity)}</span>
                              <span className="font-bold mr-1">{consumptionSubUnitLabel}</span>
                            </>
                          ) : null}
                        </span>
                      </div>

                      <div className={`w-full min-w-0 rounded-lg border p-3 space-y-3 ${hasDeliveryRows ? 'border-[#c9b29a] bg-[#f7f1ea]' : 'border-[#d6e5db] bg-white'}`}>
                        <div className="text-xs font-medium text-[#17372a]">
                          از محصول "{group.selectedProductName || '-'}" برای سفارش تولید "{orderName || '-'}" چه مقدار تحویل می دهید؟
                        </div>
                        {group.categoryLabel === 'چرم' && <p className="text-sm text-[#17372a]">
                          مقدار واقعی چرم خام را وارد کنید؛ نیازی به تفکیک قطعات شناسنامه نیست. برای برداشت از هر بسته یک ردیف کافی است.
                          مقدار تحویل می‌تواند کمتر یا بیشتر از نیاز سفارش باشد. تحویل به معنی مصرف نیست؛ مصرف هنگام ثبت برش الگوها محاسبه می‌شود.
                        </p>}

                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-medium text-[#17372a]">نوع تحویل:</span>
                            <Segmented
                              size="small"
                              value={group.deliveryType || 'bulk'}
                              onChange={(val) => onDeliveryTypeChange?.(groupIndex, val as DeliveryType)}
                              options={[
                                { label: 'تحویل فله‌ای', value: 'bulk' },
                                { label: 'تحویل قطعه‌ای', value: 'piece' },
                              ]}
                            />
                          </div>
                          {group.deliveryType === 'piece' && (group.pieces || []).length > 0 && onAddAllBomPieces && (
                            <Button
                              type="link"
                              size="small"
                              icon={<PlusOutlined />}
                              className="!text-[#17372a] hover:!text-[#1f4534] text-xs p-0"
                              onClick={() => onAddAllBomPieces(groupIndex)}
                            >
                              بارگذاری همه قطعات BOM
                            </Button>
                          )}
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
                                  render: (_: any, record: StartMaterialDeliveryRow) => (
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
                                  render: (value: string, record: StartMaterialDeliveryRow) => (
                                    <span className="font-medium">{resolveDeliveryType(record) === 'piece' ? (value || '-') : 'تحویل فله‌ای'}</span>
                                  ),
                                },
                                {
                                  title: 'طول',
                                  dataIndex: 'length',
                                  key: 'length',
                                  width: 80,
                                  render: (value: number, record: StartMaterialDeliveryRow) => (resolveDeliveryType(record) === 'piece' && value ? formatQty(value) : '-'),
                                },
                                {
                                  title: 'عرض',
                                  dataIndex: 'width',
                                  key: 'width',
                                  width: 80,
                                  render: (value: number, record: StartMaterialDeliveryRow) => (resolveDeliveryType(record) === 'piece' && value ? formatQty(value) : '-'),
                                },
                                {
                                  title: 'تعداد',
                                  dataIndex: 'quantity',
                                  key: 'quantity',
                                  width: 80,
                                  render: (value: number, record: StartMaterialDeliveryRow) => (resolveDeliveryType(record) === 'piece' && value ? formatQty(value) : '-'),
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
                                  render: (value: number) => <span className="font-semibold text-[#17372a]">{formatQty(value)}</span>,
                                },
                                {
                                  title: 'مقدار واحد اصلی',
                                  dataIndex: 'mainQuantity',
                                  key: 'mainQuantity',
                                  width: 120,
                                  render: (_value: number, record: StartMaterialDeliveryRow) => (
                                    <span className="font-semibold text-[#17372a]">
                                      {formatQty(calcDeliveredQty(record, record?.deliveryType ? resolveDeliveryType(record) : groupDeliveryType))}
                                    </span>
                                  ),
                                },
                              ]}
                            />
                            <div className="mt-2 text-[11px] text-blue-900">
                              جمع مقادیر تحویل شده قبلی: <span className="font-semibold">{formatQty(previousDeliveredQty)}</span>
                              {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                              {subUnitLabel ? (
                                <>
                                  <span className="mx-1">/</span>
                                  <span className="font-semibold">{formatQty(previousSubQuantity)}</span>
                                  <span className="font-semibold mr-1">{subUnitLabel}</span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        <div className="flex items-center gap-2 flex-wrap">
                          <Button type="dashed" icon={<PlusOutlined />} onClick={() => onDeliveryRowAdd(groupIndex)}>
                            افزودن ردیف تحویل
                          </Button>
                          <Button
                            icon={<DeleteOutlined />}
                            danger
                            disabled={selectedRowKeys.length === 0}
                            onClick={() => onDeliveryRowsDelete(groupIndex, selectedRowKeys)}
                          >
                            حذف
                          </Button>
                          <Button
                            icon={<CopyOutlined />}
                            disabled={selectedRowKeys.length === 0}
                            onClick={() => openTransferDialog(groupIndex, selectedRowKeys, 'copy')}
                          >
                            کپی
                          </Button>
                          <Button
                            icon={<SwapOutlined />}
                            disabled={selectedRowKeys.length === 0}
                            onClick={() => openTransferDialog(groupIndex, selectedRowKeys, 'move')}
                          >
                            جابجایی
                          </Button>
                        </div>

                        {(() => {
                          const isPiece = resolveDeliveryType(group) === 'piece';
                          const pieceColumns = [
                            {
                              title: 'نام قطعه',
                              dataIndex: 'name',
                              key: 'name',
                              width: isMobile ? 180 : 160,
                              render: (value: string, record: StartMaterialDeliveryRow) => {
                                const uniquePieces = Array.from(
                                  (group.pieces || []).reduce((map, p) => {
                                    const k = String(p.name || p.key || '').trim();
                                    if (!k) return map;
                                    const existing = map.get(k);
                                    if (!existing) {
                                      map.set(k, { ...p });
                                    } else {
                                      map.set(k, {
                                        ...existing,
                                        totalQuantity: (existing.totalQuantity || existing.quantity || 0) + (p.totalQuantity || p.quantity || 0),
                                        totalUsage: (existing.totalUsage || 0) + (p.totalUsage || 0),
                                        subUsage: (existing.subUsage || 0) + (p.subUsage || 0),
                                      });
                                    }
                                    return map;
                                  }, new Map<string, StartMaterialPiece>()).values()
                                );
                                const pieceOptions = uniquePieces.map((p) => ({
                                  label: `${p.name} (${formatQty(p.length || 0)}×${formatQty(p.width || 0)})`,
                                  value: p.name,
                                }));
                                return (
                                  <Select
                                    value={value || undefined}
                                    placeholder="انتخاب از قطعات BOM"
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
                                        const pQty = calculatePieceQuantity(found.length, found.width, pieceCount, found.totalUsage);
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
                              width: isMobile ? 110 : 90,
                              render: (value: number, record: StartMaterialDeliveryRow) => (
                                <InputNumber
                                  value={value}
                                  className="w-full persian-number"
                                  stringMode
                                  formatter={(v) => formatGroupedInput(v)}
                                  parser={(v) => parseNumberInput(v)}
                                  onChange={(nextVal) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'length', nextVal)}
                                  onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                />
                              ),
                            },
                            {
                              title: 'عرض',
                              dataIndex: 'width',
                              key: 'width',
                              width: isMobile ? 110 : 90,
                              render: (value: number, record: StartMaterialDeliveryRow) => (
                                <InputNumber
                                  value={value}
                                  className="w-full persian-number"
                                  stringMode
                                  formatter={(v) => formatGroupedInput(v)}
                                  parser={(v) => parseNumberInput(v)}
                                  onChange={(nextVal) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'width', nextVal)}
                                  onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                />
                              ),
                            },
                            {
                              title: 'تعداد قطعه',
                              dataIndex: 'quantity',
                              key: 'quantity',
                              width: isMobile ? 110 : 90,
                              render: (value: number, record: StartMaterialDeliveryRow) => (
                                <InputNumber
                                  value={value}
                                  className="w-full persian-number"
                                  stringMode
                                  formatter={(v) => formatGroupedInput(v)}
                                  parser={(v) => parseNumberInput(v)}
                                  onChange={(nextVal) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'quantity', nextVal)}
                                  onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
                                />
                              ),
                            },
                          ];

                          const commonColumns = [
                            {
                              title: 'واحد اصلی',
                              dataIndex: 'mainUnit',
                              key: 'mainUnit',
                              width: isMobile ? 180 : 130,
                              render: (value: string, record: StartMaterialDeliveryRow) => (
                                readonlyUnitFields ? (
                                  <span className="font-semibold text-[#17372a]">{value || '-'}</span>
                                ) : (
                                  <Select
                                    value={value || null}
                                    options={HARD_CODED_UNIT_OPTIONS as any}
                                    onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainUnit', nextValue)}
                                    className="w-full"
                                    getPopupContainer={() => document.body}
                                  />
                                )
                              ),
                            },
                            {
                              title: isPiece ? 'مقدار کل قطعه' : 'مقدار واحد اصلی',
                              dataIndex: 'mainQuantity',
                              key: 'mainQuantity',
                              width: isMobile ? 220 : 190,
                              render: (value: number, record: StartMaterialDeliveryRow) => (
                                <div className="flex gap-1 items-center">
                                  <InputNumber
                                    value={value}
                                    onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'mainQuantity', nextValue)}
                                    className="w-full persian-number"
                                    stringMode
                                    formatter={(v) => formatGroupedInput(v)}
                                    parser={(v) => parseNumberInput(v)}
                                    onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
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
                              width: isMobile ? 180 : 130,
                              render: (value: string, record: StartMaterialDeliveryRow) => (
                                readonlyUnitFields ? (
                                  <span className="font-semibold text-[#17372a]">{value || '-'}</span>
                                ) : (
                                  <Select
                                    value={value || null}
                                    options={HARD_CODED_UNIT_OPTIONS as any}
                                    onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'subUnit', nextValue)}
                                    className="w-full"
                                    getPopupContainer={() => document.body}
                                  />
                                )
                              ),
                            },
                            {
                              title: 'مقدار واحد فرعی',
                              dataIndex: 'subQuantity',
                              key: 'subQuantity',
                              width: isMobile ? 220 : 190,
                              render: (value: number, record: StartMaterialDeliveryRow) => (
                                <div className="flex gap-1 items-center">
                                  <InputNumber
                                    value={value}
                                    onChange={(nextValue) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'subQuantity', nextValue)}
                                    className="w-full persian-number"
                                    stringMode
                                    formatter={(v) => formatGroupedInput(v)}
                                    parser={(v) => parseNumberInput(v)}
                                    onKeyDown={(e) => handleDeliveryNumericKeyDown(e, groupIndex)}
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
                              title: 'بسته برداشت',
                              dataIndex: 'sourceBundleId',
                              key: 'sourceBundleId',
                              width: isMobile ? 240 : 210,
                              render: (value: string | null | undefined, record: StartMaterialDeliveryRow) => (
                                <div><Select
                                  value={value || undefined}
                                  placeholder="انتخاب بسته"
                                  options={(value && !sourceBundleOptions.some((option) => String(option.value) === String(value))
                                    ? [{ label: record.sourceBundleLabel || 'بسته بدون شماره', value }, ...sourceBundleOptions]
                                    : sourceBundleOptions).map((option) => ({
                                      ...option,
                                      disabled: Boolean(option.disabled || option.sourceDisabled),
                                    }))}
                                  showSearch
                                  optionFilterProp="label"
                                  className="w-full min-w-0"
                                  getPopupContainer={() => document.body}
                                  onChange={(bundleId) => onDeliveryRowSourceBundleChange(groupIndex, String(record.key), bundleId || null)}
                                /><QrScanPopover label="اسکن بسته برداشت" onScan={scan=>onDeliveryRowSourceBundleChange(groupIndex,String(record.key),resolveQrOption(scan,'product_bundles',sourceBundleOptions))}/></div>
                              ),
                            },
                            {
                              title: 'بسته تحویل مقصد',
                              dataIndex: 'targetBundleId',
                              key: 'targetBundleId',
                              width: isMobile ? 260 : 220,
                              render: (value: string | null | undefined, record: StartMaterialDeliveryRow) => {
                                const rowTargetShelfId = productionTargetType === 'stage'
                                  ? productionStageOptions?.find((option) => String(option.value) === String(record.targetStageTaskId || ''))?.shelfId
                                  : targetShelfId;
                                const sourceBundleOption = sourceBundleOptions.find((option) => String(option.value) === String(record.sourceBundleId || ''));
                                const isPartialSourceBundle = Number(sourceBundleOption?.stock || 0) > calcDeliveredQty(record, groupDeliveryType) + 0.000001;
                                const options = [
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
                                      label: option.label,
                                      disabled: Boolean(option.disabled || (option.stock && option.stock > 0 && rowTargetShelfId && option.shelfId && String(option.shelfId) !== String(rowTargetShelfId))),
                                    })),
                                ];
                                if (value && ![CREATE_NEW_BUNDLE_VALUE, USE_SOURCE_BUNDLE_VALUE].includes(String(value))
                                  && !options.some((option) => String(option.value) === String(value))) {
                                  options.push({ label: record.targetBundleLabel || 'بسته بدون شماره', value } as any);
                                }
                                return (
                                  <Select
                                    value={value || CREATE_NEW_BUNDLE_VALUE}
                                    placeholder="انتخاب بسته مقصد"
                                    options={options}
                                    showSearch
                                    optionFilterProp="label"
                                    className="w-full min-w-0"
                                    getPopupContainer={() => document.body}
                                    onChange={(bundleId) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'targetBundleId', bundleId)}
                                  />
                                );
                              },
                            },
                            ...(productionTargetType === 'stage' ? [{
                              title: 'مرحله مقصد',
                              dataIndex: 'targetStageTaskId',
                              key: 'targetStageTaskId',
                              width: isMobile ? 280 : 300,
                              render: (value: string | null | undefined, record: StartMaterialDeliveryRow) => (
                                <div>
                                  <Select
                                    value={value || undefined}
                                    placeholder="انتخاب مرحله"
                                    options={productionStageOptions}
                                    optionRender={(option) => <div className="whitespace-normal leading-6">{option.label}</div>}
                                    title={productionStageOptions.find((option) => option.value === value)?.label}
                                    showSearch
                                    optionFilterProp="label"
                                    className="w-full"
                                    getPopupContainer={() => document.body}
                                    onChange={(stageTaskId) => onProductionStageChange?.(groupIndex, String(record.key), stageTaskId || null)}
                                  />
                                  {record.sourceShelfId && productionStageOptions.find((option) => option.value === value)?.shelfId === record.sourceShelfId ? (
                                    <div role="alert" className="mt-1 text-xs font-medium text-amber-700">قفسه مبدأ و مقصد یکسان است؛ مرحله یا قفسه مقصد را تغییر دهید.</div>
                                  ) : null}
                                </div>
                              ),
                            }] : []),
                            {
                              title: '',
                              key: 'actions',
                              width: isMobile ? 96 : 78,
                              render: (_value: any, record: StartMaterialDeliveryRow) => (
                                <div className="flex items-center gap-0.5 start-production-row-actions">
                                  <Popover
                                    title="توضیحات تحویل‌دهنده"
                                    trigger="click"
                                    content={(
                                      <Input.TextArea
                                        value={record.giverNote || ''}
                                        placeholder="توضیحات این ردیف (اختیاری)"
                                        autoSize={{ minRows: 3, maxRows: 6 }}
                                        className="w-64"
                                        onChange={(event) => onDeliveryRowFieldChange(groupIndex, String(record.key), 'giverNote', event.target.value)}
                                      />
                                    )}
                                  >
                                    <Button
                                      type="text"
                                      size="small"
                                      className={`!w-6 !h-6 !p-0 ${record.giverNote ? '!text-leather-700' : ''}`}
                                      title="توضیحات تحویل‌دهنده"
                                      icon={<FileTextOutlined />}
                                    />
                                  </Popover>
                                  <Button
                                    type="text"
                                    size="small"
                                    className="!w-6 !h-6 !p-0"
                                    icon={<CopyOutlined />}
                                    onClick={() => onDeliveryRowsTransfer(groupIndex, [String(record.key)], groupIndex, 'copy')}
                                  />
                                  <Button
                                    type="text"
                                    size="small"
                                    className="!w-6 !h-6 !p-0"
                                    icon={<SwapOutlined />}
                                    onClick={() => openTransferDialog(groupIndex, [String(record.key)], 'move')}
                                  />
                                  <Button
                                    type="text"
                                    size="small"
                                    className="!w-6 !h-6 !p-0"
                                    danger
                                    icon={<DeleteOutlined />}
                                    onClick={() => onDeliveryRowsDelete(groupIndex, [String(record.key)])}
                                  />
                                </div>
                              ),
                            },
                          ];

                          const bulkLeather = !isPiece && group.categoryLabel === 'چرم'
                            && (group.deliveryRows || []).every(row => computeConvertedSubQuantity({mainQuantity:1,mainUnit:row.mainUnit,subUnit:'فوت مربع'}) !== null);
                          const activeColumns = bulkLeather ? [
                            {
                              title: 'مقدار چرم تحویلی (فوت مربع)', key: 'leatherQuantity', width: 240,
                              render: (_: unknown, row: StartMaterialDeliveryRow) => <InputNumber
                                aria-label="مقدار چرم تحویلی (فوت مربع)" min={0}
                                value={computeConvertedSubQuantity({mainQuantity:row.mainQuantity,mainUnit:row.mainUnit,subUnit:'فوت مربع'})}
                                className="w-full persian-number" stringMode
                                formatter={formatGroupedInput} parser={parseNumberInput}
                                onChange={value => {
                                  const amount = computeConvertedSubQuantity({mainQuantity:value,mainUnit:'فوت مربع',subUnit:row.mainUnit});
                                  if (amount !== null) onDeliveryRowFieldChange(groupIndex, String(row.key), 'mainQuantity', amount);
                                }} />,
                            },
                            ...commonColumns.filter(column => !['mainUnit','mainQuantity','subUnit','subQuantity'].includes(column.key)),
                          ] : isPiece ? [...pieceColumns, ...commonColumns] : commonColumns;

                          return (
                            <ResizableTable
                              size={isMobile ? 'middle' : 'small'}
                              pagination={false}
                              dataSource={group.deliveryRows || []}
                              rowKey="key"
                              className="start-production-delivery-table w-full"
                              tableLayout="fixed"
                              scroll={{ x: 'max-content' }}
                              rowSelection={{
                                selectedRowKeys,
                                columnWidth: isMobile ? 40 : 34,
                                onChange: (keys) => setSelectedRowKeys(group.key, keys.map((k) => String(k))),
                              }}
                              columns={activeColumns}
                            />
                          );
                        })()}

                        {(() => {
                          const currentDeliveredQty = Math.max(0, parseNumberInput(group.totalDeliveredQty));
                          const diff = totalDeliveredWithHistory - Math.max(0, parseNumberInput(group.totalUsage));
                          const subDiff = totalSubQuantity - Math.max(0, parseNumberInput(totalRequiredSubQuantity));
                          const diffClass =
                            diff > 0 ? 'text-green-700 font-semibold' : diff < 0 ? 'text-red-700 font-semibold' : 'text-gray-700 font-medium';
                          return (
                            <div className="text-xs flex flex-col sm:flex-row gap-4 text-gray-700">
                              <span>
                                جمع مقدار تحویل جدید: <span className="font-semibold">{formatQty(currentDeliveredQty)}</span>
                                {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                                {subUnitLabel ? (
                                  <>
                                    <span className="mx-1">/</span>
                                    <span className="font-semibold">{formatQty(currentSubQuantity)}</span>
                                    <span className="font-semibold mr-1">{subUnitLabel}</span>
                                  </>
                                ) : null}
                              </span>
                              <span>
                                جمع مقادیر تحویل شده قبلی: <span className="font-semibold">{formatQty(previousDeliveredQty)}</span>
                                {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                                {subUnitLabel ? (
                                  <>
                                    <span className="mx-1">/</span>
                                    <span className="font-semibold">{formatQty(previousSubQuantity)}</span>
                                    <span className="font-semibold mr-1">{subUnitLabel}</span>
                                  </>
                                ) : null}
                              </span>
                              <span>
                                تحویل شده کل: <span className="font-semibold">{formatQty(totalDeliveredWithHistory)}</span>
                                {deliveryUnitLabel ? <span className="font-semibold mr-1">{deliveryUnitLabel}</span> : null}
                                {subUnitLabel ? (
                                  <>
                                    <span className="mx-1">/</span>
                                    <span className="font-semibold">{formatQty(totalSubQuantity)}</span>
                                    <span className="font-semibold mr-1">{subUnitLabel}</span>
                                  </>
                                ) : null}
                              </span>
                              {!report.enabled&&<span className={diffClass}>
                                اختلاف مقدار تحویل شده با مقدار مورد نیاز: {formatQty(diff)}
                                {deliveryUnitLabel ? <span className="mr-1">{deliveryUnitLabel}</span> : null}
                              </span>}
                              {!report.enabled&&subUnitLabel ? (
                                <span className={subDiff > 0 ? 'text-green-700 font-semibold' : subDiff < 0 ? 'text-red-700 font-semibold' : 'text-gray-700 font-medium'}>
                                  اختلاف مقدار تحویل شده با مقدار مورد نیاز (واحد فرعی): {formatQty(subDiff)}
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
                          );
                        })()}
                      </div>

                      {productionTargetType !== 'stage' ? (
                        <div className="space-y-2">
                          <div className="text-xs text-gray-500">انتخاب قفسه تولید</div>
                            <div className="flex items-center gap-2">
                              <Select
                                placeholder="انتخاب قفسه تولید"
                                value={group.productionShelfId}
                                onChange={(val) => onProductionShelfChange(groupIndex, val || null)}
                                options={productionShelfOptions}
                                showSearch
                                optionFilterProp="label"
                                className="w-full"
                                getPopupContainer={() => document.body}
                                onKeyDown={(e) => handleDeliveryRowKeyDown(e, groupIndex)}
                              />
                              <QrScanPopover
                                label=""
                                buttonProps={{ type: 'default', shape: 'circle' }}
                                onScan={({ moduleId, recordId }) => {
                                  if (moduleId === 'shelves' && recordId) onProductionShelfChange(groupIndex, recordId);
                                }}
                              />
                            </div>
                        </div>
                      ) : null}
                    </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
      <style>{`
        .start-production-delivery-table,
        .start-production-delivery-table .ant-spin-nested-loading,
        .start-production-delivery-table .ant-spin-container,
        .start-production-delivery-table .ant-table,
        .start-production-delivery-table .ant-table-container {
          width: 100% !important;
          min-width: 0 !important;
        }
        .start-production-delivery-table .ant-input,
        .start-production-delivery-table .ant-input-number,
        .start-production-delivery-table .ant-select,
        .start-production-delivery-table .ant-select-selector {
          min-height: 44px !important;
          font-size: 14px !important;
        }
        .start-production-delivery-table .ant-input-number-input {
          height: 42px !important;
        }
        .start-production-delivery-table .ant-select-selection-item {
          min-width: 0 !important;
          overflow: hidden !important;
          text-overflow: ellipsis !important;
          white-space: nowrap !important;
        }
        .start-production-delivery-table .ant-table-cell {
          padding: 12px 10px !important;
        }
        .start-production-delivery-table tbody .ant-table-cell {
          overflow: hidden;
        }
        .start-production-row-actions .ant-btn .anticon {
          font-size: 12px;
        }
        @media (max-width: 768px) {
          .start-production-delivery-table .ant-table-cell {
            padding: 10px 8px !important;
          }
          .start-production-delivery-table .ant-input,
          .start-production-delivery-table .ant-input-number,
          .start-production-delivery-table .ant-select,
          .start-production-delivery-table .ant-select-selector {
            min-height: 42px !important;
            font-size: 15px !important;
            min-width: 120px !important;
          }
          .start-production-delivery-table .ant-input-number-input {
            height: 40px !important;
          }
          .start-production-delivery-table .ant-btn {
            min-height: 36px;
          }
        }
      `}</style>
    </>
  );

  const transferModalNode = (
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
  );

  if (inline) {
    return (
      <div className="production-delivery-content space-y-3">
        <div className="rounded-2xl border border-gray-200 bg-white p-3">
          <h2 className="mb-3 text-lg font-bold text-[#17372a]">فرم تحویل مواد اولیه</h2>
          {bodyContent}
        </div>
        {transferModalNode}
      </div>
    );
  }

  return (
    <>
      <Modal
        title="فرم تحویل مواد اولیه"
        width={1200}
        className="production-delivery-modal"
        zIndex={11000}
        open={open}
        onOk={onStart}
        onCancel={onCancel}
        okText="شروع تولید"
        cancelText="انصراف"
        confirmLoading={loading}
        destroyOnHidden
        styles={{ body: { overflowY: 'auto', overflowX: 'hidden' } }}
      >
        {bodyContent}
      </Modal>
      {transferModalNode}
    </>
  );
};

export default StartProductionModal;
