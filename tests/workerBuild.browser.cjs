// Serve the approved local build, deny external requests, check its real entry and install assets.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http');
(async()=>{
 const root=path.resolve('dist');
 const types={'.js':'application/javascript','.css':'text/css','.html':'text/html','.webmanifest':'application/manifest+json','.png':'image/png','.woff2':'font/woff2'};
 const server=http.createServer(async(req,res)=>{
  try{
   let file=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
   if(file!==root&&!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
   if(!path.extname(file))file=path.join(root,'index.html');
   const data=await fs.readFile(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(data);
  }catch{res.writeHead(404);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin=`http://127.0.0.1:${server.address().port}`;
 const browser=await chromium.launch({headless:true,...(process.env.TEST_BROWSER_PATH?{executablePath:process.env.TEST_BROWSER_PATH}:{})});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844}});
  const loaded=[];const outside=[];
  await context.route('**/*',route=>{
   const url=route.request().url();
   if(url.startsWith(origin+'/')){loaded.push(url);return route.continue();}
   outside.push(url.split('?')[0]);return route.abort();
  });
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/work');await page.waitForURL(origin+'/login?portal=work');
  await page.getByText('ورود به سیستم',{exact:true}).waitFor();
  assert.equal(loaded.some(url=>/AuthenticatedApp-/.test(url)),false,'mobile entry does not load desktop module registry');
  assert.equal(outside.length,0,'anonymous entry makes no external API request');
  const manifestResponse=await page.request.get(origin+'/worker.webmanifest');assert.equal(manifestResponse.status(),200);
  const manifest=await manifestResponse.json();assert.equal(manifest.start_url,'/work');assert.equal(manifest.display,'standalone');
  for(const icon of manifest.icons){const response=await page.request.get(origin+icon.src);assert.equal(response.status(),200);const bytes=await response.body();const size=Number(icon.sizes.split('x')[0]);assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);}
  assert.deepEqual(errors,[]);
  console.log('PASS build: guarded /work entry, mobile login return, desktop bundle excluded, manifest and 192/512 icons, no external calls.');
 } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1;});
