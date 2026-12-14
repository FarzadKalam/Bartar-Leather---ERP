import { snapshotBomStages } from '../utils/bomGroupRoutes';
import {insertInvoiceOnce} from '../utils/invoiceInsert';
import { calculateMaterialRow } from '../utils/materialRowCalculations';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { App, Form, Button, Spin, Divider, Select, Space, Checkbox, InputNumber } from 'antd';
import { UserOutlined, TeamOutlined } from '@ant-design/icons';
import { SaveOutlined, CloseOutlined } from '@ant-design/icons';
import { supabase } from '../supabaseClient';
import SmartFieldRenderer from './SmartFieldRenderer';
import UnitCalculatorButton from './production/UnitCalculatorButton';
import EditableTable from './EditableTable.tsx';
import GridTable from './GridTable';
import SummaryCard from './SummaryCard';
import { calculateSummary } from '../utils/calculations';
import { ModuleDefinition, FieldLocation, BlockType, LogicOperator, FieldType, SummaryCalculationType, ModuleField } from '../types';
import {
  getUnitQuantityConversion,
  toUnitQuantityNumber,
} from '../utils/unitQuantityConversion';
import { resolveUnitConversionWidthMm } from '../utils/unitConversions';
import { PRODUCTION_MESSAGES } from '../utils/productionMessages';
import ProductionStagesField from './ProductionStagesField';
import { normalizeInvoiceItemsForInventory, syncInvoiceInventoryOnSave } from '../utils/invoiceInventoryWorkflow';
import { syncCustomerLevelsByInvoiceCustomers } from '../utils/customerLeveling';
import { persistProductOpeningInventory } from '../utils/productOpeningInventory';
import { findDuplicateUniqueFields } from '../utils/fieldUniqueness';
import { getErrorMessage } from '../utils/errorHandling';
import ProductCatalogManager from './products/ProductCatalogManager';
import { persistProductCatalogData } from '../utils/productCatalogPersistence';
import {
  buildCatalogGroupPrefixedName,
  composeNameWithAutoSuffix,
  extractManualNamePrefix,
  resolveProductAttributeGroupLabel,
  shouldPrefixProductAttributeGroup,
  stripInternalFormFields,
} from '../utils/productCatalog';
import { fetchRelationOptions as fetchFullRelationOptions } from '../utils/relationOptions';

interface SmartFormProps {
  module: ModuleDefinition;
  visible: boolean;
  onCancel: () => void;
  onCreated?: (record: Record<string, any>) => void;
  onSave?: (values: any, meta?: { productInventory?: any[] }) => void;
  recordId?: string;
  title?: string;
  isBulkEdit?: boolean;
  initialValues?: Record<string, any>;
}

const AUTO_NAME_PREFIX_KEY = '__auto_name_prefix';

