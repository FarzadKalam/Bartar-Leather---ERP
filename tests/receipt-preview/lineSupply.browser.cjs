// Isolated browser only. Use the local receipt fixture client and intercept every RPC.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const ft = 92903.04;
const unit = 'میلیمتر مربع';
const stage = 'برش اول';
const leather = {
  unit, category: 'leather', sub_unit: 'فوت مربع', warehouse_stock: 90 * ft, line_stock: 30 * ft,
  transit_stock: 0, other_stock: 0, reserved_stock: 12 * ft, free_stock: 18 * ft, unavailable_stock: 0,
  shelves: [{ name: stage, kind: 'line', stock: 30 * ft, reserved: 12 * ft, free: 18 * ft, unavailable: 0 }],
  reservations: [{ order_name: 'کیف نمونهٔ قبلی', order_code: 'MFG-OLD', stage, stock: 30 * ft, reserved: 12 * ft, free: 18 * ft }],
};
const item = {
  product_id: 'leather', name: 'چرم فلوتر مشکی', unit, stage, shelf_id: 'shared-shelf',
  order_id: 'order-new', order_code: 'MFG-NEW', order_name: 'کیف تازه', task_id: 'line-1',
  required: 20 * ft, remaining: 20 * ft, consumed: 0, own_stock: 0, own_free: 0,
  reusable_stock: 18 * ft, in_transit: 0, drafted: 0, shortage: 2 * ft, can_allocate: 18 * ft,
};

