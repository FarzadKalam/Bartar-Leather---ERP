// The Vite preview has no env file. Stub every API request in the browser.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const unit = 'میلیمتر مربع';
const ft = 92903.04;
const products = [
  { id: 'a', name: 'چرم نمونه', system_code: 'P-10', main_unit: unit, sub_unit: 'فوت مربع' },
  { id: 'b', name: 'چرم نمونه دو', system_code: 'P-10', main_unit: unit, sub_unit: 'فوت مربع' },
  { id: 'c', name: 'سرزیپ', system_code: 'P-20', main_unit: 'عدد', sub_unit: 'عدد' },
];
const data = {
  products: [
    ...products,
    ...Array.from({ length: 497 }, (_, i) => ({ id: 'd' + i, name: 'کالای مادر', catalog_role: 'parent' })),
    { id: 'z', name: 'قدک بدون مانده', system_code: 'P-99', main_unit: unit, sub_unit: 'متر طول', accessory_width: 1500 },
  ],
  product_inventory: [
    { id: 'row-a', product_id: 'a', stock: 120 * ft, sub_stock: 999 },
    { id: 'row-b', product_id: 'b', stock: 5, sub_stock: 5 },
    ...Array.from({length:498}, (_, i) => ({id:'row-c-' + i, product_id:'c', stock:1, sub_stock:1})),
    { id: 'row-z', product_id: 'a', stock: 3 * ft, sub_stock: 999 },
  ],
};
const leather = {
  unit, sub_unit: 'فوت مربع', category: 'leather', warehouse_stock: 90*ft, line_stock: 30*ft,
  transit_stock: 3*ft, other_stock: 0, free_stock: 18*ft, reserved_stock: 12*ft, unavailable_stock: 0,
  shelves: [{ name: 'برش اول', kind: 'line', stock: 30*ft, reserved: 12*ft, free: 18*ft, unavailable: 0 }],
  reservations: [{ order_name: 'کیف نمونه', order_code: 'MFG-0001', stage: 'برش اول', reserved: 12*ft, stock: 30*ft, free: 18*ft }],
};

(async () => {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: __dirname, configFile: path.join(__dirname, 'vite.config.ts'),
    cacheDir: path.resolve('.tmp-tests/vite-product-stock'),
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
    plugins: [{ name: 'stock-preview', transformIndexHtml: {
      order: 'pre', handler: html => html.replace('/main.tsx', '/ProductStockPreview.tsx'),
    } }],
  });
  let browser;
  try {
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_BROWSER_PATH || undefined });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(15000);
    const errors = [], calls = [], queries = [];
    let denied = false;
    page.on('pageerror', err => errors.push(err.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const body = route.request().postDataJSON();
      if (url.pathname === '/api/query' && !body.operation) {
        queries.push([body.table, ...body.range]);
        const rows = data[body.table] || [];
        return route.fulfill({ json: { data: rows.slice(body.range[0], body.range[1]+1), count: rows.length } });
      }
      if (url.pathname !== '/api/rpc' || body.name !== 'product_line_stock') {
        errors.push('Unexpected API request');
        return route.abort();
      }
      calls.push(body.args.product_key);
      if (denied) return route.fulfill({ json: { error: { code: '42501', message: 'hidden' } } });
      if (body.args.product_key === 'z') return route.fulfill({json: {data: {
        unit, category: 'accessory', sub_unit: 'متر طول', accessory_width: 1500, warehouse_stock: 0,
        line_stock: 0, transit_stock: 0, other_stock: 0, reserved_stock: 0, free_stock: 0, unavailable_stock: 0, shelves: [], reservations: [],
      }}});
      return route.fulfill({ json: { data: leather } });
    });
    await page.goto(origin);
    const product = page.getByRole('combobox', { name: 'محصول برای تفکیک موجودی' });
    await page.getByText('P-10 - چرم نمونه', { exact: true }).waitFor();
    assert.deepEqual(calls, []);
    assert.deepEqual([...new Set(queries.map(q => q[0]))].sort(), ['product_bundles','product_inventory','products','shelves','warehouses']);
    for (const table of ['products','product_inventory']) assert.ok(queries.some(([name, start]) => name === table && start === 500));
    await product.click();
    await page.locator('.ant-select-item-option-content').filter({hasText:/^P-10 - چرم نمونه$/}).click();
    const summary = page.getByRole('region', { name: 'تفکیک موجودی کالا' });
    await summary.getByText('MFG-0001').waitFor();
    assert.deepEqual(calls, ['a']);
    for (const n of ['۹۰', '۳۰', '۱۲', '۱۸', '۳'])
      assert.ok((await summary.innerText()).includes(n + ' فوت مربع'));
    assert.equal(await page.locator('tr[data-row-key="row-b"]').count(), 0);
    for (const [id, value] of [['row-a','۱۲۰'], ['row-z','۳']]) {
      const cell = page.locator('tr[data-row-key="' + id + '"] td').nth(6);
      assert.equal((await cell.innerText()).trim(),value);
    }
    await summary.getByText('ریز موجودی قفسه‌ها').click();
    await summary.getByText('خط تولید · برش اول').waitFor();
    for (const width of [320, 390, 1100]) {
      await page.setViewportSize({width,height:844});
      assert.ok(await summary.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().left >= 0));
    }
    const [printed] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('button', {name:'چاپ گزارش'}).click(),
    ]);
    await printed.getByText('MFG-0001').waitFor();
    assert.equal(await printed.getByRole('button').count(), 0);
    await printed.close();
    denied = true;
    await summary.getByRole('button', { name: 'تازه‌سازی موجودی' }).click();
    await summary.getByRole('alert').waitFor();
    assert.ok(!(await summary.innerText()).includes('MFG-0001'));
    await page.getByRole('button', { name: 'پاک کردن همه فیلترها' }).click();
    assert.equal(await summary.count(), 0);
    denied = false;
    await product.click();
    await page.locator('.ant-select-item-option-content').filter({hasText:/قدک بدون مانده/}).click();
    await summary.getByText('۰ متر طول', {exact:true}).first().waitFor();
    assert.equal(calls.at(-1), 'z');
    assert.equal(await page.locator('tr[data-row-key]').count(),0);
    assert.deepEqual(errors, []);
    console.log('PASS inventory split, paged reads, zero-stock picker, unit conversion, exact ID, reservation, refresh rejection and phone widths.');
  } finally {
    await browser?.close();
    await server.close();
  }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
