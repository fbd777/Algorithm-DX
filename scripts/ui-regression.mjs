/** Local UI regression. Uses an in-memory fixture; never reads or writes the user's database.
 * Run with Node 24 and Edge installed. Screenshots are saved under output/ui-regression.
 */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';
import {Cdp} from '../src/fetchers/cf-browser.ts';
import {openDatabase,Repository} from '../src/db/database.ts';
import {handleApi} from '../src/server/api.ts';
import {PROBLEM_RATINGS_CACHE_KEY} from '../src/fetchers/codeforces-sync.ts';
import {submission} from '../src/fetchers/common.ts';
import {reconcileTimers,startTimer} from '../src/dx/timer.ts';
const shots='output/ui-regression'; mkdirSync(shots,{recursive:true});
const db=openDatabase(':memory:'),repo=new Repository(db),user=repo.createUser('演示玩家',true),account=repo.addAccount(user,'codeforces','DemoPlayer');
repo.set(PROBLEM_RATINGS_CACHE_KEY,Array.from({length:20},(_,i)=>({contestId:i+1,index:'A',rating:1000,tags:['math']})),3600);
repo.set('cf:profile:v2:demoplayer',{handle:'DemoPlayer',avatar:'/fixture-avatar.svg'},3600);
const ctx={db,dbPath:':memory:',platforms:['codeforces'],envFile:'output/nonexistent-preview.env',openWrite:()=>db,syncJobs:{checkTimer:()=>{},timerCheckState:()=>null}};
const requests=[];
const publicFiles=new Set(readdirSync('public',{recursive:true}).map(path=>path.replaceAll('\\','/')));
const missingAssets=[];
const server=createServer(async(req,res)=>{try{
const url=new URL(req.url,'http://localhost');
if(url.pathname.startsWith('/api/')){
res.setHeader('Content-Type','application/json; charset=utf-8');
if(url.pathname==='/api/sync/status'){res.end(JSON.stringify({revision:1,nextAutoAt:Date.now()+600000}));return;}
let raw='';for await(const chunk of req)raw+=chunk;
requests.push({path:url.pathname,search:url.search,at:Date.now()});
if(url.pathname==='/api/updates'){res.end(JSON.stringify({status:'update',latest:'0.10.0',url:'https://github.com/fbd777/Algorithm-DX/releases/tag/v0.10.0'}));return;}
const result=await handleApi(ctx,{method:req.method,pathname:url.pathname,params:url.searchParams,body:raw?JSON.parse(raw):undefined});res.statusCode=result.status;res.end(JSON.stringify(result.body));return;
}
if(url.pathname==='/favicon.ico'){res.statusCode=204;res.end();return;}
if(url.pathname==='/fixture-avatar.svg'){res.setHeader('Content-Type','image/svg+xml');res.end('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#356d8b"/><circle cx="50" cy="37" r="20" fill="#cee9f4"/><ellipse cx="50" cy="90" rx="37" ry="29" fill="#cee9f4"/></svg>');return;}
const assetPath=url.pathname==='/'?'index.html':url.pathname.slice(1);
if(!publicFiles.has(assetPath)){missingAssets.push(url.pathname);res.statusCode=404;res.end('Missing or case-mismatched asset');return;}
res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[extname(assetPath)]??'application/octet-stream')+'; charset=utf-8');res.end(readFileSync(join('public',url.pathname==='/'?'index.html':url.pathname)));
}catch(e){res.statusCode=500;res.end(String(e));}}).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const origin='http://127.0.0.1:'+server.address().port,dir=mkdtempSync(join(tmpdir(),'dan-life-ui-'));
const child=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+dir,'--no-first-run','about:blank'],{stdio:'ignore',windowsHide:true});let cdp;
try{
for(let i=0;i<80;i++){await sleep(250);try{const [port,path]=readFileSync(join(dir,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);cdp=await Cdp.connect('ws://127.0.0.1:'+port+path);break;}catch{}}
assert.ok(cdp);const originalCall=cdp.call.bind(cdp);cdp.call=async(method,params,session)=>{try{return await originalCall(method,params,session);}catch(error){console.error('CDP failed:',method,params);throw error;}};const {targetId}=await cdp.call('Target.createTarget',{url:'about:blank'});const {sessionId}=await cdp.call('Target.attachToTarget',{targetId,flatten:true});
const errors=[];cdp.socket.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params);});await cdp.call('Runtime.enable',{},sessionId);await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:"try{localStorage.removeItem('mm-mascot');}catch{}"},sessionId);
const evaluate=async expression=>{const r=await cdp.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},sessionId);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
const waitFor=async expression=>{for(let i=0;i<60;i++){if(await evaluate(expression))return;await sleep(100);}throw Error('Timeout '+expression);};
const shot=async name=>{await sleep(name==='challenge-recovery'?120:400);const selector=name==='challenge-stage-result'?'.dx-result[open]':name==='challenge-final-result'?'.dan-result[open]':null;const clip=selector?await evaluate(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1};})()`):null;const r=await cdp.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:!!clip,...(clip?{clip}:{})},sessionId);writeFileSync(shots+'/'+name+'.png',Buffer.from(r.data,'base64'));};
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:960,deviceScaleFactor:1,mobile:false},sessionId);
// A clean profile should start dark even on a light desktop.
await cdp.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]},sessionId);
await cdp.call('Page.navigate',{url:origin+'/'},sessionId);
await waitFor("document.getElementById('nickname')?.textContent==='DemoPlayer'");
assert.equal(await evaluate("matchMedia('(prefers-color-scheme: light)').matches"),true);
assert.equal(await evaluate("document.documentElement.dataset.mmTheme"),'dark');
assert.equal(await evaluate("document.querySelector('#mmThemeBtn').getAttribute('aria-checked')"),'true');
assert.ok(await evaluate("document.querySelector('.mm-bg-frame').src.endsWith('?night=1')"));
assert.equal(requests.some(r=>r.path==='/api/updates'),false);
for (const width of [1001,1024,1152,1280,1366,1920]) {
  await cdp.call('Emulation.setDeviceMetricsOverride',{width,height:768,deviceScaleFactor:1,mobile:false},sessionId);
  await sleep(70);
  const bounds=await evaluate(`(()=>{const box=s=>document.querySelector(s).getBoundingClientRect();return {edge:box('#mmThemeBtn').right,nav:box('.site-header').right,brand:box('.brand h1').height,entries:box('.home-options').bottom}})()`);
  assert.ok(bounds.edge<=bounds.nav && bounds.brand<50 && bounds.entries<=768,'homepage '+width+' '+JSON.stringify(bounds));
}
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:860,deviceScaleFactor:1,mobile:false},sessionId);
await evaluate("document.querySelector('#checkUpdates').click()");
await waitFor("document.querySelector('#updateText').textContent.includes('v0.10.0')");
await shot('home-update');
await evaluate("document.querySelector('#mmThemeBtn').click()");
await cdp.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]},sessionId);
await cdp.call('Page.navigate',{url:origin+'/?admin=1'},sessionId);
await waitFor("location.pathname==='/records.html' && document.body.classList.contains('account-page')");
assert.equal(await evaluate("document.querySelector('#mmNav [aria-current=page]').textContent"),'账号管理');
assert.equal(await evaluate("document.documentElement.dataset.mmTheme"),'light');
await evaluate("document.querySelector('#mmThemeBtn').click()");
await cdp.call('Emulation.setEmulatedMedia',{features:[]},sessionId);
await cdp.call('Page.navigate',{url:origin+'/'},sessionId);
await waitFor("document.querySelector('#quickStart') && !document.querySelector('#quickStart').hidden && document.querySelector('#nickname')?.textContent==='DemoPlayer'");
await evaluate("document.querySelector('#quickProblem').value='2259:A';document.querySelector('#quickStart').requestSubmit()");
await waitFor("document.querySelector('#timerProblem')?.value==='2259:A'");
await shot('practice-timer');
assert.equal(await evaluate("document.querySelector('#timerPanel').hidden"),false);
assert.equal(db.prepare("SELECT COUNT(*) n FROM practice_timers").get().n,0);
await evaluate("document.querySelector('#timerStart').click()");
await waitFor("document.querySelector('#timerRunning')?.hidden===false");
await cdp.call('Page.navigate',{url:origin+'/'},sessionId);
await waitFor("document.querySelector('#resume')?.textContent.includes('继续计时')");
await shot('home-running');
await evaluate("document.querySelector('#resume').click()");
await waitFor("document.querySelector('#timerRunning')?.hidden===false");
await evaluate("window.confirm=()=>true;document.getElementById('timerCancel').click()");
await waitFor("document.querySelector('#timerRunning')?.hidden===true");
// Keep this cancelled timer older than the simulated, backdated challenge stages below.
db.prepare("UPDATE practice_timers SET started_at=started_at-86400 WHERE status='cancelled'").run();
await cdp.call('Page.navigate',{url:origin+'/dan.html?mode=single'},sessionId);
await waitFor("document.querySelector('#singleTiers button')?.offsetWidth>0");
await shot('random-practice-preview');
await cdp.call('Page.navigate',{url:origin+'/dan.html?mode=daily'},sessionId);
await waitFor("document.querySelector('#dailyStart')?.offsetWidth>0");
await shot('daily-practice');
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:960,deviceScaleFactor:1,mobile:false},sessionId);
await cdp.call('Page.navigate',{url:origin+'/dan.html?mode=challenge'},sessionId);
await waitFor("document.querySelectorAll('#challengeTiers button').length===4");
await shot('challenge-practice');
await evaluate("document.querySelector('#challengeTiers button').click()");await waitFor("!!document.querySelector('#active .dan-stage button')");
await evaluate("document.querySelector('#active .dan-stage button').click()");await waitFor("!!document.querySelector('.dan-clock[data-started]')");
assert.equal(await evaluate('location.pathname'),'/dan.html');
assert.equal(await evaluate("document.querySelector('#active .dan-stage a').target"),'_blank');
const timer=db.prepare("SELECT * FROM practice_timers WHERE status='running'").get();assert.ok(timer);
await cdp.call('Page.navigate',{url:origin+'/'},sessionId);
await waitFor("document.querySelector('#actionTitle')?.textContent.includes('四题挑战')");
assert.equal(await evaluate("document.querySelector('#resume').getAttribute('href')"),'/dan.html?mode=challenge');
await cdp.call('Page.navigate',{url:origin+'/dan.html?mode=timer'},sessionId);
await waitFor("document.querySelector('.dan-clock[data-started]') && document.querySelector('#timerPanel').hidden");
const now=Math.floor(Date.now()/1000);db.prepare('UPDATE practice_timers SET started_at=? WHERE id=?').run(now-1200,timer.id);db.prepare('UPDATE dan_stages SET claimed_at=? WHERE timer_id=?').run(now-1200,timer.id);
repo.saveSubmissions(account,[submission('codeforces',{submission_id:'ui-wa',problem_id:timer.problem_id,problem_title:'A fresh start',status:'WA',difficulty:1000,submitted_at:now-900}),submission('codeforces',{submission_id:'ui-ac',problem_id:timer.problem_id,problem_title:'A fresh start',status:'AC',difficulty:1000,submitted_at:now})]);reconcileTimers(db,account,now);
await cdp.call('Page.navigate',{url:origin+'/dan.html'},sessionId);await waitFor("!!document.querySelector('.dx-result[open]')");
assert.match(await evaluate("document.querySelector('.dx-result-time strong').textContent"),/00:20:00/);
await waitFor("document.querySelector('.dx-result-mascot-img').complete && document.querySelector('.dx-result-mascot-img').naturalWidth>0");
assert.equal(await evaluate("document.querySelector('.dx-result-mascot-img').dataset.character"),'derakkuma');
for (const [width,height] of [[1920,945],[1536,730],[1366,625],[1280,540]]) {
  await cdp.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
  await sleep(250);
  const geometry=await evaluate(`(()=>{const d=document.querySelector('.dx-result[open]'),r=d.getBoundingClientRect(),b=d.querySelector('.dx-result-next').getBoundingClientRect();return {top:r.top,bottom:r.bottom,scroll:d.scrollHeight,client:d.clientHeight,buttonBottom:b.bottom,buttonTop:b.top,overflow:getComputedStyle(d).overflowY};})()`);
  assert.ok(geometry.top>=0&&geometry.bottom<=height,JSON.stringify(geometry));
  assert.ok(geometry.scroll<=geometry.client+1,JSON.stringify(geometry));
  assert.ok(geometry.buttonTop>=geometry.top&&geometry.buttonBottom<=geometry.bottom,JSON.stringify(geometry));
  assert.equal(geometry.overflow,'hidden');
  assert.equal(await evaluate("getComputedStyle(document.documentElement).overflowY"),'hidden');
  if(height===625)await shot('settlement-fit-desktop');
}
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:960,deviceScaleFactor:1,mobile:false},sessionId);
await sleep(250);
await shot('challenge-stage-result');
await evaluate("document.querySelector('.dx-result[open] .dx-result-next').click()");
assert.equal(db.prepare("SELECT count(*) AS n FROM practice_timers WHERE status='running'").get().n,0);
await shot('challenge-paused');
const clickAt=Date.now();await evaluate("[...document.querySelectorAll('#active > button')].find(n=>n.textContent==='开始下一题').click()");
await waitFor("!!document.querySelector('.dan-transition')");
assert.equal(db.prepare("SELECT count(*) AS n FROM practice_timers WHERE status='running'").get().n,0,'animation must not start timer');
await shot('challenge-recovery');await waitFor("!document.querySelector('.dan-transition') && !!document.querySelector('.dan-clock[data-started]')");
const lastClaim=requests.filter(r=>r.path==='/api/dan/claim').at(-1);assert.ok(lastClaim.at-clickAt>=1000,'claim only after animation');
const life=JSON.parse(db.prepare('SELECT life_json FROM dan_stages WHERE stage_index=1').get().life_json);assert.equal(life.remainingSeconds,5400);assert.equal(life.recoverySeconds,600);
await shot('challenge-running');
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:860,deviceScaleFactor:1,mobile:false},sessionId);
await cdp.call('Page.navigate',{url:origin+'/dx.html'},sessionId);await waitFor("!!document.querySelector('.dx-player-card img')");await evaluate("document.querySelector('#dxSummary').scrollIntoView({block:'center'})");await shot('player-card');
// Legacy bookmarks cannot select a year, and navigation/backtest send no year override.
await cdp.call('Page.navigate',{url:origin+'/dx.html?year=2000'},sessionId);
await waitFor("!!document.querySelector('.dx-player-card img') && document.querySelector('#footInfo').textContent.includes('更新于')");
assert.equal(await evaluate("document.querySelector('#yearSelect')"),null);
assert.ok(await evaluate("document.querySelector('#footInfo').textContent.startsWith('"+new Date().getFullYear()+" 年')"));
assert.equal(await evaluate("[...document.querySelectorAll('.dx-pages a')].some(a=>new URL(a.href).searchParams.has('year'))"),false);
const toolbarHeight=await evaluate("document.querySelector('.dx-controls').offsetHeight");
await evaluate("document.querySelector('.dx-more summary').click()");
assert.equal(await evaluate("document.querySelector('.dx-controls').offsetHeight"),toolbarHeight);
assert.ok(await evaluate("(()=>{const menu=document.querySelector('.dx-more-menu').getBoundingClientRect();return menu.right<=innerWidth&&menu.left>=0&&menu.top>document.querySelector('.dx-more summary').getBoundingClientRect().bottom})()"));
await shot('dx-more');
await evaluate("document.querySelector('.dx-more summary').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
assert.ok(await evaluate("!document.querySelector('.dx-more').open"));
await evaluate("document.querySelector('.dx-more summary').click();document.querySelector('body').click()");
assert.ok(await evaluate("!document.querySelector('.dx-more').open"));
await evaluate("document.querySelector('.dx-more summary').click();document.querySelector('#backtestBtn').click()");
assert.ok(await evaluate("!document.querySelector('.dx-more').open"));
await waitFor("!document.querySelector('#backtestDownload').disabled");
assert.ok(await evaluate("document.querySelector('#backtestBody').textContent.includes('"+new Date().getFullYear()+" 年出题分区')"));
assert.ok(requests.some(r=>r.path==='/api/dx/backtest'));
for(const request of requests.filter(r=>r.path==='/api/dx'||r.path==='/api/dx/backtest'))assert.equal(new URLSearchParams(request.search).has('year'),false);
await evaluate("document.querySelector('#backtestClose').click();document.querySelector('.dx-more').open=false");
await shot('system-year-b50');
await cdp.call('Page.navigate',{url:origin+'/help.html'},sessionId);await waitFor("document.querySelector('#identity') && document.querySelector('.mm-theme-btn')");await shot('guide');

// Complete the round after exhausting the bank on stage 2.
for(let i=2;i<=4;i++){
if(i>2){await handleApi(ctx,{method:'POST',pathname:'/api/dan/next',params:new URLSearchParams(),body:{userId:user,tz:480}});const session=db.prepare("SELECT id FROM dan_sessions WHERE status='active'").get();await handleApi(ctx,{method:'POST',pathname:'/api/dan/claim',params:new URLSearchParams(),body:{userId:user,sessionId:session.id}});}
const current=db.prepare("SELECT * FROM practice_timers WHERE status='running'").get(),stamp=Math.floor(Date.now()/1000),seconds=i===2?6600:100;
db.prepare('UPDATE practice_timers SET started_at=? WHERE id=?').run(stamp-seconds,current.id);db.prepare('UPDATE dan_stages SET claimed_at=? WHERE timer_id=?').run(stamp-seconds,current.id);
repo.saveSubmissions(account,[submission('codeforces',{submission_id:'ui-final-'+i,problem_id:current.problem_id,problem_title:'Practice '+i,status:'AC',difficulty:1000,submitted_at:stamp})]);reconcileTimers(db,account,stamp);
}
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:960,deviceScaleFactor:1,mobile:false},sessionId);
await cdp.call('Page.navigate',{url:origin+'/dan.html'},sessionId);await waitFor("!!document.querySelector('.dx-result[open]')");
await evaluate("document.querySelector('.dx-result[open] .dx-result-next').click()");await waitFor("!!document.querySelector('.dan-result[open]')");
assert.deepEqual(await evaluate("[...document.querySelectorAll('.dan-track-stamp')].map(n=>n.alt)"),['可','不可','不可','不可']);
assert.match(await evaluate("document.querySelector('.dan-verdict-count').textContent"),/不合格/);
await shot('challenge-final-result');

// Query parameters must never alter real results, including after closing a preview.
const live = await handleApi(ctx,{method:'GET',pathname:'/api/dx/timer',params:new URLSearchParams({user:String(user),tz:'480'})});
const expected=live.body.result.score.achievementShown.toFixed(4)+'%', expectedRank=live.body.result.score.rank;
for(const preview of [false,true]) {
  await cdp.call('Page.navigate',{url:origin+'/dan.html?mode=timer&achievement=88&rank=A'+(preview?'&resultPreview=1':'')},sessionId);
  await waitFor("document.querySelector('#timerResultOpen')?.hidden===false");
  if(preview) {
    await waitFor("document.querySelector('.dx-result[open][data-preview=true]')");
    assert.equal(await evaluate("document.querySelector('.dx-result-achievement-value .mm-number').getAttribute('aria-label')"),'88.0000%');
    // Let the preview's queued close event finish before reopening the real result.
    await evaluate(`new Promise(resolve=>{
      const dialog=document.querySelector('.dx-result[open]');
      dialog.addEventListener('close',()=>resolve(true),{once:true});
      dialog.querySelector('.dx-result-close').click();
    })`);
    await cdp.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]},sessionId);
  }
  await evaluate("document.querySelector('#timerResultOpen').click()");
  await waitFor("document.querySelector('.dx-result[open][data-preview=false]')");
  assert.equal(await evaluate("document.querySelector('.dx-result-achievement-value .mm-number').getAttribute('aria-label')"),expected);
  assert.equal(await evaluate("document.querySelector('.dx-result-rank .mm-rank-word').getAttribute('aria-label')"),expectedRank);
  const ax=await cdp.call('Accessibility.getFullAXTree',{},sessionId);
  assert.ok(ax.nodes.some(n=>n.name?.value===expected),'screen reader can read achievement');
  await waitFor("document.querySelector('.dx-result-mascot-img').complete && document.querySelector('.dx-result-mascot-img').naturalWidth>0");
  assert.equal(await evaluate("document.querySelector('.dx-result-mascot-img').dataset.character"),'derakkuma');
  await shot(preview?'preview-restores-real-result':'ordinary-result');
}
assert.equal(await evaluate("document.querySelector('.dx-result-bg').getAttribute('src')"),null);
await cdp.call('Emulation.setEmulatedMedia',{features:[]},sessionId);

// Faster capped repeats still occupy the B50 slot at the same total.
const finishedAt=Math.floor(Date.now()/1000);
for (const [index,seconds] of [10,5].entries()) {
  const end=finishedAt-(1-index)*20;
  startTimer(db,{userId:user,problemId:'2305:A',practiceKind:index?'repeat':'first',requestId:'ui-capped-'+index}, end-seconds);
  repo.saveSubmissions(account,[submission('codeforces',{submission_id:'cap-'+index,problem_id:'2305:A',problem_title:'Capped repeat',status:'AC',difficulty:1600,submitted_at:end})]);
  reconcileTimers(db,account,end);
}
const capped=await handleApi(ctx,{method:'GET',pathname:'/api/dx/timer',params:new URLSearchParams({user:String(user)})});
assert.equal(capped.body.result.comparison.ratingDelta,0);
assert.equal(capped.body.result.seconds,5);
await cdp.call('Page.navigate',{url:origin+'/dan.html?mode=timer'},sessionId);
await waitFor("document.querySelector('#timerStatus')?.textContent.startsWith('2305:A')");
await evaluate("document.querySelector('#timerResultOpen').click();document.querySelector('.dx-result-next').click()");
await waitFor("document.querySelector('.dx-b50-arrival')?.dataset.problemId==='2305:A'").catch(async error=>{
  console.error(await evaluate("({url:location.href, status:document.getElementById('timerStatus')?.textContent, cards:[...document.querySelectorAll('.dx-b50-card')].map(n=>n.dataset.problemId)})"));
  throw error;
});
repo.saveSubmissions(account,[submission('codeforces',{submission_id:'unrated',problem_id:'2305:B',problem_title:'Unrated contest task',status:'AC',submitted_at:finishedAt})]);

// All desktop pages share the theme. The guide keeps its new content and tables.
for(const page of ['/','/records.html','/circle.html','/stats.html','/help.html','/dx.html','/dan.html']) {
  await cdp.call('Page.navigate',{url:origin+page},sessionId);
  await waitFor("document.readyState==='complete' && !!document.getElementById('mmThemeBtn')");
  assert.equal(await evaluate('location.pathname'),page,'navigated to the requested page');
  for(const theme of ['light','dark']) {
    await evaluate(`if(document.documentElement.dataset.mmTheme!=='${theme}')document.getElementById('mmThemeBtn').click()`);
    assert.equal(await evaluate('document.documentElement.dataset.mmTheme'),theme);
    assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false,page+' horizontal overflow');
    assert.equal(await evaluate("document.querySelectorAll('.site-header nav a[href=\"/dan.html\"]').length"),1);
    if(page==='/') {
      await waitFor("document.querySelector('#version')?.textContent.startsWith('v') && document.querySelector('#week').children.length===7");
      await shot('home-'+theme);
    }
    if(page==='/circle.html') {
      await waitFor("document.querySelector('.circle-name')?.textContent.includes('（我）')");
      await shot('circle-'+theme);
    }
    if(page==='/stats.html') {
      await waitFor("document.querySelectorAll('.heat-grid button').length===365 && !document.getElementById('saveStatsImage').disabled");
      assert.ok(await evaluate("['.heat-scroll','.heat-grid','.heat-months'].every(s=>{const n=document.querySelector(s);return n.scrollWidth<=n.clientWidth+1})"));
      assert.equal(await evaluate("document.querySelector('.stat-canvas').getContext('2d').getImageData(0,0,1,1).data[3]"),0);
      assert.equal(await evaluate("document.querySelectorAll('.stats-filters .analytics-note, #heatmapHost p, .today-panel p, .today-panel small, .analytics-chart p, .stats-status:not(:empty)').length"),0);
      assert.equal(await evaluate("document.querySelector('.heat-detail span').textContent"),'');
      assert.equal(await evaluate("document.querySelectorAll('.today-metrics strong').length"),4);
      assert.equal(await evaluate("new Set([...document.querySelectorAll('.analytics-metrics strong')].map(n=>n.offsetTop)).size"),1);
      await shot('stats-'+theme);
      await evaluate("document.querySelector('#todayHost').scrollIntoView({block:'start'})");
      await shot('stats-today-'+theme);
      await evaluate("scrollTo(0,0)");
      await cdp.call('Browser.setDownloadBehavior',{behavior:'deny'});
      await evaluate("document.getElementById('saveStatsImage').click()");
      await waitFor("document.querySelector('.image-export-preview img')?.naturalWidth>0");
      assert.equal(await evaluate("document.querySelector('.image-export-preview p')"), null);
      await shot('stats-export-'+theme);
      await evaluate("document.querySelector('.image-export-preview').close()");
      await evaluate("document.querySelector('#analytics .analytics-chart').scrollIntoView({block:'center'})");
      await shot('charts-'+theme);
      await evaluate("scrollTo(0,0)");
    }
    if(page==='/help.html') {
      assert.equal(await evaluate("document.querySelectorAll('.help-platforms tbody tr').length"),7);
      assert.ok(await evaluate("document.querySelector('#dan').textContent.includes('第四题')"));
      await shot('guide-'+theme);
    }
    if(page==='/dx.html') {
      assert.equal(await evaluate("document.querySelector('#timerForm')"), null);
      assert.ok(await evaluate("(()=>{const c=document.querySelector('.dx-player-card').getBoundingClientRect(),r=document.querySelector('.dx-player-card .dx-result-total').getBoundingClientRect();return r.top>=c.top-1&&r.bottom<=c.bottom+1;})()"),'rating frame stays inside player identity');
      await evaluate("document.querySelector('#dxSummary').scrollIntoView({block:'center'})");await shot('player-'+theme);}
  }
}

await cdp.call('Page.navigate',{url:origin+'/stats.html'},sessionId);
await waitFor("document.querySelector('.heat-grid button:last-child')");
await evaluate("document.querySelector('.heat-grid button:last-child').click()");
assert.ok(await evaluate("!document.querySelector('.heat-detail a').hidden"));
await evaluate("document.querySelector('.heat-detail a').click()");
await waitFor("document.querySelector('#recordDate')?.value && document.querySelector('#acCards').textContent.includes('暂无难度评级')").catch(async error=>{
  console.error(await evaluate("({url:location.href, text:document.body.innerText.slice(0,850)})"),requests.slice(-6),errors.slice(-1));
  throw error;
});
await evaluate("document.querySelector('#filters').scrollIntoView()");
await shot('ac-by-date');
await evaluate("document.getElementById('resetFilters').click()");
assert.equal(await evaluate("document.getElementById('recordDate').value"),'');

// A fully successful round ends on the fourth AC without a reward or transition.
const started=await handleApi(ctx,{method:'POST',pathname:'/api/dan/start',params:new URLSearchParams(),body:{userId:user,kind:'challenge',tier:'beginner',tz:480}});
assert.equal(started.status,200);
const successSession=started.body.session.id;
for(let i=1;i<=4;i++) {
  if(i>1) await handleApi(ctx,{method:'POST',pathname:'/api/dan/next',params:new URLSearchParams(),body:{userId:user,tz:480}});
  await handleApi(ctx,{method:'POST',pathname:'/api/dan/claim',params:new URLSearchParams(),body:{userId:user,sessionId:successSession}});
  const current=db.prepare("SELECT * FROM practice_timers WHERE status='running'").get(),stamp=Math.floor(Date.now()/1000);
  db.prepare('UPDATE practice_timers SET started_at=? WHERE id=?').run(stamp-1200,current.id);
  db.prepare('UPDATE dan_stages SET claimed_at=? WHERE timer_id=?').run(stamp-1200,current.id);
  repo.saveSubmissions(account,[submission('codeforces',{submission_id:'ui-success-'+i,problem_id:current.problem_id,problem_title:'Success '+i,status:'AC',difficulty:1000,submitted_at:stamp})]);
  reconcileTimers(db,account,stamp);
}
const lastLife=JSON.parse(db.prepare('SELECT life_json FROM dan_stages WHERE session_id=? AND stage_index=4').get(successSession).life_json);
assert.equal(lastLife.recoverySeconds,0);assert.equal(lastLife.remainingSeconds,4200);
await cdp.call('Emulation.setDeviceMetricsOverride',{width:1280,height:1200,deviceScaleFactor:1,mobile:false},sessionId);

await cdp.call('Page.navigate',{url:origin+'/dan.html'},sessionId);
await waitFor("document.querySelector('.dx-result[open]')");
assert.match(await evaluate("document.querySelector('.dan-sheet-strip').textContent"),/本轮结束/);
assert.doesNotMatch(await evaluate("document.querySelector('.dan-sheet-strip').textContent"),/待恢复/);
await evaluate("document.querySelector('.dx-result-next').click()");
await waitFor("document.querySelector('.dan-result[open]')");
assert.deepEqual(await evaluate("[...document.querySelectorAll('.dan-track-stamp')].map(n=>n.alt)"),['可','可','可','可']);
assert.equal(await evaluate("document.querySelector('.dan-life-time').textContent"),'70:00');
await shot('challenge-success');
// Editing an overnight challenge keeps its duration; ordinary entry still caps at 24 hours.
const overnight=await handleApi(ctx,{method:'POST',pathname:'/api/dan/start',params:new URLSearchParams(),body:{userId:user,kind:'challenge',tier:'beginner',tz:480}});
assert.equal(overnight.status,200);
await handleApi(ctx,{method:'POST',pathname:'/api/dan/claim',params:new URLSearchParams(),body:{userId:user,sessionId:overnight.body.session.id}});
const longTimer=db.prepare("SELECT * FROM practice_timers WHERE status='running'").get(),longEnd=Math.floor(Date.now()/1000);
db.prepare('UPDATE practice_timers SET started_at=? WHERE id=?').run(longEnd-90000,longTimer.id);
db.prepare('UPDATE dan_stages SET claimed_at=? WHERE timer_id=?').run(longEnd-90000,longTimer.id);
repo.saveSubmissions(account,[submission('codeforces',{submission_id:'ui-overnight',problem_id:longTimer.problem_id,problem_title:'Overnight challenge',status:'AC',difficulty:1000,submitted_at:longEnd})]);
reconcileTimers(db,account,longEnd);
const longId=db.prepare('SELECT attempt_id FROM practice_timers WHERE id=?').get(longTimer.id).attempt_id;
await cdp.call('Page.navigate',{url:origin+'/dx.html?view=history'},sessionId);
await waitFor("[...document.querySelectorAll('.practice-history-card')].some(n=>n.textContent.includes('Overnight challenge'))");
await evaluate("[...document.querySelectorAll('.practice-history-card')].find(n=>n.textContent.includes('Overnight challenge')).querySelector('button').click()");
assert.equal(await evaluate("document.querySelector('#timeHours').value"),'25');
assert.equal(await evaluate("document.querySelector('#timeForm').checkValidity()"),true);
await evaluate("document.querySelector('#practiceKind').value='assisted';document.querySelector('#timeSubmit').click()");
await waitFor("document.querySelector('#timeModal').hidden");
const corrected=db.prepare('SELECT seconds,practice_kind FROM practice_attempts WHERE id=?').get(longId);
assert.equal(corrected.seconds,90000);assert.equal(corrected.practice_kind,'assisted');
await waitFor("!document.querySelector('#timeSubmit').disabled");
await evaluate("document.querySelector('#practiceBtn').click()");
assert.equal(await evaluate("document.querySelector('#timeHours').max"),'24');
await evaluate("document.querySelector('#practiceProblem').value='manual-preview';document.querySelector('#timeHours').value='24';document.querySelector('#timeMinutes').value='1';document.querySelector('#timeSubmit').click()");
await waitFor("document.querySelector('#timeStatus').textContent.includes('不能超过 24 小时')");
assert.equal(db.prepare("SELECT count(*) n FROM practice_attempts WHERE problem_id='manual-preview'").get().n,0);
assert.equal(errors.length,0,JSON.stringify(errors));
assert.equal(missingAssets.length,0,'Missing local assets: '+JSON.stringify([...new Set(missingAssets)]));
console.log('PASS: homepage, update prompt, legacy admin link, practice center, real APIs and desktop browser; independent timing, pause/recovery/new tab, failure propagation, retained scores, avatar, real-score isolation, accessible sprites, reduced motion, all-page themes, guide and overnight record editing.');
}finally{cdp?.close();child.kill();server.close();db.close();}