(async () => {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: __dirname, configFile: path.join(__dirname, 'vite.config.ts'),
    cacheDir: path.resolve('.tmp-tests/vite-line-supply'),
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
    plugins: [{ name: 'line-supply-preview', transformIndexHtml: {
      order: 'pre', handler: html => html.replace('/main.tsx', '/LineSupplyPreview.tsx'),
    } }],
  });
  let browser;
  try {
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_BROWSER_PATH || undefined });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(15000);
    const calls = [], errors = [];
    let state = 'one';
    page.on('pageerror', err => errors.push(err.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const body = route.request().postDataJSON();
      if (url.pathname !== '/api/rpc' || body.name !== 'line_supply_overview') {
        errors.push('Unexpected API request');
        return route.abort();
      }
      calls.push(body.args);
      if (state === 'denied') return route.fulfill({ json: { error: {code: '42501', message: 'hidden'} } });
      if (state === 'review' || state === 'review-many') {
        const items = [{ ...item, order_code:'MFG-2611-7573', legacy_review:true, legacy_quantity:20*ft,
          reusable_stock:0, shortage:20*ft, can_allocate:0 }];
        const products = { leather:{ ...leather, line_stock:20*ft, free_stock:0, reserved_stock:0,
          unavailable_stock:20*ft, reservations:[], shelves:[] } };
        if (state === 'review-many') {
          for (const id of ['other-1','other-2']) {
            items.push({...item,product_id:id,name:'مادهٔ دیگر ' + id});
            products[id] = leather;
          }
        }
        return route.fulfill({json:{data:{items,missing:[],products}}});
      }
      if (state === 'mixed') {
        const pad = {...item, product_id:'pad', name:'قدک ۱۵۰۰', stage:'برش لیزر', shelf_id:'laser',
          required:1340000, remaining:1340000, reusable_stock:0, shortage:1340000, can_allocate:0};
        const products = {leather, pad:{...leather, category:'accessory', sub_unit:unit}};
        return route.fulfill({json:{data:{items:[item,pad],missing:[],products}}});
      }
      if (state === 'many') {
        const ids = ['one','two','three'];
        const items = ids.map(id=>({...item,product_id:id,name:'چرم ' + id}));
        const products = Object.fromEntries(ids.map(id=>[id,leather]));
        products.one = {...leather, line_stock:35*ft, unavailable_stock:5*ft,
          unavailable_reasons:[{reason:'unmatched',shelf_name:'قفسهٔ برش اول',quantity:5*ft}]};
        return route.fulfill({ json: {data:{ items, missing:[], products }} });
      }
      const items = state === 'shared' ? [item, { ...item, task_id: 'line-2' }] : [item];
      const missing = state === 'missing' ? [{ ...item, order_code: 'MFG-INCOMPLETE' }] : [];
      return route.fulfill({ json: { data: { items, missing, products: { leather } } } });
    });
    await page.goto(origin);
    const panel = page.locator('.supply-overview');
    const result = panel.locator('.supply-result');
    const refresh = panel.getByRole('button', { name: 'تازه‌سازی موجودی' });
    async function expectAmounts(required, requested) {
      await result.getByText(requested + ' فوت مربع', {exact: true}).waitFor();
      assert.deepEqual(await result.locator('b').allTextContents(),
        [required + ' فوت مربع', '۱۸ فوت مربع', requested + ' فوت مربع']);
      assert.match(await result.innerText(), /درخواست تازه از انبار/);
    }
    async function checkWidths() {
      for (const width of [320, 390, 1100]) {
        await page.setViewportSize({ width, height: 844 });
        const overflows = await panel.evaluate(el =>
          [el.parentElement, el, ...el.querySelectorAll('article,.supply-result,details[open],.ant-alert')].some(node => {
            const rect = node.getBoundingClientRect();
            return node.scrollWidth > node.clientWidth + 1 || rect.left < -1 || rect.right > window.innerWidth + 1;
          }));
        assert.equal(overflows, false, 'horizontal overflow at ' + width);
      }
    }
    await expectAmounts('۲۰', '۲');
    const text = await panel.innerText();
    for (const expected of ['۹۰ فوت مربع', '۳۰ فوت مربع', '۱۲ فوت مربع', 'کیف نمونهٔ قبلی', 'MFG-OLD'])
      assert.ok(text.includes(expected), expected);
    await panel.getByText('جزئیات رزرو و محاسبهٔ نیاز').click();
    const detail = panel.locator('details[open]');
    await detail.getByText('MFG-NEW').waitFor();
    assert.ok((await detail.innerText()).includes((2 * ft).toLocaleString('fa-IR') + ' ' + unit));
    if (process.env.LINE_SUPPLY_SCREENSHOT) await page.screenshot({ path: process.env.LINE_SUPPLY_SCREENSHOT });
    await checkWidths();

    state = 'shared';
    await refresh.click();
    await expectAmounts('۴۰', '۲۲');
    await panel.getByText('جزئیات رزرو و محاسبهٔ نیاز').click();
    await detail.getByText(/فقط یک بار/).waitFor();
    assert.equal(await detail.getByText('MFG-NEW').count(), 2);
    await checkWidths();

    for (const value of ['missing', 'denied']) {
      state = value;
      await refresh.click();
      await panel.getByText(value === 'missing' ? 'MFG-INCOMPLETE' : /پیش از تصمیم‌گیری/).waitFor();
      assert.equal(await result.count(), 0, 'do not quote a zero request on incomplete data');
      assert.ok(!(await panel.innerText()).includes('MFG-OLD'), 'no stale reservations after refresh');
      await checkWidths();
    }
    assert.equal(calls.length, 4, 'one read per load or refresh');
    state = 'many';
    await page.goto(origin + '/?detail');
    const toggle = page.getByText('موجودی خط و نیاز این سفارش از انبار');
    await toggle.waitFor();
    assert.equal(calls.length,4,'closed order has no background reads');
    await toggle.click();
    const summaries = panel.locator('.supply-material>summary');
    await summaries.last().waitFor();
    assert.equal(await summaries.count(),3);
    assert.match(await summaries.first().innerText(),/۲ فوت مربع/);
    assert.equal(await result.first().isVisible(),false);
    await summaries.first().click();
    await result.first().waitFor();
    await panel.getByText('جزئیات رزرو و محاسبهٔ نیاز').first().click();
    await panel.getByText(/قفسهٔ برش اول · ۵ فوت مربع.*سابقهٔ معتبر/).waitFor();
    await checkWidths();
    await toggle.click();
    await panel.waitFor({state:'detached'});
    state = 'one';
    await toggle.click();
    await expectAmounts('۲۰','۲');
    assert.equal(calls.length,6,'refresh on reopen');

    for (const mode of ['review','review-many']) {
      state = mode;
      await refresh.click();
      const review = panel.locator('.supply-explanation[role="status"]');
      await review.getByText(/درخواست تکراری ثبت نکنید/).waitFor();
      const message = await review.innerText();
      assert.match(message,/MFG-2611-7573/);
      assert.match(message,/مقدار حواله\s+۲۰ فوت مربع/);
      assert.equal(await review.locator('.supply-result').count(),0);
      assert.equal(await result.count(),mode === 'review' ? 0 : 2);
      assert.equal(await summaries.count(),mode === 'review' ? 0 : 2);
      assert.doesNotMatch((await panel.innerText()),/درخواست (?:تازه )?از انبار\s+۲۰ فوت مربع/);
      await checkWidths();
    }

    state = 'denied';
    await page.goto(origin + '/?legacy');
    await panel.getByText('MFG-2611-1431').waitFor();
    const legacy = await panel.innerText();
    assert.match(legacy,/قدک ۱۵۰۰/);
    assert.match(legacy,/۱٬۳۴۰٬۰۰۰ میلیمتر مربع/);
    assert.match(legacy,/درخواست تکراری ثبت نکنید/);
    assert.doesNotMatch(legacy,/دسترسی|درخواست تازه از انبار/);
    assert.equal(await result.count(),0);
    await checkWidths();
    assert.equal(calls.length,8,'the visible pre-route order needs no inventory RPC');

    state = 'mixed';
    await page.goto(origin + '/?mixed');
    await panel.getByText('MFG-2611-1431').waitFor();
    await expectAmounts('۲۰','۲');
    assert.equal(await result.count(),1,'the SKU shared with a pre-route order must not have a group request');
    assert.equal(calls.length,9,'mixed selection issues one read for the routed order only');
    await checkWidths();
    for (const call of calls) assert.deepEqual(call, { order_keys: ['order-new'] });
    assert.deepEqual(errors, []);
    console.log('PASS order supply, legacy 1431 and 7573 warnings, mixed orders, compact cards, delegated stock, denied access and mobile widths.');
  } finally {
    await browser?.close();
    await server.close();
  }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
