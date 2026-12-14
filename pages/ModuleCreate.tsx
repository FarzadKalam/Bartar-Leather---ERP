import { useEffect, useState } from "react";
import { useForm } from "@refinedev/antd";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { MODULES } from "../moduleRegistry";
import SmartForm from "../components/SmartForm";
import { Button, Result, Spin } from "antd";
import { ArrowRightOutlined, SaveOutlined } from "@ant-design/icons";
import { supabase } from "../supabaseClient";
import { syncInvoiceInventoryOnSave } from "../utils/invoiceInventoryWorkflow";
import { runWorkflowsForEvent } from "../utils/workflowRuntime";
import { syncCustomerLevelsByInvoiceCustomers } from "../utils/customerLeveling";
import { attachTaskCompletionIfNeeded } from "../utils/taskCompletion";
import { persistProductOpeningInventory } from "../utils/productOpeningInventory";
import { persistProductCatalogData } from "../utils/productCatalogPersistence";
import {insertInvoiceOnce} from '../utils/invoiceInsert';

export const ModuleCreate = () => {
  const { moduleId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const companion = new URLSearchParams(location.search).get('companion') === '1';
  const moduleConfig = moduleId ? MODULES[moduleId] : null;
  const [permissionLoading, setPermissionLoading] = useState(true);
  const [canCreate, setCanCreate] = useState(true);

  const { formProps, saveButtonProps, form } = useForm({
    action: "create",
    resource: moduleId,
    redirect: "list",
    queryOptions: { enabled: false },
    warnWhenUnsavedChanges: true,
  });

  useEffect(() => {
    let active = true;
    const fetchCreatePermission = async () => {
      if (!moduleId) {
        if (active) setPermissionLoading(false);
        return;
      }
      try {
        const { data: authData } = await supabase.auth.getUser();
        const user = authData?.user;
        if (!user) {
          if (active) {
            // Do not hard-block create page on transient auth lookup issues.
            setCanCreate(true);
            setPermissionLoading(false);
          }
          return;
        }

        const { data: profile } = await supabase
          .from("profiles")
          .select("role_id")
          .eq("id", user.id)
          .maybeSingle();

        if (!profile?.role_id) {
          if (active) {
            setCanCreate(true);
            setPermissionLoading(false);
          }
          return;
        }

        const { data: role } = await supabase
          .from("org_roles")
          .select("permissions")
          .eq("id", profile.role_id)
          .maybeSingle();

        const modulePerms = role?.permissions?.[moduleId] || {};
        if (active) {
          setCanCreate(modulePerms.edit !== false);
          setPermissionLoading(false);
        }
      } catch {
        if (active) {
          setCanCreate(true);
          setPermissionLoading(false);
        }
      }
    };

    fetchCreatePermission();
    return () => {
      active = false;
    };
  }, [moduleId]);

  if (!moduleConfig) {
    return <Result status="404" title="ماژول یافت نشد" />;
  }

  if (permissionLoading) {
    return (
      <div className="p-8 flex items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }

  if (!canCreate) {
    return (
      <Result
        status="403"
        title="عدم دسترسی"
        subTitle="دسترسی ایجاد یا ویرایش برای این ماژول ندارید."
      />
    );
  }

  const isSubmitting = saveButtonProps.loading;

  return (
    <div className="p-4 md:p-6 max-w-[1200px] mx-auto animate-fadeIn">
      <div className="flex justify-between items-center mb-6">
        <div className="flex items-center gap-3">
          <Button
            icon={<ArrowRightOutlined />}
            onClick={() => navigate(-1)}
            type="text"
            className="text-gray-500"
          />
          <div>
            <h1 className="text-xl font-black text-gray-800 dark:text-white m-0">
              افزودن {moduleConfig.titles.fa}
            </h1>
          </div>
        </div>

        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={isSubmitting}
          onClick={() => form.submit()}
          className="bg-leather-600 hover:!bg-leather-500"
        >
          ذخیره
        </Button>
      </div>

      <div className="bg-white dark:bg-[#1a1a1a] rounded-[1.5rem] p-6 shadow-sm border border-gray-100 dark:border-gray-800">
        <SmartForm
          module={moduleConfig}
          visible={true}
          onCancel={() => navigate(-1)}
          onSave={async (values, meta) => {
            try {
              if (moduleId === "invoices" || moduleId === "purchase_invoices") {
                const { data: inserted, error } = await insertInvoiceOnce(supabase,moduleConfig.table,values);
                if (error) throw error;
                if (!inserted?.id) throw new Error("ثبت فاکتور ناموفق بود");

                const { data: authData } = await supabase.auth.getUser();
                const userId = authData?.user?.id || null;
                await syncInvoiceInventoryOnSave({
                  supabase: supabase as any,
                  moduleId,
                  recordId: inserted.id,
                  previousStatus: null,
                  nextStatus: values?.status ?? null,
                  previousInvoiceItems: [],
                  nextInvoiceItems: values?.invoiceItems ?? [],
                  userId,
                });
                if (moduleId === "invoices") {
                  await syncCustomerLevelsByInvoiceCustomers({
                    supabase: supabase as any,
                    customerIds: [inserted?.customer_id || values?.customer_id],
                  });
                }
                if (moduleId) {
                  await runWorkflowsForEvent({
                    moduleId,
                    event: "create",
                    currentRecord: inserted as Record<string, any>,
                  });
                }

                navigate(`/${moduleId}/${inserted.id}`);
                return;
              }

              if (moduleId === "products") {
                const { data: authData } = await supabase.auth.getUser();
                const userId = authData?.user?.id || null;
                const persisted = await persistProductCatalogData({
                  supabase: supabase as any,
                  userId,
                  values,
                });
                const { data: inserted, error } = await supabase
                  .from(moduleConfig.table)
                  .select("*")
                  .eq("id", persisted.id)
                  .single();
                if (error) throw error;
                if (!inserted?.id) throw new Error("ثبت محصول ناموفق بود");

                await persistProductOpeningInventory({
                  supabase: supabase as any,
                  productId: String(inserted.id),
                  productMainUnit: inserted?.main_unit ?? values?.main_unit ?? null,
                  productSubUnit: inserted?.sub_unit ?? values?.sub_unit ?? null,
                  rows: meta?.productInventory || [],
                  userId,
                });

                if (moduleId) {
                  await runWorkflowsForEvent({
                    moduleId,
                    event: "create",
                    currentRecord: inserted as Record<string, any>,
                  });
                }

                navigate(`/${moduleId}/${inserted.id}`);
                return;
              }

              const payload = moduleId === "tasks"
                ? attachTaskCompletionIfNeeded(values)
                : values;

              if (companion && moduleId === 'production_group_orders') {
                const {data: created, error} = await supabase.from(moduleConfig.table).insert(payload).select('id').single();
                if (error) throw error;
                await runWorkflowsForEvent({moduleId, event:'create', currentRecord:{...payload,id:created.id}});
                navigate(`/${moduleId}/${created.id}?companion=1&step=2`);
                return;
              }
              await formProps.onFinish?.(payload);
              if (moduleId) {
                await runWorkflowsForEvent({
                  moduleId,
                  event: "create",
                  currentRecord: payload as Record<string, any>,
                });
              }
            } catch (err: any) {
              throw err;
            }
          }}
        />
      </div>
    </div>
  );
};
