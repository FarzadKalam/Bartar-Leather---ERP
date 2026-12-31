import ResizableTable from '../components/ResizableTable';
import SmartForm from '../components/SmartForm';
import { toUnitQuantityNumber } from '../utils/unitQuantityConversion';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { App, Badge, Button, Card, Empty, Input, InputNumber, Select, Spin, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { LeftOutlined, PlusOutlined, ReloadOutlined, RightOutlined, SaveOutlined } from '@ant-design/icons';
import GridTable from '../components/GridTable';
import ProductionStagesField from '../components/ProductionStagesField';
import StartProductionModal, {
  type StartMaterialDeliveryRow,
  type StartMaterialGroup,
  type StartMaterialPiece,
} from '../components/production/StartProductionModal';
import TaskHandoverModal, {
  type StageHandoverConfirm,
  type StageHandoverDeliveryRow,
  type StageHandoverGroup,
  type StageHandoverTaskOption,
  type StageHandoverTrafficType,
} from '../components/production/TaskHandoverModal';
import { MODULES } from '../moduleRegistry';
import { BlockDefinition } from '../types';
import { supabase } from '../supabaseClient';
import { formatProductionShelfLabel } from '../utils/productionShelfLabel';
import {
  type DeliveryType,
  adaptDeliveryRowForTargetGroup,
  applyDeliveryRowFieldUpdate,
  calculatePieceQuantity,
  computeConvertedSubQuantity,
  getDeliveryMainQuantity,
  inferGroupDefaultDeliveryType,
  normalizeProductionDeliverySnapshot,
  normalizeDraftTargetBundle,
  resolveDeliveryType,
  switchGroupDeliveryTypeRows,
} from '../utils/productionDeliveryRows';
import { resolveUnitConversionWidthMm } from '../utils/unitConversions';
import { isProductionOrderPanelExpanded } from '../utils/productionOrderPanels';
import { toPersianNumber } from '../utils/persianNumberFormatter';
import { prepareProductionMoves, type TaskChange, type OrderChange } from '../utils/productionTransaction';
import { saveReceiptDrafts, confirmLegacyReceipt, productionTransitShelf, receiptChangedEvent } from '../utils/productionReceipts';
import { materialGroupKey, stageKey, warehouse } from '../utils/productionStagePlan';
import ProductionReceiptBoard from '../components/production/ProductionReceiptBoard';
import {OrderSupplyPanel} from '../components/production/LineSupplyPlan';
import {canReadOrderMoves} from '../utils/legacyOrderSupply';
import { CREATE_NEW_BUNDLE_VALUE, USE_SOURCE_BUNDLE_VALUE, hasTargetBundleSelection, isCreateNewBundleValue, isUseSourceBundleValue } from '../utils/productionBundles';
import { loadDestinationBundleOptions, type DestinationBundleOption } from '../utils/destinationBundleOptions';
import { getAllowNegativeInventory } from '../utils/companySettings';
import {
  buildGroupStartMaterials,
  type GroupStartMaterial,
  splitDeliveredAcrossRequirements,
} from '../utils/productionGroupOrders';
import { clearDurableDraft, readDurableDraft, writeDurableDraft } from '../utils/durableDraft';

type GroupOrderRecord = {
  id: string;
  name: string;
  status?: string | null;
  system_code?: string | null;
  production_order_ids?: string[] | null;
};

type ProductionOrderRecord = {
  id: string;
  name: string;
  system_code?: string | null;
  status?: string | null;
  quantity?: number | null;
  bom_id?: string | null;
  bom_name?: string | null;
  bom_system_code?: string | null;
  production_line_count?: number;
  production_line_qty?: number;
  grid_materials?: any[] | null;
  production_moves?: any[] | null;
  production_revision?: number;
  production_shelf_id?: string | null;
  production_stages_draft?: any[] | null;
};

type RelationOption = {
  label: string;
  value: string;
  category?: string | null;
};

type StartStageTaskOption = {
  value: string;
  label: string;
  orderId: string;
  orderName: string;
  orderCode: string;
  lineId: string | null;
  stageName: string;
  shelfId: string | null;
  shelfLabel: string | null;
  assigneeId: string | null;
  assigneeType: 'user' | 'role' | null;
};

type StartStageFormRow = {
  id: string;
  /** یک ثبت واحدِ شروع تولید که ممکن است برای چند مقصد فرم مستقل بسازد. */
  batchId?: string | null;
  ownerTaskId: string;
  orderId: string;
  orderTitle: string;
  stageName: string;
  sourceStageName: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  giverConfirmed?: boolean;
  receiverConfirmed?: boolean;
  totalsByProduct: Record<string, number>;
  deliveryTypes?: DeliveryType[];
  groups: any[];
};

type PageLocationState = {
  selectedOrderIds?: string[];
};

const toNumber = (value: any) => {
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const calcDeliveredQty = getDeliveryMainQuantity;

const parseRecurrenceInfo = (value: any): Record<string, any> => {
  if (!value) return {};
  if (typeof value === 'object') return value as Record<string, any>;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const getTaskHandover = (task: any): Record<string, any> | null => {
  const recurrence = parseRecurrenceInfo(task?.recurrence_info);
  const handover = recurrence?.production_handover;
  if (!handover || typeof handover !== 'object') return null;
  return handover as Record<string, any>;
};

const resolveGroupProductId = (group: any) => {
  const selectedPiece = (Array.isArray(group?.pieces) ? group.pieces : []).find(
    (piece: any) => piece?.selectedProductId || piece?.selected_product_id || piece?.product_id
  );
  const productId = group?.selectedProductId
    || group?.selected_product_id
    || selectedPiece?.selectedProductId
    || selectedPiece?.selected_product_id
    || selectedPiece?.product_id
    || '';
  return String(productId || '').trim();
};

const toGroupTotals = (groups: any[]) => {
  const totals: Record<string, number> = {};
  (Array.isArray(groups) ? groups : []).forEach((group: any) => {
    const productId = resolveGroupProductId(group);
    if (!productId) return;
    const deliveryType = resolveDeliveryType(group);
    const rows = Array.isArray(group?.deliveryRows) ? group.deliveryRows : [];
    const qty = rows.length > 0
      ? rows.reduce(
          (sum: number, row: any) => sum + getDeliveryMainQuantity(row, deliveryType),
          0
        )
      : Math.max(0, toNumber(group?.totalHandoverQty ?? group?.totalDeliveredQty));
    totals[productId] = (totals[productId] || 0) + qty;
  });
  return totals;
};

const extractGroupDeliveryTypes = (groups: any[]): DeliveryType[] => {
  const seen = new Set<DeliveryType>();
  (Array.isArray(groups) ? groups : []).forEach((group: any) => {
    const groupType = resolveDeliveryType(group);
    const rows = Array.isArray(group?.deliveryRows) ? group.deliveryRows : [];
    if (rows.length > 0) {
      rows.forEach((row: any) => {
        seen.add(row?.deliveryType || row?.delivery_type ? resolveDeliveryType(row) : groupType);
      });
    } else {
      seen.add(groupType);
    }
  });
  return Array.from(seen);
};

const buildStartStageFormId = () => `start_stage_form_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

const formatDateTime = (raw: string | null | undefined) => {
  if (!raw) return '-';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '-';
  return toPersianNumber(date.toLocaleString('fa-IR'));
};

const normalizeIds = (value: any): string[] => {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item)).filter(Boolean);
    } catch {
      return [];
    }
  }
  return [];
};

const normalizeGridRowsForWizard = (rows: any[]) => {
  const sourceRows = Array.isArray(rows) ? rows : [];
  return sourceRows.map((row: any) => ({
    ...row,
    collapsed: true,
  }));
};

const createGroupSystemCode = () => {
  const now = new Date();
  const datePart = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const timePart = String(now.getTime()).slice(-5);
  return `PGO-${datePart}-${timePart}`;
};

const getStatusTag = (status: string | null | undefined) => {
  const key = String(status || '');
  if (key === 'pending') return <Tag color="orange">در انتظار</Tag>;
  if (key === 'in_progress') return <Tag color="blue">در حال تولید</Tag>;
  if (key === 'completed') return <Tag color="green">تکمیل شده</Tag>;
  return <Tag>پیش‌نویس</Tag>;
};

const ProductionGroupOrderWizard: React.FC = () => {
  const { id: routeGroupId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { message: msg } = App.useApp();
  const locationState = (location.state || {}) as PageLocationState;
  const companion = new URLSearchParams(location.search).get('companion') === '1';

  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [isSavingSetup, setIsSavingSetup] = useState(false);
  const [isSavingRows, setIsSavingRows] = useState(false);
  const [isSavingQuantities, setIsSavingQuantities] = useState(false);
  const [isStartingGroup, setIsStartingGroup] = useState(false);
  const [canEditGroup, setCanEditGroup] = useState(false);
  const [movesReadable,setMovesReadable]=useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const [groupId, setGroupId] = useState<string | null>(routeGroupId || null);
  const [groupName, setGroupName] = useState('');
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [groupStatus, setGroupStatus] = useState<string>('pending');

  const [availableOrders, setAvailableOrders] = useState<ProductionOrderRecord[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [selectedOrders, setSelectedOrders] = useState<ProductionOrderRecord[]>([]);
  const selectedRequest = useRef(0);
  const stageRequest = useRef(0);
  const editorRequest = useRef(0);
  const setupRequest = useRef(0);
  const [setupLoading, setSetupLoading] = useState(false);
  const [orderRowsMap, setOrderRowsMap] = useState<Record<string, any[]>>({});
  const [orderQuantityMap, setOrderQuantityMap] = useState<Record<string, number>>({});

  const [relationOptions, setRelationOptions] = useState<Record<string, any[]>>({});
  const [dynamicOptions, setDynamicOptions] = useState<Record<string, any[]>>({});

  const [currentStep, setCurrentStep] = useState(0);
  const refreshReceiptBoard = useRef<() => Promise<void>>(null);
  const [isChangingStep, setIsChangingStep] = useState(false);
  const materialSaveHandlersRef = useRef(new Map<string, () => Promise<boolean>>());
  const [startMaterials, setStartMaterials] = useState<StartMaterialGroup[]>([]);
  const [sourceBundleOptionsByProduct, setSourceBundleOptionsByProduct] = useState<Record<string, {
    label: string;
    value: string;
    stock?: number;
    shelfId?: string | null;
    shelfLabel?: string | null;
    disabled?: boolean;
    sourceDisabled?: boolean;
  }[]>>({});
  const [destinationBundleOptions, setDestinationBundleOptions] = useState<DestinationBundleOption[]>([]);
  const [startFormMode, setStartFormMode] = useState<'list' | 'create'>('list');
  const [startStageTaskOptions, setStartStageTaskOptions] = useState<StartStageTaskOption[]>([]);
  const [startStageForms, setStartStageForms] = useState<StartStageFormRow[]>([]);
  const [startFormsLoading, setStartFormsLoading] = useState(false);
  const [startFormEditorOpen, setStartFormEditorOpen] = useState(false);
  useEffect(() => {
    if (currentStep !== 3 || (startFormMode !== 'create' && !startFormEditorOpen)) return;
    let active = true;
    setDestinationBundleOptions([]);
    void loadDestinationBundleOptions(supabase as any)
      .then(options => { if (active) setDestinationBundleOptions(options); })
      .catch(() => { if (active) msg.error('بسته‌های مقصد بارگذاری نشدند. فرم تحویل را دوباره باز کنید.'); });
    return () => { active = false; };
  }, [currentStep, startFormMode, startFormEditorOpen, msg]);
  const [startFormEditorLoading, setStartFormEditorLoading] = useState(false);
  const [startFormEditorTaskId, setStartFormEditorTaskId] = useState<string | null>(null);
  const [startFormEditorTaskName, setStartFormEditorTaskName] = useState<string>('مرحله');
  const [startFormEditorSourceStageName, setStartFormEditorSourceStageName] = useState<string>('شروع تولید');
  const [startFormEditorFormId, setStartFormEditorFormId] = useState<string | null>(null);
  const [startFormEditorGroups, setStartFormEditorGroups] = useState<StageHandoverGroup[]>([]);
  const [startFormEditorTargetShelfId, setStartFormEditorTargetShelfId] = useState<string | null>(null);
  const [startFormEditorGiverName, setStartFormEditorGiverName] = useState<string>('تحویل‌دهنده');
  const [startFormEditorReceiverName, setStartFormEditorReceiverName] = useState<string>('تحویل‌گیرنده');
  const [startFormEditorTrafficType, setStartFormEditorTrafficType] = useState<StageHandoverTrafficType>('incoming');
  const [startFormEditorGiverConfirmation, setStartFormEditorGiverConfirmation] = useState<StageHandoverConfirm>({ confirmed: false });
  const [startFormEditorReceiverConfirmation, setStartFormEditorReceiverConfirmation] = useState<StageHandoverConfirm>({ confirmed: false });
  const [orderPanelsExpanded, setOrderPanelsExpanded] = useState<Record<string, boolean>>({});
  const [materialOrderLoaded, setMaterialOrderLoaded] = useState<Record<string, boolean>>({});
  const [materialsStepLoading, setMaterialsStepLoading] = useState(true);
  const [startStepPreparing, setStartStepPreparing] = useState(false);
  const [setupBomFilter, setSetupBomFilter] = useState<string | null>(null);

  const steps = useMemo(
    () => [
      { key: 'setup', title: '۱. ایجاد سفارش گروهی' },
      { key: 'materials', title: '۲. تکمیل قطعات مورد نیاز' },
      { key: 'lines', title: '۳. خطوط و تعداد' },
      { key: 'start', title: '۴. تحویل مواد اولیه' },
      { key: 'progress', title: '۵. در حال تولید' },
    ],
    []
  );

  // Resolve the incoming step before mounting any expensive stage editors.
  const stepParam = new URLSearchParams(location.search).get('step');
  const requestedStep = stepParam && Number.isInteger(Number(stepParam))
    ? Math.max(0, Math.min(steps.length - 1, Number(stepParam) - 1))
    : null;
  useEffect(() => {
    if (routeGroupId && requestedStep !== null) setCurrentStep(requestedStep);
  }, [routeGroupId, requestedStep]);

  const gridBlock = useMemo(() => {
    const moduleConfig = MODULES.production_orders;
    return (moduleConfig?.blocks || []).find((block) => block.id === 'grid_materials') as BlockDefinition | undefined;
  }, []);

  const categoryLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    const categories = gridBlock?.gridConfig?.categories || [];
    categories.forEach((category: any) => {
      const key = String(category?.value || '');
      if (!key) return;
      map.set(key, String(category?.label || key));
    });
    return map;
  }, [gridBlock]);

  const productMetaMap = useMemo(() => {
    const map = new Map<string, { name: string; system_code: string }>();
    const products = (relationOptions.products || []) as RelationOption[];
    products.forEach((item) => {
      const id = String(item?.value || '');
      if (!id) return;
      const label = String(item?.label || '').trim();
      const separatorIndex = label.indexOf(' - ');
      const systemCode = separatorIndex > -1 ? label.slice(0, separatorIndex).trim() : '';
      const name = separatorIndex > -1 ? label.slice(separatorIndex + 3).trim() : label;
      map.set(id, {
        name: name || 'محصول بدون عنوان',
        system_code: systemCode || '',
      });
    });
    return map;
  }, [relationOptions]);

  const selectedOrderRows = useMemo(() => {
    const map = new Map(selectedOrders.map((order) => [order.id, order]));
    return selectedOrderIds
      .map((orderId) => map.get(orderId))
      .filter((row): row is ProductionOrderRecord => !!row);
  }, [selectedOrderIds, selectedOrders]);

  const selectedOrderMap = useMemo(
    () => new Map(selectedOrderRows.map((order) => [String(order.id), order])),
    [selectedOrderRows]
  );
  // A status/revision refresh must not reload task history or close a delivery being edited.
  const orderLabels = useRef(selectedOrderMap);
  useEffect(() => { orderLabels.current = selectedOrderMap; }, [selectedOrderMap]);

  const startStageOptionMap = useMemo(() => {
    const map = new Map<string, StartStageTaskOption>();
    startStageTaskOptions.forEach((option) => {
      map.set(String(option.value), option);
    });
    return map;
  }, [startStageTaskOptions]);

  const startDeliveryDraftKey = useMemo(
    () => groupId ? `production-group-start-delivery:${groupId}` : null,
    [groupId]
  );

  useEffect(() => {
    if (startFormMode !== 'create' || !startDeliveryDraftKey || !startMaterials.length) return;
    writeDurableDraft(startDeliveryDraftKey, startMaterials);
  }, [startDeliveryDraftKey, startFormMode, startMaterials]);

  const stageShelfOptions = useMemo(
    () =>
      ((relationOptions?.shelves || []) as any[])
        .map((item: any) => ({
          value: String(item?.value || ''),
          label: String(item?.label || item?.value || ''),
        }))
        .filter((item) => item.value),
    [relationOptions]
  );

  const startFormEditorStageOptions = useMemo<StageHandoverTaskOption[]>(() => {
    const currentTaskId = String(startFormEditorTaskId || '');
    return startStageTaskOptions
      .filter((option) => String(option.value) !== currentTaskId)
      .map((option) => ({
        value: String(option.value),
        label: String(option.label),
        shelfId: option.shelfId || null,
        shelfLabel: option.shelfLabel || null,
      }));
  }, [startFormEditorTaskId, startStageTaskOptions]);

  const deriveGroupStatusFromOrders = useCallback((rows: ProductionOrderRecord[]) => {
    if (!rows.length) return 'pending';
    const statuses = rows.map((row) => String(row?.status || ''));
    if (statuses.every((status) => status === 'completed')) return 'completed';
    if (statuses.some((status) => status === 'in_progress' || status === 'completed')) return 'in_progress';
    return 'pending';
  }, []);

  const allSelectedPending = useMemo(
    () => selectedOrderRows.length > 0 && selectedOrderRows.every((row) => String(row?.status || '') === 'pending'),
    [selectedOrderRows]
  );

  const orderPanelKey = useCallback((stepKey: 'materials' | 'lines' | 'progress', orderId: string) => {
    return `${stepKey}:${orderId}`;
  }, []);

  const isOrderPanelExpanded = useCallback(
    (stepKey: 'materials' | 'lines' | 'progress', orderId: string) => {
      return isProductionOrderPanelExpanded(stepKey, orderId, selectedOrderRows.length, orderPanelsExpanded);
    },
    [orderPanelsExpanded, selectedOrderRows.length]
  );

  const setOrderPanelExpanded = useCallback(
    (stepKey: 'materials' | 'lines' | 'progress', orderId: string, expanded: boolean) => {
      const panelKey = orderPanelKey(stepKey, orderId);
      setOrderPanelsExpanded((prev) => ({ ...prev, [panelKey]: expanded }));
      if (stepKey === 'materials' && expanded) {
        setMaterialOrderLoaded((prev) => ({ ...prev, [orderId]: true }));
      }
    },
    [orderPanelKey]
  );

  const loadPermission = useCallback(async () => {
    setMovesReadable(false);
    try {
      const { data: authData } = await supabase.auth.getUser();
      const user = authData?.user;
      if (!user) {
        setCanEditGroup(false);
        return;
      }
      setCurrentUserId(user.id);
      if (companion) {
        const {data,error}=await supabase.rpc('can_place_production_order');
        setCanEditGroup(!error && data === true);
        if(error||data!==true)return;
      }
      const { data: profile } = await supabase.from('profiles').select('role_id').eq('id', user.id).maybeSingle();
      if (!profile?.role_id) {
        if(!companion)setCanEditGroup(true);
        setMovesReadable(!!profile);
        return;
      }
      const { data: role } = await supabase.from('org_roles').select('permissions').eq('id', profile.role_id).maybeSingle();
      const perms = (role?.permissions || {}) as Record<string, any>;
      setMovesReadable(!!role&&canReadOrderMoves(perms.production_orders));
      if(companion)return;
      const orderEdit = perms?.production_orders?.edit !== false;
      const groupEdit = perms?.production_group_orders?.edit !== false;
      setCanEditGroup(orderEdit && groupEdit);
    } catch {
      setCanEditGroup(false);
    }
  }, [companion]);

  const loadGridOptions = useCallback(async () => {
    const [{ data: products }, { data: options }] = await Promise.all([
      supabase.from('products').select('id, name, system_code, category, catalog_role').limit(3000),
      supabase.from('dynamic_options').select('category, label, value').eq('is_active', true).limit(4000),
    ]);

    const productOptions = (products || [])
      .filter((product: any) => String(product?.catalog_role || '').toLowerCase() !== 'parent')
      .map((product: any) => ({
      value: String(product.id),
      label: `${product.system_code || '-'} - ${product.name || '-'}`,
      category: product.category || null,
      catalog_role: product.catalog_role || null,
    }));

    const nextDynamicOptions: Record<string, any[]> = {};
    (options || []).forEach((item: any) => {
      const category = String(item?.category || '');
      if (!category) return;
      if (!nextDynamicOptions[category]) nextDynamicOptions[category] = [];
      nextDynamicOptions[category].push({
        label: String(item?.label || item?.value || ''),
        value: String(item?.value || item?.label || ''),
      });
    });

    setRelationOptions({ products: productOptions });
    setDynamicOptions(nextDynamicOptions);
  }, []);

  const hydrateOrderRows = useCallback(async (rows: ProductionOrderRecord[]) => {
    const normalizedRows = (rows || []).map((row) => ({ ...row }));
    if (!normalizedRows.length) return [];

    const orderIds = normalizedRows.map((row) => String(row.id)).filter(Boolean);
    const bomIds = Array.from(
      new Set(
        normalizedRows
          .map((row) => String(row?.bom_id || ''))
          .filter((bomId) => bomId.length > 0)
      )
    );

    const [bomResult, lineResult] = await Promise.all([
      bomIds.length > 0
        ? supabase.from('production_boms').select('id, name, system_code').in('id', bomIds)
        : Promise.resolve({ data: [] as any[] }),
      orderIds.length > 0
        ? supabase.from('production_lines').select('production_order_id, quantity').in('production_order_id', orderIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const bomMap = new Map<string, { name: string; system_code: string }>();
    (bomResult.data || []).forEach((row: any) => {
      const id = String(row?.id || '');
      if (!id) return;
      bomMap.set(id, {
        name: String(row?.name || ''),
        system_code: String(row?.system_code || ''),
      });
    });

    const lineMap = new Map<string, { count: number; qty: number }>();
    (lineResult.data || []).forEach((line: any) => {
      const orderId = String(line?.production_order_id || '');
      if (!orderId) return;
      const current = lineMap.get(orderId) || { count: 0, qty: 0 };
      current.count += 1;
      current.qty += toNumber(line?.quantity);
      lineMap.set(orderId, current);
    });

    return normalizedRows.map((row) => {
      const bomId = String(row?.bom_id || '');
      const bomMeta = bomId ? bomMap.get(bomId) : null;
      const lineMeta = lineMap.get(String(row.id)) || { count: 0, qty: 0 };
      return {
        ...row,
        bom_name: bomMeta?.name || null,
        bom_system_code: bomMeta?.system_code || null,
        production_line_count: lineMeta.count,
        production_line_qty: lineMeta.qty,
      };
    });
  }, []);

  const loadSelectableOrders = useCallback(async () => {
    const request = ++setupRequest.current;
    setSetupLoading(true);
    try {
      const { data: pendingRows, error: pendingError } = await supabase
        .from('production_orders')
        .select('id,name,system_code,status,quantity,bom_id')
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
      if (request !== setupRequest.current) return;
      if (pendingError) throw pendingError;
      const hydratedRows = await hydrateOrderRows(pendingRows || []);
      if (request === setupRequest.current) setAvailableOrders(hydratedRows);
    } finally {
      if (request === setupRequest.current) setSetupLoading(false);
    }
  }, [hydrateOrderRows]);

  const loadSelectedOrders = useCallback(async (orderIds: string[], replaceRows: boolean, refreshGroupId?: string | null) => {
    const request = ++selectedRequest.current;
    const ids = orderIds.map((item) => String(item)).filter(Boolean);
    if (!ids.length) {
      setSelectedOrders([]);
      if (replaceRows) {
        setOrderRowsMap({});
        setOrderQuantityMap({});
      }
      return;
    }

    const selectFields = 'id,name,system_code,status,quantity,bom_id,grid_materials,production_moves,production_shelf_id,production_stages_draft,production_revision';
    const { data: rows, error } = await supabase.from('production_orders').select(selectFields).in('id', ids);
    if (request !== selectedRequest.current) return;
    if (error) throw error;

    const rowMap = new Map<string, ProductionOrderRecord>();
    const [hydratedRows, refreshedGroup] = await Promise.all([
      hydrateOrderRows((rows || []) as ProductionOrderRecord[]),
      refreshGroupId
        ? supabase.from('production_group_orders').select('status').eq('id', refreshGroupId).single()
        : null,
    ]);
    if (request !== selectedRequest.current) return;
    if (refreshedGroup?.data?.status) setGroupStatus(refreshedGroup.data.status);
    hydratedRows.forEach((row: any) => rowMap.set(String(row.id), row as ProductionOrderRecord));
    const orderedRows = ids.map((orderId) => rowMap.get(orderId)).filter((row): row is ProductionOrderRecord => !!row);
    setSelectedOrders(orderedRows);

    setOrderRowsMap((prev) => {
      const next = replaceRows ? {} : { ...prev };
      orderedRows.forEach((row) => {
        if (replaceRows || !next[row.id]) {
          next[row.id] = normalizeGridRowsForWizard(Array.isArray(row.grid_materials) ? row.grid_materials : []);
        }
      });
      return next;
    });

    setOrderQuantityMap((prev) => {
      const next = replaceRows ? {} : { ...prev };
      orderedRows.forEach((row) => {
        if (replaceRows || next[row.id] === undefined) {
          // یک سفارش می‌تواند چند خط تولید با تعدادهای متفاوت داشته باشد؛
          // مبنای مصرف مواد، مجموع تعداد همان خطوط است.
          const lineQuantity = toNumber((row as any)?.production_line_qty);
          next[row.id] = lineQuantity > 0 ? lineQuantity : toNumber(row.quantity);
        }
      });
      return next;
    });
  }, [hydrateOrderRows]);

  const loadStartStageContext = useCallback(async () => {
    const request = ++stageRequest.current;
    const ids = selectedOrderIds.map((item) => String(item)).filter(Boolean);
    if (!ids.length) {
      setStartFormsLoading(false);
      setStartStageTaskOptions([]);
      setStartStageForms([]);
      return;
    }
    setStartFormsLoading(true);
    try {
      const [taskResult, shelfResult] = await Promise.all([
        supabase
          .from('tasks')
          .select('id, related_production_order, production_line_id, sort_order, name, assignee_id, assignee_role_id, assignee_type, production_shelf_id, recurrence_info, assignee:profiles!tasks_assignee_id_fkey(full_name), assigned_role:org_roles(title)')
          .in('related_production_order', ids)
          .order('sort_order', { ascending: true }),
        supabase
          .from('shelves')
          .select('id, shelf_number, name, warehouses(name)')
          .limit(500),
      ]);
      if (request !== stageRequest.current) return;
      if (taskResult.error) throw taskResult.error;
      if (shelfResult.error) throw shelfResult.error;

      const allTasks = Array.isArray(taskResult.data) ? taskResult.data : [];
      const shelfLabels = new Map<string, string>((shelfResult.data || []).map((shelf: any) => {
        return [String(shelf.id), formatProductionShelfLabel(shelf)];
      }));

      // تحویل اولیه می‌تواند مستقیماً به هر مرحلهٔ همان سفارش/خط ارسال شود،
      // نه فقط نخستین مرحلهٔ خط تولید.
      const stageOptions: StartStageTaskOption[] = allTasks
        .map((task: any) => {
          const taskId = String(task?.id || '');
          if (!taskId) return null;
          const orderId = String(task?.related_production_order || '');
          const order = orderLabels.current.get(orderId);
          const lineId = task?.production_line_id ? String(task.production_line_id) : null;
          const orderName = String(order?.name || '-');
          const orderCode = String(order?.system_code || '');
          const stageName = String(task?.name || 'مرحله');
          const assigneeLabel = task?.assignee_type === 'role'
            ? String(task?.assigned_role?.title || '')
            : String(task?.assignee?.full_name || '');
          return {
            value: taskId,
            // نام سفارش تکراری و طولانی است؛ نام مسئول/نقش او برای انتخاب سریع‌تر است.
            label: [assigneeLabel, stageName, task?.production_shelf_id ? `قفسه: ${shelfLabels.get(String(task.production_shelf_id)) || 'اطلاعات قفسه در دسترس نیست'}` : 'قفسه: تعیین نشده'].filter(Boolean).join(' — '),
            orderId,
            orderName,
            orderCode,
            lineId,
            stageName,
            shelfId: task?.production_shelf_id ? String(task.production_shelf_id) : null,
            shelfLabel: task?.production_shelf_id ? (shelfLabels.get(String(task.production_shelf_id)) || 'اطلاعات قفسه در دسترس نیست') : null,
            assigneeId: task?.assignee_id ? String(task.assignee_id) : null,
            assigneeType: task?.assignee_type === 'role' ? 'role' : (task?.assignee_type === 'user' ? 'user' : null),
          } as StartStageTaskOption;
        })
        .filter((item): item is StartStageTaskOption => !!item);
      setStartStageTaskOptions(stageOptions);

      const forms: StartStageFormRow[] = [];
      // فرم تحویل اولیه ممکن است مستقیماً برای هر یک از مراحل مقصد ساخته شده باشد،
      // بنابراین تاریخچه را فقط به «مرحله اول» محدود نمی‌کنیم.
      allTasks.forEach((task: any) => {
        const ownerTaskId = String(task?.id || '');
        if (!ownerTaskId) return;
        const orderId = String(task?.related_production_order || '');
        const order = orderLabels.current.get(orderId);
        const stageName = String(task?.name || 'مرحله');
        const orderTitle = `${String(order?.name || '-')}${order?.system_code ? ` (${String(order.system_code)})` : ''}`;
        const handover = getTaskHandover(task);
        if (!handover) return;
        const rawForms = Array.isArray(handover?.forms)
          ? handover.forms
          : (Array.isArray(handover?.groups)
            ? [{
                id: handover?.activeFormId || `handover_legacy_${ownerTaskId}`,
                sourceTaskId: handover?.sourceTaskId || null,
                sourceStageName: handover?.sourceStageName || null,
                giverConfirmation: handover?.giverConfirmation || null,
                receiverConfirmation: handover?.receiverConfirmation || null,
                createdAt: handover?.updatedAt || null,
                updatedAt: handover?.updatedAt || null,
                groups: handover?.groups || [],
              }]
            : []);

        rawForms.forEach((rawForm: any, index: number) => {
          const sourceTaskId = rawForm?.sourceTaskId ? String(rawForm.sourceTaskId) : '';
          const sourceStageName = String(rawForm?.sourceStageName || handover?.sourceStageName || '').trim();
          const isStartForm = sourceStageName === 'شروع تولید' || !sourceTaskId;
          if (!isStartForm) return;
          const groups = Array.isArray(rawForm?.groups) ? rawForm.groups : [];
          forms.push({
            id: String(rawForm?.id || `handover_form_${ownerTaskId}_${index}`),
            batchId: rawForm?.batchId ? String(rawForm.batchId) : null,
            ownerTaskId,
            orderId,
            orderTitle,
            stageName,
            sourceStageName: sourceStageName || 'شروع تولید',
            createdAt: rawForm?.createdAt || rawForm?.updatedAt || null,
            updatedAt: rawForm?.updatedAt || rawForm?.createdAt || null,
            giverConfirmed: !!rawForm?.giverConfirmation?.confirmed,
            receiverConfirmed: !!rawForm?.receiverConfirmation?.confirmed,
            totalsByProduct: toGroupTotals(groups),
            deliveryTypes: extractGroupDeliveryTypes(groups),
            groups,
          });
        });
      });

      forms.sort((a, b) => {
        const aTime = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const bTime = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return bTime - aTime;
      });
      setStartStageForms(forms);
    } catch (err: any) {
      if (request === stageRequest.current) msg.error(err?.message || 'خطا در دریافت فرم های تحویل شروع تولید');
    } finally {
      if (request === stageRequest.current) setStartFormsLoading(false);
    }
  }, [msg, selectedOrderIds]);

  const toStageHandoverGroups = useCallback((
    rawGroups: any[],
    fallbackTargetShelfId: string | null
  ): StageHandoverGroup[] => {
    return (Array.isArray(rawGroups) ? rawGroups : []).map((group: any, groupIndex: number) => {
      const groupDeliveryType = resolveDeliveryType(group);
      const piecesRaw = Array.isArray(group?.pieces) ? group.pieces : [];
      const pieces = piecesRaw.map((piece: any, pieceIndex: number) => {
        const sourceQty = Math.max(0, toNumber(piece?.sourceQty ?? piece?.source_qty ?? piece?.totalUsage ?? piece?.total_usage ?? piece?.handoverQty ?? piece?.handover_qty));
        return {
          key: String(piece?.key || `${String(group?.key || groupIndex)}_${pieceIndex}`),
          name: String(piece?.name || `قطعه ${pieceIndex + 1}`),
          length: Math.max(0, toNumber(piece?.length)),
          width: Math.max(0, toNumber(piece?.width)),
          quantity: Math.max(0, toNumber(piece?.quantity)),
          totalQuantity: Math.max(0, toNumber(piece?.totalQuantity ?? piece?.total_quantity ?? piece?.quantity)),
          mainUnit: String(piece?.mainUnit || piece?.main_unit || ''),
          subUnit: String(piece?.subUnit || piece?.sub_unit || ''),
          subUsage: Math.max(0, toNumber(piece?.subUsage ?? piece?.sub_usage ?? piece?.qty_sub)),
          sourceQty,
          handoverQty: Math.max(0, toNumber(piece?.handoverQty ?? piece?.handover_qty ?? sourceQty)),
        };
      });

      const orderPiecesRaw = Array.isArray(group?.orderPieces) ? group.orderPieces : [];
      const orderPieces = orderPiecesRaw.map((piece: any, pieceIndex: number) => {
        const sourceQty = Math.max(0, toNumber(piece?.sourceQty ?? piece?.source_qty ?? piece?.totalUsage ?? piece?.total_usage ?? piece?.handoverQty ?? piece?.handover_qty));
        return {
          key: String(piece?.key || `${String(group?.key || groupIndex)}_order_${pieceIndex}`),
          name: String(piece?.name || `قطعه ${pieceIndex + 1}`),
          length: Math.max(0, toNumber(piece?.length)),
          width: Math.max(0, toNumber(piece?.width)),
          quantity: Math.max(0, toNumber(piece?.quantity)),
          totalQuantity: Math.max(0, toNumber(piece?.totalQuantity ?? piece?.total_quantity ?? piece?.quantity)),
          mainUnit: String(piece?.mainUnit || piece?.main_unit || ''),
          subUnit: String(piece?.subUnit || piece?.sub_unit || ''),
          subUsage: Math.max(0, toNumber(piece?.subUsage ?? piece?.sub_usage ?? piece?.qty_sub)),
          sourceQty,
          handoverQty: Math.max(0, toNumber(piece?.handoverQty ?? piece?.handover_qty ?? sourceQty)),
        };
      });

      const deliveryRowsRaw = Array.isArray(group?.deliveryRows) ? group.deliveryRows : [];
      const deliveryRows: StageHandoverDeliveryRow[] = deliveryRowsRaw.map((row: any, rowIndex: number) => {
        const snapshot = normalizeProductionDeliverySnapshot(row, group);
        const rowType = row?.deliveryType || row?.delivery_type ? resolveDeliveryType(row) : groupDeliveryType;
        const mainQty = calcDeliveredQty(row, rowType);
        return {
          ...snapshot,
          deliveryType: rowType,
          key: String(row?.key || `${String(group?.key || groupIndex)}_delivery_${rowIndex}`),
          pieceKey: snapshot.pieceKey ?? (row?.pieceKey ? String(row.pieceKey) : undefined),
          name: snapshot.name ?? '',
          length: snapshot.length ?? 0,
          width: snapshot.width ?? 0,
          conversionWidthMm: snapshot.conversionWidthMm,
          quantity: snapshot.quantity ?? 0,
          mainUnit: snapshot.mainUnit,
          subUnit: snapshot.subUnit,
          mainQuantity: mainQty,
          subQuantity: Math.max(0, toNumber(row?.subQuantity ?? row?.sub_quantity)),
          deliveredQty: mainQty,
        };
      });
      const totalHandoverQty = deliveryRows.reduce((sum, row) => sum + calcDeliveredQty(row, groupDeliveryType), 0);
      const totalSourceQty = Math.max(
        0,
        toNumber(group?.totalSourceQty ?? group?.total_source_qty ?? pieces.reduce((sum: number, piece: any) => sum + toNumber(piece?.sourceQty), 0))
      );
      const totalOrderQty = Math.max(
        0,
        toNumber(group?.totalOrderQty ?? group?.total_order_qty ?? group?.totalUsage ?? group?.total_usage ?? totalSourceQty)
      );

      return {
        key: String(group?.key || `group_${groupIndex}`),
        rowIndex: Number.isFinite(Number(group?.rowIndex)) ? Number(group.rowIndex) : groupIndex,
        categoryLabel: String(group?.categoryLabel || group?.category_label || ''),
        selectedProductId: group?.selectedProductId ? String(group.selectedProductId) : null,
        selectedProductName: String(group?.selectedProductName || group?.selected_product_name || '-'),
        selectedProductCode: String(group?.selectedProductCode || group?.selected_product_code || ''),
        sourceShelfId: group?.sourceShelfId ? String(group.sourceShelfId) : null,
        targetShelfId: group?.targetShelfId ? String(group.targetShelfId) : fallbackTargetShelfId,
        deliveryType: groupDeliveryType,
        pieces,
        orderPieces,
        deliveryRows,
        totalSourceQty,
        totalOrderQty,
        totalHandoverQty,
        collapsed: true,
        isConfirmed: true,
      };
    });
  }, []);

  const closeStartFormEditor = useCallback(() => {
    editorRequest.current++;
    setStartFormEditorOpen(false);
    setStartFormEditorTaskId(null);
    setStartFormEditorFormId(null);
    setStartFormEditorGroups([]);
    setStartFormEditorTargetShelfId(null);
    setStartFormEditorGiverConfirmation({ confirmed: false });
    setStartFormEditorReceiverConfirmation({ confirmed: false });
  }, []);

  const openStartFormEditor = useCallback(async (record: StartStageFormRow) => {
    const ownerTaskId = String(record?.ownerTaskId || '').trim();
    const formId = String(record?.id || '').trim();
    if (!ownerTaskId || !formId) return;
    const request = ++editorRequest.current;
    setStartFormEditorLoading(true);
    try {
      const { data: task, error: taskError } = await supabase
        .from('tasks')
        .select('id, name, related_production_order, assignee_id, assignee_role_id, assignee_type, production_shelf_id, recurrence_info')
        .eq('id', ownerTaskId)
        .maybeSingle();
      if (request !== editorRequest.current) return;
      if (taskError) throw taskError;

      const recurrence = parseRecurrenceInfo(task?.recurrence_info);
      const handover = recurrence?.production_handover && typeof recurrence.production_handover === 'object'
        ? recurrence.production_handover
        : {};
      const formsRaw = Array.isArray(handover?.forms)
        ? handover.forms
        : (Array.isArray(handover?.groups)
          ? [{
              id: handover?.activeFormId || formId,
              sourceTaskId: handover?.sourceTaskId || null,
              sourceStageName: handover?.sourceStageName || null,
              sourceShelfId: handover?.sourceShelfId || null,
              targetShelfId: handover?.targetShelfId || null,
              giver: handover?.giver || null,
              receiver: handover?.receiver || null,
              giverConfirmation: handover?.giverConfirmation || null,
              receiverConfirmation: handover?.receiverConfirmation || null,
              direction: handover?.direction || 'incoming',
              groups: handover?.groups || [],
            }]
          : []);

      const activeForm = formsRaw.find((item: any) => String(item?.id || '') === formId) || null;
      const sourceStageName = String(
        activeForm?.sourceStageName
        || record?.sourceStageName
        || handover?.sourceStageName
        || 'شروع تولید'
      );
      const targetShelfId = activeForm?.targetShelfId
        ? String(activeForm.targetShelfId)
        : (task?.production_shelf_id ? String(task.production_shelf_id) : null);
      let groups = toStageHandoverGroups(
        Array.isArray(activeForm?.groups) ? activeForm.groups : (Array.isArray(record?.groups) ? record.groups : []),
        targetShelfId
      );
      if (task?.related_production_order) {
        const [orderResult, lineResult] = await Promise.all([
          supabase.from('production_orders').select('id,name,system_code,quantity,grid_materials').eq('id', task.related_production_order).maybeSingle(),
          supabase.from('production_lines').select('quantity').eq('production_order_id', task.related_production_order),
        ]);
        if (orderResult.error) throw orderResult.error;
        if (lineResult.error) throw lineResult.error;
        const order = orderResult.data;
        if (order) {
          const quantity = lineResult.data?.length ? lineResult.data.reduce((sum, line) => sum + toNumber(line.quantity), 0) : toNumber(order.quantity);
          const requirements = buildGroupStartMaterials({ orders: [order], orderRowsMap: { [order.id]: order.grid_materials || [] }, orderQuantityMap: { [order.id]: quantity }, categoryLabelMap, productMetaMap });
          groups = groups.map((group) => {
            const required = requirements.find((item) => item.selectedProductId === group.selectedProductId && item.categoryLabel === group.categoryLabel);
            return required ? { ...group, totalOrderQty: required.totalUsage, orderPieces: required.pieces.map((piece) => ({ ...piece, sourceQty: piece.totalUsage })) } : group;
          });
        }
      }
      const giverId = activeForm?.giverConfirmation?.userId || activeForm?.giver?.id;
      const receiverId = activeForm?.receiverConfirmation?.userId || activeForm?.receiver?.id || task?.assignee_id;
      const profileIds = Array.from(new Set([giverId, receiverId].filter(Boolean).map(String)));
      const { data: people } = profileIds.length ? await supabase.from('profiles').select('id,full_name').in('id', profileIds) : { data: [] };
      if (request !== editorRequest.current) return;
      const personName = (personId: any) => people?.find((person) => String(person.id) === String(personId))?.full_name;

      setStartFormEditorTaskId(ownerTaskId);
      setStartFormEditorTaskName(String(task?.name || record?.stageName || 'مرحله'));
      setStartFormEditorSourceStageName(sourceStageName);
      setStartFormEditorFormId(formId);
      setStartFormEditorGroups(groups);
      setStartFormEditorTargetShelfId(targetShelfId);
      setStartFormEditorTrafficType(
        String(activeForm?.direction || '').toLowerCase() === 'outgoing' ? 'outgoing' : 'incoming'
      );
      setStartFormEditorGiverName(String(personName(giverId) || activeForm?.giverConfirmation?.userName || activeForm?.giver?.label || 'تعیین نشده'));
      setStartFormEditorReceiverName(String(personName(receiverId) || activeForm?.receiverConfirmation?.userName || activeForm?.receiver?.label || 'تعیین نشده'));
      setStartFormEditorGiverConfirmation(
        activeForm?.giverConfirmation?.confirmed
          ? activeForm.giverConfirmation
          : { confirmed: false }
      );
      setStartFormEditorReceiverConfirmation(
        activeForm?.receiverConfirmation?.confirmed
          ? activeForm.receiverConfirmation
          : { confirmed: false }
      );
      setStartFormEditorOpen(true);
    } catch (error: any) {
      if (request === editorRequest.current) msg.error(error?.message || 'خطا در بارگذاری فرم تحویل');
    } finally {
      if (request === editorRequest.current) setStartFormEditorLoading(false);
    }
  }, [msg, toStageHandoverGroups, categoryLabelMap, productMetaMap]);

  const confirmStartFormSide = useCallback(async (side: 'giver' | 'receiver') => {
    if (!startFormEditorTaskId || !startFormEditorFormId) return;
    setStartFormEditorLoading(true);
    try {
      const confirmation = await confirmLegacyReceipt(startFormEditorTaskId, startFormEditorFormId, side);
      if (side === 'giver') setStartFormEditorGiverConfirmation(confirmation);
      else setStartFormEditorReceiverConfirmation(confirmation);
      await loadStartStageContext();
      msg.success('تایید فرم تحویل ثبت شد.');
    } catch (error: any) {
      msg.error(error?.message || 'خطا در ثبت تایید فرم تحویل');
    } finally {
      setStartFormEditorLoading(false);
    }
  }, [
    currentUserId,
    loadStartStageContext,
    msg,
    startFormEditorFormId,
    startFormEditorTargetShelfId,
    startFormEditorTaskId,
  ]);

  useEffect(() => {
    void loadPermission();
  }, [loadPermission]);

  useEffect(() => {
    let mounted = true;
    const init = async () => {
      setLoading(true);
      setInitialized(false);
      setAvailableOrders([]);
      setSelectedOrders([]);
      try {
        if (routeGroupId) {
          const { data: group, error } = await supabase
            .from('production_group_orders')
            .select('id,name,status,production_order_ids')
            .eq('id', routeGroupId)
            .single();
          if (error) throw error;
          const groupRow = group as GroupOrderRecord;
          // اگر از سفارش تولید تکی وارد شده باشیم، آن سفارش را حتی در صورت
          // قدیمی‌بودن production_order_ids سفارش گروهی نیز در تب اول نگه می‌داریم.
          const ids = Array.from(new Set([
            ...normalizeIds(groupRow?.production_order_ids),
            ...normalizeIds(locationState?.selectedOrderIds),
          ]));
          if (!mounted) return;
          setGroupId(groupRow.id);
          setGroupName(String(groupRow.name || ''));
          setGroupStatus(String(groupRow.status || 'pending'));
          setSelectedOrderIds(ids);
          setCurrentStep(requestedStep ?? (groupRow.status === 'in_progress' || groupRow.status === 'completed' ? 4 : 0));
          await loadSelectedOrders(ids, true);
        } else {
          const preselected = (locationState?.selectedOrderIds || []).map((item) => String(item)).filter(Boolean);
          if (!mounted) return;
          setGroupId(null);
          setGroupName('');
          setGroupStatus('pending');
          setSelectedOrderIds(preselected);
          setCurrentStep(0);
          await loadSelectedOrders(preselected, true);
        }
      } catch (err: any) {
        if (mounted) msg.error(err?.message || 'خطا در بارگذاری اطلاعات سفارش گروهی');
      } finally {
        if (mounted) {
          setLoading(false);
          setInitialized(true);
        }
      }
    };
    void init();
    return () => {
      mounted = false;
      selectedRequest.current++;
      setupRequest.current++;
      stageRequest.current++;
    };
  }, [routeGroupId, locationState?.selectedOrderIds, loadSelectedOrders, msg]);

  useEffect(() => {
    if (!initialized || currentStep !== 0) return;
    void loadSelectableOrders().catch(err => msg.error(err?.message || 'خطا در دریافت فهرست سفارش‌ها'));
    return () => { setupRequest.current++; };
  }, [initialized, currentStep, loadSelectableOrders, msg]);

  const changeSelection = useCallback((ids: string[]) => {
    setSelectedOrderIds(ids);
    void loadSelectedOrders(ids, false).catch(err => msg.error(err?.message || 'خطا در دریافت سفارش‌های انتخاب‌شده'));
  }, [loadSelectedOrders, msg]);

  useEffect(() => {
    if (!groupId) return;
    if (!selectedOrderRows.length) return;
    const nextStatus = deriveGroupStatusFromOrders(selectedOrderRows);
    if (nextStatus === groupStatus) return;

    let cancelled = false;
    const syncStatus = async () => {
      try {
        const nowIso = new Date().toISOString();
        const payload: Record<string, any> = {
          status: nextStatus,
          updated_by: currentUserId,
          updated_at: nowIso,
        };
        if (nextStatus === 'completed') {
          payload.completed_at = nowIso;
        } else if (groupStatus === 'completed') {
          payload.completed_at = null;
        }
        if (nextStatus === 'in_progress' && groupStatus === 'pending') {
          payload.started_at = nowIso;
        }
        const { error } = await supabase
          .from('production_group_orders')
          .update(payload)
          .eq('id', groupId);
        if (error) throw error;
        if (cancelled) return;
        setGroupStatus(nextStatus);
        if (nextStatus === 'in_progress' || nextStatus === 'completed') {
          setCurrentStep(4);
        }
      } catch (err) {
        console.warn('Could not sync group status from orders:', err);
      }
    };

    void syncStatus();
    return () => {
      cancelled = true;
    };
  }, [currentUserId, deriveGroupStatusFromOrders, groupId, groupStatus, selectedOrderRows]);

  const refreshAll = useCallback(async () => {
    const ids = [...selectedOrderIds];
    await Promise.all([
      currentStep === 0 && loadSelectableOrders(),
      currentStep === 3 && loadStartStageContext(),
      currentStep === 3 && refreshReceiptBoard.current?.(),
      loadSelectedOrders(ids, true),
    ]);
  }, [currentStep, loadSelectableOrders, loadSelectedOrders, loadStartStageContext, selectedOrderIds]);

  useEffect(() => {
    if (!initialized) return;
    // Both the board and draft save already dispatch the same event. Handle it once.
    const refreshReceiptStatus = () => {
      void loadSelectedOrders(selectedOrderIds, false, currentStep === 3 ? groupId : null)
        .catch(() => msg.error('تازه‌سازی وضعیت سفارش انجام نشد؛ دوباره تلاش کنید.'));
      if (currentStep === 3) void loadStartStageContext();
    };
    window.addEventListener(receiptChangedEvent, refreshReceiptStatus);
    return () => window.removeEventListener(receiptChangedEvent, refreshReceiptStatus);
  }, [initialized, currentStep, groupId, loadSelectedOrders, loadStartStageContext, selectedOrderIds, msg]);

  const syncOrdersWithGroup = useCallback(async (targetGroupId: string, orderIds: string[]) => {
    const normalizedIds = Array.from(new Set(orderIds.map((item) => String(item)).filter(Boolean)));
    const { data: linkedRows, error: linkedError } = await supabase
      .from('production_orders')
      .select('id')
      .eq('production_group_order_id', targetGroupId);
    if (linkedError) throw linkedError;
    const linkedIds = (linkedRows || []).map((row: any) => String(row.id));
    const unlinkIds = linkedIds.filter((item) => !normalizedIds.includes(item));

    if (unlinkIds.length > 0) {
      const { error } = await supabase
        .from('production_orders')
        .update({ production_group_order_id: null })
        .in('id', unlinkIds);
      if (error) throw error;
    }

    if (normalizedIds.length > 0) {
      const { error } = await supabase
        .from('production_orders')
        .update({ production_group_order_id: targetGroupId })
        .in('id', normalizedIds);
      if (error) throw error;
    }
  }, []);

  const handleSaveSetup = useCallback(async () => {
    if (!canEditGroup) {
      msg.error('دسترسی ویرایش برای این عملیات ندارید.');
      return false;
    }
    if (!groupName.trim()) {
      msg.error('عنوان سفارش گروهی را وارد کنید.');
      return false;
    }
    if (!selectedOrderIds.length) {
      msg.error('حداقل یک سفارش تولید انتخاب کنید.');
      return false;
    }
    if (!allSelectedPending && !groupId) {
      msg.error('در ایجاد سفارش گروهی جدید، فقط سفارش‌های در وضعیت «در انتظار» قابل انتخاب هستند.');
      return false;
    }

    setIsSavingSetup(true);
    try {
      let targetGroupId = groupId;
      if (!targetGroupId) {
        const payload = {
          name: groupName.trim(),
          status: 'pending',
          system_code: createGroupSystemCode(),
          production_order_ids: selectedOrderIds,
          created_by: currentUserId,
          updated_by: currentUserId,
        };
        const { data: inserted, error } = await supabase
          .from('production_group_orders')
          .insert(payload)
          .select('id')
          .single();
        if (error) throw error;
        targetGroupId = String(inserted.id);
        setGroupId(targetGroupId);
        setGroupStatus('pending');
      } else {
        const { error } = await supabase
          .from('production_group_orders')
          .update({
            name: groupName.trim(),
            production_order_ids: selectedOrderIds,
            updated_by: currentUserId,
            updated_at: new Date().toISOString(),
          })
          .eq('id', targetGroupId);
        if (error) throw error;
      }

      await syncOrdersWithGroup(targetGroupId, selectedOrderIds);
      await refreshAll();

      if (!groupId) {
        navigate(`/production_group_orders/${targetGroupId}${new URLSearchParams(location.search).get('companion') === '1' ? '?companion=1' : ''}`, { replace: true });
      }
      msg.success('تنظیمات سفارش گروهی ذخیره شد.');
      return true;
    } catch (err: any) {
      msg.error(err?.message || 'خطا در ذخیره سفارش گروهی');
      return false;
    } finally {
      setIsSavingSetup(false);
    }
  }, [
    allSelectedPending,
    canEditGroup,
    currentUserId,
    groupId,
    groupName,
    msg,
    navigate,
    refreshAll,
    selectedOrderIds,
    syncOrdersWithGroup,
  ]);

  const handleSaveRows = useCallback(async () => {
    if (!canEditGroup) {
      msg.error('دسترسی ویرایش برای این عملیات ندارید.');
      return false;
    }
    if (!selectedOrderIds.length) {
      msg.warning('سفارشی برای ذخیره قطعات انتخاب نشده است.');
      return false;
    }
    setIsSavingRows(true);
    try {
      for (const orderId of selectedOrderIds) {
        const payloadRows = orderRowsMap[orderId] || [];
        const { error } = await supabase
          .from('production_orders')
          .update({
            grid_materials: payloadRows,
            updated_by: currentUserId,
            updated_at: new Date().toISOString(),
          })
          .eq('id', orderId);
        if (error) throw error;
      }
      msg.success('قطعات سفارش‌های تولید ذخیره شد.');
      await loadSelectedOrders(selectedOrderIds, true);
      return true;
    } catch (err: any) {
      msg.error(err?.message || 'خطا در ذخیره قطعات');
      return false;
    } finally {
      setIsSavingRows(false);
    }
  }, [canEditGroup, currentUserId, loadSelectedOrders, msg, orderRowsMap, selectedOrderIds]);

  const handleSaveQuantities = useCallback(async () => {
    if (!canEditGroup) {
      msg.error('دسترسی ویرایش برای این عملیات ندارید.');
      return false;
    }
    if (!selectedOrderIds.length) {
      msg.warning('سفارشی برای ثبت تعداد انتخاب نشده است.');
      return false;
    }
    setIsSavingQuantities(true);
    try {
      for (const orderId of selectedOrderIds) {
        const qty = toNumber(orderQuantityMap[orderId]);
        const payload: Record<string, any> = {
          quantity: qty,
          updated_by: currentUserId,
          updated_at: new Date().toISOString(),
        };
        const { error } = await supabase.from('production_orders').update(payload).eq('id', orderId);
        if (error) throw error;
      }
      msg.success('تعداد سفارش‌های تولید ذخیره شد.');
      await loadSelectedOrders(selectedOrderIds, true);
      return true;
    } catch (err: any) {
      msg.error(err?.message || 'خطا در ذخیره تعداد سفارش‌ها');
      return false;
    } finally {
      setIsSavingQuantities(false);
    }
  }, [canEditGroup, currentUserId, loadSelectedOrders, msg, orderQuantityMap, selectedOrderIds]);

  const registerMaterialSaveHandler = useCallback((
    orderId: string,
    handler: (() => Promise<boolean>) | null
  ) => {
    if (handler) materialSaveHandlersRef.current.set(String(orderId), handler);
    else materialSaveHandlersRef.current.delete(String(orderId));
  }, []);

  const changeWizardStep = useCallback(async (targetStep: number) => {
    const boundedTarget = Math.max(0, Math.min(steps.length - 1, targetStep));
    if (boundedTarget === currentStep || isChangingStep) return;
    if (boundedTarget > 0 && !groupId) {
      msg.warning('ابتدا مرحله اول را ذخیره کنید.');
      return;
    }

    setIsChangingStep(true);
    try {
      let saved = true;
      if (canEditGroup && groupStatus !== 'completed') {
        if (currentStep === 0) {
          saved = await handleSaveSetup();
        } else if (currentStep === 1) {
          const handlers = Array.from(materialSaveHandlersRef.current.values());
          const results = await Promise.all(handlers.map((handler) => handler()));
          saved = results.every(Boolean);
        } else if (currentStep === 2) {
          saved = await handleSaveQuantities();
        }
      }
      if (saved) setCurrentStep(boundedTarget);
    } finally {
      setIsChangingStep(false);
    }
  }, [canEditGroup, currentStep, groupId, groupStatus, handleSaveQuantities, handleSaveSetup, isChangingStep, msg, steps.length]);

  const syncGroupOrderQuantityState = useCallback((orderId: string, quantity: number) => {
    const nextQuantity = Math.max(0, toNumber(quantity));
    setOrderQuantityMap((previous) => ({ ...previous, [orderId]: nextQuantity }));
    setSelectedOrders((previous) => previous.map((order) => (
      String(order.id) === String(orderId)
        ? { ...order, quantity: nextQuantity }
        : order
    )));
  }, []);

  const saveOrderDraftStages = useCallback(async (orderId: string, stages: any[]) => {
    if (!canEditGroup || groupStatus === 'completed') {
      throw new Error('این سفارش گروهی امکان ویرایش مراحل را ندارد.');
    }

    const { error } = await supabase
      .from('production_orders')
      .update({
        production_stages_draft: stages,
        updated_by: currentUserId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', orderId);

    if (error) throw error;

    setSelectedOrders((previous) => previous.map((item) => (
      String(item.id) === String(orderId)
        ? { ...item, production_stages_draft: stages }
        : item
    )));
  }, [canEditGroup, currentUserId, groupStatus]);

  const buildDeliveryRowKey = () => `delivery_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

  const normalizeDeliveryRow = useCallback((group: StartMaterialGroup, rawRow?: any): StartMaterialDeliveryRow => {
    const firstPiece = Array.isArray(group.pieces) && group.pieces.length > 0 ? group.pieces[0] : null;
    const groupType = resolveDeliveryType(group);
    const deliveryType = rawRow?.deliveryType || (rawRow as any)?.delivery_type
      ? resolveDeliveryType(rawRow)
      : groupType;
    const isPiece = deliveryType === 'piece';
    const isBlankAdd = !rawRow;
    const length = isBlankAdd ? 0 : toNumber(rawRow?.length ?? (isPiece ? firstPiece?.length : 0) ?? 0);
    const width = isBlankAdd ? 0 : toNumber(rawRow?.width ?? (isPiece ? firstPiece?.width : 0) ?? 0);
    const quantity = isBlankAdd
      ? (isPiece ? 1 : 0)
      : Math.max(0, toNumber(rawRow?.quantity ?? (isPiece ? firstPiece?.quantity : 0) ?? (isPiece ? 1 : 0)));
    const mainQty = isBlankAdd
      ? 0
      : getDeliveryMainQuantity({ ...(rawRow || {}), length, width, quantity }, deliveryType);
    return {
      key: String(rawRow?.key || buildDeliveryRowKey()),
      deliveryType,
      pieceKey: rawRow?.pieceKey ? String(rawRow.pieceKey) : undefined,
      sourceBundleId: rawRow?.sourceBundleId || rawRow?.source_bundle_id || null,
      sourceShelfId: rawRow?.sourceShelfId || rawRow?.source_shelf_id || null,
      sourceBundleLabel: rawRow?.sourceBundleLabel || rawRow?.source_bundle_label || null,
      targetBundleId: rawRow
        ? (rawRow?.targetBundleId || rawRow?.target_bundle_id || USE_SOURCE_BUNDLE_VALUE)
        : CREATE_NEW_BUNDLE_VALUE,
      targetBundleLabel: rawRow?.targetBundleLabel || rawRow?.target_bundle_label || null,
      name: isBlankAdd ? '' : (isPiece ? String(rawRow?.name ?? firstPiece?.name ?? '') : String(rawRow?.name ?? '')),
      length,
      width,
      conversionWidthMm: rawRow?.conversionWidthMm ? toNumber(rawRow.conversionWidthMm) : undefined,
      quantity,
      mainUnit: String(rawRow?.mainUnit ?? firstPiece?.mainUnit ?? ''),
      subUnit: String(rawRow?.subUnit ?? firstPiece?.subUnit ?? ''),
      mainQuantity: mainQty,
      subQuantity: toNumber(rawRow?.subQuantity ?? 0),
      deliveredQty: mainQty,
      targetStageTaskId: rawRow?.targetStageTaskId || rawRow?.target_stage_task_id || group.targetStageTaskId || null,
      giverNote: String(rawRow?.giverNote ?? rawRow?.giver_note ?? ''),
    };
  }, []);

  const recalcStartGroup = useCallback((group: StartMaterialGroup): StartMaterialGroup => {
    const pieces = Array.isArray(group.pieces) ? group.pieces : [];
    const resolvedType = inferGroupDefaultDeliveryType(pieces, group.deliveryType ?? (group as any)?.delivery_type, group.deliveryRows);
    const rows = (Array.isArray(group.deliveryRows) ? group.deliveryRows : []).map((row) => ({
      ...row,
      deliveryType: resolvedType,
      deliveredQty: calcDeliveredQty(row, resolvedType),
    }));
    return {
      ...group,
      deliveryType: resolvedType,
      deliveryRows: rows,
      totalPerItemUsage: pieces.reduce((sum: number, piece: StartMaterialPiece) => sum + toNumber(piece.perItemUsage), 0),
      totalUsage: pieces.reduce((sum: number, piece: StartMaterialPiece) => sum + toNumber(piece.totalUsage), 0),
      totalDeliveredQty: rows.reduce((sum, row) => sum + calcDeliveredQty(row, resolvedType), 0),
    };
  }, []);

  const setStartMaterialCollapsed = useCallback((groupIndex: number, collapsed: boolean) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      next[groupIndex] = { ...group, collapsed };
      return next;
    });
  }, []);

  const addDeliveryRow = useCallback((groupIndex: number) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const rows = Array.isArray(group.deliveryRows) ? [...group.deliveryRows] : [];
      rows.push(normalizeDeliveryRow(group));
      next[groupIndex] = recalcStartGroup({ ...group, deliveryRows: rows, isConfirmed: false });
      return next;
    });
  }, [normalizeDeliveryRow, recalcStartGroup]);

  const changeDeliveryType = useCallback((groupIndex: number, deliveryType: DeliveryType) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const rows = switchGroupDeliveryTypeRows(
        group.deliveryRows || [],
        resolveDeliveryType(group),
        deliveryType
      );
      next[groupIndex] = recalcStartGroup({
        ...group,
        deliveryType,
        deliveryRows: rows,
        isConfirmed: false,
      });
      return next;
    });
  }, [recalcStartGroup]);

  const addAllBomPiecesToStart = useCallback((groupIndex: number) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const rawPieces = Array.isArray(group.pieces) ? group.pieces : [];
      if (!rawPieces.length) return prev;

      const mergedPieces = Array.from(
        rawPieces.reduce((map, piece) => {
          const pieceKey = `${String(piece.name || '').trim()}::${toNumber(piece.length)}::${toNumber(piece.width)}`;
          if (!pieceKey) return map;
          const existing = map.get(pieceKey);
          if (!existing) {
            map.set(pieceKey, { ...piece });
          } else {
            map.set(pieceKey, {
              ...existing,
              totalQuantity: (toNumber(existing.totalQuantity) || toNumber(existing.quantity)) + (toNumber(piece.totalQuantity) || toNumber(piece.quantity)),
              totalUsage: toNumber(existing.totalUsage) + toNumber(piece.totalUsage),
              subUsage: toNumber(existing.subUsage) + toNumber(piece.subUsage),
            });
          }
          return map;
        }, new Map<string, StartMaterialPiece>()).values()
      );

      const existingRows = switchGroupDeliveryTypeRows(
        (Array.isArray(group.deliveryRows) ? group.deliveryRows : []).filter(
          (row) => getDeliveryMainQuantity(row, resolveDeliveryType(group)) > 0 || String(row.name || '').trim() !== ''
        ),
        resolveDeliveryType(group),
        'piece'
      );
      const existingNames = new Set(existingRows.map((row) => String(row.name || '').trim()).filter(Boolean));
      const newRows = mergedPieces
        .filter((piece) => !existingNames.has(String(piece.name || '').trim()))
        .map((piece) => {
          const hasDims = toNumber(piece.length) > 0 && toNumber(piece.width) > 0;
          const qtyCount = toNumber(piece.totalQuantity) || toNumber(piece.quantity) || (hasDims ? 1 : 0);
          const pieceQty = calculatePieceQuantity(piece.length, piece.width, qtyCount, piece.totalUsage);
          const fallbackSub = toNumber(piece.subUsage);
          const convertedSub = computeConvertedSubQuantity({
            mainQuantity: pieceQty,
            subQuantity: fallbackSub,
            mainUnit: piece.mainUnit,
            subUnit: piece.subUnit,
            productWidthMm: group.productWidthMm,
          });
          return normalizeDeliveryRow({ ...group, deliveryType: 'piece' }, {
            deliveryType: 'piece',
            pieceKey: piece.key,
            name: piece.name,
            length: piece.length,
            width: piece.width,
            quantity: qtyCount,
            mainUnit: piece.mainUnit,
            subUnit: piece.subUnit,
            mainQuantity: pieceQty,
            deliveredQty: pieceQty,
            subQuantity: convertedSub !== null ? convertedSub : fallbackSub,
          });
        });

      const mergedRows = [...existingRows, ...newRows];
      next[groupIndex] = recalcStartGroup({
        ...group,
        deliveryType: 'piece',
        deliveryRows: mergedRows,
        isConfirmed: false,
      });
      return next;
    });
  }, [normalizeDeliveryRow, recalcStartGroup]);

  const deleteDeliveryRows = useCallback((groupIndex: number, rowKeys: string[]) => {
    if (!rowKeys.length) return;
    const selected = new Set(rowKeys.map((key) => String(key)));
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const rows = (group.deliveryRows || []).filter((row) => !selected.has(String(row.key)));
      next[groupIndex] = recalcStartGroup({ ...group, deliveryRows: rows, isConfirmed: false });
      return next;
    });
  }, [recalcStartGroup]);

  const transferDeliveryRows = useCallback((
    sourceGroupIndex: number,
    rowKeys: string[],
    targetGroupIndex: number,
    mode: 'copy' | 'move'
  ) => {
    if (!rowKeys.length) return;
    setStartMaterials((prev) => {
      const next = [...prev];
      const sourceGroup = next[sourceGroupIndex];
      const targetGroup = next[targetGroupIndex];
      if (!sourceGroup || !targetGroup) return prev;
      if (mode === 'move' && sourceGroupIndex === targetGroupIndex) return prev;

      const selected = new Set(rowKeys.map((key) => String(key)));
      const sourceRows = Array.isArray(sourceGroup.deliveryRows) ? sourceGroup.deliveryRows : [];
      const picked = sourceRows.filter((row) => selected.has(String(row.key)));
      if (!picked.length) return prev;

      const copied = picked.map((row) =>
        normalizeDeliveryRow(
          targetGroup,
          adaptDeliveryRowForTargetGroup(row, sourceGroup, targetGroup, buildDeliveryRowKey())
        )
      );

      const nextTargetRows = [...(targetGroup.deliveryRows || []), ...copied];
      next[targetGroupIndex] = recalcStartGroup({
        ...targetGroup,
        deliveryRows: nextTargetRows,
        isConfirmed: false,
      });

      if (mode === 'move') {
        const nextSourceRows = sourceRows.filter((row) => !selected.has(String(row.key)));
        next[sourceGroupIndex] = recalcStartGroup({
          ...sourceGroup,
          deliveryRows: nextSourceRows,
          isConfirmed: false,
        });
      }

      return next;
    });
  }, [normalizeDeliveryRow, recalcStartGroup]);

  const updateDeliveryRowField = useCallback((
    groupIndex: number,
    rowKey: string,
    field: keyof Omit<StartMaterialDeliveryRow, 'key'>,
    value: any
  ) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const rows = [...(group.deliveryRows || [])];
      const targetIndex = rows.findIndex((row) => String(row.key) === String(rowKey));
      if (targetIndex < 0) return prev;
      const row = rows[targetIndex];
      rows[targetIndex] = applyDeliveryRowFieldUpdate(row, group, String(field), value);
      next[groupIndex] = recalcStartGroup({ ...group, deliveryRows: rows, isConfirmed: false });
      return next;
    });
  }, [recalcStartGroup]);

  const updateDeliveryRowSourceBundle = useCallback((groupIndex: number, rowKey: string, bundleId: string | null) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const options = group.selectedProductId ? (sourceBundleOptionsByProduct[group.selectedProductId] || []) : [];
      const bundle = options.find((option) => String(option.value) === String(bundleId || ''));
      const deliveryRows = (group.deliveryRows || []).map((row) => String(row.key) === String(rowKey)
        ? { ...row, sourceBundleId: bundleId, sourceShelfId: bundle?.shelfId || null, sourceBundleLabel: bundle?.label || null }
        : row);
      next[groupIndex] = recalcStartGroup({ ...group, deliveryRows, isConfirmed: false });
      return next;
    });
  }, [recalcStartGroup, sourceBundleOptionsByProduct]);

  const setTargetStageTask = useCallback((groupIndex: number, rowKey: string, taskId: string | null) => {
    setStartMaterials((prev) => {
      const next = [...prev];
      const group = next[groupIndex];
      if (!group) return prev;
      const option = taskId ? startStageOptionMap.get(String(taskId)) : null;
      const deliveryRows = (group.deliveryRows || []).map((row) => String(row.key) === String(rowKey)
        ? { ...row, targetStageTaskId: taskId }
        : row);
      next[groupIndex] = recalcStartGroup({
        ...group,
        // برای سازگاری با فرم‌های قدیمی نگه می‌داریم؛ اعتبار و مقصد از این پس در سطح ردیف است.
        targetStageTaskId: taskId || group.targetStageTaskId || null,
        productionShelfId: option?.shelfId || group.productionShelfId || null,
        deliveryRows,
        isConfirmed: false,
      });
      return next;
    });
  }, [recalcStartGroup, startStageOptionMap]);

  const onConfirmGroup = useCallback((groupIndex: number) => {
    const group = startMaterials[groupIndex];
    if (!group) return;
    if (!group.selectedProductId) {
      msg.error('برای این محصول، محصول انتخاب نشده است.');
      return;
    }
    const rowsWithQty = (group.deliveryRows || []).filter((row) => calcDeliveredQty(row, resolveDeliveryType(group)) > 0);
    if (!rowsWithQty.length || rowsWithQty.some((row) => !row.sourceBundleId || !row.sourceShelfId)) {
      msg.error('برای همه ردیف‌های تحویل، بسته محصول برداشت را انتخاب کنید.');
      return;
    }
    if (rowsWithQty.some((row) => !hasTargetBundleSelection(row))) {
      msg.error('برای همه ردیف‌های تحویل، بسته تحویل مقصد را انتخاب کنید.');
      return;
    }
    if (rowsWithQty.some((row) => !row.targetStageTaskId)) {
      msg.error('برای هر ردیف تحویل، مرحله تولید مقصد را انتخاب کنید.');
      return;
    }
    if (rowsWithQty.some((row) => !startStageOptionMap.get(String(row.targetStageTaskId))?.shelfId)) {
      msg.error('برای یکی از مراحل انتخاب‌شده قفسه تولید مشخص نشده است.');
      return;
    }
    if (!group.totalDeliveredQty || group.totalDeliveredQty <= 0) {
      msg.error('برای این محصول، مقدار تحویل شده معتبر نیست.');
      return;
    }
    setStartMaterials((prev) => {
      const next = [...prev];
      const target = next[groupIndex];
      if (!target) return prev;
      next[groupIndex] = { ...target, isConfirmed: true };
      return next;
    });
  }, [msg, startMaterials, startStageOptionMap]);

  const loadSourceShelvesByProduct = useCallback(async (productIds: string[], request: number) => {
    const ids = Array.from(new Set(productIds.map((item) => String(item)).filter(Boolean)));
    const nextOptions: Record<string, { label: string; value: string; stock?: number }[]> = {};
    const productInfo = new Map<string, { name: string; code: string; widthMm: number | null }>();
    if (!ids.length) {
      setSourceBundleOptionsByProduct({});
      return { sourceShelves: nextOptions, productInfo };
    }
    // Reuse the unit/width query for labels when step 2 was skipped on mobile.
    const [allowNegativeInventory, transitShelf, products] = await Promise.all([
      getAllowNegativeInventory(supabase as any),
      productionTransitShelf(),
      supabase.from('products')
        .select('id, name, system_code, main_unit, category, leather_width, lining_width, accessory_width')
        .in('id', ids),
    ]);
    if (products.error) throw products.error;
    const productUnits = new Map<string, string>();
    (products.data || []).forEach((row: any) => {
      const id = String(row?.id || '');
      if (!id) return;
      const mainUnit = String(row?.main_unit || '').trim();
      if (mainUnit) productUnits.set(id, mainUnit);
      productInfo.set(id, { name: row.name, code: row.system_code, widthMm: resolveUnitConversionWidthMm({ record: row }) });
    });

    let inventoryQuery = supabase
      .from('product_inventory')
      .select('product_id, shelf_id, stock, bundle_id, product_bundles:bundle_id(bundle_number)')
      .neq('shelf_id', transitShelf)
      .in('product_id', ids);
    if (!allowNegativeInventory) {
      inventoryQuery = inventoryQuery.gt('stock', 0);
    }
    const { data: inventoryRows, error: inventoryError } = await inventoryQuery;
    if (inventoryError) throw inventoryError;

    const validRows = (inventoryRows || []).filter((row: any) => row?.product_id && row?.shelf_id);
    const shelfIds = allowNegativeInventory
      ? []
      : Array.from(new Set(validRows.map((row: any) => String(row.shelf_id))));
    let shelfMap = new Map<string, { label: string; isProductionWarehouse: boolean }>();
    if (allowNegativeInventory || shelfIds.length > 0) {
      let shelvesQuery = supabase
        .from('shelves')
        .select('id, shelf_number, name, warehouses(name,category)')
        .limit(1000);
      if (!allowNegativeInventory) {
        shelvesQuery = shelvesQuery.in('id', shelfIds);
      }
      const { data: shelves, error: shelvesError } = await shelvesQuery;
      if (shelvesError) throw shelvesError;
      shelfMap = new Map((shelves || []).map((shelf: any) => {
        const warehouseName = String(shelf?.warehouses?.name || '');
        const isProductionWarehouse = shelf?.warehouses?.category==='production' || warehouseName.includes('تولید') || /production/i.test(warehouseName);
        const label = `${shelf.shelf_number || shelf.name || 'قفسه بدون عنوان'}${warehouseName ? ` - ${warehouseName}` : ''}`;
        return [String(shelf.id), { label, isProductionWarehouse }];
      }));
    }

    const bundleRowsByProduct = new Map<string, Map<string, Array<{ shelfId: string; shelfLabel: string; stock: number; isProductionWarehouse: boolean }>>>();
    validRows.forEach((row: any) => {
      const productId = String(row.product_id);
      const shelfId = String(row.shelf_id);
      const stock = toNumber(row.stock);
      const shelfInfo = shelfMap.get(shelfId);
      const productUnit = productUnits.get(productId);
      const unitSuffix = productUnit ? ` ${productUnit}` : '';
      const label = `${shelfInfo?.label || 'اطلاعات قفسه در دسترس نیست'} (موجودی: ${toPersianNumber(stock)}${unitSuffix})`;
      if (!shelfInfo?.isProductionWarehouse) {
        if (!nextOptions[productId]) nextOptions[productId] = [];
        if (!nextOptions[productId].some((item) => item.value === shelfId)) {
          nextOptions[productId].push({ value: shelfId, label, stock });
        }
      }
      if (!row?.bundle_id) return;
      const bundleId = String(row.bundle_id);
      const bucketByBundle = bundleRowsByProduct.get(productId) || new Map();
      const bundleRows = bucketByBundle.get(bundleId) || [];
      bundleRows.push({ shelfId, shelfLabel: shelfInfo?.label || 'اطلاعات قفسه در دسترس نیست', stock, isProductionWarehouse: Boolean(shelfInfo?.isProductionWarehouse) });
      bucketByBundle.set(bundleId, bundleRows);
      bundleRowsByProduct.set(productId, bucketByBundle);
    });

    if (allowNegativeInventory) {
      const allSourceShelves = Array.from(shelfMap.entries()).filter(([, info]) => !info.isProductionWarehouse);
      ids.forEach((productId) => {
        const existingShelfIds = new Set((nextOptions[productId] || []).map((item) => String(item.value)));
        const productUnit = productUnits.get(productId);
        const unitSuffix = productUnit ? ` ${productUnit}` : '';
        allSourceShelves.forEach(([shelfId, shelfInfo]) => {
          if (existingShelfIds.has(shelfId)) return;
          if (!nextOptions[productId]) nextOptions[productId] = [];
          nextOptions[productId].push({
            value: shelfId,
            label: `${shelfInfo.label} (موجودی: 0${unitSuffix})`,
            stock: 0,
          });
        });
        nextOptions[productId] = (nextOptions[productId] || []).sort((a, b) => {
          const stockDiff = (Number(b?.stock) || 0) - (Number(a?.stock) || 0);
          if (stockDiff !== 0) return stockDiff;
          return String(a?.label || '').localeCompare(String(b?.label || ''), 'fa');
        });
      });
    }
    const nextBundleOptions: Record<string, {
      label: string;
      value: string;
      stock?: number;
      shelfId?: string | null;
      shelfLabel?: string | null;
      disabled?: boolean;
      sourceDisabled?: boolean;
    }[]> = {};
    bundleRowsByProduct.forEach((bundles, productId) => {
      nextBundleOptions[productId] = Array.from(bundles.entries()).map(([bundleId, bundleRows]) => {
        const shelfIds = Array.from(new Set(bundleRows.map((item) => item.shelfId)));
        const totalStock = bundleRows.reduce((sum, item) => sum + item.stock, 0);
        const bundleNumber = ((inventoryRows || []).find((row: any) => String(row?.bundle_id || '') === bundleId) as any)?.product_bundles?.bundle_number || 'بسته بدون شماره';
        const hasSingleShelf = shelfIds.length === 1;
        const shelfLabel = hasSingleShelf ? bundleRows[0]?.shelfLabel || 'اطلاعات قفسه در دسترس نیست' : null;
        return {
          value: bundleId,
          label: hasSingleShelf
            ? `${String(bundleNumber)} — ${shelfLabel} (موجودی: ${toPersianNumber(totalStock)})`
            : `${String(bundleNumber)} — نیازمند اصلاح: بسته در چند قفسه ثبت شده`,
          stock: totalStock,
          shelfId: hasSingleShelf ? shelfIds[0] : null,
          shelfLabel,
          disabled: !hasSingleShelf,
          sourceDisabled: hasSingleShelf && Boolean(bundleRows[0]?.isProductionWarehouse),
        };
      });
    });
    if (request === editorRequest.current) setSourceBundleOptionsByProduct(nextBundleOptions);
    return { sourceShelves: nextOptions, productInfo };
  }, []);

  const resolveDefaultSourceShelfForGroup = useCallback((
    group: StartMaterialGroup,
    shelfOptionsMap: Record<string, { label: string; value: string; stock?: number }[]>
  ) => {
    const productId = String(group?.selectedProductId || '').trim();
    if (!productId) return null;
    const options = shelfOptionsMap[productId] || [];
    if (!options.length) return null;

    if (group.sourceShelfId && options.some((item) => item.value === group.sourceShelfId)) {
      return group.sourceShelfId;
    }

    const suggested = new Set<string>();
    (Array.isArray(group.orderRequirements) ? group.orderRequirements : []).forEach((req: any) => {
      const orderId = String(req?.orderId || '').trim();
      if (!orderId) return;
      const rowIndex = Number(req?.rowIndex);
      const row = Number.isFinite(rowIndex) ? (orderRowsMap[orderId] || [])[rowIndex] : null;
      const shelfId = String(row?.selected_shelf_id || '').trim();
      if (shelfId) suggested.add(shelfId);
    });
    const suggestedList = Array.from(suggested);
    if (suggestedList.length === 1 && options.some((item) => item.value === suggestedList[0])) {
      return suggestedList[0];
    }

    const byStock = [...options].sort((a, b) => toNumber(b?.stock) - toNumber(a?.stock));
    return byStock[0]?.value || options[0]?.value || null;
  }, [orderRowsMap]);

  const resolveDefaultTargetTaskForGroup = useCallback((group: StartMaterialGroup) => {
    const requirements = Array.isArray(group.orderRequirements) ? group.orderRequirements : [];
    if (!requirements.length) return null;
    const orderIds = Array.from(new Set(requirements.map((req) => String(req?.orderId || '')).filter(Boolean)));
    if (orderIds.length !== 1) return null;
    const orderId = orderIds[0];
    const stages = selectedOrderMap.get(orderId)?.production_stages_draft || [];
    const destinations = new Set<string>();
    for (const req of requirements) {
      const index = Number(req.rowIndex), row = (orderRowsMap[orderId] || [])[index];
      if (!row) return null;
      const material = JSON.stringify([materialGroupKey(row, index)]);
      for (const route of stages.flatMap((s: any) => s.materialRoutes || []))
        if (route.from === warehouse && route.material === material) destinations.add(route.to);
    }
    if (destinations.size !== 1) return null;
    const stage = stages.find((s: any, i: number) => stageKey(s, i) === [...destinations][0]);
    const options = startStageTaskOptions.filter(item => item.orderId === orderId && item.stageName === (stage?.name || stage?.title));
    return options.length === 1 ? options[0].value : null;
  }, [startStageTaskOptions, selectedOrderMap, orderRowsMap]);

  const buildPreviousRowsByGroup = useCallback(() => {
    const map = new Map<string, Array<StartMaterialDeliveryRow & { __readonly: true }>>();
    (startStageForms || []).forEach((form) => {
      const groups = Array.isArray(form?.groups) ? form.groups : [];
      groups.forEach((group: any, groupIndex: number) => {
        const categoryLabel = String(group?.categoryLabel || group?.category_label || '').trim();
        const productId = resolveGroupProductId(group);
        if (!productId) return;
        const key = `${categoryLabel}::${productId}`;
        const rows = Array.isArray(group?.deliveryRows) ? group.deliveryRows : [];
        const groupDeliveryType = resolveDeliveryType(group);
        const normalizedRows = rows.map((row: any, rowIndex: number) => {
          const snapshot = normalizeProductionDeliverySnapshot(row, group);
          const rowType = row?.deliveryType || row?.delivery_type ? resolveDeliveryType(row) : groupDeliveryType;
          const mainQty = calcDeliveredQty(row, rowType);
          return {
            ...snapshot,
            deliveryType: rowType,
            key: String(row?.key || `${form.id}_${groupIndex}_${rowIndex}`),
            pieceKey: snapshot.pieceKey ?? (row?.pieceKey ? String(row.pieceKey) : undefined),
            name: snapshot.name ?? '',
            length: snapshot.length ?? 0,
            width: snapshot.width ?? 0,
            conversionWidthMm: snapshot.conversionWidthMm,
            quantity: snapshot.quantity ?? 0,
            mainUnit: snapshot.mainUnit,
            subUnit: snapshot.subUnit,
            mainQuantity: mainQty,
            subQuantity: Math.max(0, toNumber(row?.subQuantity ?? row?.sub_quantity)),
            deliveredQty: mainQty,
            giverNote: snapshot.giverNote,
            __readonly: true as const,
          };
        });
        if (!normalizedRows.length) return;
        const current = map.get(key) || [];
        map.set(key, [...current, ...normalizedRows]);
      });
    });
    return map;
  }, [startStageForms]);

  const prepareStartMaterials = useCallback(async (request: number) => {
    if (!selectedOrderRows.length) {
      msg.error('ابتدا حداقل یک سفارش تولید را انتخاب کنید.');
      setStartMaterials([]);
      return;
    }
    const orderIds = selectedOrderRows.map((order) => order.id);
    const [currentOrders, currentLines] = await Promise.all([
      supabase.from('production_orders').select('id,quantity,grid_materials').in('id', orderIds),
      supabase.from('production_lines').select('production_order_id,quantity').in('production_order_id', orderIds),
    ]);
    if (request !== editorRequest.current) return;
    if (currentOrders.error) throw currentOrders.error;
    if (currentLines.error) throw currentLines.error;
    const currentRows: Record<string, any[]> = {};
    const currentQuantities: Record<string, number> = {};
    (currentOrders.data || []).forEach((order: any) => {
      currentRows[order.id] = Array.isArray(order.grid_materials) ? order.grid_materials : [];
      const lines = (currentLines.data || []).filter((line: any) => line.production_order_id === order.id);
      currentQuantities[order.id] = lines.length ? lines.reduce((sum: number, line: any) => sum + toNumber(line.quantity), 0) : toNumber(order.quantity);
    });
    const groups = buildGroupStartMaterials({
      orders: selectedOrderRows,
      orderRowsMap: currentRows,
      orderQuantityMap: currentQuantities,
      categoryLabelMap,
      productMetaMap,
    });
    if (!groups.length) {
      msg.warning('مواد اولیه‌ای برای شروع تولید گروهی یافت نشد.');
      setStartMaterials([]);
      return;
    }

    const productIds = Array.from(
      new Set(
        groups
          .map((group) => group.selectedProductId)
          .filter((value): value is string => !!value)
      )
    );
    const { sourceShelves, productInfo } = await loadSourceShelvesByProduct(productIds, request);
    if (request !== editorRequest.current) return;
    const previousRowsByGroup = buildPreviousRowsByGroup();
    const normalizedGroups = groups.map((group, index) => {
      const groupKey = `${String(group?.categoryLabel || '').trim()}::${String(group?.selectedProductId || '').trim()}`;
      const previousRows = previousRowsByGroup.get(groupKey) || [];
      const targetTaskId = resolveDefaultTargetTaskForGroup(group);
      const stageOption = targetTaskId ? startStageOptionMap.get(String(targetTaskId)) : null;
      const sourceShelfId = resolveDefaultSourceShelfForGroup(group, sourceShelves || {});
      const product = productInfo.get(group.selectedProductId || '');
      return {
        ...group,
        selectedProductName: group.selectedProductName === '-' ? (product?.name || '-') : group.selectedProductName,
        selectedProductCode: group.selectedProductCode || product?.code || '',
        rowIndex: index,
        collapsed: true,
        isConfirmed: false,
        deliveryType: inferGroupDefaultDeliveryType(group.pieces, group.deliveryType),
        productWidthMm: product?.widthMm ?? null,
        sourceShelfId: sourceShelfId || null,
        productionShelfId: stageOption?.shelfId || null,
        targetStageTaskId: targetTaskId || null,
        previousDeliveryRows: previousRows,
        previousDeliveredQty: previousRows.reduce(
          (sum, row) => sum + calcDeliveredQty(row, row?.deliveryType ? resolveDeliveryType(row) : resolveDeliveryType(group)),
          0
        ),
        deliveryRows: (Array.isArray(group.deliveryRows) ? group.deliveryRows : []).map((row) => ({
          ...row,
          targetStageTaskId: row?.targetStageTaskId || targetTaskId || null,
        })),
      };
    });
    const draft = readDurableDraft<StartMaterialGroup[]>(startDeliveryDraftKey || '');
    // Keep current requirements/history authoritative; drafts contain only unsaved delivery input.
    const draftByKey = new Map((Array.isArray(draft) ? draft : []).map((group) => [group.key, group]));
    setStartMaterials(normalizedGroups.map((group) => {
      const saved = draftByKey.get(group.key);
      if (!saved) return group;
      const savedType = inferGroupDefaultDeliveryType(group.pieces, (saved as any)?.deliveryType ?? group.deliveryType, saved.deliveryRows);
      return recalcStartGroup({
        ...group,
        collapsed: saved.collapsed,
        isConfirmed: false,
        deliveryType: savedType,
        deliveryRows: (saved.deliveryRows || []).map((row) => ({
          ...row,
          deliveryType: savedType,
          mainQuantity: calcDeliveredQty(row, savedType),
          deliveredQty: calcDeliveredQty(row, savedType),
          targetBundleId: normalizeDraftTargetBundle(row),
        })),
      });
    }));
  }, [
    buildPreviousRowsByGroup,
    categoryLabelMap,
    loadSourceShelvesByProduct,
    msg,
    orderQuantityMap,
    orderRowsMap,
    productMetaMap,
    resolveDefaultSourceShelfForGroup,
    resolveDefaultTargetTaskForGroup,
    selectedOrderRows,
    startDeliveryDraftKey,
    startStageOptionMap,
    recalcStartGroup,
  ]);

  useEffect(() => {
    if (!initialized || currentStep !== 1 || !materialsStepLoading) return;
    void loadGridOptions()
      .catch(err => msg.error(err?.message || 'خطا در دریافت گزینه‌های مواد اولیه'))
      .finally(() => setMaterialsStepLoading(false));
  }, [initialized, currentStep, materialsStepLoading, loadGridOptions, msg]);

  useEffect(() => {
    if (!initialized || currentStep !== 3) return;
    let cancelled = false;
    const run = async () => {
      setStartStepPreparing(true);
      setStartFormMode('list');
      await loadStartStageContext();
      if (!cancelled) setStartStepPreparing(false);
    };
    void run();
    return () => {
      cancelled = true;
      stageRequest.current++;
      editorRequest.current++;
      setStartFormEditorOpen(false);
      setStartFormMode('list');
      setStartStepPreparing(false);
    };
  }, [initialized, currentStep, loadStartStageContext]);

  const openCreateStartForm = useCallback(async () => {
    const request = ++editorRequest.current;
    setStartStepPreparing(true);
    try {
      await prepareStartMaterials(request);
      if (request === editorRequest.current) setStartFormMode('create');
    } catch (error: any) {
      if (request === editorRequest.current) msg.error(error?.message || 'بارگذاری مواد اولیهٔ فرم تحویل انجام نشد.');
    } finally {
      if (request === editorRequest.current) setStartStepPreparing(false);
    }
  }, [prepareStartMaterials, msg]);

  const backToStartFormsList = useCallback(async () => {
    setStartStepPreparing(true);
    try {
      await loadStartStageContext();
      setStartFormMode('list');
    } finally {
      setStartStepPreparing(false);
    }
  }, [loadStartStageContext]);

  const handleConfirmStartGroup = useCallback(async () => {
    if (!groupId) {
      msg.error('ابتدا سفارش گروهی را ذخیره کنید.');
      return;
    }
    if (!canEditGroup) {
      msg.error('دسترسی ویرایش برای شروع تولید گروهی ندارید.');
      return;
    }

    const confirmed = startMaterials.filter((group) => group.isConfirmed === true && toNumber(group.totalDeliveredQty) > 0);
    if (!confirmed.length) {
      msg.error('حداقل یک محصول باید تایید و ثبت شود.');
      return;
    }

    const deliveryRows = confirmed.flatMap((group) =>
      (group.deliveryRows || []).map((row) => ({
        group,
        row,
        quantity: calcDeliveredQty(row, resolveDeliveryType(group)),
      }))
    ).filter((item) => item.quantity > 0);
    if (deliveryRows.some(({ row }) => !row.sourceBundleId || !row.sourceShelfId)) {
      msg.error('برای همه ردیف‌های تحویل، بسته محصول برداشت را مشخص کنید.');
      return;
    }
    if (deliveryRows.some(({ row }) => !hasTargetBundleSelection(row))) {
      msg.error('برای همه ردیف‌های تحویل، بسته مقصد را مشخص کنید.');
      return;
    }
    const missingStage = deliveryRows.some(({ row }) => !row.targetStageTaskId);
    if (missingStage) {
      msg.error('برای همه محصولات تایید شده باید مرحله تولید مقصد انتخاب شود.');
      return;
    }
    const missingStageShelf = deliveryRows.some(({ row }) => {
      const option = row.targetStageTaskId ? startStageOptionMap.get(String(row.targetStageTaskId)) : null;
      return !option?.shelfId;
    });
    if (missingStageShelf) {
      msg.error('برای برخی مراحل انتخاب‌شده، قفسه تولید ثبت نشده است.');
      return;
    }
    const hasInvalidTargetOrder = deliveryRows.some(({ group, row }) => {
      const option = row.targetStageTaskId ? startStageOptionMap.get(String(row.targetStageTaskId)) : null;
      const targetOrderId = String(option?.orderId || '').trim();
      if (!targetOrderId) return false;
      const requirements = Array.isArray((group as any)?.orderRequirements) ? (group as any).orderRequirements : [];
      return requirements.length > 0 && !requirements.some((req: any) => String(req?.orderId || '') === targetOrderId);
    });
    if (hasInvalidTargetOrder) {
      msg.error('مرحله مقصد انتخاب‌شده با سفارش محصول تحویلی هم‌خوانی ندارد.');
      return;
    }

    const destinationTaskIds = Array.from(
      new Set(
        deliveryRows
          .map(({ row }) => String(row.targetStageTaskId || ''))
          .filter(Boolean)
      )
    );
    const { data: freshTasks, error: freshTasksError } = await supabase
      .from('tasks')
      .select('*, assignee:profiles!tasks_assignee_id_fkey(full_name), assigned_role:org_roles(title)')
      .in('id', destinationTaskIds);
    if (freshTasksError) {
      msg.error(freshTasksError.message || 'خطا در دریافت مراحل تولید مقصد');
      return;
    }
    const { data: giverProfile } = currentUserId
      ? await supabase.from('profiles').select('full_name').eq('id', currentUserId).maybeSingle()
      : { data: null };
    const taskById = new Map<string, any>(
      (freshTasks || []).map((task: any) => [String(task?.id || ''), task])
    );

    const deliveryGroups = Array.from(new Set(deliveryRows.map(({ group }) => group))).flatMap((group) => {
      const groupType = resolveDeliveryType(group);
      const rowsByTarget = new Map<string, StartMaterialDeliveryRow[]>();
      (group.deliveryRows || []).forEach((row) => {
        if (calcDeliveredQty(row, groupType) <= 0 || !row.targetStageTaskId) return;
        const key = String(row.targetStageTaskId);
        rowsByTarget.set(key, [...(rowsByTarget.get(key) || []), row]);
      });
      return Array.from(rowsByTarget.entries()).map(([targetStageTaskId, rows]) => recalcStartGroup({
        ...group,
        deliveryType: groupType,
        targetStageTaskId,
        productionShelfId: startStageOptionMap.get(targetStageTaskId)?.shelfId || null,
        deliveryRows: rows,
      }));
    });

    const getMovementKey = (group: StartMaterialGroup, row: StartMaterialDeliveryRow) => `${group.key}:${row.key}`;
    const moves = deliveryRows.map(({ group, row, quantity }) => {
      const option = row.targetStageTaskId ? startStageOptionMap.get(String(row.targetStageTaskId)) : null;
      return {
        client_key: getMovementKey(group, row),
        product_id: String(group.selectedProductId),
        from_shelf_id: String(row.sourceShelfId),
        to_shelf_id: String(option?.shelfId || group.productionShelfId || ''),
        bundle_id: row.sourceBundleId,
        target_bundle_id: (!isCreateNewBundleValue(row.targetBundleId) && !isUseSourceBundleValue(row.targetBundleId))
          ? String(row.targetBundleId)
          : (isUseSourceBundleValue(row.targetBundleId) ? String(row.sourceBundleId) : null),
        create_new_target_bundle: isCreateNewBundleValue(row.targetBundleId),
        quantity,
        unit: row.mainUnit
          || group.pieces?.find((piece: any) => String(piece?.mainUnit || '').trim())?.mainUnit
          || null,
      };
    }).filter((move) => move.to_shelf_id);

    setIsStartingGroup(true);
    try {
      const moveResults = prepareProductionMoves(moves);
      const taskChanges: TaskChange[] = [];
      const orderChanges: OrderChange[] = [];
      const resolvedMoveByKey = new Map(moveResults.map((result) => [String(result.client_key), result]));
      const getResolvedTargetBundleId = (group: StartMaterialGroup, row: StartMaterialDeliveryRow) => (
        resolvedMoveByKey.get(getMovementKey(group, row))?.target_bundle_id
        || (isUseSourceBundleValue(row.targetBundleId) ? row.sourceBundleId : row.targetBundleId)
        || row.sourceBundleId
        || null
      );
      const getResolvedTargetBundleLabel = (group: StartMaterialGroup, row: StartMaterialDeliveryRow) => (
        resolvedMoveByKey.get(getMovementKey(group, row))?.target_bundle_number
        || row.targetBundleLabel
        || null
      );


      const nowIso = new Date().toISOString();
      // هر مقصد فرم مستقل خود را نگه می‌دارد؛ این شناسه آن‌ها را برای ثبت‌کننده
      // به یک ارسال واحد متصل می‌کند.
      const startDeliveryBatchId = `start_delivery_batch_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      const nextRowsByOrder: Record<string, any[]> = { ...orderRowsMap };
      const orderMovesMap: Record<string, any[]> = {};
      const groupsByDestinationTask: Record<string, StartMaterialGroup[]> = {};

      deliveryGroups.forEach((group) => {
        const targetStageTaskId = String(group.targetStageTaskId || '');
        const stageOption = targetStageTaskId ? startStageOptionMap.get(targetStageTaskId) : null;
        if (targetStageTaskId) {
          if (!groupsByDestinationTask[targetStageTaskId]) groupsByDestinationTask[targetStageTaskId] = [];
          groupsByDestinationTask[targetStageTaskId].push(group);
        }
        const targetOrderId = String(stageOption?.orderId || '').trim();
        const scopedRequirements = targetOrderId
          ? (Array.isArray((group as any)?.orderRequirements)
            ? (group as any).orderRequirements.filter((req: any) => String(req?.orderId || '') === targetOrderId)
            : [])
          : (Array.isArray((group as any)?.orderRequirements) ? (group as any).orderRequirements : []);
        const allocationGroup: GroupStartMaterial = {
          ...(group as GroupStartMaterial),
          orderRequirements: scopedRequirements,
        };
        const allocations = splitDeliveredAcrossRequirements(allocationGroup);
        allocations.forEach((allocation) => {
          if (!allocation.orderId) return;
          const existingRows = Array.isArray(nextRowsByOrder[allocation.orderId]) ? [...nextRowsByOrder[allocation.orderId]] : [];
          const targetRow = existingRows[allocation.rowIndex];
          if (!targetRow) return;

          const existingDeliveryRows = Array.isArray(targetRow?.delivery_rows) ? targetRow.delivery_rows : [];
          const groupType = resolveDeliveryType(group);
          const isPieceGroup = groupType === 'piece';
          const sourceRows = (group.deliveryRows || [])
            .map((row) => ({ row, quantity: calcDeliveredQty(row, groupType) }))
            .filter((item) => item.quantity > 0 && item.row.sourceBundleId && item.row.sourceShelfId);
          const sourceTotal = sourceRows.reduce((sum, item) => sum + item.quantity, 0);
          let allocatedSoFar = 0;
          const allocatedDeliveryRows = sourceRows.map((item, sourceIndex) => {
            const isLast = sourceIndex === sourceRows.length - 1;
            const allocatedQty = isLast
              ? Math.max(0, toNumber(allocation.deliveredQty) - allocatedSoFar)
              : toNumber(allocation.deliveredQty) * (item.quantity / sourceTotal);
            allocatedSoFar += allocatedQty;
            const baseArea = isPieceGroup ? (Math.max(0, toNumber(item.row.length)) * Math.max(0, toNumber(item.row.width))) : 0;
            return {
              ...item.row,
              deliveryType: groupType,
              name: isPieceGroup ? item.row.name : undefined,
              length: isPieceGroup ? toNumber(item.row.length) : undefined,
              width: isPieceGroup ? toNumber(item.row.width) : undefined,
              conversionWidthMm: item.row.conversionWidthMm ? toNumber(item.row.conversionWidthMm) : undefined,
              targetBundleId: getResolvedTargetBundleId(group, item.row),
              target_bundle_id: getResolvedTargetBundleId(group, item.row),
              targetBundleLabel: getResolvedTargetBundleLabel(group, item.row),
              target_bundle_label: getResolvedTargetBundleLabel(group, item.row),
              quantity: isPieceGroup ? (baseArea > 0 ? allocatedQty / baseArea : allocatedQty) : undefined,
              mainQuantity: allocatedQty,
              subQuantity: sourceTotal > 0 ? toNumber(item.row.subQuantity) * allocatedQty / Math.max(item.quantity, 0.000000001) : 0,
              deliveredQty: allocatedQty,
            };
          }).filter((row) => toNumber(row.deliveredQty) > 0);
          const nextRow: any = {
            ...targetRow,
            // مبدأ در سطح ردیف ثبت شده است؛ درج آن روی سربرگ باعث گم‌شدن بسته‌های متعدد می‌شود.
            selected_shelf_id: null,
            source_bundle_id: null,
            delivery_type: groupType,
            production_shelf_id: stageOption?.shelfId || group.productionShelfId || targetRow?.production_shelf_id || null,
            target_stage_task_id: targetStageTaskId || targetRow?.target_stage_task_id || null,
            delivered_total_qty: toNumber(targetRow?.delivered_total_qty) + toNumber(allocation.deliveredQty),
            delivery_rows: [...existingDeliveryRows, ...allocatedDeliveryRows],
          };

          if (Array.isArray(targetRow?.pieces)) {
            nextRow.pieces = targetRow.pieces.map((piece: any, pieceIndex: number) => {
              const delivered = allocation.pieceDeliveredByIndex?.[pieceIndex];
              if (delivered === undefined) return piece;
              return {
                ...piece,
                delivered_qty: toNumber(piece?.delivered_qty) + toNumber(delivered),
              };
            });
          }

          existingRows[allocation.rowIndex] = nextRow;
          nextRowsByOrder[allocation.orderId] = existingRows;

          if (!orderMovesMap[allocation.orderId]) orderMovesMap[allocation.orderId] = [];
          if (toNumber(allocation.deliveredQty) > 0) {
            let allocatedSoFar = 0;
            sourceRows.forEach((item, sourceIndex) => {
              const isLast = sourceIndex === sourceRows.length - 1;
              const quantity = isLast
                ? Math.max(0, toNumber(allocation.deliveredQty) - allocatedSoFar)
                : toNumber(allocation.deliveredQty) * (item.quantity / sourceTotal);
              allocatedSoFar += quantity;
              if (quantity <= 0) return;
              orderMovesMap[allocation.orderId].push({
                client_key: getMovementKey(group, item.row),
                product_id: String(group.selectedProductId),
                from_shelf_id: String(item.row.sourceShelfId),
                to_shelf_id: String(stageOption?.shelfId || group.productionShelfId || ''),
                bundle_id: item.row.sourceBundleId,
                target_bundle_id: getResolvedTargetBundleId(group, item.row),
                quantity,
                unit: item.row.mainUnit || group.pieces?.find((piece: any) => String(piece?.mainUnit || '').trim())?.mainUnit || null,
              });
            });
          }
        });
      });

      for (const taskId of Object.keys(groupsByDestinationTask)) {
        const task = taskById.get(String(taskId));
        const destination = startStageOptionMap.get(taskId);
        if (!task || !destination || task.related_production_order !== destination.orderId || task.production_shelf_id !== destination.shelfId) {
          throw new Error('مرحله یا قفسهٔ مقصد تغییر کرده است. اطلاعات سفارش گروهی را تازه کنید.');
        }
        const recurrence = parseRecurrenceInfo(task?.recurrence_info);
        const existingHandover = recurrence?.production_handover && typeof recurrence.production_handover === 'object'
          ? recurrence.production_handover
          : {};
        const existingFormsRaw = Array.isArray(existingHandover?.forms) ? existingHandover.forms : [];
        const legacyForms =
          existingFormsRaw.length === 0 && Array.isArray(existingHandover?.groups)
            ? [{
                id: existingHandover?.activeFormId || `handover_legacy_${String(taskId)}`,
                sourceTaskId: existingHandover?.sourceTaskId || null,
                sourceStageName: existingHandover?.sourceStageName || null,
                giver: existingHandover?.giver || null,
                receiver: existingHandover?.receiver || null,
                giverConfirmation: existingHandover?.giverConfirmation || null,
                receiverConfirmation: existingHandover?.receiverConfirmation || null,
                createdAt: existingHandover?.updatedAt || null,
                updatedAt: existingHandover?.updatedAt || null,
                groups: existingHandover?.groups || [],
              }]
            : [];
        const existingForms = existingFormsRaw.length > 0 ? existingFormsRaw : legacyForms;
        const groupsForTask = groupsByDestinationTask[taskId] || [];
        const normalizedGroups = groupsForTask.map((group) => {
          const groupType = resolveDeliveryType(group);
          const isPieceGroup = groupType === 'piece';
          return {
            key: String(group.key),
            rowIndex: Number(group.rowIndex ?? 0),
            categoryLabel: String(group.categoryLabel || ''),
            selectedProductId: group.selectedProductId ? String(group.selectedProductId) : null,
            selectedProductName: String(group.selectedProductName || ''),
            selectedProductCode: String(group.selectedProductCode || ''),
            sourceShelfId: group.sourceShelfId ? String(group.sourceShelfId) : null,
            sourceBundleId: group.sourceBundleId === '__unbundled__' ? null : (group.sourceBundleId || null),
            targetShelfId: task?.production_shelf_id ? String(task.production_shelf_id) : null,
            deliveryType: groupType,
            productWidthMm: group.productWidthMm ?? null,
            // موجودی در دست این مرحله فقط از تحویل‌های واقعی شروع تولید ساخته می‌شود.
            // «pieces» سفارش صرفاً در orderPieces نگه‌داری می‌شود تا با موجودی اشتباه نشود.
            pieces: (group.deliveryRows || [])
              .filter((row: any) => calcDeliveredQty(row, groupType) > 0)
              .map((row: any, rowIndex: number) => ({
                key: String(row?.key || `${String(group.key)}_delivered_${rowIndex}`),
                deliveryType: groupType,
                name: isPieceGroup ? String(row?.name || `قطعه ${rowIndex + 1}`) : 'تحویل فله‌ای',
                length: isPieceGroup ? Math.max(0, toNumber(row?.length)) : 0,
                width: isPieceGroup ? Math.max(0, toNumber(row?.width)) : 0,
                quantity: isPieceGroup ? Math.max(0, toNumber(row?.quantity)) : 0,
                totalQuantity: isPieceGroup ? Math.max(0, toNumber(row?.quantity)) : 0,
                mainUnit: String(row?.mainUnit || ''),
                subUnit: String(row?.subUnit || ''),
                subUsage: Math.max(0, toNumber(row?.subQuantity)),
                sourceQty: calcDeliveredQty(row, groupType),
                handoverQty: calcDeliveredQty(row, groupType),
              })),
            orderPieces: (Array.isArray(group.orderRequirements) ? group.orderRequirements : []).flatMap((req: any) => (
              Array.isArray(req?.pieces) ? req.pieces : []
            )),
            deliveryRows: Array.isArray(group.deliveryRows)
              ? group.deliveryRows.map((row) => ({
                  ...normalizeProductionDeliverySnapshot(row, group),
                  deliveryType: groupType,
                  targetBundleId: getResolvedTargetBundleId(group, row),
                  target_bundle_id: getResolvedTargetBundleId(group, row),
                  targetBundleLabel: getResolvedTargetBundleLabel(group, row),
                  target_bundle_label: getResolvedTargetBundleLabel(group, row),
                }))
              : [],
            totalSourceQty: toNumber(group.totalDeliveredQty),
            totalOrderQty: toNumber(group.totalUsage),
            totalHandoverQty: toNumber(group.totalDeliveredQty),
            collapsed: true,
            isConfirmed: true,
          };
        });
        const formId = buildStartStageFormId();
        const nextForm = {
          id: formId,
          batchId: startDeliveryBatchId,
          direction: 'incoming',
          sourceTaskId: null,
          destinationTaskId: null,
          sourceStageName: 'شروع تولید',
          sourceShelfId: null,
          targetShelfId: task?.production_shelf_id ? String(task.production_shelf_id) : null,
          giver: {
            id: currentUserId || null,
            type: 'user',
            label: giverProfile?.full_name || 'تعیین نشده',
          },
          receiver: {
            id: task?.assignee_type === 'role' ? (task?.assignee_role_id || task?.assignee_id || null) : (task?.assignee_id || null),
            type: task?.assignee_type === 'role' ? 'role' : (task?.assignee_type === 'user' ? 'user' : null),
            label: String(task?.assignee_type === 'role' ? task?.assigned_role?.title || 'تعیین نشده' : task?.assignee?.full_name || 'تعیین نشده'),
          },
          groups: normalizedGroups,
          wasteByProduct: {},
          giverConfirmation: { confirmed: false },
          receiverConfirmation: { confirmed: false },
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        const nextForms = [...existingForms, nextForm];
        const nextHandover = {
          ...existingHandover,
          direction: 'incoming',
          sourceTaskId: null,
          destinationTaskId: null,
          sourceStageName: 'شروع تولید',
          sourceShelfId: null,
          targetShelfId: nextForm.targetShelfId || existingHandover?.targetShelfId || null,
          giver: nextForm.giver,
          receiver: nextForm.receiver,
          groups: nextForm.groups,
          wasteByProduct: {},
          giverConfirmation: nextForm.giverConfirmation,
          receiverConfirmation: nextForm.receiverConfirmation,
          forms: nextForms,
          activeFormId: formId,
          updatedAt: nowIso,
        };
        const nextRecurrence = {
          ...recurrence,
          production_handover: nextHandover,
        };
        taskChanges.push({ id: taskId, orderId: task.related_production_order, previous: task.recurrence_info ?? null, shelf: task.production_shelf_id, recurrence: nextRecurrence });
      }

      const transferPayload: any[] = [];
      Object.entries(orderMovesMap).forEach(([orderId, moveRows]) => {
        (moveRows || []).forEach((move: any) => {
          transferPayload.push({
            transfer_type: 'production_stage',
            product_id: move?.product_id || null,
            required_qty: toNumber(move?.quantity),
            delivered_qty: toNumber(move?.quantity),
            production_order_id: orderId || null,
            from_shelf_id: move?.from_shelf_id || null,
            to_shelf_id: move?.to_shelf_id || null,
            bundle_id: move?.target_bundle_id ?? move?.bundle_id ?? null,
            source_bundle_id: move?.bundle_id ?? null,
            target_bundle_id: move?.target_bundle_id ?? move?.bundle_id ?? null,
            sender_id: currentUserId || null,
            receiver_id: currentUserId || null,
            delivered_at: new Date().toISOString(),
          });
        });
      });
      for (const orderId of selectedOrderIds) {
        const rows = nextRowsByOrder[orderId] || [];
        const movesForOrder = orderMovesMap[orderId] || [];
        const currentOrder = selectedOrderMap.get(String(orderId));
        if (currentOrder?.status === 'completed' && !movesForOrder.length) continue;
        const existingMoves = Array.isArray(currentOrder?.production_moves) ? currentOrder?.production_moves : [];
        const payload: Record<string, any> = {
          status: 'in_progress',
          grid_materials: rows,
          production_moves: [...existingMoves, ...movesForOrder],
          production_shelf_id: currentOrder?.production_shelf_id || movesForOrder[0]?.to_shelf_id || null,
          production_group_order_id: groupId,
          updated_by: currentUserId,
          updated_at: nowIso,
        };
        if (String(currentOrder?.status || '') !== 'in_progress' && String(currentOrder?.status || '') !== 'completed') {
          payload.production_started_at = nowIso;
        }
        const qty = toNumber(orderQuantityMap[orderId]);
        if (qty > 0) payload.quantity = qty;
        orderChanges.push({ id: orderId, revision: currentOrder?.production_revision || 0, patch: payload });
      }

      await saveReceiptDrafts({ kind: 'deliver', requestKey: startDeliveryBatchId, groupId, orders: orderChanges, tasks: taskChanges,
        transfers: transferPayload, moves: moveResults });
      setStartFormMode('list');
      if (startDeliveryDraftKey) clearDurableDraft(startDeliveryDraftKey);
      msg.success('پیش‌نویس ذخیره شد؛ در بخش «ارسال و دریافت مواد» ارسال را تأیید کنید. موجودی هنوز تغییر نکرده است.');
    } catch (err: any) {
      msg.error(err?.message || 'خطا در شروع تولید گروهی');
    } finally {
      setIsStartingGroup(false);
    }
  }, [
    canEditGroup,
    currentUserId,
    groupId,
    groupStatus,
    msg,
    orderQuantityMap,
    orderRowsMap,
    selectedOrderIds,
    selectedOrderMap,
    startStageOptionMap,
    startDeliveryDraftKey,
    startMaterials,
    recalcStartGroup,
  ]);

  const columns = useMemo<ColumnsType<ProductionOrderRecord>>(
    () => [
      {
        title: 'سفارش تولید',
        dataIndex: 'name',
        key: 'name',
        render: (value: string, record: ProductionOrderRecord) => (
          <div className="flex flex-col">
            <span className="font-semibold">{value || '-'}</span>
            <span className="text-xs text-gray-500">{record.system_code || '-'}</span>
          </div>
        ),
      },
      {
        title: 'BOM',
        dataIndex: 'bom_name',
        key: 'bom_name',
        width: 260,
        render: (_value: string, record: ProductionOrderRecord) => (
          <div className="flex flex-col">
            <span className="font-medium">{record.bom_name || '-'}</span>
            <span className="text-xs text-gray-500">{record.bom_system_code || '-'}</span>
          </div>
        ),
      },
      {
        title: 'خطوط تولید',
        dataIndex: 'production_line_count',
        key: 'production_line_count',
        width: 160,
        render: (_value: number, record: ProductionOrderRecord) => (
          <div className="text-xs leading-5">
            <div>تعداد خط: <span className="font-semibold">{toPersianNumber(toNumber(record.production_line_count || 0))}</span></div>
            <div>جمع تولید: <span className="font-semibold">{toPersianNumber(toNumber(record.production_line_qty || 0))}</span></div>
          </div>
        ),
      },
      {
        title: 'وضعیت',
        dataIndex: 'status',
        key: 'status',
        width: 140,
        render: (value: string) => getStatusTag(value),
      },
      {
        title: 'تعداد',
        dataIndex: 'quantity',
        key: 'quantity',
        width: 120,
        render: (value: number) => toPersianNumber(toNumber(value)),
      },
    ],
    []
  );

  const setupOrders = useMemo(() => {
    const rows = new Map(availableOrders.map(row => [row.id, row]));
    selectedOrderRows.forEach(row => rows.set(row.id, row));
    return Array.from(rows.values());
  }, [availableOrders, selectedOrderRows]);

  const bomFilterOptions = useMemo(() => {
    const map = new Map<string, { label: string; value: string }>();
    setupOrders.forEach((order) => {
      const bomId = String(order?.bom_id || '').trim();
      if (!bomId) return;
      if (map.has(bomId)) return;
      const bomLabel = String(order?.bom_name || '').trim();
      const bomCode = String(order?.bom_system_code || '').trim();
      const label = bomCode ? `${bomLabel || 'BOM'} (${bomCode})` : (bomLabel || 'شناسنامه بدون عنوان');
      map.set(bomId, { value: bomId, label });
    });
    return Array.from(map.values());
  }, [setupOrders]);

  const filteredAvailableOrders = useMemo(() => {
    if (!setupBomFilter) return setupOrders;
    return setupOrders.filter((row) => String(row?.bom_id || '') === setupBomFilter);
  }, [setupOrders, setupBomFilter]);

  const renderSetupStep = () => (
    <div className="h-full min-h-0 flex flex-col gap-4">
      {canEditGroup && groupStatus !== 'completed' && <Card className="rounded-2xl">
        <Button block type="primary" icon={<PlusOutlined />} onClick={() => setNewOrderOpen(true)}>ساخت سفارش تازه: انتخاب شناسنامه و تعداد</Button>
        <p className="text-sm mt-3 mb-0">برای سفارش جدید، شناسنامه و تعداد محصول را مشخص کنید. سفارش ذخیره‌شده خودکار به فهرست انتخاب‌شده اضافه می‌شود؛ سپس مرحله اول را ذخیره کنید.</p>
      </Card>}
      {newOrderOpen && <SmartForm module={MODULES.production_orders} visible onCancel={() => setNewOrderOpen(false)}
        title="سفارش جدید از شناسنامه" onCreated={(record) => {
          const ids = [...new Set([...selectedOrderIds, String(record.id)])];
          changeSelection(ids);
          if (!groupName.trim()) setGroupName(String(record.name || 'سفارش تولید'));
          void loadSelectableOrders();
        }} />}
      <Card className="rounded-2xl">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div>
            <div className="text-xs text-gray-500 mb-1">
              عنوان سفارش گروهی <span className="text-red-600">*</span>
            </div>
            <Input
              value={groupName}
              onChange={(event) => setGroupName(event.target.value)}
              disabled={!canEditGroup || groupStatus === 'completed'}
              placeholder="مثال: سفارش گروهی هفته سوم"
            />
          </div>
          <div className="flex items-end gap-2">
            <Button
              type="primary"
              icon={<SaveOutlined />}
              onClick={() => void handleSaveSetup()}
              loading={isSavingSetup}
              disabled={!canEditGroup || groupStatus === 'completed'}
              className="bg-leather-600 hover:!bg-leather-500 border-none"
            >
              ذخیره مرحله اول
            </Button>
            <Button icon={<ReloadOutlined />} onClick={() => void refreshAll()}>
              بروزرسانی
            </Button>
          </div>
        </div>
      </Card>

      <Card className="rounded-2xl flex-1 min-h-0" title="انتخاب سفارش‌های تولید (فقط وضعیت در انتظار)">
        <div className="mb-3 flex flex-col md:flex-row md:items-center gap-2">
          <span className="text-xs text-gray-500">فیلتر بر اساس BOM:</span>
          <Select
            allowClear
            value={setupBomFilter || undefined}
            onChange={(value) => setSetupBomFilter(value || null)}
            options={bomFilterOptions}
            placeholder="همه BOMها"
            showSearch
            optionFilterProp="label"
            className="w-full md:w-[360px]"
            getPopupContainer={() => document.body}
          />
        </div>
        <ResizableTable<ProductionOrderRecord>
          rowKey="id"
          loading={setupLoading}
          dataSource={filteredAvailableOrders}
          columns={columns}
          size="small"
          className="custom-erp-table"
          pagination={{ pageSize: 8, showSizeChanger: false }}
          scroll={{ x: true, y: 360 }}
          rowSelection={{
            selectedRowKeys: selectedOrderIds,
            onChange: (keys: React.Key[]) => changeSelection(keys.map((key) => String(key))),
            getCheckboxProps: (record: ProductionOrderRecord) => ({
              disabled: String(record.status || '') !== 'pending' && !selectedOrderIds.includes(String(record.id)),
            }),
          }}
        />
      </Card>
    </div>
  );

  const renderMaterialsStep = () => (
    <div className="space-y-4">
      {new URLSearchParams(location.search).get('companion') === '1' && <section className="worker-card" aria-label="تعداد تولید سفارش‌ها">
        <h2>چند محصول تولید می‌کنید؟</h2>
        {selectedOrderRows.map(order => <label key={order.id} className="worker-line" style={{display:'grid',gap:8}}>
          {order.name} {order.system_code}
          <InputNumber aria-label={`تعداد تولید ${order.name}`} inputMode="numeric" parser={toUnitQuantityNumber} min={1} precision={0} value={orderQuantityMap[order.id] ?? order.quantity}
            disabled={!canEditGroup || groupStatus === 'completed'} style={{width:'100%'}}
            onChange={value => syncGroupOrderQuantityState(order.id,Number(value || 0))}/>
        </label>)}
        <Button block type="primary" loading={isSavingQuantities} disabled={!canEditGroup || groupStatus === 'completed'} onClick={()=>void handleSaveQuantities()}>ذخیره تعداد تولید</Button>
      </section>}
      <div className="rounded-xl border border-[#d6e5db] bg-[#f7fbf8] px-4 py-3 text-sm text-[#17372a]">
        انتخاب کنید که برای هر دسته بندی، از چه محصولی استفاده شود؟
        <div className="text-xs text-[#1f4534] mt-1">برای ثبت تغییرات ردیف باز، از میانبر Ctrl+Enter استفاده کنید.</div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="primary"
          icon={<SaveOutlined />}
          onClick={() => void handleSaveRows()}
          loading={isSavingRows}
          disabled={!canEditGroup || groupStatus === 'completed' || !selectedOrderRows.length}
          className="bg-leather-600 hover:!bg-leather-500 border-none"
        >
          ذخیره قطعات سفارش‌ها
        </Button>
      </div>
      {materialsStepLoading ? (
        <div className="rounded-xl border border-gray-200 bg-white p-8 flex items-center justify-center">
          <Spin />
        </div>
      ) : !selectedOrderRows.length || !gridBlock ? (
        <Empty description="سفارشی برای نمایش قطعات انتخاب نشده است." />
      ) : (
        selectedOrderRows.map((order) => (
          <Card key={order.id} className="rounded-2xl overflow-hidden p-0">
            <div className="bg-white border-b border-gray-200 px-3 py-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold">نام سفارش تولید:</span>
                <span className="font-semibold">{order.name || '-'}</span>
                {order.system_code ? <Tag color="default">{order.system_code}</Tag> : null}
              </div>
              <Button
                type="text"
                size="small"
                className="!text-gray-700 hover:!text-gray-900"
                icon={
                  <RightOutlined
                    className={`transition-transform ${
                      isOrderPanelExpanded('materials', order.id) ? 'rotate-90' : ''
                    }`}
                  />
                }
                onClick={() =>
                  setOrderPanelExpanded('materials', order.id, !isOrderPanelExpanded('materials', order.id))
                }
              />
            </div>
            {isOrderPanelExpanded('materials', order.id) ? (
              <div className="p-3">
                {!materialOrderLoaded[order.id] ? (
                  <div className="py-8 flex items-center justify-center">
                    <Spin />
                  </div>
                ) : (
                  <GridTable
                    block={gridBlock}
                    initialData={orderRowsMap[order.id] || []}
                    moduleId="production_orders"
                    mode="db"
                    recordId={order.id}
                    relationOptions={relationOptions}
                    dynamicOptions={dynamicOptions}
                    canEditModule={canEditGroup && groupStatus !== 'completed'}
                    canViewField={() => true}
                    orderQuantity={toNumber(orderQuantityMap[order.id])}
                    onSaveSuccess={(nextRows) => {
                      setOrderRowsMap((prev) => ({
                        ...prev,
                        [order.id]: normalizeGridRowsForWizard(nextRows),
                      }));
                    }}
                    registerSaveHandler={(handler) => registerMaterialSaveHandler(order.id, handler)}
                  />
                )}
              </div>
            ) : null}
          </Card>
        ))
      )}
    </div>
  );

  const renderLinesStep = () => (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button
          type="primary"
          icon={<SaveOutlined />}
          onClick={() => void handleSaveQuantities()}
          loading={isSavingQuantities}
          disabled={!canEditGroup || groupStatus === 'completed' || !selectedOrderRows.length}
          className="bg-leather-600 hover:!bg-leather-500 border-none"
        >
          ذخیره تعداد سفارش‌ها
        </Button>
      </div>
      {!selectedOrderRows.length ? (
        <Empty description="سفارشی برای چیدمان خط تولید انتخاب نشده است." />
      ) : (
        selectedOrderRows.map((order) => (
          <Card key={order.id} className="rounded-2xl overflow-hidden p-0">
            <div className="bg-white border-b border-gray-200 px-3 py-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold">نام سفارش تولید:</span>
                <span className="font-semibold">{order.name || '-'}</span>
                {order.system_code ? <Tag color="default">{order.system_code}</Tag> : null}
              </div>
              <Button
                type="text"
                size="small"
                className="!text-gray-700 hover:!text-gray-900"
                icon={
                  <RightOutlined
                    className={`transition-transform ${
                      isOrderPanelExpanded('lines', order.id) ? 'rotate-90' : ''
                    }`}
                  />
                }
                onClick={() => setOrderPanelExpanded('lines', order.id, !isOrderPanelExpanded('lines', order.id))}
              />
            </div>
            {isOrderPanelExpanded('lines', order.id) ? (
              <div className="p-3">
                <ProductionStagesField
                  recordId={order.id}
                  moduleId="production_orders"
                  compact
                  readOnly={!canEditGroup || groupStatus === 'completed'}
                  orderStatus={String(order.status || '')}
                  planMaterials={order?.grid_materials || []}
                  planQuantity={orderQuantityMap[order.id] ?? order.quantity}
                  draftStages={Array.isArray((order as any).production_stages_draft) ? (order as any).production_stages_draft : []}
                  onDraftStagesChange={(stages) => saveOrderDraftStages(order.id, stages)}
                  draftStagesPersistedByParent
                  onQuantityChange={(qty) => {
                    syncGroupOrderQuantityState(order.id, qty);
                  }}
                />
              </div>
            ) : null}
          </Card>
        ))
      )}
    </div>
  );

  const startFormsListRows = useMemo(() => {
    const batches = new Map<string, StartStageFormRow[]>();
    (startStageForms || []).forEach((form) => {
      // فرم‌های قدیمی که شناسهٔ گروهی ندارند، مستقل باقی می‌مانند.
      const batchId = String(form?.batchId || form?.id || '');
      batches.set(batchId, [...(batches.get(batchId) || []), form]);
    });

    return Array.from(batches.entries()).map(([batchId, forms]) => {
      const first = forms[0];
      const unitByProduct: Record<string, string> = {};
      forms.forEach((form) => {
        (Array.isArray(form?.groups) ? form.groups : []).forEach((group: any) => {
          const productId = resolveGroupProductId(group);
          if (!productId || unitByProduct[productId]) return;
          const unit = String(
            group?.deliveryRows?.find((row: any) => String(row?.mainUnit || row?.main_unit || '').trim())?.mainUnit
            || group?.deliveryRows?.find((row: any) => String(row?.mainUnit || row?.main_unit || '').trim())?.main_unit
            || group?.pieces?.find((piece: any) => String(piece?.mainUnit || piece?.main_unit || '').trim())?.mainUnit
            || group?.pieces?.find((piece: any) => String(piece?.mainUnit || piece?.main_unit || '').trim())?.main_unit
            || ''
          ).trim();
          if (unit) unitByProduct[productId] = unit;
        });
      });
      const totals = forms.reduce<Record<string, number>>((acc, form) => {
        Object.entries(form?.totalsByProduct || {}).forEach(([productId, qty]) => {
          acc[productId] = (acc[productId] || 0) + toNumber(qty);
        });
        return acc;
      }, {});
      const totalsByUnit = Object.entries(totals).reduce<Record<string, number>>((acc, [productId, qty]) => {
        const unit = unitByProduct[productId] || '';
        acc[unit] = (acc[unit] || 0) + toNumber(qty);
        return acc;
      }, {});
      const latest = forms.reduce<string | null>((result, form) => {
        const candidate = form.updatedAt || form.createdAt || null;
        if (!candidate) return result;
        return !result || new Date(candidate).getTime() > new Date(result).getTime() ? candidate : result;
      }, null);
      const deliveryTypes = Array.from(
        new Set(forms.flatMap((form) => (Array.isArray(form?.deliveryTypes) ? form.deliveryTypes : [])))
      );
      return {
        ...first,
        id: batchId,
        key: batchId,
        members: forms,
        destinationCount: forms.length,
        stageName: forms.map((form) => form.stageName).filter(Boolean).join('، '),
        giverConfirmed: forms.every((form) => form.giverConfirmed),
        receiverConfirmed: forms.every((form) => form.receiverConfirmed),
        updatedAt: latest,
        totalsByProduct: totals,
        totalsByUnit,
        deliveryTypes,
        productCount: Object.keys(totals).length,
        totalQty: Object.values(totals).reduce((sum, qty) => sum + toNumber(qty), 0),
      };
    });
  }, [startStageForms]);

  const startFormsColumns = useMemo<ColumnsType<any>>(
    () => [
      {
        title: 'سفارش تولید',
        dataIndex: 'orderTitle',
        key: 'orderTitle',
        width: 260,
        render: (value: string) => <span className="font-medium">{value || '-'}</span>,
      },
      {
        title: 'مرحله مقصد',
        dataIndex: 'stageName',
        key: 'stageName',
        width: 180,
      },
      {
        title: 'مرحله تحویل دهنده',
        dataIndex: 'sourceStageName',
        key: 'sourceStageName',
        width: 170,
      },
      {
        title: 'حالت تحویل',
        dataIndex: 'deliveryTypes',
        key: 'deliveryTypes',
        width: 150,
        render: (types: DeliveryType[] | undefined) => {
          const list = Array.isArray(types) && types.length > 0 ? types : [];
          if (!list.length) return <Tag>نامشخص</Tag>;
          return (
            <div className="flex flex-wrap gap-1">
              {list.includes('piece') ? <Tag color="purple">قطعه‌ای</Tag> : null}
              {list.includes('bulk') ? <Tag color="cyan">فله‌ای</Tag> : null}
            </div>
          );
        },
      },
      {
        title: 'جمع تحویل',
        dataIndex: 'totalQty',
        key: 'totalQty',
        width: 170,
        render: (value: number, record: any) => {
          const formatQty = (qty: number) => {
            const rounded = Math.round((toNumber(qty) + Number.EPSILON) * 10000) / 10000;
            return toPersianNumber(rounded.toLocaleString('en-US'));
          };
          const unitEntries = Object.entries(record?.totalsByUnit || {}).filter(([, sum]) => toNumber(sum) > 0);
          if (unitEntries.length > 0) {
            return (
              <span className="font-semibold text-[#17372a]">
                {unitEntries.map(([unit, sum]) => (unit ? `${formatQty(toNumber(sum))} ${unit}` : formatQty(toNumber(sum)))).join(' + ')}
              </span>
            );
          }
          return <span className="font-semibold text-[#17372a]">{formatQty(toNumber(value))}</span>;
        },
      },
      {
        title: 'تعداد محصولات',
        dataIndex: 'productCount',
        key: 'productCount',
        width: 120,
        render: (value: number) => toPersianNumber(toNumber(value)),
      },
      {
        title: 'تاریخ ثبت',
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        width: 180,
        render: (value: string, record: any) => formatDateTime(value || record?.createdAt),
      },
      {
        title: 'تایید',
        key: 'confirmation',
        width: 180,
        render: (_: any, record: any) => (
          <div className="flex items-center gap-1 flex-wrap">
            {(record?.members || [record]).map((member: any) => (
              <Button key={member.id} size="small" onClick={(event) => { event.stopPropagation(); void openStartFormEditor(member); }}>
                {member?.stageName || 'مرحله'}: {member?.giverConfirmed && member?.receiverConfirmed ? 'تکمیل' : 'در انتظار امضا'}
              </Button>
            ))}
          </div>
        ),
      },
    ],
    [openStartFormEditor]
  );

  const renderStartStep = () => (
    <Card className="rounded-2xl">
      {!startStepPreparing && startFormMode==='list' && groupStatus!=='completed' && selectedOrderIds.length>0 &&
        <OrderSupplyPanel orderIds={selectedOrderIds} orders={movesReadable?selectedOrderRows:[]}/>}
      <ProductionReceiptBoard orderIds={selectedOrderIds} refreshRef={refreshReceiptBoard} />
      <div className="space-y-4">
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-xs text-gray-600">
          تعداد سفارش انتخاب شده: <span className="font-semibold">{toPersianNumber(selectedOrderRows.length)}</span>
        </div>
        {startStepPreparing ? (
          <div className="py-8 flex items-center justify-center">
            <Spin />
          </div>
        ) : null}
        {!startStepPreparing && !selectedOrderRows.length ? (
          <Empty description="برای تحویل مواد اولیه، ابتدا سفارش تولید انتخاب کنید." />
        ) : null}
        {!startStepPreparing && selectedOrderRows.length > 0 && startFormMode === 'list' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-sm text-gray-700">
                لیست فرم‌های تحویل کالا (فقط فرم‌هایی که مرحله تحویل‌دهنده آن‌ها «شروع تولید» است)
              </div>
              <div className="flex items-center gap-2">
                <Button icon={<ReloadOutlined />} loading={startFormsLoading} onClick={() => {
                  void loadStartStageContext();
                  void refreshReceiptBoard.current?.();
                }}>
                  بروزرسانی
                </Button>
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => void openCreateStartForm()}
                  disabled={!canEditGroup || groupStatus === 'completed'}
                  className="bg-leather-600 hover:!bg-leather-500 border-none"
                >
                  افزودن فرم تحویل جدید
                </Button>
              </div>
            </div>
            <ResizableTable
              rowKey="id"
              size="small"
              loading={startFormsLoading}
              dataSource={startFormsListRows}
              columns={startFormsColumns}
              className="custom-erp-table"
              pagination={{ pageSize: 8, showSizeChanger: false }}
              locale={{ emptyText: 'هنوز فرم تحویل شروع تولید ثبت نشده است.' }}
              scroll={{ x: true }}
              rowClassName={(record: any) => Array.isArray(record?.members) && record.members.length > 1 ? '' : 'cursor-pointer'}
              onRow={(record: any) => ({
                onClick: () => {
                  const members = Array.isArray(record?.members) ? record.members : [record];
                  if (members.length === 1) void openStartFormEditor(members[0] as StartStageFormRow);
                },
              })}
            />
          </div>
        ) : null}
        {!startStepPreparing && selectedOrderRows.length > 0 && startFormMode === 'create' ? (
          <div className="space-y-3">
            <StartProductionModal
              inline
              open
              supplyOrderIds={selectedOrderIds}
              supplyOrders={movesReadable?selectedOrderRows:[]}
              loading={isStartingGroup}
              materials={startMaterials}
              orderName={groupName || 'سفارش گروهی'}
              sourceBundleOptionsByProduct={sourceBundleOptionsByProduct}
              destinationBundleOptions={destinationBundleOptions}
              productionShelfOptions={[]}
              productionStageOptions={startStageTaskOptions}
              productionTargetType="stage"
              readonlyUnitFields
              onCancel={() => {}}
              onStart={() => void handleConfirmStartGroup()}
              onToggleGroup={setStartMaterialCollapsed}
              onDeliveryTypeChange={changeDeliveryType}
              onAddAllBomPieces={addAllBomPiecesToStart}
              onDeliveryRowAdd={addDeliveryRow}
              onDeliveryRowsDelete={deleteDeliveryRows}
              onDeliveryRowsTransfer={transferDeliveryRows}
              onDeliveryRowFieldChange={updateDeliveryRowField}
              onDeliveryRowSourceBundleChange={updateDeliveryRowSourceBundle}
              onProductionShelfChange={() => {}}
              onProductionStageChange={setTargetStageTask}
              onConfirmGroup={onConfirmGroup}
            />
            <div className="flex items-center justify-end gap-2">
              <Button icon={<RightOutlined />} onClick={() => void backToStartFormsList()}>
                بازگشت به لیست فرم‌ها
              </Button>
              <Button icon={<ReloadOutlined />} onClick={() => void openCreateStartForm()}>
                بروزرسانی فرم تحویل
              </Button>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                onClick={() => void handleConfirmStartGroup()}
                loading={isStartingGroup}
                disabled={!startMaterials.length || !canEditGroup || groupStatus === 'completed'}
                className="bg-leather-600 hover:!bg-leather-500 border-none"
              >
                ثبت فرم تحویل
              </Button>
            </div>
          </div>
        ) : null}
        {startFormEditorOpen && <TaskHandoverModal
          open={startFormEditorOpen}
          legacy
          loading={startFormEditorLoading}
          locked
          taskName={startFormEditorTaskName}
          sourceStageName={startFormEditorSourceStageName}
          nextStageName={null}
          giverName={startFormEditorGiverName}
          receiverName={startFormEditorReceiverName}
          trafficType={startFormEditorTrafficType}
          trafficTypeEditable={false}
          sourceStageValue={null}
          sourceShelfId={null}
          destinationStageId={null}
          stageOptions={startFormEditorStageOptions}
          bundleOptionsByProduct={sourceBundleOptionsByProduct}
          destinationBundleOptions={destinationBundleOptions}
          centralSourceShelfOptions={[]}
          groups={startFormEditorGroups}
          shelfOptions={stageShelfOptions}
          targetShelfId={startFormEditorTargetShelfId}
          giverConfirmation={startFormEditorGiverConfirmation}
          receiverConfirmation={startFormEditorReceiverConfirmation}
          onCancel={closeStartFormEditor}
          onSave={closeStartFormEditor}
          onTrafficTypeChange={(nextType) => setStartFormEditorTrafficType(nextType)}
          onSourceStageChange={() => {}}
          onSourceShelfChange={() => {}}
          onDestinationStageChange={() => {}}
          onToggleGroup={(groupIndex, collapsed) => {
            setStartFormEditorGroups((prev) => {
              const next = [...prev];
              const group = next[groupIndex];
              if (!group) return prev;
              next[groupIndex] = { ...group, collapsed };
              return next;
            });
          }}
          onConfirmGroup={() => {}}
          onDeliveryRowAdd={() => {}}
          onDeliveryRowsDelete={() => {}}
          onDeliveryRowsTransfer={() => {}}
          onDeliveryRowFieldChange={() => {}}
          onTargetShelfChange={setStartFormEditorTargetShelfId}
          onTargetShelfScan={(shelfId) => setStartFormEditorTargetShelfId(shelfId)}
          onConfirmGiver={() => { void confirmStartFormSide('giver'); }}
          onConfirmReceiver={() => { void confirmStartFormSide('receiver'); }}
        />}
      </div>
    </Card>
  );

  const renderProgressStep = () => (
    <div className="space-y-4">
      {!selectedOrderRows.length ? (
        <Empty description="سفارشی برای پیگیری وجود ندارد." />
      ) : (
        selectedOrderRows.map((order) => (
          <Card key={order.id} className="rounded-2xl overflow-hidden p-0">
            <div className="bg-white border-b border-gray-200 px-3 py-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold">نام سفارش تولید:</span>
                <span className="font-semibold">{order.name || '-'}</span>
                {order.system_code ? <Tag color="default">{order.system_code}</Tag> : null}
              </div>
              <div className="flex items-center gap-2">
                {getStatusTag(order.status)}
                <Button onClick={() => navigate(`/production_orders/${order.id}`)}>نمایش سفارش</Button>
                <Button
                  type="text"
                  size="small"
                  className="!text-gray-700 hover:!text-gray-900"
                  icon={
                    <RightOutlined
                      className={`transition-transform ${
                        isOrderPanelExpanded('progress', order.id) ? 'rotate-90' : ''
                      }`}
                    />
                  }
                  onClick={() =>
                    setOrderPanelExpanded('progress', order.id, !isOrderPanelExpanded('progress', order.id))
                  }
                />
              </div>
            </div>
            {isOrderPanelExpanded('progress', order.id) ? (
              <div className="p-3">
                <ProductionStagesField
                  recordId={order.id}
                  moduleId="production_orders"
                  compact
                  readOnly={!canEditGroup || groupStatus === 'completed'}
                  orderStatus={order.status || null}
                  planMaterials={order?.grid_materials || []}
                  planQuantity={orderQuantityMap[order.id] ?? order.quantity}
                  draftStages={Array.isArray((order as any).production_stages_draft) ? (order as any).production_stages_draft : []}
                  onDraftStagesChange={(stages) => saveOrderDraftStages(order.id, stages)}
                  draftStagesPersistedByParent
                />
              </div>
            ) : null}
          </Card>
        ))
      )}
    </div>
  );

  const renderStepContent = () => {
    if (currentStep === 0) return renderSetupStep();
    if (currentStep === 1) return renderMaterialsStep();
    if (currentStep === 2) return renderLinesStep();
    if (currentStep === 3) return renderStartStep();
    return renderProgressStep();
  };

  if (loading) {
    return (
      <div className="h-[calc(100vh-96px)] flex items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div className="p-3 md:p-4 max-w-[1800px] mx-auto animate-fadeIn h-[calc(100vh-64px)] flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-black text-gray-800 dark:text-white m-0 flex items-center gap-2">
            <span className="w-2 h-8 bg-leather-500 rounded-full inline-block" />
            سفارش گروهی تولید
          </h1>
          <Badge
            count={selectedOrderIds.length}
            overflowCount={999}
            style={{ backgroundColor: '#f0f0f0', color: '#666', boxShadow: 'none' }}
          />
        </div>
        <div className="flex items-center gap-2">
          {getStatusTag(groupStatus)}
          <Button icon={<ReloadOutlined />} onClick={() => void refreshAll()}>
            بروزرسانی
          </Button>
          <Button onClick={() => navigate('/production_group_orders')}>بازگشت به لیست</Button>
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="flex min-w-max">
          {steps.map((step, index) => {
            const active = index === currentStep;
            const blocked = isChangingStep || (index > 0 && !groupId);
            const canClick = !blocked;
            return (
              <button
                key={step.key}
                type="button"
                onClick={() => {
                  if (!canClick) return;
                  void changeWizardStep(index);
                }}
                disabled={isChangingStep}
                className={`relative px-4 py-2 text-sm font-semibold transition-all border ${
                  active
                    ? 'bg-leather-600 text-white border-leather-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-leather-400'
                } ${blocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                style={{
                  clipPath:
                    index === 0
                      ? 'polygon(0 0, calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%, 0 100%)'
                      : 'polygon(14px 0, calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%, 14px 100%, 0 50%)',
                  marginLeft: index === 0 ? 0 : -8,
                  minWidth: 180,
                }}
              >
                {step.title}
              </button>
            );
          })}
        </div>
      </div>

      <div className="bg-white dark:bg-[#1a1a1a] rounded-[2rem] shadow-sm border border-gray-200 dark:border-gray-800 p-3 md:p-4 flex-1 overflow-auto">
        {renderStepContent()}
      </div>

      <details className="rounded-xl border border-green-200 bg-white p-3" dir="rtl">
        <summary className="cursor-pointer font-semibold">راهنمای این مرحله — برای توضیح بزنید</summary>
        <p className="mt-3 leading-8">{[
          'عنوان گروه را بنویسید، سفارش‌های تولید موردنظر را انتخاب کنید و ذخیره مرحله اول را بزنید. تا ذخیره گروه انجام نشود مراحل بعد باز نمی‌شوند.',
          'ابتدا تعداد محصول نهایی را وارد و ذخیره کنید. گروه ماده را باز کنید و ویرایش را بزنید؛ با دکمه اسکن QR ماده یا کالا، جنس را انتخاب کنید. سپس تغییرات مواد را ذخیره کنید.',
          'مسیر مراحل، مسئول هر مرحله و تعداد تولید را بررسی کنید. تعداد محصول نهایی با تعداد قطعات داخل هر محصول متفاوت است.',
          'فرم تحویل جدید بسازید. بسته برداشت را اسکن و مقدار واقعی تحویل را وارد کنید. پیش‌نویس موجودی را تغییر نمی‌دهد؛ ارسال توسط تحویل‌دهنده و دریافت توسط تحویل‌گیرنده تأیید می‌شود.',
          'پیشرفت و رسیدهای مراحل را بررسی کنید. پس از تأیید دریافت خروجی هر مرحله، کار به مسئول مرحله بعد می‌رسد.'
        ][currentStep]}</p>
        {!canEditGroup && <p>این حساب اجازه ویرایش سفارش را ندارد؛ ثبت سفارش فقط برای مدیر یا مسئول تولید فعال است.</p>}
      </details>

      <div className="flex items-center justify-between shrink-0">
        <Button
          icon={<RightOutlined />}
          onClick={() => void changeWizardStep(currentStep - 1)}
          disabled={currentStep === 0 || isChangingStep}
          loading={isChangingStep}
        >
          مرحله قبل
        </Button>
        <Button
          type="primary"
          icon={<LeftOutlined />}
          onClick={() => void changeWizardStep(currentStep + 1)}
          disabled={isChangingStep || currentStep >= steps.length - 1 || (currentStep === 0 && !groupId)}
          loading={isChangingStep}
          className="bg-leather-600 hover:!bg-leather-500 border-none"
        >
          مرحله بعد
        </Button>
      </div>

    </div>
  );
};

export default ProductionGroupOrderWizard;
