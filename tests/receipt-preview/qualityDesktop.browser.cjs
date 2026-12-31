// Vite receipt preview only. Every API call uses this in-memory fixture, never a database.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const make = (number, product_name, source_task_id = 'laser') => ({
  id: 'receipt-' + number, number, order_id: 'quality-desktop', order_name: 'سفارش آزمایشی',
  sender_name: 'فرستنده', receiver_name: 'گیرنده', stage_name: 'بسته‌بندی', source_task_id,
  destination_task_id: 'packing', status: 'partial', revision: 1, can_receive: true,
  can_send: false, can_proxy: false, events: [], lines: [{
    id: 'line-' + number, product_name, sent: 10, received: 3, quarantined: source_task_id ? 2 : 0, unit: 'قطع',
  }],
});
const docs = [make(1, 'فوم'), make(2, 'قدک'), make(3, 'آستر'), make(4, 'نخ', null)];
const writes = [], errors = [];
let failOnce = true;
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_BROWSER_PATH || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(24000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(url=>url.pathname==='/main.tsx', route => route.fulfill({
      contentType: 'text/javascript', body: 'import "/QualityDesktopPreview.tsx";',
    }));
    await page.route('**/api/**', async route => {
      const { name, args } = route.request().postDataJSON();
      const reply = data => route.fulfill({ json: { data, error: null } });
      if (name === 'list_production_receipts') return reply(docs);
      if (!['production_receipt_action', 'production_receipt_batch'].includes(name)) {
        errors.push('Unexpected RPC ' + name);
        return route.abort();
      }
      writes.push({ name, args });
      if (name === 'production_receipt_batch' && failOnce) {
        failOnce = false;
        return route.fulfill({ json: { data: null, error: { code: '08006', message: 'ارتباط قطع شد.' } } });
      }
      for (const command of args.commands || [args.command]) {
        const doc = docs.find(r => r.id === command.id);
        const line = doc.lines[0];
        const held = command.quality?.[line.id]?.quantity ?? 0;
        line.received += command.quantities[line.id] - held;
        line.quarantined += held;
        doc.revision++;
        if (line.received === line.sent) doc.status = 'received';
      }
      return reply(null);
    });
    const port = Number(process.env.RECEIPT_PREVIEW_PORT || 3022);
    await page.goto('http://127.0.0.1:' + port + '/');
    const modal = page.getByRole('dialog');
    const button = name => page.getByRole('button', { name, exact: true });
    const amount = name => modal.getByRole('spinbutton', { name, exact: true });
    const reason = name => modal.getByRole('textbox', { name: 'علت عیب ' + name, exact: true });
    const submit = button('تأیید دریافت و قرنطینه');
    await button('بازکردن / ثبت دریافت').first().click().catch(async e=>{console.error(errors,(await page.locator('body').innerText()).slice(0,360));throw e;});
    await button('پرکردن تمام مانده‌های این فرم').click();
    assert.equal(await amount('دریافت فوم').inputValue(), '5');
    const defective = amount('تعداد معیوب فوم');
    await defective.fill('۶');
    await submit.click();
    await modal.getByText(/مقدار معیوب از دریافت واقعی این نوبت/).waitFor();
    await defective.fill('۱٫۵');
    await submit.click();
    await modal.getByText(/تعداد قطعات معیوب باید عدد صحیح باشد/).first().waitFor();
    await defective.fill('۲');
    await submit.click();
    await modal.getByText(/علت عیب را با حداقل/).waitFor();
    assert.equal(writes.length, 0);
    await reason('فوم').fill('  وسط قطعه سوراخ است  ');
    await submit.click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal(writes[0].name, 'production_receipt_action');
    assert.deepEqual(writes[0].args.command.quantities, { 'line-1': 5 });
    assert.deepEqual(writes[0].args.command.quality, { 'line-1': { quantity: 2, reason: 'وسط قطعه سوراخ است' } });
    await button('مشاهدهٔ سابقه').click();
    await modal.getByText('قرنطینه در انتظار بررسی مدیر', { exact: true }).waitFor();
    assert.equal(await modal.getByRole('spinbutton').count(), 0);
    assert.equal(await button('تأیید مقدار دریافت این نوبت').count(), 0);
    await button('بستن').click();
    await modal.waitFor({ state: 'hidden' });
    await button('بررسی و تأیید گروهی دریافت').click();
    await button('پرکردن تمام مانده‌های دریافت').click();
    assert.equal(await amount('تعداد معیوب نخ').count(), 0, 'warehouse entry has no quality control');
    assert.equal(await amount('تعداد معیوب فوم').count(), 0, 'held-only receipt excluded');
    await amount('تعداد معیوب قدک').fill('۵');
    await reason('قدک').fill('سوختگی دور قطعات');
    await amount('دریافت گروهی آستر').fill('3');
    await submit.click();
    const retry = button('تلاش دوباره برای همین تأیید');
    await retry.waitFor();
    assert.ok(await reason('قدک').isDisabled());
    await retry.click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[1], writes[2], 'retry reuses the group and per-document idempotency keys');
    const { operation, commands } = writes[2].args;
    assert.equal(operation, 'receive');
    assert.deepEqual(commands.map(c => c.id), ['receipt-2','receipt-3','receipt-4']);
    assert.deepEqual(commands.map(c => c.quantities), [{ 'line-2': 5 }, { 'line-3': 3 }, { 'line-4': 7 }]);
    assert.deepEqual(commands[0].quality, { 'line-2': { quantity: 5, reason: 'سوختگی دور قطعات' } });
    assert.ok(commands.slice(1).every(c => !Object.hasOwn(c, 'quality')));
    assert.equal(new Set(commands.map(c => c.request_key)).size, 3);
    assert.deepEqual(errors, []);
    console.log('PASS desktop quality: reserved holds, invalid defects, mixed and all-defect arrivals, grouped isolation and retry.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
