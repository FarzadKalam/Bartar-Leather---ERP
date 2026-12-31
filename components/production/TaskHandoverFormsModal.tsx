import { handoverFormState } from '../../utils/productionHandoverState';
import './deliveryModal.css';
import ResizableTable from '../ResizableTable';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Empty, Modal, Tabs, Tag } from 'antd';
import { DownOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons';
import DateObject from 'react-date-object';
import persian from 'react-date-object/calendars/persian';
import persianFa from 'react-date-object/locales/persian_fa';
import gregorian from 'react-date-object/calendars/gregorian';
import gregorianEn from 'react-date-object/locales/gregorian_en';
import { toPersianNumber } from '../../utils/persianNumberFormatter';
import { type DeliveryType, resolveDeliveryType } from '../../utils/productionDeliveryRows';

export type StageHandoverPieceDetail = {
  key: string;
  deliveryType?: DeliveryType;
  name: string;
  length: number;
  width: number;
  quantity: number;
  mainUnit?: string;
  subUnit?: string;
  mainQty: number;
  subQty: number;
};

export type StageHandoverSummaryRow = {
  productId: string;
  productName: string;
  productCode?: string;
  unit?: string;
  subUnit?: string;
  orderId?: string | null;
  orderTitle?: string | null;
  sourceQty: number;
  sourceSubQty?: number;
  orderQty: number;
  orderSubQty?: number;
  deliveredQty: number;
  deliveredSubQty?: number;
  orderPieces?: StageHandoverPieceDetail[];
};

export type StageHandoverFormListRow = {
  persisted?: boolean;
  receiptId?: string;
  id: string;
  ownerTaskId: string;
  direction: 'incoming' | 'outgoing';
  title: string;
  giverName?: string | null;
  giverStage?: string | null;
  receiverName?: string | null;
  receiverStage?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  giverConfirmed?: boolean;
  receiverConfirmed?: boolean;
  receiverPartial?: boolean;
  closedWithWaste?: boolean;
  qualityOnly?: boolean;
  totalsByUnit?: { unit: string; quantity: number }[];
  totalsByProduct?: Record<string, number>;
  totalsSubByProduct?: Record<string, number>;
  deliveryTypes?: DeliveryType[];
  piecesByProduct?: Record<string, StageHandoverPieceDetail[]>;
};

export type StageHandoverInventoryRow = {
  productId: string;
  productName: string;
  productCode?: string;
  unit?: string;
  subUnit?: string;
  mainQty: number;
  subQty: number;
};

type SummaryTab = {
  key: string;
  label: React.ReactNode;
  tone: 'incoming' | 'outgoing' | 'neutral' | 'inventory';
  qtyByProduct: Record<string, number>;
  subQtyByProduct: Record<string, number>;
  piecesByProduct: Record<string, StageHandoverPieceDetail[]>;
};

interface TaskHandoverFormsModalProps {
  open: boolean;
  loading?: boolean;
  taskName: string;
  orderTitle?: string | null;
  sourceStageName: string;
  nextStageName?: string | null;
  summaries: StageHandoverSummaryRow[];
  forms: StageHandoverFormListRow[];
  currentStageName?: string | null;
  currentStageInventory?: StageHandoverInventoryRow[];
  selectedFormId: string | null;
  onSelectForm: (formId: string) => void;
  onCreateForm: () => void;
  onOpenForm: (formId: string, ownerTaskId: string) => void;
  onClose: () => void;
  stageActivityPanel?: React.ReactNode;
  receiptPanel?: React.ReactNode;
  onOpenReceipt?: (id: string) => void;
  activityDetailsHref?: string | null;
}

const toNumber = (value: any) => {
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const toQty = (value: number) => {
  const rounded = Math.round((toNumber(value) || 0) * 1000) / 1000;
  return toPersianNumber(rounded.toLocaleString('en-US'));
};

const formatDateTime = (raw: string | null | undefined) => {
  if (!raw) return '-';
  try {
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return '-';
    const formatted = new DateObject({
      date,
      calendar: gregorian,
      locale: gregorianEn,
    })
      .convert(persian, persianFa)
      .format('YYYY/MM/DD HH:mm');
    return formatted ? toPersianNumber(formatted) : '-';
  } catch {
    return '-';
  }
};

const getSignedClass = (value: number) => {
  const num = toNumber(value);
  if (num > 0) return 'text-green-700 font-semibold';
  if (num < 0) return 'text-red-700 font-semibold';
  return 'text-gray-700 font-semibold';
};

const TaskHandoverFormsModal: React.FC<TaskHandoverFormsModalProps> = ({
  open,
  loading = false,
  taskName,
  orderTitle,
  summaries,
  forms,
  currentStageName = null,
  currentStageInventory = [],
  selectedFormId,
  onSelectForm,
  onCreateForm,
  onOpenForm,
  onClose,
  stageActivityPanel,
  receiptPanel,
  onOpenReceipt,
  activityDetailsHref = null,
}) => {
  const pendingReceipts = (forms || []).filter(form =>
    form.receiptId && form.direction === 'incoming' && form.giverConfirmed && !form.receiverConfirmed && !form.qualityOnly);
  const summaryTabs = useMemo<SummaryTab[]>(() => {
    const grouped = new Map<string, SummaryTab>();

    // Modern receipts report units and piece counts in the receipt board. They have
    // no legacy product map, so rendering them here would create empty inventory tabs.
    (forms || []).filter(form => !form.receiptId && handoverFormState(form).received).forEach((form) => {
      const isIncoming = form.direction === 'incoming';
      const stageLabel = isIncoming
        ? String(form.giverStage || 'مرحله قبلی')
        : String(form.receiverStage || 'مرحله بعدی');
      const key = `${form.direction}:${stageLabel}`;
      const existing = grouped.get(key);
      if (existing) {
        Object.entries(form.totalsByProduct || {}).forEach(([productId, qty]) => {
          existing.qtyByProduct[productId] = (existing.qtyByProduct[productId] || 0) + toNumber(qty);
        });
        Object.entries(form.totalsSubByProduct || {}).forEach(([productId, qty]) => {
          existing.subQtyByProduct[productId] = (existing.subQtyByProduct[productId] || 0) + toNumber(qty);
        });
        Object.entries(form.piecesByProduct || {}).forEach(([productId, pieces]) => {
          existing.piecesByProduct[productId] = [...(existing.piecesByProduct[productId] || []), ...(pieces || [])];
        });
        return;
      }

      const nextTab: SummaryTab = {
        key,
        tone: isIncoming ? 'incoming' : 'outgoing',
        label: (
          <span className={isIncoming ? 'text-green-700 font-semibold' : 'text-red-700 font-semibold'}>
            {isIncoming ? `مقادیر دریافت شده از "${stageLabel}"` : `مقادیر تحویل شده به "${stageLabel}"`}
          </span>
        ),
        qtyByProduct: {},
        subQtyByProduct: {},
        piecesByProduct: {},
      };
      Object.entries(form.totalsByProduct || {}).forEach(([productId, qty]) => {
        nextTab.qtyByProduct[productId] = (nextTab.qtyByProduct[productId] || 0) + toNumber(qty);
      });
      Object.entries(form.totalsSubByProduct || {}).forEach(([productId, qty]) => {
        nextTab.subQtyByProduct[productId] = (nextTab.subQtyByProduct[productId] || 0) + toNumber(qty);
      });
      Object.entries(form.piecesByProduct || {}).forEach(([productId, pieces]) => {
        nextTab.piecesByProduct[productId] = (pieces || []).map((piece, index) => ({
          ...piece,
          key: String(piece?.key || `${productId}_${index}`),
        }));
      });
      grouped.set(key, nextTab);
    });

    const orderPiecesByProduct: Record<string, StageHandoverPieceDetail[]> = {};
    (summaries || []).forEach((row) => {
      const productId = String(row?.productId || '');
      if (!productId) return;
      orderPiecesByProduct[productId] = (row.orderPieces || []).map((piece, index) => ({
        ...piece,
        key: String(piece?.key || `${productId}_order_${index}`),
      }));
    });

    const dynamicTabs = Array.from(grouped.values()).sort((a, b) => String(a.key).localeCompare(String(b.key)));
    const inventoryMainByProduct: Record<string, number> = {};
    const inventorySubByProduct: Record<string, number> = {};
    (Array.isArray(currentStageInventory) ? currentStageInventory : []).forEach((row) => {
      const productId = String(row?.productId || '').trim();
      if (!productId) return;
      inventoryMainByProduct[productId] = toNumber(row?.mainQty);
      inventorySubByProduct[productId] = toNumber(row?.subQty);
    });

    const tabs: SummaryTab[] = [
      ...dynamicTabs,
      {
        key: 'order',
        tone: 'neutral',
        label: <span className="text-gray-700 font-semibold">مقادیر ثبت شده در سفارش تولید</span>,
        qtyByProduct: Object.fromEntries((summaries || []).map((row) => [String(row.productId), toNumber(row.orderQty)])),
        subQtyByProduct: Object.fromEntries((summaries || []).map((row) => [String(row.productId), toNumber(row.orderSubQty)])),
        piecesByProduct: orderPiecesByProduct,
      },
    ];
    tabs.push({
      key: 'stage_inventory',
      tone: 'inventory',
      label: <span className="text-blue-700 font-semibold">موجودی فعلی مرحله "{currentStageName || taskName}"</span>,
      qtyByProduct: inventoryMainByProduct,
      subQtyByProduct: inventorySubByProduct,
      piecesByProduct: {},
    });
    return tabs;
  }, [currentStageInventory, currentStageName, forms, summaries, taskName]);

  const [tabKey, setTabKey] = useState<string>(summaryTabs[0]?.key || 'order');
  const [reportsOpen, setReportsOpen] = useState(false);
  useEffect(() => {
    if (!summaryTabs.some((tab) => tab.key === tabKey)) {
      setTabKey(summaryTabs[0]?.key || 'order');
    }
  }, [summaryTabs, tabKey]);

  const activeTab = useMemo(
    () => summaryTabs.find((tab) => tab.key === tabKey) || summaryTabs[0] || null,
    [summaryTabs, tabKey]
  );

  const summaryRows = useMemo(() => {
    const mainMap = activeTab?.qtyByProduct || {};
    const subMap = activeTab?.subQtyByProduct || {};
    const pieceMap = activeTab?.piecesByProduct || {};
    const byProduct = new Map<string, any>();

    (summaries || []).forEach((row) => {
      const productId = String(row?.productId || '').trim();
      if (!productId) return;
      byProduct.set(productId, row);
    });

    (Array.isArray(currentStageInventory) ? currentStageInventory : []).forEach((row) => {
      const productId = String(row?.productId || '').trim();
      if (!productId || byProduct.has(productId)) return;
      byProduct.set(productId, {
        productId,
        productName: String(row?.productName || '-'),
        productCode: String(row?.productCode || ''),
        unit: String(row?.unit || ''),
        subUnit: String(row?.subUnit || ''),
        sourceQty: 0,
        sourceSubQty: 0,
        orderQty: 0,
        orderSubQty: 0,
        deliveredQty: 0,
        deliveredSubQty: 0,
        orderPieces: [],
      });
    });

    return Array.from(byProduct.values()).map((row: any) => {
      const productId = String(row?.productId || '');
      const orderMain = toNumber(row?.orderQty);
      const orderSub = toNumber(row?.orderSubQty);
      const sourceMain = toNumber(row?.sourceQty);
      const sourceSub = toNumber(row?.sourceSubQty);
      const deliveredMain = toNumber(row?.deliveredQty);
      const deliveredSub = toNumber(row?.deliveredSubQty);
      const tabMain = activeTab?.tone === 'neutral'
        ? orderMain
        : toNumber(mainMap[productId]);
      const tabSub = activeTab?.tone === 'neutral'
        ? orderSub
        : toNumber(subMap[productId]);
      return {
        ...row,
        tabMain,
        tabSub,
        diffWithOrderMain: tabMain - orderMain,
        diffWithOrderSub: tabSub - orderSub,
        diffReceivedMain: sourceMain - orderMain,
        diffReceivedSub: sourceSub - orderSub,
        diffDeliveredMain: deliveredMain - orderMain,
        diffDeliveredSub: deliveredSub - orderSub,
        pieceDetails: pieceMap[productId] || [],
      };
    });
  }, [activeTab, currentStageInventory, summaries]);

  const [expandedRowKeys, setExpandedRowKeys] = useState<string[]>([]);
  useEffect(() => {
    setExpandedRowKeys([]);
  }, [tabKey]);

  const toggleRowExpand = useCallback((productId: string) => {
    setExpandedRowKeys((prev) =>
      prev.includes(productId) ? prev.filter((key) => key !== productId) : [...prev, productId]
    );
  }, []);

  const summaryColumns = useMemo(() => {
    const productColumn = {
      title: 'محصول',
      dataIndex: 'productName',
      key: 'productName',
      width: 300,
      render: (value: string, record: any) => {
        const pieceDetails = Array.isArray(record?.pieceDetails) ? record.pieceDetails : [];
        const hasPieces = pieceDetails.some((p: any) => resolveDeliveryType(p) === 'piece');
        const hasBulk = pieceDetails.some((p: any) => resolveDeliveryType(p) === 'bulk');
        return (
          <div className="flex flex-col gap-1">
            <span className="text-base font-semibold text-[#17372a]">{value || '-'}</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-gray-500">{record?.productCode || '-'}</span>
              {hasPieces ? <Tag color="purple" className="text-[10px] leading-4 px-1.5 py-0 m-0">قطعه‌ای</Tag> : null}
              {hasBulk ? <Tag color="cyan" className="text-[10px] leading-4 px-1.5 py-0 m-0">فله‌ای</Tag> : null}
            </div>
            {pieceDetails.length > 0 && hasPieces ? (
              <button
                type="button"
                className="mt-0.5 text-[11px] text-[#1f4534] flex items-center gap-1 w-fit"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  toggleRowExpand(String(record?.productId || ''));
                }}
              >
                {expandedRowKeys.includes(String(record?.productId || '')) ? <DownOutlined /> : <RightOutlined />}
                نمایش قطعات ({toPersianNumber(pieceDetails.filter((p: any) => resolveDeliveryType(p) === 'piece').length)})
              </button>
            ) : null}
          </div>
        );
      },
    };

    if (activeTab?.tone === 'inventory') {
      return [
        productColumn,
        {
          title: `موجودی فعلی (واحد اصلی)`,
          key: 'stageMain',
          width: 220,
          render: (_: any, row: any) => (
            <span className="font-semibold text-blue-700">{toQty(row.tabMain)} {row.unit || ''}</span>
          ),
        },
        {
          title: `موجودی فعلی (واحد فرعی)`,
          key: 'stageSub',
          width: 220,
          render: (_: any, row: any) => (
            <span className="font-semibold text-blue-700">{toQty(row.tabSub)} {row.subUnit || ''}</span>
          ),
        },
        {
          title: 'اختلاف با سفارش تولید',
          key: 'inventoryDiffOrder',
          width: 250,
          render: (_: any, row: any) => (
            <div className="text-xs space-y-1">
              <div className={getSignedClass(row.diffWithOrderMain)}>
                واحد اصلی: {toQty(row.diffWithOrderMain)} {row.unit || ''}
              </div>
              <div className={getSignedClass(row.diffWithOrderSub)}>
                واحد فرعی: {toQty(row.diffWithOrderSub)} {row.subUnit || ''}
              </div>
            </div>
          ),
        },
      ];
    }

    if (activeTab?.tone === 'neutral') {
      return [
        productColumn,
        {
          title: 'مقدار سفارش تولید',
          key: 'orderAmounts',
          width: 220,
          render: (_: any, row: any) => (
            <div className="text-xs space-y-1">
              <div>
                <span className="text-gray-500">واحد اصلی:</span>{' '}
                <span className="font-semibold">{toQty(row.orderQty)} {row.unit || ''}</span>
              </div>
              <div>
                <span className="text-gray-500">واحد فرعی:</span>{' '}
                <span className="font-semibold">{toQty(row.orderSubQty)} {row.subUnit || ''}</span>
              </div>
            </div>
          ),
        },
        {
          title: `اختلاف مقدار دریافت شده به "${taskName}"`,
          key: 'diffReceived',
          width: 260,
          render: (_: any, row: any) => (
            <div className="text-xs space-y-1">
              <div className={getSignedClass(row.diffReceivedMain)}>
                واحد اصلی: {toQty(row.diffReceivedMain)} {row.unit || ''}
              </div>
              <div className={getSignedClass(row.diffReceivedSub)}>
                واحد فرعی: {toQty(row.diffReceivedSub)} {row.subUnit || ''}
              </div>
            </div>
          ),
        },
        {
          title: `اختلاف مقدار تحویل شده از "${taskName}"`,
          key: 'diffDelivered',
          width: 260,
          render: (_: any, row: any) => (
            <div className="text-xs space-y-1">
              <div className={getSignedClass(row.diffDeliveredMain)}>
                واحد اصلی: {toQty(row.diffDeliveredMain)} {row.unit || ''}
              </div>
              <div className={getSignedClass(row.diffDeliveredSub)}>
                واحد فرعی: {toQty(row.diffDeliveredSub)} {row.subUnit || ''}
              </div>
            </div>
          ),
        },
      ];
    }

    const toneTitle =
      activeTab?.tone === 'incoming'
        ? 'مقدار دریافت شده'
        : 'مقدار تحویل شده';
    return [
      productColumn,
      {
        title: `${toneTitle} (واحد اصلی)`,
        key: 'tabMain',
        width: 210,
        render: (_: any, row: any) => (
          <span className="font-semibold">{toQty(row.tabMain)} {row.unit || ''}</span>
        ),
      },
      {
        title: `${toneTitle} (واحد فرعی)`,
        key: 'tabSub',
        width: 210,
        render: (_: any, row: any) => (
          <span className="font-semibold">{toQty(row.tabSub)} {row.subUnit || ''}</span>
        ),
      },
      {
        title: 'اختلاف با سفارش تولید',
        key: 'diffOrder',
        width: 230,
        render: (_: any, row: any) => (
          <div className="text-xs space-y-1">
            <div className={getSignedClass(row.diffWithOrderMain)}>
              واحد اصلی: {toQty(row.diffWithOrderMain)} {row.unit || ''}
            </div>
            <div className={getSignedClass(row.diffWithOrderSub)}>
              واحد فرعی: {toQty(row.diffWithOrderSub)} {row.subUnit || ''}
            </div>
          </div>
        ),
      },
    ];
  }, [activeTab?.tone, expandedRowKeys, taskName, toggleRowExpand]);

  const pieceColumns = useMemo(
    () => [
      {
        title: 'نوع تحویل',
        key: 'deliveryType',
        width: 95,
        render: (_: any, row: StageHandoverPieceDetail) => (
          <Tag color={resolveDeliveryType(row) === 'piece' ? 'purple' : 'cyan'}>
            {resolveDeliveryType(row) === 'piece' ? 'قطعه‌ای' : 'فله‌ای'}
          </Tag>
        ),
      },
      {
        title: 'نام قطعه',
        dataIndex: 'name',
        key: 'name',
        width: 200,
        render: (value: string, row: StageHandoverPieceDetail) =>
          resolveDeliveryType(row) === 'piece' ? (value || '-') : 'تحویل فله‌ای',
      },
      {
        title: 'طول',
        dataIndex: 'length',
        key: 'length',
        width: 85,
        render: (value: number, row: StageHandoverPieceDetail) =>
          resolveDeliveryType(row) === 'piece' && value ? toQty(value) : '-',
      },
      {
        title: 'عرض',
        dataIndex: 'width',
        key: 'width',
        width: 85,
        render: (value: number, row: StageHandoverPieceDetail) =>
          resolveDeliveryType(row) === 'piece' && value ? toQty(value) : '-',
      },
      {
        title: 'تعداد',
        dataIndex: 'quantity',
        key: 'quantity',
        width: 85,
        render: (value: number, row: StageHandoverPieceDetail) =>
          resolveDeliveryType(row) === 'piece' && value ? toQty(value) : '-',
      },
      {
        title: 'مقدار واحد اصلی',
        key: 'mainAmount',
        width: 170,
        render: (_: any, row: StageHandoverPieceDetail) => (
          <span className="font-semibold">{toQty(row.mainQty)} {row.mainUnit || ''}</span>
        ),
      },
      {
        title: 'مقدار واحد فرعی',
        key: 'subAmount',
        width: 170,
        render: (_: any, row: StageHandoverPieceDetail) => (
          <span className="font-semibold">{toQty(row.subQty)} {row.subUnit || ''}</span>
        ),
      },
    ],
    []
  );

  const totalsFooter = useMemo(() => {
    const mainByUnit: Record<string, number> = {};
    const subByUnit: Record<string, number> = {};
    summaryRows.forEach((row: any) => {
      const mainUnit = String(row?.unit || '').trim() || 'بدون واحد';
      const subUnit = String(row?.subUnit || '').trim() || 'بدون واحد';
      const mainQty = activeTab?.tone === 'neutral' ? toNumber(row.orderQty) : toNumber(row.tabMain);
      const subQty = activeTab?.tone === 'neutral' ? toNumber(row.orderSubQty) : toNumber(row.tabSub);
      mainByUnit[mainUnit] = (mainByUnit[mainUnit] || 0) + mainQty;
      subByUnit[subUnit] = (subByUnit[subUnit] || 0) + subQty;
    });
    return { mainByUnit, subByUnit };
  }, [activeTab?.tone, summaryRows]);

  return (
    <Modal
      title="فرم‌های تحویل کالا"
      open={open}
      onCancel={onClose}
      width={1440}
      className="production-delivery-modal"
      zIndex={11000}
      footer={null}
      destroyOnHidden
      styles={{ body: { overflowY: 'auto', overflowX: 'hidden' } }}
      centered
    >
      <div className="production-delivery-content space-y-4 font-['Vazirmatn']" dir="rtl">
        <div className="rounded-2xl border border-[#c9b29a] bg-[#f7f1ea] p-4">
          <div className="text-lg font-black text-[#17372a]">
            مدیریت تحویل‌های مرحله "{taskName}"
          </div>
        </div>

        {orderTitle ? (
          <div className="text-xs text-gray-600">
            نام سفارش تولید: <span className="font-semibold text-gray-800">{orderTitle}</span>
          </div>
        ) : null}

        {pendingReceipts.length > 0 && onOpenReceipt && (
          <section className="rounded-xl border border-amber-300 bg-amber-50 p-3" aria-label="رسیدهای منتظر دریافت">
            <strong>{toPersianNumber(pendingReceipts.length)} رسید منتظر دریافت در {taskName}</strong>
            <p className="my-2 text-sm">فقط مقدار تأییدشده وارد موجودی این مرحله می‌شود. برای بررسی مقدار، رسید را باز کنید.</p>
            <div className="flex flex-wrap gap-2">
              {pendingReceipts.map(form => <Button key={form.id} onClick={()=>onOpenReceipt(form.receiptId!)}>
                {form.title} · {form.giverStage || form.giverName}{form.receiverPartial ? ' · دریافت ناقص' : ''}
              </Button>)}
            </div>
          </section>
        )}

        {stageActivityPanel ? (
          <section className="rounded-2xl border border-[#c9b29a] bg-white p-3 sm:p-4 shadow-sm">
            {stageActivityPanel}
          </section>
        ) : null}

        <div className="rounded-xl border border-gray-200 overflow-hidden">
          <button
            type="button"
            className="w-full flex items-center justify-between px-4 py-3 text-right font-semibold text-[#17372a] bg-[#f7f1ea] hover:bg-[#f1e6da]"
            onClick={() => setReportsOpen((value) => !value)}
          >
            <span>گزارشات موجودی این مرحله</span>
            <DownOutlined className={`transition-transform ${reportsOpen ? 'rotate-180' : ''}`} />
          </button>
          {reportsOpen ? <>
          <Tabs
            size="small"
            activeKey={tabKey}
            onChange={setTabKey}
            items={summaryTabs.map((tab) => ({ key: tab.key, label: tab.label }))}
          />
          <ResizableTable
            size="small"
            pagination={false}
            rowKey={(row: any) => String(row?.productId || 'product')}
            dataSource={summaryRows}
            scroll={{ x: true }}
            columns={summaryColumns as any}
            expandable={{
              expandIcon: () => null,
              expandedRowKeys,
              onExpand: (expanded, record: any) => {
                const key = String(record?.productId || '');
                setExpandedRowKeys((prev) =>
                  expanded ? [...new Set([...prev, key])] : prev.filter((item) => item !== key)
                );
              },
              rowExpandable: (record: any) =>
                Array.isArray(record?.pieceDetails) && record.pieceDetails.some((p: any) => resolveDeliveryType(p) === 'piece'),
              expandedRowRender: (record: any) => (
                <ResizableTable
                  size="small"
                  pagination={false}
                  rowKey={(piece: StageHandoverPieceDetail) => String(piece?.key || `${record?.productId || 'product'}_piece`)}
                  columns={pieceColumns as any}
                  dataSource={record?.pieceDetails || []}
                  scroll={{ x: true }}
                />
              ),
            }}
          />
          <div className="px-3 py-2 text-xs border-t border-gray-200 bg-gray-50 flex flex-wrap gap-4">
            {Object.entries(totalsFooter.mainByUnit).map(([unit, total]) => (
              <span key={`main_${unit}`}>
                جمع واحد اصلی ({unit}): <span className="font-semibold">{toQty(total)}</span>
              </span>
            ))}
            {Object.entries(totalsFooter.subByUnit).map(([unit, total]) => (
              <span key={`sub_${unit}`}>
                جمع واحد فرعی ({unit}): <span className="font-semibold">{toQty(total)}</span>
              </span>
            ))}
          </div>
          </> : null}
        </div>

        {receiptPanel}
        <div className="rounded-xl border border-gray-200">
          <div className="px-3 py-2 border-b border-gray-200 flex items-center justify-between">
            <div className="font-semibold text-sm">لیست فرم‌های تحویل کالا</div>
            <Button type="primary" icon={<PlusOutlined />} onClick={onCreateForm} loading={loading}>
              فرم جدید
            </Button>
          </div>

          {forms.length === 0 ? (
            <div className="p-6">
              <Empty description="فرمی برای این مرحله ثبت نشده است." />
            </div>
          ) : (
            <ResizableTable
              size="small"
              rowKey={(record: StageHandoverFormListRow) => `${record.ownerTaskId}:${record.id}:${record.direction}`}
              pagination={false}
              dataSource={forms}
              scroll={{ x: true }}
              rowClassName={(record: StageHandoverFormListRow) =>
                String(record.id) === String(selectedFormId) ? 'bg-leather-50 cursor-pointer' : 'cursor-pointer'
              }
              onRow={(record) => ({
                onClick: (event) => {
                  // The modal can be rendered from a clickable production card.
                  // Stop the event here so opening a form never bubbles back to
                  // the card/row navigation and replaces the delivery modal.
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectForm(record.id);
                  if (record.receiptId) { if(onOpenReceipt) onOpenReceipt(record.receiptId); else window.dispatchEvent(new CustomEvent("open-production-receipt", { detail: record.receiptId })); }
                  else onOpenForm(record.id, record.ownerTaskId);
                },
              })}
              columns={[
                {
                  title: 'عملیات', key: 'action', width: 210, fixed: 'right' as const,
                  render: (_: any, record: StageHandoverFormListRow) => <Button onClick={event => { event.stopPropagation(); if(record.receiptId) { if(onOpenReceipt) onOpenReceipt(record.receiptId); else window.dispatchEvent(new CustomEvent('open-production-receipt',{detail:record.receiptId})); } else onOpenForm(record.id,record.ownerTaskId); }}>{record.receiptId ? 'وضعیت ارسال / دریافت' : record.persisted ? 'مشاهده / امضای سابقه' : 'ویرایش و ثبت پیش‌نویس'}</Button>,
                },
                {
                  title: 'نوع',
                  dataIndex: 'direction',
                  key: 'direction',
                  width: 90,
                  render: (value: StageHandoverFormListRow['direction']) =>
                    value === 'outgoing'
                      ? <Tag color="red">خروجی</Tag>
                      : <Tag color="green">ورودی</Tag>,
                },
                {
                  title: 'فرم',
                  dataIndex: 'title',
                  key: 'title',
                  width: 150,
                  render: (value: string) => value || '-',
                },
                {
                  title: 'حالت تحویل',
                  key: 'deliveryTypes',
                  width: 130,
                  render: (_: any, record: StageHandoverFormListRow) => {
                    const explicitTypes = Array.isArray(record.deliveryTypes) && record.deliveryTypes.length > 0
                      ? record.deliveryTypes
                      : Array.from(
                          new Set(
                            Object.values(record.piecesByProduct || {})
                              .flat()
                              .map((row: any) => resolveDeliveryType(row))
                          )
                        );
                    if (explicitTypes.length === 0) return <span className="text-gray-400">-</span>;
                    return (
                      <div className="flex items-center gap-1 flex-wrap">
                        {explicitTypes.includes('piece') ? <Tag color="purple">قطعه‌ای</Tag> : null}
                        {explicitTypes.includes('bulk') ? <Tag color="cyan">فله‌ای</Tag> : null}
                      </div>
                    );
                  },
                },
                {
                  title: 'جمع کل تحویل',
                  key: 'totalDelivered',
                  width: 170,
                  render: (_: any, record: StageHandoverFormListRow) => {
                    if (record.totalsByUnit) return <span className="font-semibold text-[#17372a]">{record.totalsByUnit.map(row => `${toQty(row.quantity)} ${row.unit}`).join(' + ') || '—'}</span>;
                    const entries = Object.entries(record.totalsByProduct || {});
                    if (entries.length === 0) return <span className="text-gray-400">-</span>;
                    const byUnit: Record<string, number> = {};
                    entries.forEach(([productId, rawQty]) => {
                      const qty = toNumber(rawQty);
                      const fromPiece = record.piecesByProduct?.[productId]?.[0]?.mainUnit;
                      const fromSummary = (summaries || []).find((s) => String(s.productId) === String(productId))?.unit;
                      const fromInventory = (currentStageInventory || []).find((i) => String(i.productId) === String(productId))?.unit;
                      const unit = String(fromPiece || fromSummary || fromInventory || '').trim();
                      byUnit[unit] = (byUnit[unit] || 0) + qty;
                    });
                    const formatted = Object.entries(byUnit)
                      .map(([unit, sum]) => (unit ? `${toQty(sum)} ${unit}` : toQty(sum)));
                    return (
                      <span className="font-semibold text-[#17372a]">
                        {formatted.join(' + ')}
                      </span>
                    );
                  },
                },
                {
                  title: 'مرحله تحویل‌دهنده',
                  dataIndex: 'giverStage',
                  key: 'giverStage',
                  width: 170,
                  render: (value: string) => value || '-',
                },
                {
                  title: 'نام تحویل‌دهنده',
                  dataIndex: 'giverName',
                  key: 'giverName',
                  width: 170,
                  render: (value: string) => value || '-',
                },
                {
                  title: 'مرحله تحویل‌گیرنده',
                  dataIndex: 'receiverStage',
                  key: 'receiverStage',
                  width: 170,
                  render: (value: string) => value || '-',
                },
                {
                  title: 'نام تحویل‌گیرنده',
                  dataIndex: 'receiverName',
                  key: 'receiverName',
                  width: 170,
                  render: (value: string) => value || '-',
                },
                {
                  title: 'تحویل‌دهنده',
                  key: 'giverConfirmed',
                  width: 130,
                  render: (_: any, record: StageHandoverFormListRow) =>
                    record.giverConfirmed ? <Tag color="green">تایید شده</Tag> : <Tag color="orange">{record.receiptId ? "منتظر تأیید ارسال" : record.persisted ? "در انتظار امضای سابقه" : "پیش‌نویس؛ ارسال نشده"}</Tag>,
                },
                {
                  title: 'تحویل‌گیرنده',
                  key: 'receiverConfirmed',
                  width: 130,
                  render: (_: any, record: StageHandoverFormListRow) =>
                    record.closedWithWaste ? <Tag color="orange">بسته‌شده با ضایعات</Tag> :
                    record.qualityOnly ? <Tag color="orange">منتظر کنترل کیفیت</Tag> :
                    record.receiverConfirmed ? <Tag color="green">تایید شده</Tag> : <Tag color="orange">{
                      record.receiptId
                        ? record.receiverPartial ? "دریافت ناقص، مانده باز است" : record.giverConfirmed ? "منتظر تأیید دریافت" : "هنوز ارسال نشده"
                        : record.persisted ? "در انتظار امضای سابقه" : "پیش‌نویس؛ ارسال نشده"
                    }</Tag>,
                },
                {
                  title: 'آخرین بروزرسانی',
                  dataIndex: 'updatedAt',
                  key: 'updatedAt',
                  render: (_: any, record: StageHandoverFormListRow) =>
                    formatDateTime(record.updatedAt || record.createdAt || null),
                },
              ]}
            />
          )}
        </div>

        {activityDetailsHref ? (
          <div className="flex justify-end border-t border-gray-100 pt-2">
            <a
              href={activityDetailsHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm font-semibold text-[#1f4534] hover:text-[#356d52]"
            >
              جزئیات کامل فعالیت
              <RightOutlined />
            </a>
          </div>
        ) : null}
      </div>
    </Modal>
  );
};

export default TaskHandoverFormsModal;