const SmartForm: React.FC<SmartFormProps> = ({ 
  module, visible, onCancel, onSave, onCreated, recordId, title, isBulkEdit = false,
  initialValues: initialValuesProp
}) => {
  const initialValues = useMemo(() => initialValuesProp ?? {}, [initialValuesProp]);
  const requireInventoryShelf = initialValuesProp?.__requireInventoryShelf === true;
  const [form] = Form.useForm();
  const { message, modal } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [formData, setFormData] = useState<any>({});
  const [unitWidthOverrideMm, setUnitWidthOverrideMm] = useState<number | null>(null);
  const [initialRecord, setInitialRecord] = useState<any>(null);
  const watchedValues = Form.useWatch([], form);
  
  const [relationOptions, setRelationOptions] = useState<Record<string, any[]>>({});
  const [dynamicOptions, setDynamicOptions] = useState<Record<string, any[]>>({});
  const [modulePermissions, setModulePermissions] = useState<{ view?: boolean; edit?: boolean; delete?: boolean }>({});
  const [fieldPermissions, setFieldPermissions] = useState<Record<string, boolean>>({});
  const isApplyingAutoProductNameRef = useRef(false);
  const invoiceCreateId=useRef(crypto.randomUUID());
  useEffect(()=>{if(visible)invoiceCreateId.current=crypto.randomUUID();},[visible]);
  const [assignees, setAssignees] = useState<{ users: any[]; roles: any[] }>({ users: [], roles: [] });
  const [lastAppliedBomId, setLastAppliedBomId] = useState<string | null>(null);
  const [lastAppliedParentProductId, setLastAppliedParentProductId] = useState<string | null>(null);
  const bomConfirmOpenRef = useRef<string | null>(null);
  const mergeRelationOptions = (fieldKey: string, incomingOptions: any[]) => {
    const normalizedFieldKey = String(fieldKey || '').trim();
    if (!normalizedFieldKey || !Array.isArray(incomingOptions) || incomingOptions.length === 0) return;

    setRelationOptions((currentOptions) => {
      const currentFieldOptions = Array.isArray(currentOptions[normalizedFieldKey]) ? currentOptions[normalizedFieldKey] : [];
      const seen = new Set<string>();
      const merged = [...currentFieldOptions, ...incomingOptions].filter((option: any) => {
        const key = String(option?.value ?? '').trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      if (
        currentFieldOptions.length === merged.length
        && currentFieldOptions.every((option: any, index: number) => option?.value === merged[index]?.value && option?.label === merged[index]?.label)
      ) {
        return currentOptions;
      }

      return {
        ...currentOptions,
        [normalizedFieldKey]: merged,
      };
    });
  };

  const normalizeStateFieldValue = (input: any): any => {
    if (input && typeof input === 'object' && 'target' in input) {
      const target = (input as any).target;
      if (target && typeof target === 'object') {
        if ('checked' in target) return !!target.checked;
        if ('value' in target) return target.value;
      }
    }
    return input;
  };

  const buildAssigneeCombo = (assigneeType?: string | null, assigneeId?: string | null) => {
    if (!assigneeType || !assigneeId) return null;
    return `${assigneeType}_${assigneeId}`;
  };

  const getMissingColumnName = (error: unknown, relationName: string) => {
    const messageText = getErrorMessage(error, '');
    if (!messageText) return null;
    const escapedRelation = relationName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`Column '([a-zA-Z0-9_]+)' of relation '${escapedRelation}' does not exist`, 'i'),
      new RegExp(`${escapedRelation}.*column.*([a-zA-Z0-9_]+).*does not exist`, 'i'),
    ];
    for (const pattern of patterns) {
      const match = messageText.match(pattern);
      if (match?.[1]) return match[1];
    }
    return null;
  };

  const omitMissingColumn = (payload: Record<string, any>, missingColumn: string | null) => {
    if (!missingColumn || !Object.prototype.hasOwnProperty.call(payload || {}, missingColumn)) {
      return payload;
    }
    const nextPayload = { ...payload };
    delete nextPayload[missingColumn];
    return nextPayload;
  };

  const parseAssigneeCombo = (val?: string | null) => {
    if (!val) return { assignee_type: null, assignee_id: null };
    const [type, id] = String(val).split('_');
    return { assignee_type: type || 'user', assignee_id: id || null };
  };
  
  const fetchAllRelationOptionsWrapper = async () => {
    await fetchRelationOptions();
    await loadDynamicOptions();
  };

  useEffect(() => {
    if (visible) {
      fetchAllRelationOptionsWrapper();
    }
  }, [visible, module.id]);

  useEffect(() => {
    if (visible) {
      if (recordId && !isBulkEdit) {
        // --- حالت ویرایش ---
        fetchRecord();
      } else {
        // --- حالت ایجاد رکورد جدید ---
        form.resetFields();
        setFormData({}); // اول خالی کن
        setLastAppliedBomId(null);
        setLastAppliedParentProductId(null);

        // 1. استخراج مقادیر پیش‌فرض از کانفیگ
        const defaults: Record<string, any> = {};
        module.fields.forEach(field => {
          if (field.defaultValue !== undefined) {
            defaults[field.key] = field.defaultValue;
          }
        });

        // 2. ترکیب با مقادیر اولیه ورودی (اولویت با ورودی‌هاست)
        const initialProps = initialValues || {};
        const assigneeCombo = buildAssigneeCombo(initialProps?.assignee_type, initialProps?.assignee_id);
        const finalValues = { ...defaults, ...initialProps, assignee_combo: assigneeCombo } as Record<string, any>;
        if (module.id === 'products') {
          finalValues[AUTO_NAME_PREFIX_KEY] = extractManualNamePrefix(
            finalValues?.name,
            buildAutoProductNameBase(finalValues),
          );
        }

        // 3. اعمال مقادیر اولیه بدون تاخیر (برای جلوگیری از flicker)
        setFormData(finalValues);
        form.setFieldsValue(finalValues);
      }
      
      // فراخوانی توابع کمکی
      fetchUserPermissions();
      fetchAssignees();
    }
  }, [visible, recordId, isBulkEdit, module, initialValues]);

  const fetchAssignees = async () => {
    try {
      const { data: users } = await supabase.from('profiles').select('id, full_name');
      const { data: roles } = await supabase.from('org_roles').select('id, title');
      setAssignees({ users: users || [], roles: roles || [] });
    } catch (e) {
      console.warn('Could not fetch assignees', e);
    }
  };

  const assigneeOptions = [
    { label: 'پرسنل', title: 'users', options: assignees.users.map(u => ({ label: u.full_name, value: `user_${u.id}`, emoji: <UserOutlined /> })) },
    { label: 'تیم‌ها', title: 'roles', options: assignees.roles.map(r => ({ label: r.title, value: `role_${r.id}`, emoji: <TeamOutlined /> })) }
  ];

  const fetchUserPermissions = async () => {
    try {
      const { data: authData } = await supabase.auth.getUser();
      const user = authData?.user;
      if (!user) return;

      const { data: profile } = await supabase
        .from('profiles')
        .select('role_id')
        .eq('id', user.id)
        .single();

      if (!profile?.role_id) return;

      const { data: role } = await supabase
        .from('org_roles')
        .select('permissions')
        .eq('id', profile.role_id)
        .single();

      const modulePerms = role?.permissions?.[module.id] || {};
      setModulePermissions({
        view: modulePerms.view,
        edit: modulePerms.edit,
        delete: modulePerms.delete,
      });
      setFieldPermissions(modulePerms.fields || {});
    } catch (err) {
      console.warn('Could not fetch permissions:', err);
    }
  };
  
  // --- 2. دریافت آپشن‌های ارتباطی (Relation) ---
  const fetchRelationOptions = async () => {
    const options: Record<string, any[]> = {};
    const requests: Array<Promise<void>> = [];

    module.fields.forEach((field) => {
      if (field.type !== FieldType.RELATION || !field.relationConfig) return;
      const relationKey = String(field.key || '').trim();
      if (!relationKey) return;
      const targetModule = field.relationConfig?.targetModule;
      if (!targetModule) return;
        requests.push((async () => {
        options[relationKey] = await fetchFullRelationOptions({
          targetModule,
          targetField: field.relationConfig?.targetField,
          relationKey,
          filter: (field.relationConfig as any)?.filter,
          limit: targetModule === 'product_bundles' ? 500 : 120,
        });
      })());
    });

    module.blocks?.forEach((block) => {
      block.tableColumns?.forEach((col: any) => {
        if (col.type !== FieldType.RELATION || !col.relationConfig) return;
        const key = `${block.id}_${col.key}`;
        const plainKey = String(col.key || '').trim();
        const targetModule = col.relationConfig?.targetModule;
        if (!targetModule || !plainKey) return;
        requests.push((async () => {
          options[key] = await fetchFullRelationOptions({
            targetModule,
            targetField: col.relationConfig?.targetField,
            relationKey: key,
            filter: (col.relationConfig as any)?.filter,
            limit: targetModule === 'product_bundles' ? 500 : 120,
          });
          if (!options[plainKey]) options[plainKey] = options[key];
        })());
      });
    });

    await Promise.all(requests);
    setRelationOptions(options);
  };

  // --- 3. دریافت آپشن‌های داینامیک ---
  const loadDynamicOptions = async () => {
    const newOptions: Record<string, any[]> = {};
    const categoriesToFetch = new Set<string>();

    // جمع‌آوری دسته‌ها از فیلدها و ستون‌های جدول
    module.fields.forEach(f => { if (f.dynamicOptionsCategory) categoriesToFetch.add(f.dynamicOptionsCategory); });
    module.blocks?.forEach(b => {
      b.tableColumns?.forEach((c: any) => { if (c.dynamicOptionsCategory) categoriesToFetch.add(c.dynamicOptionsCategory); });
    });

    const categories = Array.from(categoriesToFetch);
    if (categories.length > 0) {
      const { data } = await supabase
        .from('dynamic_options')
        .select('category, label, value, display_order')
        .in('category', categories)
        .eq('is_active', true)
        .order('display_order', { ascending: true });

      if (data) {
        data.forEach((item: any) => {
          const category = String(item.category || '').trim();
          if (!category) return;
          if (!newOptions[category]) newOptions[category] = [];
          newOptions[category].push({
            label: item.label,
            value: item.value,
          });
        });
      }
    }
    try {
      const { data: formulas } = await supabase
        .from('calculation_formulas')
        .select('id, name');
      if (formulas) {
        newOptions['calculation_formulas'] = formulas.map((f: any) => ({
          label: f.name,
          value: f.id,
        }));
      }
    } catch (err) {
      console.warn('Could not load calculation formulas', err);
    }
    setDynamicOptions(newOptions);
  };

  const getFieldValueLabel = (fieldKey: string, value: any) => {
    if (value === undefined || value === null) return '';
    const field = module.fields.find(f => f.key === fieldKey);
    if (!field) return String(value);

    const formatOptionLabel = (val: any) => {
      if (val === undefined || val === null) return '';
      let opt = field.options?.find((o: any) => o.value === val);
      if (opt) return opt.label;
      if (field.dynamicOptionsCategory) {
        opt = dynamicOptions[field.dynamicOptionsCategory]?.find((o: any) => o.value === val);
        if (opt) return opt.label;
      }
      if (field.type === FieldType.RELATION) {
        const rel = relationOptions[fieldKey]?.find((o: any) => o.value === val);
        if (rel) return rel.label;
      }
      return String(val);
    };

    if (Array.isArray(value)) {
      return value.map(v => formatOptionLabel(v)).filter(Boolean).join('، ');
    }
    return formatOptionLabel(value);
  };

  const buildAutoProductNameBase = (values: any) => {
    const parts: string[] = [];
    const addPart = (part?: string) => {
      if (!part) return;
      const trimmed = String(part).trim();
      if (trimmed) parts.push(trimmed);
    };

    const productType = values?.product_type;
    if (productType === 'raw') {
      addPart(getFieldValueLabel('category', values?.category));
      const category = values?.category;
      const specKeys = category === 'leather'
        ? ['leather_type', 'leather_colors', 'leather_width', 'leather_finish_1', 'leather_effect', 'leather_sort']
        : category === 'lining'
          ? ['lining_material', 'lining_type', 'lining_color', 'lining_width']
        : category === 'accessory'
            ? ['acc_material', 'accessory_type', 'accessory_width']
            : category === 'fitting'
              ? ['fitting_type', 'fitting_material', 'fitting_colors', 'fitting_size']
              : [];
      specKeys.forEach(key => addPart(getFieldValueLabel(key, values?.[key])));
    } else {
      addPart(getFieldValueLabel('product_category', values?.product_category));
      addPart(getFieldValueLabel('model_name', values?.model_name));
      if (values?.related_bom) {
        addPart(getFieldValueLabel('related_bom', values?.related_bom));
      }
    }
    addPart(getFieldValueLabel('brand_name', values?.brand_name));

    const baseName = parts.join(' ');
    if (!shouldPrefixProductAttributeGroup(values)) return baseName;
    return buildCatalogGroupPrefixedName(baseName, resolveProductAttributeGroupLabel(values, getFieldValueLabel));
  };

  const resolveProductAutoNamePrefix = (values: any) => {
    const explicitPrefix = values?.[AUTO_NAME_PREFIX_KEY];
    if (explicitPrefix !== undefined && explicitPrefix !== null) {
      return String(explicitPrefix || '').trim();
    }
    return extractManualNamePrefix(values?.name, buildAutoProductNameBase(values));
  };

  const buildAutoProductName = (values: any) => (
    composeNameWithAutoSuffix(resolveProductAutoNamePrefix(values), buildAutoProductNameBase(values))
  );

  const buildAutoProductionOrderName = (values: any) => {
    const parts: string[] = [];
    const addPart = (part?: string) => {
      if (!part) return;
      const trimmed = String(part).trim();
      if (trimmed) parts.push(trimmed);
    };
    const bomLabelRaw = getFieldValueLabel('bom_id', values?.bom_id);
    const bomLabelClean = String(bomLabelRaw || '').replace(/\s*\([^()]*\)\s*$/, '').trim();
    addPart(bomLabelClean);
    addPart(getFieldValueLabel('color', values?.color));
    return parts.join(' ');
  };

  // --- 4. دریافت رکورد (در حالت ویرایش) ---
  const fetchRecord = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.from(module.table).select('*').eq('id', recordId).single();
      if (error) throw error;
      if (data) {
        const normalizedRecord = module.id === 'invoices' && !data?.description && data?.terms_conditions
          ? { ...data, description: data.terms_conditions }
          : data;
        const assigneeCombo = buildAssigneeCombo(normalizedRecord?.assignee_type, normalizedRecord?.assignee_id);
        const nextValues = { ...normalizedRecord, assignee_combo: assigneeCombo } as Record<string, any>;
        if (module.id === 'products') {
          nextValues[AUTO_NAME_PREFIX_KEY] = extractManualNamePrefix(
            normalizedRecord?.name,
            buildAutoProductNameBase(normalizedRecord),
          );
        }
        form.setFieldsValue(nextValues);
        setFormData(nextValues);
        setInitialRecord(normalizedRecord);
        setLastAppliedParentProductId(String(normalizedRecord?.parent_product_id || '').trim() || null);
      }
    } catch (err: any) {
      message.error('خطا: ' + getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (module.id !== 'production_orders') return;
    const bomId = (watchedValues?.bom_id || formData?.bom_id) as string | undefined;
    if (!bomId || bomId === lastAppliedBomId) return;

    const applyBom = async () => {
      setLoading(true);
      try {
        const { data, error } = await supabase
          .from('production_boms')
          .select('name, grid_materials, product_category, model_name, production_stages_draft')
          .eq('id', bomId)
          .single();
        if (error) throw error;

        const payload = {
          grid_materials: data?.grid_materials || [],
          product_category: data?.product_category || null,
          model_name: data?.model_name || null,
          production_stages_draft: data?.production_stages_draft || [],
          name: data?.name || undefined,
        };

        form.setFieldsValue(payload);
        setFormData((prev: any) => ({ ...prev, ...payload, bom_id: bomId }));
        setLastAppliedBomId(bomId);
        message.success('اقلام BOM به سفارش تولید منتقل شد');
      } catch (err: any) {
        console.error(err);
        message.error('دریافت اقلام BOM ناموفق بود');
      } finally {
        setLoading(false);
      }
    };

    if (initialValuesProp?.__skipBomConfirm === true && !lastAppliedBomId) {
      applyBom();
      return;
    }

    if (bomConfirmOpenRef.current === bomId) return;
    bomConfirmOpenRef.current = bomId;

    modal.confirm({
      title: 'کپی از شناسنامه تولید',
      content: 'جداول سفارش تولید ریست شوند و مقادیر از روی BOM کپی شوند؟',
      okText: 'بله، کپی کن',
      cancelText: 'خیر',
      onOk: async () => {
        await applyBom();
        bomConfirmOpenRef.current = null;
      },
      onCancel: () => {
        setLastAppliedBomId(bomId);
        bomConfirmOpenRef.current = null;
      },
    });
  }, [module.id, watchedValues?.bom_id, lastAppliedBomId, initialValuesProp]);

  useEffect(() => {
    if (module.id !== 'products') return;
    const currentValues = watchedValues || formData;
    if (!currentValues?.auto_name_enabled) return;
    const manualPrefix = resolveProductAutoNamePrefix(currentValues);
    const nextName = buildAutoProductName(currentValues);
    if (!nextName || nextName === currentValues?.name) return;
    isApplyingAutoProductNameRef.current = true;
    form.setFieldValue('name', nextName);
    form.setFieldValue(AUTO_NAME_PREFIX_KEY, manualPrefix);
    setFormData((prev: any) => ({ ...prev, name: nextName, [AUTO_NAME_PREFIX_KEY]: manualPrefix }));
    Promise.resolve().then(() => {
      isApplyingAutoProductNameRef.current = false;
    });
  }, [module.id, watchedValues, relationOptions, dynamicOptions]);

  useEffect(() => {
    if (module.id !== 'products') return;
    const catalogRole = String(watchedValues?.catalog_role || formData?.catalog_role || '').trim();
    const parentProductId = String(watchedValues?.parent_product_id || formData?.parent_product_id || '').trim();
    if (catalogRole !== 'variant' || !parentProductId || parentProductId === lastAppliedParentProductId) return;

    const applyParentProduct = async () => {
      setLoading(true);
      try {
        const { data, error } = await supabase
          .from('products')
          .select('product_type, category, product_category, model_name, sewing_type, warranty_months, after_sales_service_months, brand_name, main_unit, sub_unit, main_unit_price, sub_unit_price, buy_price, sub_buy_price, sell_price, related_bom, image_url, leather_width, lining_width, accessory_width, lining_material, lining_type, acc_material, accessory_type, fitting_type')
          .eq('id', parentProductId)
          .single();
        if (error) throw error;

        const payload = {
          product_type: data?.product_type || null,
          category: data?.category || null,
          product_category: data?.product_category || null,
          model_name: data?.model_name || null,
          sewing_type: data?.sewing_type || null,
          warranty_months: data?.warranty_months ?? null,
          after_sales_service_months: data?.after_sales_service_months ?? null,
          brand_name: data?.brand_name || null,
          main_unit: data?.main_unit || null,
          sub_unit: data?.sub_unit || null,
          main_unit_price: data?.main_unit_price ?? null,
          sub_unit_price: data?.sub_unit_price ?? null,
          buy_price: data?.buy_price ?? null,
          sub_buy_price: data?.sub_buy_price ?? null,
          sell_price: data?.sell_price ?? null,
          related_bom: data?.related_bom || null,
          image_url: data?.image_url || null,
          leather_width: data?.leather_width || null,
          lining_width: data?.lining_width || null,
          accessory_width: data?.accessory_width || null,
          lining_material: data?.lining_material || null,
          lining_type: data?.lining_type || null,
          acc_material: data?.acc_material || null,
          accessory_type: data?.accessory_type || null,
          fitting_type: data?.fitting_type || null,
        };

        form.setFieldsValue(payload);
        setFormData((prev: any) => ({ ...prev, ...payload, parent_product_id: parentProductId }));
        setLastAppliedParentProductId(parentProductId);
      } catch (error) {
        console.warn('Could not apply parent product values', error);
      } finally {
        setLoading(false);
      }
    };

    void applyParentProduct();
  }, [form, formData?.catalog_role, formData?.parent_product_id, lastAppliedParentProductId, module.id, watchedValues?.catalog_role, watchedValues?.parent_product_id]);

  useEffect(() => {
    if (module.id !== 'production_orders') return;
    const currentValues = watchedValues || formData;
    if (!currentValues?.auto_name_enabled) return;
    const nextName = buildAutoProductionOrderName(currentValues);
    if (!nextName || nextName === currentValues?.name) return;
    form.setFieldValue('name', nextName);
    setFormData((prev: any) => ({ ...prev, name: nextName }));
  }, [module.id, watchedValues, relationOptions, dynamicOptions]);

  const normalizeNumericInput = (raw: any) => {
    if (raw === null || raw === undefined) return '';
    return String(raw)
      .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
      .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
      .replace(/[\u066C\u060C]/g, ',')
      .replace(/\s+/g, '')
      .replace(/,/g, '');
  };

  const toSafeNumber = (raw: any) => {
    const normalized = normalizeNumericInput(raw);
    if (!normalized || normalized === '-' || normalized === '.' || normalized === '-.') return 0;
    const parsed = parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const normalizeProductInventoryRows = (rows: any[], sourceValues?: any) => {
    const formValues = form.getFieldsValue();
    const mainUnit = String(sourceValues?.main_unit ?? formValues?.main_unit ?? formData?.main_unit ?? '').trim();
    const subUnit = String(sourceValues?.sub_unit ?? formValues?.sub_unit ?? formData?.sub_unit ?? '').trim();
    return (Array.isArray(rows) ? rows : []).map((row: any) => {
      const rawStock = toSafeNumber(row?.stock ?? row?.main_quantity ?? row?.quantity ?? 0);
      const subStock = toSafeNumber(row?.sub_stock);
      const stock = rawStock;
      return {
        ...row,
        main_unit: mainUnit || row?.main_unit || null,
        sub_unit: subUnit || row?.sub_unit || null,
        stock,
        sub_stock: Number.isFinite(subStock) ? subStock : 0,
      };
    });
  };

  const normalizeInvoiceRowsForSave = (rows: any[]) => normalizeInvoiceItemsForInventory(rows);

  const normalizeFieldForBulkEdit = (field: ModuleField) => {
    if (!isBulkEdit) return field;
    return {
      ...field,
      validation: field.validation ? { ...field.validation, required: false } : { required: false },
    } as ModuleField;
  };

  const applyFormUnitConversionResult = (targetQtyKey: string, converted: number, nextWidthMm?: number) => {
    const valuesPatch: Record<string, any> = { [targetQtyKey]: converted };
    if (nextWidthMm) {
      setUnitWidthOverrideMm(nextWidthMm);
      const categoryVal = String((form.getFieldValue('category') ?? formData?.category) || '').trim();
      const widthKey = categoryVal === 'lining' || categoryVal === 'آستر'
        ? 'lining_width'
        : (categoryVal === 'accessory' || categoryVal === 'خرجکار' ? 'accessory_width' : 'leather_width');
      if (module.fields.some((f) => f.key === widthKey) && !toUnitQuantityNumber(form.getFieldValue(widthKey) ?? formData?.[widthKey])) {
        valuesPatch[widthKey] = nextWidthMm;
      }
    }
    form.setFieldsValue(valuesPatch);
    setFormData((prev: any) => ({
      ...prev,
      ...valuesPatch,
    }));
  };

  const hydrateStockTransferProductUnits = async (productId: any) => {
    if (module.id !== 'stock_transfers') return null;
    if (!productId) return { main_unit: null, sub_unit: null };
    try {
      const { data, error } = await supabase
        .from('products')
        .select('main_unit, sub_unit, category, leather_width, lining_width, accessory_width, main_unit_price, sub_unit_price')
        .eq('id', productId)
        .single();
      if (error) throw error;
      return {
        main_unit: data?.main_unit || null,
        sub_unit: data?.sub_unit || null,
        category: data?.category || null,
        leather_width: data?.leather_width || null,
        lining_width: data?.lining_width || null,
        accessory_width: data?.accessory_width || null,
        main_unit_price: data?.main_unit_price ?? null,
        sub_unit_price: data?.sub_unit_price ?? null,
      };
    } catch (err) {
      console.warn('Could not load stock transfer product units', err);
      return null;
    }
  };

  const handleSmartFieldValueChange = async (field: ModuleField, val: any, isReadOnly = false) => {
    if (isReadOnly) return;
    const normalizedValue = normalizeStateFieldValue(val);
    form.setFieldValue(field.key, normalizedValue);
    setFormData((prev: any) => ({
      ...prev,
      [field.key]: normalizedValue,
    }));

    if (module.id === 'stock_transfers' && field.key === 'product_id') {
      const unitPatch = await hydrateStockTransferProductUnits(normalizedValue);
      if (unitPatch) {
        form.setFieldsValue(unitPatch);
        setFormData((prev: any) => ({ ...prev, ...unitPatch }));
      }
    }
  };

  useEffect(() => {
    if (module.id !== 'stock_transfers') return;
    const productId = (watchedValues as any)?.product_id || formData?.product_id;
    if (!productId) return;
    if (formData?.main_unit && formData?.sub_unit) return;

    let cancelled = false;
    const loadUnits = async () => {
      const unitPatch = await hydrateStockTransferProductUnits(productId);
      if (cancelled || !unitPatch) return;
      const hasChanged =
        unitPatch.main_unit !== (formData?.main_unit || null)
        || unitPatch.sub_unit !== (formData?.sub_unit || null);
      if (!hasChanged) return;
      form.setFieldsValue(unitPatch);
      setFormData((prev: any) => ({ ...prev, ...unitPatch }));
    };
    void loadUnits();

    return () => {
      cancelled = true;
    };
  }, [module.id, (watchedValues as any)?.product_id, formData?.product_id, formData?.main_unit, formData?.sub_unit]);

  // --- تابع کمکی: دریافت دیتای خلاصه (Summary) ---
  const getSummaryData = (currentData: any) => {
      const summaryBlock = module.blocks?.find(b => b.summaryConfig);
      if (summaryBlock) {
          return calculateSummary(currentData, module.blocks || [], summaryBlock.summaryConfig);
      }
      // اگر کانفیگ نبود ولی جدول داشتیم، پیش‌فرض جمع بزن (برای BOM)
      if (module.blocks?.some(b => b.type === BlockType.TABLE)) {
          return calculateSummary(currentData, module.blocks || [], {});
      }
      return null;
  };

  // --- ذخیره نهایی ---
  const handleFinish = async (values: any) => {
    setLoading(true);
    try {
      const blockValues = (module.blocks || []).reduce((acc: Record<string, any>, block: any) => {
        if (formData?.[block.id] !== undefined) {
          acc[block.id] = formData[block.id];
        }
        return acc;
      }, {});
      values = { ...blockValues, ...values };
      if (module.id === 'production_orders' && !recordId) {
        values = { ...formData, ...values };
      }
      if (module.id === 'products') {
        values = {
          ...values,
          __product_attributes: formData?.__product_attributes ?? values?.__product_attributes ?? [],
          __product_global_attributes: formData?.__product_global_attributes ?? values?.__product_global_attributes ?? [],
          __product_variations: formData?.__product_variations ?? values?.__product_variations ?? [],
        };
      }
      const assigneeCombo = values?.assignee_combo ?? formData?.assignee_combo;
      if (assigneeCombo) {
        const { assignee_id, assignee_type } = parseAssigneeCombo(assigneeCombo);
        values.assignee_id = assignee_id;
        values.assignee_type = assignee_type;
      } else {
        if (formData?.assignee_id && !values?.assignee_id) {
          values.assignee_id = formData.assignee_id;
        }
        if (formData?.assignee_type && !values?.assignee_type) {
          values.assignee_type = formData.assignee_type;
        }
      }
      if (values?.assignee_combo !== undefined) {
        delete values.assignee_combo;
      }
      let productInventoryRows = Array.isArray(values?.product_inventory) ? values.product_inventory : [];
      if (module.id === 'products') {
        productInventoryRows = normalizeProductInventoryRows(productInventoryRows, values);
      }
      if ((module.id === 'invoices' || module.id === 'purchase_invoices') && Array.isArray(values?.invoiceItems)) {
        values.invoiceItems = normalizeInvoiceRowsForSave(values.invoiceItems);
      }
      if (module.id === 'products') {
        const hasNegative = productInventoryRows.some((row: any) => toSafeNumber(row?.stock) < 0);
        if (hasNegative) {
          message.error('موجودی اولیه نمی‌تواند منفی باشد.');
          setLoading(false);
          return;
        }
        const missingShelf = productInventoryRows.some((row: any) => (toSafeNumber(row?.stock) > 0) && !row?.shelf_id);
        if (missingShelf) {
          message.error(requireInventoryShelf ? PRODUCTION_MESSAGES.requireInventoryShelf : 'برای ثبت موجودی اولیه، انتخاب قفسه نگهداری الزامی است.');
          setLoading(false);
          return;
        }
      }

      if (values?.__requireInventoryShelf !== undefined) {
        delete values.__requireInventoryShelf;
      }
      if (values?.__skipBomConfirm !== undefined) {
        delete values.__skipBomConfirm;
      }
      if (module.fields?.some((field: any) => field.type === FieldType.TAGS) && values?.tags !== undefined) {
        delete values.tags;
      }
      if (module.id === 'stock_transfers') {
        delete values.main_unit;
        delete values.sub_unit;
      }
      if (module.id === 'invoices') {
        const invoiceDescription = typeof values.description === 'string' ? values.description.trim() : '';
        values.terms_conditions = invoiceDescription || null;
        delete values.description;
      }

      if (module.id === 'products' && values.auto_name_enabled) {
        if (values[AUTO_NAME_PREFIX_KEY] === undefined && formData?.[AUTO_NAME_PREFIX_KEY] !== undefined) {
          values[AUTO_NAME_PREFIX_KEY] = formData[AUTO_NAME_PREFIX_KEY];
        }
        const nextName = buildAutoProductName(values);
        if (nextName) {
          values.name = nextName;
        }
      }
      if (module.id === 'production_orders' && values.auto_name_enabled) {
        const nextName = buildAutoProductionOrderName(values);
        if (nextName) {
          values.name = nextName;
        }
      }
        if (module.id === 'products') {
          delete values.product_inventory;
        }
        if (module.id === 'product_bundles') {
          delete values.bundle_stock_movements;
        }
        if (module.id === 'shelves') {
          delete values.shelf_inventory;
          delete values.shelf_stock_movements;
          delete values.task_shelf_inventory;
        delete values.task_shelf_stock_movements;
      }
      if (module.id === 'production_orders') {
        if (values.grid_materials === undefined) {
          values.grid_materials = formData?.grid_materials || [];
        }
        values.grid_materials = values.grid_materials.map((row: any) =>
          calculateMaterialRow(row, Number(values.quantity ?? formData?.quantity) || 0));
        if (values.production_stages_draft === undefined) {
          values.production_stages_draft = formData?.production_stages_draft || [];
        }
      }
      if (module.id === 'production_boms') {
        if (values.production_stages_draft === undefined) {
          values.production_stages_draft = formData?.production_stages_draft || [];
        }
      }
      if ((module.id === 'production_orders' || module.id === 'production_boms') && Array.isArray(values.production_stages_draft)) {
        values.production_stages_draft = snapshotBomStages(values.production_stages_draft, values.grid_materials ?? formData?.grid_materials);
      }
      const summarySource = { ...formData, ...values };
      const summaryData = getSummaryData(summarySource);
      const summaryBlock = module.blocks?.find(b => b.summaryConfig);

      // تزریق مقادیر محاسباتی به دیتای ارسالی
      if (summaryData && summaryBlock?.summaryConfig?.fieldMapping) {
          const mapping = summaryBlock.summaryConfig.fieldMapping;
          if (mapping.total && summaryData.total !== undefined) values[mapping.total] = summaryData.total;
          if (mapping.received && summaryData.received !== undefined) values[mapping.received] = summaryData.received;
          if (mapping.remaining && summaryData.remaining !== undefined) values[mapping.remaining] = summaryData.remaining;
        } else if (summaryData && (module.id === 'products' || module.id === 'production_boms' || module.id === 'production_orders')) {
          values['production_cost'] = summaryData.total;
      }

      const duplicateFields = await findDuplicateUniqueFields({
        moduleId: module.id,
        fields: module.fields,
        values,
        recordId,
      });
      if (duplicateFields.length > 0) {
        form.setFields(
          duplicateFields.map((item) => ({
            name: item.fieldKey,
            errors: [item.message],
          }))
        );
        setLoading(false);
        return;
      }

      if(!recordId&&['invoices','purchase_invoices'].includes(module.id))values.id=invoiceCreateId.current;
      const sanitizedValues = stripInternalFormFields(values);
      const persistenceValues = module.id === 'products' ? values : sanitizedValues;

      if (onSave) {
        await onSave(persistenceValues, { productInventory: productInventoryRows });
      } else {
        const { data: authData } = await supabase.auth.getUser();
        const userId = authData?.user?.id || null;

        if (recordId) {
          if (module.id === 'products') {
            await persistProductCatalogData({
              supabase: supabase as any,
              recordId,
              previousRecord: initialRecord,
              userId,
              values: persistenceValues,
            });
          } else {
            const { error: updateError } = await supabase.from(module.table).update(sanitizedValues).eq('id', recordId);
            if (updateError) {
              const missingColumn = getMissingColumnName(updateError, module.table);
              const fallbackPayload = omitMissingColumn(sanitizedValues, missingColumn);
              if (fallbackPayload === sanitizedValues) throw updateError;
              const { error: retryUpdateError } = await supabase.from(module.table).update(fallbackPayload).eq('id', recordId);
              if (retryUpdateError) throw retryUpdateError;
            }
          }

          if (module.id === 'invoices' || module.id === 'purchase_invoices') {
            await syncInvoiceInventoryOnSave({
              supabase: supabase as any,
              moduleId: module.id,
              recordId,
              previousStatus: initialRecord?.status ?? null,
              nextStatus: sanitizedValues?.status ?? initialRecord?.status ?? null,
              previousInvoiceItems: initialRecord?.invoiceItems ?? [],
              nextInvoiceItems: sanitizedValues?.invoiceItems ?? initialRecord?.invoiceItems ?? [],
              userId,
            });
             if (module.id === 'invoices') {
               await syncCustomerLevelsByInvoiceCustomers({
                 supabase: supabase as any,
                 customerIds: [initialRecord?.customer_id, sanitizedValues?.customer_id],
               });
             }
           }

          const changes: any[] = [];
          const compareKeys = new Set<string>(
            [...Object.keys(sanitizedValues || {}), ...Object.keys(initialRecord || {})]
              .filter((key) => !String(key).startsWith('__'))
          );
          compareKeys.forEach((key) => {
            const before = initialRecord?.[key];
            const after = sanitizedValues?.[key];
            const beforeStr = JSON.stringify(before ?? null);
            const afterStr = JSON.stringify(after ?? null);
            if (beforeStr !== afterStr) {
              const fieldLabel = module.fields.find(f => f.key === key)?.labels?.fa || key;
              changes.push({
                module_id: module.id,
                record_id: recordId,
                action: 'update',
                field_name: key,
                field_label: fieldLabel,
                old_value: before ?? null,
                new_value: after ?? null,
                user_id: userId,
                 record_title: sanitizedValues?.name || sanitizedValues?.title || sanitizedValues?.system_code || null,
               });
             }
           });

          if (changes.length > 0) {
            try {
              const { error } = await supabase.from('changelogs').insert(changes);
              if (error) throw error;
            } catch (err) {
              console.warn('Changelog insert failed:', err);
            }
          }
        } else {
          let inserted: any = null;
          if (module.id === 'products') {
            const persisted = await persistProductCatalogData({
              supabase: supabase as any,
              userId,
              values: persistenceValues,
            });
            const { data: insertedProduct, error: insertedError } = await supabase
              .from(module.table)
              .select('id, main_unit, sub_unit')
              .eq('id', persisted.id)
              .single();
            if (insertedError) throw insertedError;
            inserted = insertedProduct;
          } else {
            const insertSelect = module.id === 'products' ? 'id, main_unit, sub_unit' : 'id';
            let insertPayload = values;
            const isInvoice = ['invoices', 'purchase_invoices'].includes(module.id);
            let { data: insertedRow, error } = isInvoice
              ? await insertInvoiceOnce(supabase, module.table, insertPayload)
              : await supabase
              .from(module.table)
              .insert(insertPayload)
              .select(insertSelect)
              .single();
            if (error) {
              const missingColumn = getMissingColumnName(error, module.table);
              const fallbackPayload = omitMissingColumn(insertPayload, missingColumn);
              if (fallbackPayload !== insertPayload) {
                insertPayload = fallbackPayload;
                const retryResult = isInvoice
                  ? await insertInvoiceOnce(supabase, module.table, insertPayload)
                  : await supabase
                  .from(module.table)
                  .insert(insertPayload)
                  .select(insertSelect)
                  .single();
                insertedRow = retryResult.data;
                error = retryResult.error;
              }
            }
            if (error) throw error;
            inserted = insertedRow;
          }

          if (inserted?.id) {
            if (module.id === 'products') {
              await persistProductOpeningInventory({
                supabase: supabase as any,
                productId: String(inserted.id),
                productMainUnit: (inserted as any)?.main_unit ?? values?.main_unit ?? null,
                productSubUnit: (inserted as any)?.sub_unit ?? values?.sub_unit ?? null,
                rows: productInventoryRows,
                userId,
              });
            }
            if (module.id === 'invoices' || module.id === 'purchase_invoices') {
              await syncInvoiceInventoryOnSave({
                supabase: supabase as any,
                moduleId: module.id,
                recordId: inserted.id,
                previousStatus: null,
                nextStatus: sanitizedValues?.status ?? null,
                previousInvoiceItems: [],
                nextInvoiceItems: sanitizedValues?.invoiceItems ?? [],
                userId,
              });
              if (module.id === 'invoices') {
                await syncCustomerLevelsByInvoiceCustomers({
                  supabase: supabase as any,
                  customerIds: [sanitizedValues?.customer_id],
                });
              }
            }
            if (module.id === 'production_orders') {
              const { error: lineError } = await supabase.from('production_lines').insert({
                production_order_id: inserted.id, line_no: 1, quantity: Number(sanitizedValues.quantity) || 0,
              });
              if (lineError) throw lineError;
              const postPayload: any = {};
              if (sanitizedValues?.grid_materials !== undefined) postPayload.grid_materials = sanitizedValues.grid_materials;
              if (sanitizedValues?.production_stages_draft !== undefined) postPayload.production_stages_draft = sanitizedValues.production_stages_draft;
              if (Object.keys(postPayload).length > 0) {
                await supabase.from(module.table).update(postPayload).eq('id', inserted.id);
              }
            }
            try {
              const { error } = await supabase.from('changelogs').insert([
                {
                   module_id: module.id,
                   record_id: inserted.id,
                   action: 'create',
                   user_id: userId,
                   record_title: sanitizedValues?.name || sanitizedValues?.title || sanitizedValues?.system_code || null,
                 },
               ]);
              if (error) throw error;
            } catch (err) {
              console.warn('Changelog insert failed:', err);
            }
            onCreated?.({...sanitizedValues, ...inserted});
          }
        }

        message.success('ثبت شد');
        onCancel();
      }
    } catch (err: any) { message.error(getErrorMessage(err)); } finally { setLoading(false); }
  };

  const handleValuesChange = (changedValues: any, allValues: any) => {
    const cleanedValues = Object.fromEntries(
      Object.entries(allValues || {}).filter(([, value]) => value !== undefined)
    );
    if (
      module.id === 'products'
      && Object.prototype.hasOwnProperty.call(changedValues || {}, 'name')
      && !isApplyingAutoProductNameRef.current
    ) {
      cleanedValues[AUTO_NAME_PREFIX_KEY] = extractManualNamePrefix(
        String(cleanedValues.name || ''),
        buildAutoProductNameBase(cleanedValues),
      );
      form.setFieldValue(AUTO_NAME_PREFIX_KEY, cleanedValues[AUTO_NAME_PREFIX_KEY]);
    }
    if (
      module.id === 'products' &&
      (Object.prototype.hasOwnProperty.call(changedValues || {}, 'main_unit')
        || Object.prototype.hasOwnProperty.call(changedValues || {}, 'sub_unit'))
    ) {
      const normalizedRows = normalizeProductInventoryRows(
        Array.isArray(allValues?.product_inventory) ? allValues.product_inventory : (formData?.product_inventory || []),
        allValues
      );
      form.setFieldValue('product_inventory', normalizedRows);
      cleanedValues.product_inventory = normalizedRows;
    }
    setFormData((prev: any) => ({ ...prev, ...cleanedValues }));
  };
  const checkVisibility = (logicOrRule: any, values?: any) => {
    if (!logicOrRule) return true;
    
    // پشتیبانی هم از آبجکت logic (که visibleIf دارد) و هم از خود قانون شرط
    const rule = logicOrRule.visibleIf || logicOrRule;
    
    // اگر قانون معتبری نبود، نمایش بده
    if (!rule || !rule.field) return true;

    const { field, operator, value } = rule;
    const resolvedValues = values || watchedValues || formData;
    const fieldValue = resolvedValues?.[field];

    // اگر فیلد مرجع هنوز مقدار نگرفته، برای شرط‌های "مخالف" آن را مخفی کن
    if (fieldValue === undefined || fieldValue === null) {
         if (operator === LogicOperator.NOT_EQUALS) return false;
    }

    switch (operator) {
      case LogicOperator.EQUALS:
        return fieldValue === value;
      case LogicOperator.NOT_EQUALS:
        return fieldValue !== value;
      case LogicOperator.CONTAINS:
        return Array.isArray(fieldValue) ? fieldValue.includes(value) : false;
      case LogicOperator.GREATER_THAN:
        return Number(fieldValue) > Number(value);
      case LogicOperator.LESS_THAN:
        return Number(fieldValue) < Number(value);
      default:
        return true;
    }
  };

  const canEditModule = modulePermissions.edit !== false;
  const canViewField = (fieldKey: string) => {
    if (Object.prototype.hasOwnProperty.call(fieldPermissions, fieldKey)) {
      return fieldPermissions[fieldKey] !== false;
    }
    return true;
  };
  const formActionButtons = (module.actionButtons || []).filter(b => b.placement === 'form');
  const sortedBlocks = [...(module.blocks || [])].sort((a, b) => a.order - b.order);
  const [quantityEditorTarget, setQuantityEditorTarget] = useState<HTMLDivElement | null>(null);
  const headerFields = module.fields
      .filter(f => f.location === FieldLocation.HEADER)
      .filter(f => canViewField(f.key))
      .filter(f => f.key !== 'assignee_id' && f.key !== 'assignee_type')
      .filter(f => f.nature !== 'system') // 👈 این خط را اینجا هم اضافه کنید
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  // محاسبه دیتا برای نمایش در لحظه (رندر)
  const currentValues = { ...(watchedValues || {}), ...(formData || {}) };
  const currentSummaryData = getSummaryData(currentValues);
  const summaryConfigObj = module.blocks?.find(b => b.summaryConfig)?.summaryConfig;

  const handleFormAction = (actionId: string) => {
    if (actionId === 'auto_name' && module.id === 'products') {
      let enableAuto = !!form.getFieldValue('auto_name_enabled');
      modal.confirm({
        title: 'نامگذاری خودکار محصول',
        content: (
          <div className="space-y-3">
            <div>نام محصول براساس مشخصات فعلی ساخته شود؟</div>
            <Checkbox defaultChecked={enableAuto} onChange={(e) => { enableAuto = e.target.checked; }}>
              بروزرسانی خودکار هنگام تغییر مشخصات
            </Checkbox>
          </div>
        ),
        okText: 'اعمال',
        cancelText: 'انصراف',
        onOk: () => {
          const currentValues = form.getFieldsValue();
          const manualPrefix = resolveProductAutoNamePrefix(currentValues);
          const nextName = buildAutoProductName({ ...currentValues, auto_name_enabled: enableAuto });
          if (!nextName) {
            message.warning('اطلاعات کافی برای نامگذاری وجود ندارد');
            return;
          }
          form.setFieldValue('auto_name_enabled', enableAuto);
          form.setFieldValue(AUTO_NAME_PREFIX_KEY, manualPrefix);
          form.setFieldValue('name', nextName);
          setFormData({ ...currentValues, name: nextName, auto_name_enabled: enableAuto, [AUTO_NAME_PREFIX_KEY]: manualPrefix });
          message.success('نام محصول بروزرسانی شد');
        }
      });
      return;
    }
    if (actionId === 'auto_name' && module.id === 'production_orders') {
      let enableAuto = !!form.getFieldValue('auto_name_enabled');
      modal.confirm({
        title: 'نامگذاری خودکار سفارش تولید',
        content: (
          <div className="space-y-3">
            <div>نام سفارش براساس شناسنامه تولید و رنگ ساخته شود؟</div>
            <Checkbox defaultChecked={enableAuto} onChange={(e) => { enableAuto = e.target.checked; }}>
              بروزرسانی خودکار هنگام تغییر مقادیر
            </Checkbox>
          </div>
        ),
        okText: 'اعمال',
        cancelText: 'انصراف',
        onOk: () => {
          const currentValues = form.getFieldsValue();
          const nextName = buildAutoProductionOrderName({ ...currentValues, auto_name_enabled: enableAuto });
          if (!nextName) {
            message.warning('اطلاعات کافی برای نامگذاری وجود ندارد');
            return;
          }
          form.setFieldValue('auto_name_enabled', enableAuto);
          form.setFieldValue('name', nextName);
          setFormData({ ...currentValues, name: nextName, auto_name_enabled: enableAuto });
          message.success('نام سفارش تولید بروزرسانی شد');
        }
      });
      return;
    }
    message.info('این عملیات هنوز پیاده‌سازی نشده است');
  };

  return (
    <div className="smart-form-overlay fixed inset-0 bg-black/50 z-[1300] flex items-center justify-center p-3 md:p-4 backdrop-blur-sm animate-fadeIn">
      <div className="bg-white dark:bg-[#1e1e1e] w-full max-w-5xl max-h-[90dvh] md:max-h-[90vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        
        {/* Header */}
        <div className="flex justify-between items-center p-4 border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-white/5">
          <div className="flex items-center gap-3 flex-wrap">
            <h2 className="text-lg md:text-xl font-black text-gray-800 dark:text-white m-0 flex items-center gap-2">
              <span className="w-2 h-7 md:h-8 bg-leather-500 rounded-full inline-block"></span>
              {title || (recordId ? `ویرایش ${module.titles.fa}` : `افزودن ${module.titles.fa} جدید`)}
            </h2>
            {formActionButtons.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                {formActionButtons.map(btn => (
                  <Button
                    key={btn.id}
                    type={btn.variant === 'primary' ? 'primary' : 'default'}
                    className={btn.variant === 'primary' ? 'bg-leather-600 hover:!bg-leather-500 border-none' : ''}
                    onClick={() => handleFormAction(btn.id)}
                  >
                    {btn.label}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <Button shape="circle" icon={<CloseOutlined />} onClick={onCancel} className="border-none hover:bg-red-50 hover:text-red-500" />
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 md:p-6 custom-scrollbar scrollbar-wide" style={{ position: 'relative', zIndex: 0 }}>
          {loading && !isBulkEdit ? (
            <div className="h-full flex items-center justify-center"><Spin size="large" /></div>
          ) : (
            <Form form={form} layout="vertical" onFinish={handleFinish} onValuesChange={handleValuesChange} initialValues={formData}>
              <Form.Item name={AUTO_NAME_PREFIX_KEY} hidden>
                <input />
              </Form.Item>

              {module.id === 'production_orders' && canViewField('quantity') && (
                recordId ? <div ref={setQuantityEditorTarget} /> :
                <section className="mb-5 rounded-2xl border border-green-200 bg-green-50 p-4">
                  <Form.Item name="quantity" label="تعداد محصولی که می‌خواهید تولید کنید" rules={[{ required: true }]} initialValue={1}>
                    <InputNumber min={1} precision={0} inputMode="numeric" parser={toUnitQuantityNumber} style={{width:'100%'}} disabled={!canEditModule} />
                  </Form.Item>
                  <p className="text-xs m-0">این تعداد برای کل سفارش است؛ تعداد قطعات شناسنامه مربوط به یک محصول است.</p>
                </section>
              )}
              {(canViewField('assignee_id')) && (
                <div className="mb-6">
                  <div className="flex items-center justify-between sm:justify-start bg-gray-50 dark:bg-white/5 border border-gray-100 dark:border-gray-700 rounded-lg sm:rounded-full pl-2 sm:pl-1 pr-3 py-1 gap-1 sm:gap-2">
                    <span className="text-xs text-gray-400 shrink-0">مسئول:</span>
                    <Form.Item name="assignee_combo" noStyle>
                      <Select
                        variant="borderless"
                        placeholder="انتخاب کنید"
                        className="min-w-[180px] font-bold text-gray-700 dark:text-gray-300"
                        styles={{ popup: { root: { minWidth: 200, zIndex: 4000 } } }}
                        options={assigneeOptions}
                        optionRender={(option) => (
                          <Space>
                            <span role="img" aria-label={option.data.label}>{(option.data as any).emoji}</span>
                            {option.data.label}
                          </Space>
                        )}
                        disabled={!canEditModule}
                        getPopupContainer={() => document.body}
                        onChange={(val) => {
                          const { assignee_id, assignee_type } = parseAssigneeCombo(String(val));
                          form.setFieldValue('assignee_id', assignee_id);
                          form.setFieldValue('assignee_type', assignee_type);
                          setFormData((prev: any) => ({
                            ...prev,
                            assignee_combo: val,
                            assignee_id,
                            assignee_type
                          }));
                        }}
                      />
                    </Form.Item>
                  </div>
                </div>
              )}

              {/* Header Fields */}
              {headerFields.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 mb-5 bg-gray-50 dark:bg-white/5 p-3 md:p-4 rounded-2xl border border-gray-100 dark:border-gray-800">
                    {headerFields.map(field => {
                       if (field.logic && !checkVisibility(field.logic, currentValues)) return null;
                       let options = field.options; 
                       if (field.dynamicOptionsCategory) options = dynamicOptions[field.dynamicOptionsCategory];
                       if (field.type === FieldType.RELATION) options = relationOptions[field.key];
                       const resolvedField = normalizeFieldForBulkEdit(field as ModuleField);
                       const conversion = getUnitQuantityConversion(field.key, {
                         availableKeys: module.fields.map((item) => String(item.key || '')),
                       });
                       const canShowConversion = canEditModule !== false && !!conversion;
                       return (
                          <div key={field.key} className={field.type === FieldType.IMAGE ? 'row-span-2' : ''}>
                            <div className="flex items-start gap-1">
                              <div className="flex-1 min-w-0">
                              <SmartFieldRenderer 
                                field={resolvedField} 
                                value={formData[field.key]} 
                                onChange={(val) => {
                                  void handleSmartFieldValueChange(resolvedField, val);
                                }}
                              forceEditMode={true}
                              options={options}
                            moduleId={module.id}
                            recordId={recordId}
                            allValues={{ ...formData, ...currentValues }}
                            onOptionsUpdate={loadDynamicOptions}
                            onRelationOptionsUpdate={mergeRelationOptions}
                          />
                              </div>
                              {conversion && canShowConversion && !(resolvedField as any).readonly && (() => {
                                const mergedValues = { ...formData, ...currentValues };
                                return (
                                  <div className="mt-8">
                                    <UnitCalculatorButton
                                      sourceQty={toUnitQuantityNumber(mergedValues?.[conversion.sourceQtyKey])}
                                      pairedQty={toUnitQuantityNumber(mergedValues?.[conversion.targetQtyKey])}
                                      sourceUnit={String(mergedValues?.[conversion.sourceUnitKey] || '')}
                                      targetUnit={String(mergedValues?.[conversion.targetUnitKey] || '')}
                                      direction={conversion.direction}
                                      kind={conversion.kind}
                                      record={mergedValues}
                                      widthMm={unitWidthOverrideMm ?? resolveUnitConversionWidthMm({ record: mergedValues })}
                                      title={conversion.title}
                                      className="px-2 text-xs"
                                      onConvert={(converted, nextWidthMm) => {
                                        applyFormUnitConversionResult(conversion.targetQtyKey, converted, nextWidthMm);
                                      }}
                                      onReverseConvert={(converted, nextWidthMm) => {
                                        applyFormUnitConversionResult(conversion.sourceQtyKey, converted, nextWidthMm);
                                      }}
                                    />
                                  </div>
                                );
                              })()}
                            </div>
                        </div>
                     );
                  })}
                </div>
              )}

              {(module.id === 'production_orders' || module.id === 'production_boms') && !(!recordId && module.id === 'production_orders') && (
                <div className="mb-6 bg-white dark:bg-[#1e1e1e] p-4 md:p-6 rounded-3xl border border-gray-100 dark:border-gray-800 shadow-sm">
                  <h3 className="text-sm md:text-lg font-bold mb-4 text-gray-700 dark:text-gray-200 flex items-center gap-2">
                    <span className="w-1 h-6 bg-leather-500 rounded-full inline-block"></span>
                    مراحل تولید
                  </h3>
                  <ProductionStagesField
                    recordId={recordId}
                    moduleId={module.id}
                    readOnly={!canEditModule}
                    compact={true}
                    orderStatus={module.id === 'production_orders' ? (currentValues as any)?.status : null}
                    planMaterials={(currentValues as any)?.grid_materials || []}
                    planQuantity={(currentValues as any)?.quantity}
                    quantityEditorTarget={quantityEditorTarget}
                    onQuantityChange={(quantity) => {
                      form.setFieldValue('quantity', quantity);
                      setFormData((previous: any) => previous.quantity === quantity ? previous : { ...previous, quantity });
                    }}
                    draftStages={(currentValues as any)?.production_stages_draft || []}
                    draftStagesPersistedByParent
                    onDraftStagesChange={(stages) => {
                      const next = { ...currentValues, ...form.getFieldsValue(), production_stages_draft: stages };
                      form.setFieldValue('production_stages_draft', stages);
                      setFormData(next);
                    }}
                    showWageSummary={module.id === 'production_orders'}
                  />
                </div>
              )}

              {/* Blocks */}
              {sortedBlocks.map(block => {
                if (block.visibleIf && !checkVisibility(block.visibleIf, currentValues)) return null;
                if (canViewField(String(block.id)) === false) return null;
                if (module.id === 'products' && block.id === 'product_catalog_manager') {
                  if (String((currentValues as any)?.catalog_role || '') !== 'parent') return null;
                  return (
                    <ProductCatalogManager
                      key={block.id}
                      productId={recordId}
                      product={currentValues || {}}
                      productFields={module.fields}
                      dynamicOptions={dynamicOptions}
                      relationOptions={relationOptions}
                      mode="edit"
                      canEdit={canEditModule}
                      checkVisibility={checkVisibility}
                      onProductPatch={(patch) => {
                        form.setFieldsValue(patch);
                        setFormData((prev: any) => ({ ...prev, ...patch }));
                      }}
                      onChange={(payload) => {
                        const nextFormData = {
                          ...formData,
                          __product_attributes: payload.attributes,
                          __product_global_attributes: payload.globalAttributes,
                          __product_variations: payload.variations,
                        };
                        setFormData(nextFormData);
                        form.setFieldValue('__product_attributes', payload.attributes);
                        form.setFieldValue('__product_global_attributes', payload.globalAttributes);
                        form.setFieldValue('__product_variations', payload.variations);
                      }}
                    />
                  );
                }
                if (module.id === 'products' && block.id === 'product_stock_movements') return null;
                if (module.id === 'products' && block.id === 'product_inventory' && !!recordId) return null;
                if (module.id === 'products' && block.id === 'product_inventory' && (currentValues as any)?.catalog_role === 'parent') return null;
                if (
                  module.id === 'products'
                  && (currentValues as any)?.catalog_role === 'parent'
                  && (currentValues as any)?.product_type !== 'raw'
                  && ['leatherSpec', 'liningSpec', 'kharjkarSpec', 'yaraghSpec'].includes(String(block.id))
                ) return null;
                if (module.id === 'product_bundles' && block.id === 'bundle_stock_movements') return null;
                if (module.id === 'shelves' && block.id === 'shelf_stock_movements') return null;
                if (module.id === 'tasks' && block.id === 'task_shelf_stock_movements') return null;

                if (module.id === 'production_orders' && !recordId && block.type === BlockType.GRID_TABLE) {
                  return null;
                }

                if (block.type === BlockType.FIELD_GROUP || block.type === BlockType.DEFAULT) {
                  const blockFields = module.fields
                    .filter(f => f.blockId === block.id)
                    .filter(f => f.nature !== 'system') // 👈 این خط اضافه شد: حذف کامل فیلدهای سیستمی از گرید
                    .filter(f => canViewField(f.key))
                    .filter(f => f.key !== 'assignee_id' && f.key !== 'assignee_type')
                    .filter(f => !(module.id === 'products' && (currentValues as any)?.catalog_role === 'parent' && (
                      String(f.key) === 'category'
                        ? (currentValues as any)?.product_type !== 'raw'
                        : ['waste_rate', 'buy_price', 'sub_buy_price', 'sell_price'].includes(String(f.key))
                    )))
                    .sort((a, b) => (a.order || 0) - (b.order || 0));

                  return (
                    <div key={block.id} className="mb-6 animate-slideUp">
                      <Divider orientation="left" className="!border-leather-200 !text-leather-600 !font-bold !text-sm">
                        {block.icon && <i className={`mr-2 ${block.icon}`}></i>}
                        {block.titles.fa}
                      </Divider>
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {blockFields.map(field => {
                            if (field.logic && !checkVisibility(field.logic, currentValues)) return null;
                             let fieldValue = formData[field.key];
                             let isReadOnly = false;
                             // فیلدهای خلاصه اگر محاسبه شده باشند
                             if (currentSummaryData && summaryConfigObj?.calculationType === SummaryCalculationType.INVOICE_FINANCIALS) {                               // لاجیک نمایشی فیلدهای خلاصه
                             }
                             let options = field.options;
                             if (field.dynamicOptionsCategory) options = dynamicOptions[field.dynamicOptionsCategory];
                             if (field.type === FieldType.RELATION) options = relationOptions[field.key];
                            const resolvedField = normalizeFieldForBulkEdit(field as ModuleField);
                            const conversion = getUnitQuantityConversion(field.key, {
                              availableKeys: module.fields.map((item) => String(item.key || '')),
                            });
                            const canShowConversion = !isReadOnly && !!conversion;
                            return (
                              <div key={field.key} className="flex items-start gap-1">
                                <div className="flex-1 min-w-0">
                                  <SmartFieldRenderer 
                                    field={resolvedField}
                                    value={fieldValue}
                                    recordId={recordId}
                                    onChange={(val) => {
                                      void handleSmartFieldValueChange(resolvedField, val, isReadOnly);
                                    }}
                                   forceEditMode={true} options={options}
                                   moduleId={module.id}
                                   allValues={{ ...formData, ...currentValues }}
                                   onOptionsUpdate={loadDynamicOptions}
                                   onRelationOptionsUpdate={mergeRelationOptions}
                                 />
                                </div>
                                {conversion && canShowConversion && !(resolvedField as any).readonly && (() => {
                                  const mergedValues = { ...formData, ...currentValues };
                                  return (
                                    <div className="mt-8">
                                      <UnitCalculatorButton
                                        sourceQty={toUnitQuantityNumber(mergedValues?.[conversion.sourceQtyKey])}
                                        pairedQty={toUnitQuantityNumber(mergedValues?.[conversion.targetQtyKey])}
                                        sourceUnit={String(mergedValues?.[conversion.sourceUnitKey] || '')}
                                        targetUnit={String(mergedValues?.[conversion.targetUnitKey] || '')}
                                        direction={conversion.direction}
                                        kind={conversion.kind}
                                        record={mergedValues}
                                        widthMm={unitWidthOverrideMm ?? resolveUnitConversionWidthMm({ record: mergedValues })}
                                        title={conversion.title}
                                        className="px-2 text-xs"
                                        onConvert={(converted, nextWidthMm) => {
                                          applyFormUnitConversionResult(conversion.targetQtyKey, converted, nextWidthMm);
                                        }}
                                        onReverseConvert={(converted, nextWidthMm) => {
                                          applyFormUnitConversionResult(conversion.sourceQtyKey, converted, nextWidthMm);
                                        }}
                                      />
                                    </div>
                                  );
                                })()}
                              </div>
                           );
                        })}
                      </div>
                      {block.tableColumns && (
                        <div className="mt-6">
                          <EditableTable
                            block={module.id === 'products' && block.id === 'product_inventory'
                              ? {
                                  ...block,
                                  tableColumns: (block.tableColumns || []).map((col: any) => {
                                    if (col.key === 'stock' || col.key === 'sub_stock') return { ...col, readonly: false };
                                     if (col.key === 'main_unit' || col.key === 'sub_unit') {
                                       return {
                                         ...col,
                                         defaultValue: formData?.[col.key] ?? col.defaultValue,
                                       };
                                     }
                                    return col;
                                  }),
                                }
                              : block}
                            initialData={formData[block.id] || []}
                            mode="local"
                            moduleId={module.id}
                            relationOptions={relationOptions}
                            dynamicOptions={dynamicOptions}
                            canEditModule={canEditModule}
                            canViewField={(fieldKey) =>
                              canViewField(`${block.id}.${fieldKey}`) && canViewField(fieldKey)
                            }
                            readOnly={module.id === 'products' && block.id === 'product_inventory' && !!recordId}
                            onChange={(newData: any[]) => {
                              const normalizedData = module.id === 'products' && block.id === 'product_inventory'
                                ? normalizeProductInventoryRows(newData, form.getFieldsValue())
                                : newData;
                              const newFormData = { ...formData, [block.id]: normalizedData };
                              setFormData(newFormData);
                              form.setFieldValue(block.id, normalizedData);
                            }}
                          />
                        </div>
                      )}
                    </div>
                  );
                }

                if (block.type === BlockType.GRID_TABLE) {
                  return (
                    <div key={block.id} className="mb-6 p-1 border border-dashed border-gray-300 rounded-3xl">
                      {module.id === 'production_orders' && <div role="note" className="p-3 text-sm text-green-900 bg-green-50 rounded-xl mb-2">
                        مواد را انتخاب کنید و در پایان «ذخیره تغییرات» پایین فرم را بزنید. انتخاب متریال تا آن زمان ذخیره نمی‌شود.
                      </div>}
                      <Form.Item name={block.id} noStyle>
                        <GridTable
                          block={block}
                          initialData={formData[block.id] || []}
                          mode="local"
                          orderQuantity={module.id === 'production_orders' ? Number(currentValues.quantity) || 0 : 0}
                          moduleId={module.id}
                          relationOptions={relationOptions}
                          dynamicOptions={dynamicOptions}
                          canEditModule={canEditModule}
                          canViewField={(fieldKey) =>
                            canViewField(`${block.id}.${fieldKey}`) && canViewField(fieldKey)
                          }
                          onChange={(newData: any[]) => {
                            const newFormData = { ...formData, [block.id]: newData };
                            setFormData(newFormData);
                            form.setFieldValue(block.id, newData);
                          }}
                        />
                      </Form.Item>
                    </div>
                  );
                }

                if (block.type === BlockType.TABLE) {
                      return (
                        <div key={block.id} className="mb-6 p-1 border border-dashed border-gray-300 rounded-3xl">
                            <Form.Item name={block.id} noStyle>
                                <EditableTable
                                    block={block}
                                    initialData={formData[block.id] || []}
                                    mode="local"
                                    moduleId={module.id}
                                    relationOptions={relationOptions}
                                    dynamicOptions={dynamicOptions}
                                  canEditModule={canEditModule}
                                  canViewField={(fieldKey) =>
                                    canViewField(`${block.id}.${fieldKey}`) && canViewField(fieldKey)
                                  }
                                    onChange={(newData: any[]) => {
                                        const newFormData = { ...formData, [block.id]: newData };
                                        setFormData(newFormData);
                                        form.setFieldValue(block.id, newData);
                                    }}
                                />
                            </Form.Item>
                        </div>
                      );
                  }

                return null;
              })}

              {/* --- نمایش فوتر هوشمند --- */}
              {currentSummaryData && summaryConfigObj?.calculationType === SummaryCalculationType.INVOICE_FINANCIALS && (
                  <SummaryCard 
                    type={summaryConfigObj?.calculationType || SummaryCalculationType.SUM_ALL_ROWS} 
                    data={currentSummaryData} 
                  />
              )}
            </Form>
          )}
        </div>

        <div className="p-3 md:p-4 border-t border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1e1e1e] flex justify-end gap-2">
          <Button size="middle" onClick={onCancel} className="rounded-xl">انصراف</Button>
          <Button size="middle" type="primary" onClick={() => form.submit()} loading={loading} disabled={!canEditModule} icon={<SaveOutlined />} className="rounded-xl bg-leather-600 hover:!bg-leather-500 shadow-lg shadow-leather-500/20">
            {recordId ? 'ذخیره تغییرات' : 'ثبت نهایی'}
          </Button>
        </div>

      </div>
    </div>
  );
};

export default SmartForm;
