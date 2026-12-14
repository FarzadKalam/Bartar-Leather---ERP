// Check the deployed API using the same public credentials as the frontend.
const { VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY } = process.env;
if (!VITE_SUPABASE_URL || !VITE_SUPABASE_ANON_KEY) throw new Error('Missing Supabase configuration');
const headers = { apikey: VITE_SUPABASE_ANON_KEY };
if (VITE_SUPABASE_ANON_KEY.startsWith('eyJ')) headers.Authorization = 'Bearer ' + VITE_SUPABASE_ANON_KEY;
const api = VITE_SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/';

async function checkSchema() {
  for (const query of [
    'production_orders?select=production_revision,production_on_hold,production_returned_at,output_parent_product_id,output_completion_request&limit=0',
    'products?select=production_composition,production_wip_order_id,production_wip_raw_id,production_wip_group_key&limit=0',
    'stock_transfers?select=production_event_index,notes,stage_task_id,source_task_id,destination_task_id,sender_id,receiver_id,delivered_at,receipt_line_id,receipt_phase,conversion_phase&limit=0',
  ]) {
    const response = await fetch(api + query, { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Cannot verify production columns on ' + query.split('?')[0] + ' (HTTP ' + response.status + ')');
  }
  // An empty command has no operation or order. The RPC must reject anonymous callers.
  const response = await fetch(api + 'rpc/commit_production_operation', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: {} }), signal: AbortSignal.timeout(10000),
  });
  const error = await response.json();
  if (![401, 403].includes(response.status) || error?.code !== '42501') {
    throw new Error('Cannot verify the restricted production RPC (HTTP ' + response.status + ')');
  }
  for (const [name, body] of [
    ['save_production_receipt_drafts', { documents: [] }],
    ['save_cutting_receipt', { command: {} }],
    ['save_stage_route_receipt', { command: {} }],
    ['production_receipt_batch', { commands: [], operation: 'draft' }],
    ['complete_production_variant', { command: {} }],
    ['production_receipt_action', { command: {} }],
    ['list_production_receipts', { order_ids: [] }],
    ['my_worker_portal', { page_number: 0 }],
    ['my_worker_task', { task_id: null }],
    ['my_worker_history', { page_number: 0 }],
    ['my_worker_received_history', { page_number: 0 }],
    ['my_stage_supply', { task_key: null }],
    ['production_task_progress', { order_key: null }],
    ['my_material_workspace', { task_key: null }],
    ['my_station_material_workspace', { manage: false }],
    ['submit_station_material_batch', { command: {} }],
    ['decide_station_material_batch', { command: {} }],
    ['submit_mobile_invoice', { command: {} }],
    ['submit_material_case', { command: {} }],
    ['confirm_material_case', { command: {} }],
    ['allocate_stage_surplus', { command: {} }],
    ['stage_receipt_supply', { receipt_key: null }],
    ['approve_stage_supply_extra', { receipt_key: null, product_key: null, reason_value: '' }],
    ['submit_worker_output', { command: {} }],
    ['production_return_history', { order_id: null }],
    ['confirm_legacy_production_receipt', { task_id: null, form_id: '', confirmation_side: '' }],
  ]) {
    const result = await fetch(api + 'rpc/' + name, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const failure = await result.json();
    if (![401, 403].includes(result.status) || failure?.code !== '42501') {
      throw new Error('Cannot verify restricted receipt RPC ' + name + ' (HTTP ' + result.status + ')');
    }
  }
}

for (let attempt = 1; ; attempt++) {
  try {
    await checkSchema();
    console.log('Production database schema verified.');
    break;
  } catch (error) {
    if (attempt === 3) throw error;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}
