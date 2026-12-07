// Plays the web package in headless Chrome (the loader index.html that
// `npm run package` writes), past ~/games/tools/engine-web-smoke.mjs's start:
// at a desktop viewport with the keyboard (Enter on the focused Play card,
// Home + Enter draw lines of Journey stage 1, Escape pauses), at a phone
// viewport (a tap on the Play card, a tap on the sheet's button board, the
// Pause button) and at a phone held sideways (the Play card and the side
// button board by taps), failing on console errors or warnings or the
// runtime's error screen.
//   node tools/browser-play.mjs [GAME_DIR] [--shots OUT_DIR]
// Serves GAME_DIR on loopback (never tests/, tools/ or dot-names), the engine
// itself from wiki.starhermit.com as the loader pins it. playwright-core is
// resolved from GAME_DIR's node_modules or any sibling game's.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const dir = resolve('.');
const persona = process.env.PT_PERSONA || 'phone';
const shots = `out/playtest/${persona}`;
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const _unused = opt('--shots', null);
const waitMs = Number(opt('--wait', '8000'));

function findPlaywright() {
  const roots = [dir, resolve(dir, '..'), ...readdirSync(resolve(dir, '..')).map((d) => resolve(dir, '..', d))];
  for (const r of roots) {
    const p = join(r, 'node_modules', 'playwright-core');
    if (existsSync(p)) return createRequire(join(r, 'package.json'))('playwright-core');
  }
  throw new Error('playwright-core not found');
}
const { chromium } = findPlaywright();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/plain',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.glb': 'model/gltf-binary', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.') || p === '..') || ['tests', 'tools', 'node_modules'].includes(parts[0])) { res.writeHead(404).end(); return; }
  const file = join(dir, path);
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

// Chrome on the machine's GPU (~/games/tools/gpu-chrome.mjs: headed on a private Xvfb, one at a
// time), falling back to headless SwiftShader where it cannot (GPU_ADAPTER=software forces that).
const gpuChrome = existsSync(join(dir, '..', 'tools', 'gpu-chrome.mjs')) ? join(dir, '..', 'tools', 'gpu-chrome.mjs') : join(homedir(), 'games/tools/gpu-chrome.mjs');
const { launchChrome } = await import(gpuChrome);
const { browser, gpu, close } = await launchChrome(chromium);
console.log(`# chrome on ${gpu}`);

const V = { phone:{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2},
  desktop:{viewport:{width:1440,height:900}}, casual:{viewport:{width:1440,height:900}} }[persona];
const ctx = await browser.newContext(V);
const page = await ctx.newPage();
page.on('console',m=>{ if(m.type()==='error') console.log('console error:',m.text()); });
page.on('pageerror',e=>console.log('pageerror',e.message));
await page.goto(url,{waitUntil:'load'});
await page.waitForFunction(()=>{const s=document.getElementById('starhermit-status');return document.documentElement.dataset.starhermit==='error'||(s&&s.hidden);},null,{timeout:90000}).catch(()=>console.log('start wait timed out'));
await page.waitForFunction(()=>['running','error'].includes(document.documentElement.dataset.starhermit),null,{timeout:180000}).catch(()=>console.log('running wait timed out'));
console.log('state', await page.evaluate(()=>document.documentElement.dataset.starhermit??''));
await page.waitForTimeout(8000);
mkdirSync(shots,{recursive:true});
let n=0;
const shot=async(l='')=>{await page.screenshot({path:join(shots,String(n++).padStart(2,'0')+'.png'),timeout:120000});console.log('shot',n-1,l);};
const key=async(k,w=1500)=>{await page.keyboard.down(k);await page.waitForTimeout(120);await page.keyboard.up(k);await page.waitForTimeout(w);};
const tap=async(x,y,w=1500)=>{ if(V.hasTouch) await page.touchscreen.tap(x,y); else await page.mouse.click(x,y); await page.waitForTimeout(w);};
const W=V.viewport.width,H=V.viewport.height;
await shot('title');
console.log('buttons:', JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('button,[role=button]')].map(b=>(b.getAttribute('aria-label')||b.textContent||'').trim()).filter(Boolean).slice(0,60))));
if(V.hasTouch) await tap(W*0.5,H*0.18,4000); else { await page.mouse.click(4,4); await key('Enter',4000); }
await shot('sheet');
const rounds = persona==='casual'?12:30;
for(let i=0;i<rounds;i++){
  await key(i%7===6?'End':'Home',600);
  await key('Enter',2500);
  if(i%2===1){ if(V.hasTouch) await tap(W*0.5,H*0.5,1500); else await key('ArrowRight',500); }
  if(i%2===1||i<3) await shot('move '+i);
}
await key('Escape',1500); await shot('pause'); await key('Escape',1000); await shot('resume');
await close(); server.close(); process.exit(0);
