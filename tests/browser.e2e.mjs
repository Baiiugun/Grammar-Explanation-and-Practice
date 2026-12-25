import {PGlite} from '@electric-sql/pglite';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,extname} from 'node:path';
import assert from 'node:assert/strict';

// Manual integration test. Uses an isolated local database, never the live backend.
// Requires private seeds for every published course and Chrome (CHROME_BIN may override).
const legacyDatabase=process.env.GEP_TEST_LEGACY_DB==='1';
const db=new PGlite(),uid='10000000-0000-4000-8000-000000000001';
const docs=resolve('docs'),catalog=JSON.parse(await readFile(join(docs,'data/catalog.json')));
const published=catalog.modules.filter(m=>m.published);
const publishedBanks=new Map(await Promise.all(published.map(async entry=>[entry.id,JSON.parse(await readFile(join(docs,entry.versions[entry.release].path)))])));
const module=publishedBanks.get('S04');
await db.exec(`create role anon; create role authenticated; create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth to anon,authenticated;
create function public.is_teacher() returns boolean language sql stable as $$ select auth.uid()='${uid}'::uuid $$;
grant execute on function public.is_teacher() to authenticated;`);
await db.exec(await readFile('supabase/01-grammar-platform.sql','utf8'));
for(const entry of published)await db.exec(await readFile('部署-老师执行/02-'+entry.id+'-题库.sql','utf8'));
await db.exec(await readFile('supabase/02-teacher-management.sql','utf8'));
// Create an account with the old schema, before recoverable links are installed.
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);
const legacyStudent=(await db.query("select public.gep_teacher_issue_student('E2EOLD',false) as student")).rows[0].student;
const legacyLinkHash=new URLSearchParams({student:legacyStudent.code,key:legacyStudent.key}).toString();
if(!legacyDatabase){
  const migrations=process.env.GEP_TEACHER_SQL
    ? await readFile(process.env.GEP_TEACHER_SQL,'utf8')
    : (await Promise.all(['03-roster-links.sql','04-practice-details.sql'].map(name=>readFile(join('supabase',name),'utf8')))).join('\n');
  await db.exec(migrations);
  const migrationResults=await db.exec(migrations);
  if(process.env.GEP_TEACHER_SQL){
    assert.deepEqual(migrationResults.at(-1).rows,[{roster_links_installed:true,practice_details_installed:true}]);
  }
}
const syntaxModules=Object.fromEntries(['S01','S02','S03'].map(id=>[id,publishedBanks.get(id)]));
const syntaxAnswers=Object.fromEntries((await db.query("select question_id,payload from gep_private.questions where module_id in ('S01','S02','S03')")).rows.map(r=>[r.question_id,r.payload]));
const lexicalModules=Object.fromEntries(['W01','W03'].map(id=>[id,publishedBanks.get(id)]));
const lexicalAnswers=Object.fromEntries((await db.query("select question_id,payload from gep_private.questions where module_id in ('W01','W03') and group_id='all'")).rows.map(r=>[r.question_id,r.payload]));
const wModule=publishedBanks.get('W11');
const wAnswers=Object.fromEntries((await db.query("select question_id,payload from gep_private.questions where module_id='W11' and group_id='ALL'")).rows.map(r=>[r.question_id,r.payload]));
const answerRows=(await db.query("select question_id,payload from gep_private.questions where group_id='B03' and module_id='S04' order by position")).rows;
const answers=Object.fromEntries(answerRows.map(r=>[r.question_id,r.payload]));
let port,queue=Promise.resolve(),requests=[];
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml'};
function respond(res,status,data){res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));}
const server=createServer(async(req,res)=>{
 try{
   const u=new URL(req.url,'http://localhost');
   if(u.pathname==='/assets/config.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(`window.GEP_CONFIG={url:'http://127.0.0.1:${port}/mock',anonKey:'test-anon'}`);return;}
   if(u.pathname.startsWith('/mock/auth/v1/token')){respond(res,200,{access_token:'test-teacher',refresh_token:'test-refresh',expires_in:3600});return;}
   if(u.pathname==='/mock/auth/v1/logout'){respond(res,200,{});return;}
   if(u.pathname.startsWith('/mock/rest/v1/rpc/')){
     const name=u.pathname.split('/').at(-1),body=JSON.parse((await Array.fromAsync(req)).join('')||'{}');
     assert.match(name,/^gep_[a-z_]+$/);assert.ok(Object.keys(body).every(k=>/^p_[a-z_]+$/.test(k)));
     const kind=req.headers.authorization==='Bearer test-teacher'?'authenticated':'anon';
     const work=queue.then(async()=>{
       await db.exec('reset role; set role '+kind);await db.query("select set_config('request.jwt.claim.sub',$1,false)",[kind==='authenticated'?uid:'']);
       const args=Object.entries(body),sql='select public.'+name+'('+args.map(([k],i)=>k+' => $'+(i+1)).join(',')+') as value';
       const params=args.map(([k,v])=>['p_answers','p_reviews'].includes(k)?JSON.stringify(v):v);
       const result=(await db.query(sql,params)).rows[0].value;requests.push({name,kind,ok:true});respond(res,200,result);
     });queue=work.catch(e=>{
       requests.push({name,kind,ok:false});
       if(e.code==='42883')respond(res,404,{code:'PGRST202',message:'Could not find the function in the schema cache'});
       else respond(res,400,{message:e.message});
     });return;
   }
   const path=resolve(docs,'.'+decodeURIComponent(u.pathname==='/'?'/index.html':u.pathname));
   if(!path.startsWith(docs+'/')){respond(res,404,{});return;}
   const data=await readFile(path);res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream'});res.end(data);
 }catch(e){respond(res,404,{message:e.message});}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;const base='http://127.0.0.1:'+port+'/';
const profile=await mkdtemp(join(tmpdir(),'gep-e2e-')),downloads=join(profile,'downloads');
const chrome=spawn(process.env.CHROME_BIN||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'chromium'),['--headless','--disable-gpu','--mute-audio','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
let socket;const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try{
 let debugPort;for(let i=0;i<80;i++){try{debugPort=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];break;}catch{await sleep(100);}}
 assert.ok(debugPort,'Chrome started');const tabs=await(await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
 let seq=0;const pending=new Map(),errors=[];
 socket.addEventListener('message',event=>{const x=JSON.parse(event.data);if(x.id){const p=pending.get(x.id);if(p){pending.delete(x.id);x.error?p.reject(Error(x.error.message)):p.resolve(x.result);}}else if(x.method==='Runtime.exceptionThrown')errors.push(x.params.exceptionDetails);});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
 async function ev(expression){const x=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(JSON.stringify(x.exceptionDetails));return x.result.value;}
 async function wait(expression,description=expression){for(let i=0;i<120;i++){try{if(await ev(expression))return;}catch{}await sleep(50);}throw Error('Timed out: '+description+' · '+await ev('decodeURIComponent(location.pathname)'));}
 async function click(selector){await wait('!!document.querySelector('+JSON.stringify(selector)+')');await ev('document.querySelector('+JSON.stringify(selector)+').click()');}
 async function trustedClick(selector){await wait('!!document.querySelector('+JSON.stringify(selector)+')');const point=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});}
 async function value(selector,text){await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(text)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);}
 async function open(path){
   const url=new URL(path,base);
   const navigation=await send('Page.navigate',{url:url.href});
   assert.ok(!navigation.errorText,navigation.errorText);
   await wait('location.pathname==='+JSON.stringify(url.pathname)+'&&document.readyState==="complete"','document loaded');
 }
 const route=async(id,view)=>{await ev('location.hash='+JSON.stringify('#g'+id+'/'+view));await wait(`document.querySelector('.nav-link[aria-current]')?.dataset.group===${JSON.stringify(id)}&&document.querySelector('.tab[aria-selected=true]')?.dataset.view===${JSON.stringify(view)}`,id+' '+view);};
 const trial=()=>send('Page.captureScreenshot',{format:'png'}).then(x=>Buffer.from(x.data,'base64'));
 await send('Runtime.enable');await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
 await send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
 await open('');await wait('document.querySelectorAll(".module").length==='+catalog.modules.length,'course index');assert.equal(await ev('document.querySelectorAll(".module.active").length'),published.length);
 await writeFile('/tmp/gep-home.png',await trial());
 const teacher='作答与任务-老师登录版本.html';await open(teacher);await wait('!!document.querySelector("#login-form")');
 await value('#email','test@example.org');await value('#password','offline-test');await click('#login-form button[type=submit]');await wait('!document.querySelector("#workspace").hidden','teacher login');
 assert.equal(await ev('document.querySelector("#link-module").value'),'');
 await ev('Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>window.copiedLink=value},configurable:true})');
 await click('#copy-class');await wait('!!window.copiedLink');
 const classLink=await ev('window.copiedLink');assert.equal(new URL(classLink).pathname,'/');assert.ok(new URLSearchParams(new URL(classLink).hash.slice(1)).has('join'));
 await value('#new-code','HZY');await click('#issue-student');await wait('!!document.querySelector("#student-link-box .linkbox")','issue student');
 const studentLink=await ev('document.querySelector("#student-link-box .linkbox").textContent');
 assert.equal(new URL(studentLink).pathname,'/');assert.equal(new URL(studentLink).searchParams.get('module'),null,'all-course personal link');
 await click('[data-tab=assign]');await ev("[...document.querySelectorAll('[data-pick-student]')].find(b=>b.closest('label').innerText.trim()==='HZY').click()");await click('[data-pick-group=B03]');await value('#assign-title','板块回练测试');await value('#assign-due','2026-12-20T19:30');await click('#assign-submit');await wait('document.querySelector("#site-message").textContent.includes("已布置 1 个任务")','assignment');
 await writeFile('/tmp/gep-teacher-assign.png',await trial());
 await open(studentLink);await wait('document.querySelector("#catalog-account-status")?.textContent.includes("HZY")','all-course personal link authentication');
 assert.equal(await ev('document.querySelectorAll(".module.active").length'),published.length);
 assert.equal(await ev('location.hash'),'','personal token removed after authentication');
 await click('.module.active[data-module=S04]');await wait('document.querySelector("#account-btn")?.textContent.includes("HZY")','student authentication');await wait('document.querySelectorAll(".group-row").length===36','course groups');
 assert.equal(await ev('document.querySelectorAll(".nav-link").length'),36);assert.ok(await ev('document.querySelector("#panel").textContent.includes("时态与语态部分的十个难点")'));assert.equal(await ev('document.querySelectorAll(".lecture tbody tr").length'),10);await writeFile('/tmp/gep-student-overview.png',await trial());
 await click('#account-btn');await wait('!document.querySelector("#account-overlay").hidden');await click('#account-close');
 await click('[data-view=tasks]');await wait('!!document.querySelector(".task-card")','task visibility');await click('.task-card a');await wait('document.querySelectorAll(".question").length===6','task choice');
 const assigned=module.groups.find(g=>g.id==='B03');const choices=assigned.questions.filter(q=>q.type==='choice'),writes=assigned.questions.filter(q=>q.type==='write');
 for(const [i,q] of choices.entries()){const n=i===0?(answers[q.id].correct+1)%q.options.length:answers[q.id].correct;await click(`input[data-qid="${q.id}"][value="${n}"]`);}
 await sleep(800);await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','choice submit');assert.equal(await ev('document.querySelectorAll(".feedback.good").length'),5);assert.equal(await ev('document.querySelectorAll(".feedback.bad").length'),1);
 await click('[data-view=write]');await wait('document.querySelectorAll("textarea[data-qid]").length===6','task writing');
 for(const [i,q] of writes.entries())await value(`textarea[data-qid="${q.id}"]`,i===0?'I works here.':answers[q.id].answer);
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','writing submit');assert.equal(await ev('document.querySelectorAll(".feedback.good").length'),5);assert.equal(await ev('document.querySelectorAll(".feedback.review").length'),1);await writeFile('/tmp/gep-student-write.png',await trial());
 const assignedURL=await ev('location.href');await click('[data-view=tasks]');await wait('document.querySelector(".task-chip")?.textContent==="已完成"','task completed');
 await open(teacher);await wait('!document.querySelector("#workspace").hidden','teacher session restored');await wait('document.querySelector("#teacher-panel").textContent.includes("已完成")','teacher progress');await ev("[...document.querySelectorAll('[data-student-review]')].find(b=>b.closest('tr').cells[0].textContent.trim()==='HZY').click()");await wait('document.querySelectorAll(".answer-row").length===12','student answers');
 await click('[data-review-filter=pending]');await wait('document.querySelectorAll("[data-write-key]").length===1','pending writing');await click('[data-write-key]');await value('[data-feedback-key]','检查第三人称单数');await click('[data-grade=partial]');await wait('document.querySelector("#site-message").textContent.includes("已批改 1")','batch grade');
 await click('[data-review-filter=all]');await wait('document.querySelectorAll(".answer-row").length===12');assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("部分正确")'));
 await writeFile('/tmp/gep-teacher-review.png',await trial());
 await click('#export-one');await wait('document.querySelector("#site-message").textContent.includes("已整理 1")','Markdown export');
 await click('#export-all');await wait('document.querySelector("#site-message").textContent.includes("已整理 2")','ZIP export includes both students');
 let files=[];for(let i=0;i<30;i++){files=await readdir(downloads).catch(()=>[]);if(files.some(f=>f.endsWith('.md'))&&files.some(f=>f.endsWith('.zip')))break;await sleep(100);}
 assert.ok(files.some(f=>/^HZY_\d{8}_\d{6}\.md$/.test(f)),JSON.stringify(files));const markdown=await readFile(join(downloads,files.find(f=>f.endsWith('.md'))),'utf8');assert.ok(markdown.includes('检查第三人称单数'));assert.ok(markdown.includes('部分正确'));assert.ok(files.some(f=>f.endsWith('.zip')));await writeFile('/tmp/gep-test-export.zip',await readFile(join(downloads,files.find(f=>f.endsWith('.zip')))));
 await open(assignedURL);await wait('document.querySelector("#panel").textContent.includes("检查第三人称单数")','student receives teacher feedback');
 await open('study.html?module=S04&teacher=1#g09/write');await wait('document.querySelector("#account-btn").textContent==="教师试做"','teacher trial');
 const q=module.groups.find(g=>g.id==='09').questions.find(q=>q.type==='write');await value(`textarea[data-qid="${q.id}"]`,'This is a teacher trial.');await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','teacher trial submit');
 await open(teacher);await wait('!document.querySelector("#workspace").hidden');await wait('document.querySelector("#teacher-panel").textContent.includes("HZY")');assert.equal(await ev('[...document.querySelectorAll("[data-student-review]")].find(b=>b.closest("tr").cells[0].textContent.trim()==="HZY")?.closest("tr")?.cells[2].textContent'),'2');
 await open('study.html?module=S04');await wait('document.querySelectorAll(".group-row").length===36');let c=0,w=0;
 for(const g of module.groups){for(const view of ['lecture','choice','write']){await route(g.id,view);const n=await ev('document.querySelectorAll(".question").length');if(view==='choice')c+=n;if(view==='write')w+=n;if(view!=='lecture'){assert.equal(n,g.questions.filter(q=>q.type===view).length,g.id+' '+view);if(n)assert.ok(await ev('[...document.querySelectorAll("[data-submit]")].every(b=>b.textContent==="提交")'));}}}
 assert.deepEqual([c,w],[192,90]);await route('12','lecture');assert.ok(await ev('document.querySelector("#panel").textContent.includes("一般现在时小结")'));await route('30','lecture');assert.ok(await ev('document.querySelector("#panel").textContent.includes("回看全讲")'));await route('24','lecture');await wait('!!document.querySelector(".lecture img")&&document.querySelector(".lecture img").naturalWidth>0','lecture illustration');
 await route('04','lecture');await wait('document.querySelector(".lecture img")?.naturalWidth>0','new S04 illustration');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await route('B04','write');assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));await writeFile('/tmp/gep-mobile.png',await trial());
 // W11 uses the same identity, draft, submission and teacher APIs while retaining
 // the original categories, rule cards, batches and two-field spelling exercise.
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
 await open(teacher+'?module=W11');await wait('!document.querySelector("#workspace").hidden&&!!document.querySelector("#link-module")');
 assert.equal(await ev('document.querySelector("#link-module").value'),'W11');
 assert.ok(await ev('document.querySelector("#trial-link").href.includes("module=W11")'));
 await value('#new-code','W11T');await click('#issue-student');await wait('document.querySelector("#student-link-box .linkbox")?.textContent.includes("module=W11")','W11 link');
 const wordLink=await ev('document.querySelector("#student-link-box .linkbox").textContent');
 await click('[data-tab=assign]');await click('[data-assign-type=lesson]');
 await click('[data-pick-group=F-plain]');await click('input[data-pick-student]');
 // Select precisely the new W11 student (the roster also contains HZY).
 await ev(`for(const e of document.querySelectorAll('[data-pick-student]')){const wanted=e.closest('label').innerText.includes('W11T');if(e.checked!==wanted)e.click();}`);
 await click('#assign-submit');await wait('document.querySelector("#site-message").textContent.includes("已布置 1 个任务")','W11 assigned');
 await open(wordLink);await wait('document.querySelector("#account-btn")?.textContent.includes("W11T")','W11 student login');
 await wait('!!document.querySelector(".word-forms-content .overview-table")','W11 overview');
 await writeFile('/tmp/gep-w11-overview.png',await trial());
 const wRoute=async(hash,expected)=>{await ev('location.hash='+JSON.stringify(hash));await wait(expected,hash);};
 await wRoute('#lesson/A','document.querySelectorAll(".rule-card").length===9');
 assert.ok(await ev('document.querySelector(".rule-card:nth-child(1)").style!==null'));
 const initialExample=await ev('document.querySelector(".rule-card [data-example] .result-word").hidden');assert.equal(initialExample,true);
 await click('.rule-card [data-reveal]');assert.equal(await ev('document.querySelector(".rule-card [data-example] .result-word").hidden'),false);
 await writeFile('/tmp/gep-w11-lesson.png',await trial());
 for(const [cat,n] of [['B',6],['C',12],['D',15],['E',15],['F',6],['G',6]])await wRoute('#lesson/'+cat,`document.querySelectorAll('.rule-card').length===${n}&&!!document.querySelector('[id^="rule-${cat}-"]')`);
 await wRoute('#choose/focused/A/s','document.querySelectorAll(".exercise-row").length===5');
 assert.equal(await ev('document.querySelectorAll(".feedback-cell.graded").length'),0);
 const aChoice=wModule.groups.find(g=>g.id==='A-s').questions.filter(q=>q.type==='choice');
 for(const [i,q] of aChoice.entries())await click(`input[data-qid="${q.id}"][value="${i===0?1-wAnswers[q.id].correct:wAnswers[q.id].correct}"]`);
 await sleep(850);await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W11 choice submit');
 assert.equal(await ev('document.querySelectorAll(".row-ok").length'),4);assert.equal(await ev('document.querySelectorAll(".row-bad").length'),1);
 await click('[data-word-errors]');assert.equal(await ev('document.querySelectorAll(".exercise-row:not([hidden])").length'),1);await click('[data-word-errors]');
 await writeFile('/tmp/gep-w11-choice.png',await trial());
 await click('[data-view=tasks]');await wait('!!document.querySelector(".task-card")');await click('.task-card a');await wait('document.querySelectorAll(".exercise-row").length===9','W11 assigned pair choices');
 const fGroup=wModule.groups.find(g=>g.id==='F-plain');
 for(const q of fGroup.questions.filter(q=>q.type==='choice'))await click(`input[data-qid="${q.id}"][value="${wAnswers[q.id].correct}"]`);
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")');
 await click('[data-view=write]');await wait('document.querySelectorAll(".word-input").length===18','W11 double spelling fields');
 const fWrites=fGroup.questions.filter(q=>q.type==='write');
 for(const [i,q] of fWrites.entries()){
   const [a,b]=wAnswers[q.id].answer.split(' / ');
   await value(`input[data-qid="${q.id}"][data-word-index="0"]`,i===0?'wrong':a);
   if(i===0){assert.ok(await ev('document.querySelector("#word-count").textContent.includes("0 / 9")'));}
   await value(`input[data-qid="${q.id}"][data-word-index="1"]`,b);
 }
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W11 pair submission');
 assert.equal(await ev('document.querySelectorAll(".row-ok").length'),8);assert.equal(await ev('document.querySelectorAll(".row-bad").length'),1);assert.ok(await ev('document.querySelector(".cloud-banner").textContent.includes("18/18")'));
 await writeFile('/tmp/gep-w11-write.png',await trial());
 const wordTaskUrl=await ev('location.href');await open(wordTaskUrl);await wait('document.querySelectorAll(".feedback-cell.graded").length===9','W11 remote feedback reload');
 await click('[data-view=tasks]');await wait('document.querySelector(".task-chip")?.textContent==="已完成"','W11 task complete');
 await wRoute('#write/mixed/DE','document.querySelectorAll(".exercise-row").length===178');
 await value('input[data-qid="W11-D62-W"]','were and was');await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W11 be submission');
 assert.ok(await ev('document.getElementById("W11-D62-W").classList.contains("row-ok")'));
 await value('input[data-qid="W11-D39-W"]','traveled');await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W11 variant submission');
 assert.ok(await ev('document.getElementById("W11-D39-W").classList.contains("row-ok")'));
 await wRoute('#choose/mixed/ALL','document.querySelectorAll(".exercise-row").length===380');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await wRoute('#gF-plain/write','document.querySelectorAll(".word-input").length===18');
 assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'W11 practice fits mobile');await writeFile('/tmp/gep-w11-mobile.png',await trial());
 await wRoute('#lesson/F','document.querySelectorAll(".rule-card").length===6');assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'W11 lesson fits mobile');
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
 await open(teacher+'?module=W11');await wait('!document.querySelector("#workspace").hidden&&!!document.querySelector("#link-module")');await wait('document.querySelector("#teacher-panel").textContent.includes("W11T")');
 assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("18/18")'),'teacher sees W11 task progress');
 await ev(`Array.from(document.querySelectorAll('[data-student-review]')).find(b=>b.closest('tr').innerText.includes('W11T')).click()`);
 await wait('document.querySelectorAll(".answer-row").length>=23','teacher sees W11 responses');
 assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("were and was")'));
 await writeFile('/tmp/gep-w11-teacher.png',await trial());
 // W01: continuous lesson and four-choice article review, plus a write-only task.
 await open('study.html?module=W01');await wait('!!document.querySelector(".lexical-content #overview-panel")&&document.querySelector("#account-btn").textContent.includes("W11T")','W01 shared student');
 assert.equal(await ev('document.querySelectorAll("[data-course-pdf]").length'),2);
 assert.ok(await ev('[...document.querySelectorAll("[data-course-pdf]")].every(x=>x.href.includes("data/w01-")&&x.href.endsWith(".pdf"))'));
 await writeFile('/tmp/gep-w01-overview.png',await trial());
 await wRoute('#lesson/n5','document.querySelectorAll(".lesson-card[id]").length===14&&!!document.querySelector("#lesson-n5")');
 await writeFile('/tmp/gep-w01-lesson.png',await trial());
 await wRoute('#choose/mixed','document.querySelectorAll(".qcard").length===30');
 assert.ok(await ev('[...document.querySelectorAll(".qcard")].every(q=>q.querySelectorAll(".option").length===4&&!q.querySelector(".feedback:not([hidden])"))'));
 const articles=lexicalModules.W01.groups.find(g=>g.id==='mixed').questions;
 await click(`input[data-qid="${articles[0].id}"][value="${lexicalAnswers[articles[0].id].correct}"]`);
 await click(`input[data-qid="${articles[1].id}"][value="${(lexicalAnswers[articles[1].id].correct+1)%4}"]`);
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W01 article submit');
 assert.equal(await ev('document.querySelectorAll(".feedback:not([hidden])").length'),2);assert.ok(await ev('document.querySelector("#lexical-result").textContent.includes("正确 1 · 错误 1")'));
 await writeFile('/tmp/gep-w01-practice.png',await trial());
 await wRoute('#choose/all','document.querySelectorAll(".qcard").length===103');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await wRoute('#choose/mixed','document.querySelectorAll(".qcard").length===30');assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'W01 mobile');
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
 await open(teacher+'?module=W01');await wait('!document.querySelector("#workspace").hidden&&!!document.querySelector("#link-module")');
 await click('[data-tab=assign]');await click('[data-assign-type=lesson]');await click('[data-pick-group=n7]');
 await ev(`Array.from(document.querySelectorAll('[data-pick-student]')).find(x=>x.closest('label').innerText.includes('W11T')).click()`);
 await click('#assign-submit');await wait('document.querySelector("#site-message").textContent.includes("已布置 1 个任务")','W01 writing assignment');
 await open('study.html?module=W01#tasks');await wait('Array.from(document.querySelectorAll(".task-card")).some(c=>c.textContent.includes("规则变化"))');
 await ev(`Array.from(document.querySelectorAll('.task-card')).find(c=>c.textContent.includes('规则变化')).querySelector('a').click()`);
 await wait('document.querySelectorAll(".write-input").length===6','write-only task starts in writing');
 for(const q of lexicalModules.W01.groups.find(g=>g.id==='n7').questions)await value(`input[data-qid="${q.id}"]`,lexicalAnswers[q.id].answer);
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W01 writing submit');
 assert.ok(await ev('document.querySelector(".cloud-banner").textContent.includes("6/6")'));
 // W03: 18 recordings and two-field accepted variants, with the exact source questions.
 await open('study.html?module=W03');await wait('!!document.querySelector(".lexical-content #overview-panel")&&document.querySelector("#account-btn").textContent.includes("W11T")');
 await wRoute('#lesson/s1','document.querySelectorAll(".lesson-card[id]").length===12');
 await ev(`{const OriginalAudio=window.Audio;window.Audio=function(url){const a=new OriginalAudio(url);window.testWordAudio=a;return a;}}`);
 await sleep(150);
 await trustedClick('[data-say=big]');await wait('!!window.testWordAudio&&window.testWordAudio.currentTime>0','W03 original recording playback');
 assert.ok(await ev('window.testWordAudio.currentSrc.startsWith("data:audio/mpeg;base64,")&&window.testWordAudio.duration>0'));
 await writeFile('/tmp/gep-w03-lesson.png',await trial());
 await wRoute('#choose/s1','document.querySelectorAll(".qcard").length===6');
 await sleep(150);
 await trustedClick('[data-say=old]');await wait('!!window.testWordAudio&&window.testWordAudio.currentTime>0','W03 practice recording playback');
 const syllable=lexicalModules.W03.groups.find(g=>g.id==='s1').questions[0];await click(`input[data-qid="${syllable.id}"][value="${lexicalAnswers[syllable.id].correct}"]`);await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")');
 await wRoute('#write/f5','document.querySelectorAll(".write-input").length===10');
 await value('input[data-qid="W03-040"][data-word-index="0"]','more polite');await value('input[data-qid="W03-040"][data-word-index="1"]','the most polite');
 await value('input[data-qid="W03-038"][data-word-index="0"]','carefuller');await value('input[data-qid="W03-038"][data-word-index="1"]','most careful');
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','W03 variants submit');
 assert.equal(await ev('document.getElementById("W03-040").querySelectorAll(".write-input.ok").length'),2);
 assert.equal(await ev('document.getElementById("W03-038").querySelectorAll(".write-input.no").length'),1);
 await writeFile('/tmp/gep-w03-practice.png',await trial());
 await wRoute('#write/all','document.querySelectorAll(".qcard").length===45');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await wRoute('#write/mixed','document.querySelectorAll(".write-input").length===16');assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),'W03 mobile');
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
 await open(teacher+'?module=W03');await wait('!document.querySelector("#workspace").hidden&&!!document.querySelector("#link-module")');
 assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("W01")&&document.querySelector("#teacher-panel").textContent.includes("W03")&&document.querySelector("#teacher-panel").textContent.includes("6/6")'));
 await ev(`Array.from(document.querySelectorAll('[data-student-review]')).find(b=>b.closest('tr').innerText.includes('W11T')).click()`);
 await wait('document.querySelector("#teacher-panel").textContent.includes("more polite / the most polite")','teacher sees W03 accepted variant');
 assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("W01 · 综合回练")'));
 // S01–S03 use the source group IDs and display numbers while sharing tracked tasks.
 for(const [id,choice,write,taskGroup] of [['S01',92,167,'B01W'],['S02',95,93,'01'],['S03',100,217,'B01W']]){
   const bank=syntaxModules[id];await open('study.html?module='+id);
   await wait('document.querySelectorAll(".group-row").length==='+bank.groups.length,id+' overview');
   let totals={choice:0,write:0};
   for(const g of bank.groups)for(const kind of ['choice','write']){
     await route(g.id,kind);
     const originals=g.questions.filter(q=>q.type===kind);
     const rendered=await ev('[...document.querySelectorAll(".question")].map(q=>[q.id,q.querySelector(".q-no").textContent])');
     assert.deepEqual(rendered,originals.map(q=>[q.id,q.display_id]),id+' '+g.id+' '+kind);
     totals[kind]+=rendered.length;
   }
   assert.deepEqual(totals,{choice,write});
   if(id==='S02'){
     await route('01','lecture');await wait('!!document.querySelector(".s02-lecture table")');
   }else{
     const [block,topic]=id==='S01'?['S01-B02','S01-05Q']:['S03-B02','S03-07T'];
     await wRoute('#'+block+'/lesson/'+topic,'!!document.querySelector("#lecture-'+topic.slice(4)+'")');
     assert.ok(await ev('document.querySelectorAll(".syntax-topic h2").length>2'));
   }
   await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
   await route(bank.groups[0].id,'lecture');assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),id+' mobile lecture');
   await route(taskGroup,'write');assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'),id+' mobile exercise');
   await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
   await open(teacher+'?module='+id);await wait('!document.querySelector("#workspace").hidden');
   await click('[data-tab=assign]');await click('[data-assign-type=lesson]');await click('[data-pick-group="'+taskGroup+'"]');
   await ev("Array.from(document.querySelectorAll('[data-pick-student]')).find(x=>x.closest('label').innerText.includes('W11T')).click()");
   await click('#assign-submit');await wait('document.querySelector("#site-message").textContent.includes("已布置 1 个任务")',id+' assignment');
   await open('study.html?module='+id+'#tasks');await wait('!!document.querySelector(".task-card a")');
   await click('.task-card a');
   const assigned=bank.groups.find(g=>g.id===taskGroup);
   await wait('document.querySelectorAll(".question").length==='+assigned.questions.filter(q=>q.type==='choice').length,id+' assigned choice');
   for(const q of assigned.questions.filter(q=>q.type==='choice'))await click('input[data-qid="'+q.id+'"][value="'+syntaxAnswers[q.id].correct+'"]');
   await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")',id+' choice submit');
   await click('[data-view=write]');
   await wait('document.querySelectorAll("textarea[data-qid]").length==='+assigned.questions.filter(q=>q.type==='write').length,id+' assigned write');
   for(const q of assigned.questions.filter(q=>q.type==='write'))await value('textarea[data-qid="'+q.id+'"]',syntaxAnswers[q.id].answer);
   await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")',id+' write submit');
   assert.ok(await ev('document.querySelector(".cloud-banner").textContent.includes("'+assigned.questions.length+'/'+assigned.questions.length+'")'),id+' complete task');
   await open(teacher+'?module='+id);await wait('!document.querySelector("#workspace").hidden&&!!document.querySelector("#link-module")');
   await ev("Array.from(document.querySelectorAll('[data-student-review]')).find(b=>b.closest('tr').innerText.includes('W11T')).click()");
   await wait('document.querySelector("#teacher-panel").textContent.includes("'+id+' ·")',id+' teacher sees submitted exercise');
 }
 // Verify numbered examples in the actual lecture DOM, including text nodes
 // before the first element. Query each continuous block once.
 let numberedExamples=0;
 for(const entry of published){
   const course=publishedBanks.get(entry.id),revisionFile=entry.versions[entry.release].lecture;
   const revision=revisionFile?JSON.parse(await readFile(join(docs,revisionFile.path))).lectures:null;
   const views=new Map();
   for(const group of course.groups){
     const lecture=revision?.[group.id]??group.lecture??'';
     const count=[...lecture.matchAll(/\bclass\s*=\s*(["'])([^"']*)\1/g)]
       .filter(([,,classes])=>classes.split(/\s+/).some(name=>name==='index'||name==='idx')).length;
     if(!count)continue;
     const scope=course.format==='syntax-blocks'?group.part:group.id;
     const view=views.get(scope)||{id:group.id,count:0};
     view.count+=count;
     views.set(scope,view);
   }
   if(!views.size)continue;
   await open('study.html?module='+course.module_id);
   await wait('document.querySelector("#module-code")?.textContent==='+JSON.stringify(course.module_id)+'&&!!document.querySelector(".nav-link")',course.module_id+' lecture navigation ready');
   for(const {id,count} of views.values()){
     await route(id,'lecture');
     const result=await ev(`(()=>{
       const markers=[...document.querySelectorAll('#panel .example .en .index')];
       const labels=[...document.querySelectorAll('#panel .s02-lecture .idx')];
       const hasContent=node=>node.nodeType===Node.ELEMENT_NODE||node.nodeType===Node.TEXT_NODE&&node.textContent.trim();
       const misplaced=markers.filter(marker=>{
         const english=marker.closest('.en');
         const first=Array.from(english.childNodes).find(hasContent);
         return first!==marker||!/^\\s/.test(marker.nextSibling?.textContent??'');
       });
       // S02 uses its own labels for numbered notes and table rows. A pair
       // of consecutive labels is valid when both precede the note text.
       for(const label of labels){
         const siblings=Array.from(label.parentNode.childNodes);
         if(siblings.slice(0,siblings.indexOf(label)).some(node=>hasContent(node)&&!node.classList?.contains('idx')))misplaced.push(label);
       }
       return {count:markers.length+labels.length,misplaced:misplaced.map(marker=>marker.textContent.trim())};
     })()`);
     assert.equal(result.count,count,course.module_id+' '+id+' numbered examples rendered');
     assert.deepEqual(result.misplaced,[],course.module_id+' '+id+' example numbers must start the English sentence and be followed by a space');
     numberedExamples+=count;
   }
 }
 assert.ok(numberedExamples>0,'numbered lecture examples were exercised');
 // Every newly published course is automatically included in the shared catalog
 // and blank-writing checks. Existing courses use representative untouched groups.
 const representativeGroups={S01:'B01',S02:'B01',S03:'B01',S04:'B04',W01:'all',W03:'all',W11:'ALL'};
 const blankScopes=[];
 const visibleReference='.feedback .reference,.feedback .answer-text,.feedback-cell.graded .feedback-answer';
 for(const course of publishedBanks.values()){
   await open('');
   await wait('document.querySelector("#catalog-account-status")?.textContent.includes("W11T")',course.module_id+' shared identity at catalog');
   await click('.module.active[data-module="'+course.module_id+'"]');
   await wait('document.querySelector("#module-code")?.textContent==='+JSON.stringify(course.module_id)+'&&document.querySelector("#account-btn")?.textContent.includes("W11T")',course.module_id+' accessible from general catalog');
   const writingGroups=course.groups.filter(g=>g.questions.some(q=>q.type==='write'));
   const group=writingGroups.find(g=>g.id===representativeGroups[course.module_id])||writingGroups[0];
   if(!group)continue; // A course may have only selection exercises.
   const n=group.questions.filter(q=>q.type==='write').length;
   assert.ok(n,course.module_id+' writing group');
   blankScopes.push([course.module_id,group.id]);
   const url='study.html?module='+course.module_id+'#g'+group.id+'/write';
   const rendered='document.querySelector("#module-code")?.textContent==='+JSON.stringify(course.module_id)+'&&document.querySelector(".tab[aria-selected=true]")?.dataset.view==="write"&&document.querySelectorAll(".question").length==='+n;
   await ev('location.hash='+JSON.stringify('#g'+group.id+'/write'));
   await wait(rendered,course.module_id+' blank writing');
   assert.ok(await ev('[...document.querySelectorAll("textarea[data-qid],input[data-qid]")].every(e=>!e.value)'),course.module_id+' no input');
   assert.equal(await ev('document.querySelectorAll('+JSON.stringify(visibleReference)+').length'),0);
   await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")',course.module_id+' blank writing submitted');
   await wait('document.querySelectorAll('+JSON.stringify(visibleReference)+').length==='+n,course.module_id+' every answer revealed');
   assert.ok(await ev('document.querySelector("#panel").textContent.includes("未作答")&&document.querySelector("#panel").textContent.includes("已答 0 / ")'));
   assert.ok(await ev('[...document.querySelectorAll("textarea[data-qid],input[data-qid]")].every(e=>!e.value)'));
   await open(url);await wait(rendered);await wait('document.querySelectorAll('+JSON.stringify(visibleReference)+').length==='+n,course.module_id+' restored reference answers');
 }
 await open(teacher);await wait('!document.querySelector("#workspace").hidden&&!!document.querySelector("#link-module")');
 for(const [course,group] of blankScopes){
   const selector='[...document.querySelectorAll("[data-remove=practice]")].some(b=>{const [,module,version,id]=JSON.parse(b.dataset.target);return module==='+JSON.stringify(course)+'&&id==='+JSON.stringify(group)+'&&b.closest("tr").textContent.includes("W11T")&&!b.disabled;})';
   await wait(selector,course+' teacher has progress removal permission');
 }
 await ev("Array.from(document.querySelectorAll('[data-student-review]')).find(b=>b.closest('tr').innerText.includes('W11T')).click()");
 await wait('document.querySelector("#teacher-panel").textContent.includes("未作答")','teacher sees skipped writing');
 assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("（空白）")'));
 await click('[data-review-filter=pending]');
 assert.ok(await ev('[...document.querySelectorAll(".answer-row")].every(r=>!r.textContent.includes("未作答"))'));
 // Existing and newly assigned links work without a saved browser login.
 const rosterLinkButton=code=>'[...document.querySelectorAll("[data-student-link]")].find(b=>b.closest("tr").cells[0].textContent.trim()==='+JSON.stringify(code)+')';
 async function readRosterLink(code){
   await wait('!!('+rosterLinkButton(code)+')','roster link button for '+code);
   await ev(rosterLinkButton(code)+'.click()');
   await wait('document.querySelector("#student-link-dialog").open&&!!document.querySelector("#student-link-url").value','personal link from roster');
   await ev('Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>window.copiedLink=value},configurable:true});window.copiedLink=null;');
   await click('#student-link-copy');await wait('!!window.copiedLink','copy personal link');
   const shown=await ev('document.querySelector("#student-link-url").value');
   assert.equal(await ev('window.copiedLink')===shown,true,'the copied link matches the displayed link');
   if(process.env.GEP_TEST_SCREENSHOTS&&code===legacyStudent.code&&new URL(shown).pathname==='/'){
     await ev('document.querySelector("#student-link-url").value=location.origin+"/#student=E2EOLD&key="+"demo".repeat(10)');
     await writeFile(join(process.env.GEP_TEST_SCREENSHOTS,'gep-roster-link.png'),await trial());
   }
   await click('#student-link-close');
   return shown;
 }
 async function useStudentLink(link,selector,code){
   await ev('localStorage.removeItem("gep-student-access-v1")');
   await open(link);
   await wait('document.querySelector('+JSON.stringify(selector)+')?.textContent.includes('+JSON.stringify(code)+')','fresh login from personal link');
 }
 const oldAttemptsBefore=requests.filter(r=>r.name==='gep_teacher_issue_student'&&r.ok).length;
 if(legacyDatabase){
  await open(teacher);
  await wait('!!('+rosterLinkButton(legacyStudent.code)+')','legacy roster loaded');
  await ev(rosterLinkButton(legacyStudent.code)+'.click()');
  await wait('document.querySelector("#student-link-status").textContent.includes("学生直登链接与自主练习明细-老师执行.sql")&&document.querySelector("#student-link-status").textContent.includes("无需重置学习码")','old database explains the missing link API');
  assert.ok(await ev('document.querySelector("#student-link-copy").hidden&&document.querySelector("#student-link-url").value===""'));
  assert.equal(requests.filter(r=>r.name==='gep_teacher_issue_student'&&r.ok).length,oldAttemptsBefore,'missing link API does not rotate a student key');
  await click('#student-link-close');
 }else{
  await open(teacher+'?module=S04');await wait('!document.querySelector("#workspace").hidden');
  const legacyCourseLink=await readRosterLink(legacyStudent.code);
  assert.equal(new URL(legacyCourseLink).searchParams.get('module'),'S04');
  await open(teacher);await wait('!document.querySelector("#workspace").hidden');
  const renewedLegacyLink=await readRosterLink(legacyStudent.code);
  assert.equal(new URL(renewedLegacyLink).pathname,'/');
  assert.equal(new URL(renewedLegacyLink).hash===new URL(legacyCourseLink).hash,true,'same fixed code across entry points');
  assert.equal(new URL(renewedLegacyLink).hash==='#'+legacyLinkHash,false,'legacy and recovered code coexist');
  assert.equal(await readRosterLink(legacyStudent.code)===renewedLegacyLink,true,'roster can show and copy the same link again');
  assert.equal(await readRosterLink('HZY')===studentLink,true,'new enrollment keeps its original link');
  assert.equal(requests.filter(r=>r.name==='gep_teacher_issue_student'&&r.ok).length,oldAttemptsBefore,'reading links never reissues a code');

  await useStudentLink(renewedLegacyLink,'#catalog-account-status',legacyStudent.code);
  await useStudentLink(legacyCourseLink,'#account-btn',legacyStudent.code);
 }
 await useStudentLink('#'+legacyLinkHash,'#catalog-account-status',legacyStudent.code);

 // Create two choice submissions, a partially blank writing submission, and a newer draft.
 const practiceUrl='study.html?module=S04#gB03';
 await open(practiceUrl+'/choice');await wait('document.querySelectorAll(".question").length===6');
 const choiceSelector=(q,n)=>'input[data-qid="'+q.id+'"][value="'+n+'"]';
 await click(choiceSelector(choices[0],answers[choices[0].id].correct));
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','first practice submission');
 await click(choiceSelector(choices[1],(answers[choices[1].id].correct+1)%choices[1].options.length));
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','second practice submission');
 await route('B03','write');
 await value('textarea[data-qid="'+writes[0].id+'"]','Simulated practice submission.');
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','partially blank practice submission');
 const priorDrafts=requests.filter(r=>r.name==='gep_save_draft'&&r.ok).length;
 await value('textarea[data-qid="'+writes[0].id+'"]','Simulated current draft.');
 for(let i=0;i<100&&requests.filter(r=>r.name==='gep_save_draft'&&r.ok).length===priorDrafts;i++)await sleep(40);
 assert.ok(requests.filter(r=>r.name==='gep_save_draft'&&r.ok).length>priorDrafts,'practice draft reached the isolated database');
 await open(teacher);await wait('!document.querySelector("#workspace").hidden');
 const detailButton=(code,module,group,attribute)=>'[...document.querySelectorAll('+JSON.stringify('['+attribute+']')+')].find(b=>{const [,m,,g]=JSON.parse(b.getAttribute('+JSON.stringify(attribute)+'));return m==='+JSON.stringify(module)+'&&g==='+JSON.stringify(group)+'&&b.closest("tr").cells[0].textContent.trim()==='+JSON.stringify(code)+';})';
 async function openPracticeDetail(code,module,group,attribute='data-practice-detail'){
   const button=detailButton(code,module,group,attribute);
   await wait('!!('+button+')','practice row for '+code+' '+module+' '+group);
   await ev(button+'.click()');
   await wait('document.querySelector("#practice-dialog").open&&!!document.querySelector("#practice-questions .answer-row")','per-question practice details');
 }
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:1000,deviceScaleFactor:1,mobile:false});
 await openPracticeDetail(legacyStudent.code,'S04','B03','data-practice-progress');
 assert.equal(await ev('document.querySelectorAll("#practice-questions .answer-row").length'),12,'both exercise types are listed');
 const detailText='document.querySelector("#practice-questions").textContent';
 if(legacyDatabase){
  for(const status of ['暂无提交记录','答对','答错','留空提交']){
    assert.ok(await ev(detailText+'.includes('+JSON.stringify(status)+')'),'legacy details contain '+status);
  }
  assert.ok(await ev('document.querySelector("#practice-notice").textContent.includes("学生直登链接与自主练习明细-老师执行.sql")&&document.querySelector("#practice-notice").textContent.includes("无需重置学习码")'));
  assert.equal(await ev(detailText+'.includes("Simulated current draft.")'),false,'legacy details show only submitted work');
  assert.equal(await ev('!!document.querySelector("#practice-filters [data-filter=answered]")'),false,'legacy details omit unavailable answered filter');
 }else{
  for(const status of ['未作答','答对','答错','留空提交','已答未交','Simulated current draft.']){
    assert.ok(await ev(detailText+'.includes('+JSON.stringify(status)+')'),'practice details contain '+status);
  }
  assert.ok(await ev('document.querySelector("#practice-notice").textContent.includes("已提交 8/12")&&document.querySelector("#practice-notice").textContent.includes("已答 3/12")'));
  await click('#practice-filters [data-filter="answered"]');
  assert.equal(await ev('document.querySelectorAll("#practice-questions .answer-row").length'),3,'answered filter matches progress');
  await click('#practice-filters [data-filter="not_answered"]');
  assert.equal(await ev('document.querySelectorAll("#practice-questions .answer-row").length'),9,'not answered filter matches progress');
 }
 assert.equal(await ev('document.querySelectorAll("#practice-history details").length'),3,'all three submissions are in the history');
 await click('#practice-filters [data-filter="blank"]');
 assert.equal(await ev('document.querySelectorAll("#practice-questions .answer-row").length'),5,'blank submissions filter excludes unattempted questions');
 await click('#practice-filters [data-filter="incorrect"]');
 assert.equal(await ev('document.querySelectorAll("#practice-questions .answer-row").length'),1,'incorrect-answer filter');
 if(!legacyDatabase){
  await click('#practice-filters [data-filter="draft"]');
  assert.equal(await ev('document.querySelectorAll("#practice-questions .answer-row").length'),1,'draft filter');
  assert.ok(await ev(detailText+'.includes("Simulated current draft.")'),'draft filter includes the current draft');
 }
 await click('#practice-filters [data-filter="all"]');
 await click('#practice-history-jump');
 await wait('document.activeElement?.id==="practice-history-title"','history jump moves focus');
 await click('#practice-history details summary');
 await wait('!!document.querySelector("#practice-history details[open] .answer-row")','past submissions expand to per-question rows');
 await ev('document.querySelector("#practice-dialog").scrollTop=0');
 if(process.env.GEP_TEST_SCREENSHOTS){
   await writeFile(join(process.env.GEP_TEST_SCREENSHOTS,'gep-practice-detail.png'),await trial());
 }
 await click('#practice-close');
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await openPracticeDetail(legacyStudent.code,'S04','B03');
 assert.ok(await ev('(()=>{const d=document.querySelector("#practice-dialog");return d.getBoundingClientRect().width<=390&&d.scrollWidth<=d.clientWidth;})()'),'practice dialog fits a 390px screen');
 if(process.env.GEP_TEST_SCREENSHOTS){
   await ev('document.querySelector("#practice-dialog").scrollTop=0');
   await writeFile(join(process.env.GEP_TEST_SCREENSHOTS,'gep-practice-detail-mobile.png'),await trial());
 }
 await click('#practice-close');
 await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});

 await useStudentLink(studentLink,'#catalog-account-status','HZY');
 await open(practiceUrl+'/choice');await wait('document.querySelectorAll(".question").length===6');
 await click(choiceSelector(choices[2],answers[choices[2].id].correct));
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','second learner’s practice in the same group');
 await open(teacher);await wait('!document.querySelector("#workspace").hidden');
 await openPracticeDetail('HZY','S04','B03');
 if(!legacyDatabase)assert.ok(await ev('document.querySelector("#practice-notice").textContent.includes("已提交 1/12")'),'assignment submissions do not count as free practice');
 assert.equal(await ev(detailText+'.includes("Simulated current draft.")'),false,'the same group excludes another learner’s drafts');
 assert.equal(await ev('document.querySelectorAll("#practice-history details").length'),1,'the same group excludes another learner’s submissions');
 await click('#practice-close');
 // The general classroom link registers once at the catalog and opens every course.
 await ev('localStorage.removeItem("gep-student-access-v1")');await open(classLink);
 await wait('!document.querySelector("#catalog-signin")?.hidden&&document.querySelector("#catalog-secret-field")?.hidden','class invite only asks for initials');
 await value('#catalog-student-code','ALLJ');await click('#catalog-register');
 await wait('document.querySelector("#catalog-account-status")?.textContent.includes("ALLJ")','general classroom registration');
 assert.equal(await ev('document.querySelectorAll(".module.active").length'),published.length);
 await ev('Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>window.copiedLink=value},configurable:true})');
 await click('#catalog-copy-personal');await wait('!!window.copiedLink');
 const allPersonal=await ev('window.copiedLink');assert.equal(new URL(allPersonal).pathname,'/');
 const firstS01=syntaxModules.S01.groups[0],firstS03=syntaxModules.S03.groups[0];
 await click('.module.active[data-module=S01]');await wait('document.querySelector("#account-btn")?.textContent.includes("ALLJ")');
 await route(firstS01.id,'choice');
 const q1=firstS01.questions.find(q=>q.type==='choice');
 await click('input[data-qid="'+q1.id+'"][value="'+syntaxAnswers[q1.id].correct+'"]');await click('[data-submit]');
 await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','ALLJ S01 practice');
 await click('.brand');await wait('document.querySelector("#catalog-account-status")?.textContent.includes("ALLJ")');
 await click('.module.active[data-module=S03]');await wait('document.querySelector("#account-btn")?.textContent.includes("ALLJ")');
 await route(firstS03.id,'choice');const q3=firstS03.questions.find(q=>q.type==='choice');
 await click('input[data-qid="'+q3.id+'"][value="'+syntaxAnswers[q3.id].correct+'"]');await click('[data-submit]');
 await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','ALLJ S03 practice');
 const practiceButton=id=>'[...document.querySelectorAll("[data-remove=practice]")].find(b=>b.closest("tr").textContent.includes("ALLJ")&&JSON.parse(b.dataset.target)[1]==="'+id+'")';
 const rosterButton=scope=>'[...document.querySelectorAll('+JSON.stringify('[data-remove="'+scope+'"]')+')].find(b=>b.closest("tr").textContent.includes("ALLJ"))';
 async function confirmRemoval(){
   await wait('document.querySelector("#remove-dialog").open');
   await value('#remove-confirm','WRONG');assert.ok(await ev('document.querySelector("#remove-submit").disabled'));
   await value('#remove-confirm','ALLJ');assert.equal(await ev('document.querySelector("#remove-submit").disabled'),false);
   await click('#remove-submit');await wait('!document.querySelector("#remove-dialog").open','removal confirmed');
 }
 await open(teacher);await wait('!!('+practiceButton('S01')+')','teacher sees ALLJ practice');
 await openPracticeDetail('ALLJ','S01',firstS01.id);
 assert.ok(await ev('document.querySelector("#practice-title").textContent.includes("ALLJ")'));
 assert.equal(await ev(detailText+'.includes("Simulated current draft.")'),false,'another learner’s draft does not appear');
 assert.equal(await ev('document.querySelectorAll("#practice-history details").length'),1,'another group’s submission does not appear');
 await click('#practice-close');
 await ev(practiceButton('S01')+'.click()');await confirmRemoval();
 await wait('!('+practiceButton('S01')+')&&!!('+practiceButton('S03')+')','only selected practice removed');
 await open('study.html?module=S01#g'+firstS01.id+'/choice');
 await wait('document.querySelector("#save").textContent.includes("清除本组进度")&&document.querySelectorAll(".question input:checked").length===0&&!document.querySelector(".feedback")','stale local answers cleared after teacher removal');
 await click('input[data-qid="'+q1.id+'"][value="'+syntaxAnswers[q1.id].correct+'"]');await click('[data-submit]');
 await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','student can submit again after reset');
 // A new task can be reset or removed independently of free practice.
 await open(teacher+'?module=S01');await wait('!document.querySelector("#workspace").hidden');
 await click('[data-tab=assign]');await click('[data-assign-type=lesson]');await click('[data-pick-group="B01W"]');
 await ev("Array.from(document.querySelectorAll('[data-pick-student]')).find(x=>x.closest('label').innerText.includes('ALLJ')).click()");
 await click('#assign-submit');await wait('document.querySelector("#site-message").textContent.includes("已布置 1 个任务")');
 await open('study.html?module=S01#tasks');await wait('!!document.querySelector(".task-card a")');await click('.task-card a');
 const warm=syntaxModules.S01.groups.find(g=>g.id==='B01W').questions.find(q=>q.type==='choice');
 await click('input[data-qid="'+warm.id+'"][value="'+syntaxAnswers[warm.id].correct+'"]');await click('[data-submit]');
 await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','new task submitted');
 await click('[data-view=write]');
 await wait('document.querySelectorAll("textarea[data-qid]").length>0');
 await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','blank task writing submitted');
 assert.ok(await ev('document.querySelectorAll(".feedback.unanswered").length===document.querySelectorAll("textarea[data-qid]").length'));

 await open(teacher);await wait('!!('+rosterButton('assignment-progress')+')');
 await ev(rosterButton('assignment-progress')+'.click()');await confirmRemoval();
 await wait('('+rosterButton('assignment-progress')+')?.closest("tr").textContent.includes("未开始")','assignment progress reset');
 await ev(rosterButton('assignment')+'.click()');await confirmRemoval();
 await wait('!('+rosterButton('assignment')+')','assignment deleted');
 await ev(rosterButton('all-progress')+'.click()');await confirmRemoval();
 await wait('!('+practiceButton('S01')+')&&!('+practiceButton('S03')+')&&!!('+rosterButton('student')+')','all progress cleared but roster retained');
 await open('study.html?module=S01#g'+firstS01.id+'/choice');await wait('document.querySelector("#save").textContent.includes("清除本组进度")');
 await click('input[data-qid="'+q1.id+'"][value="'+syntaxAnswers[q1.id].correct+'"]');await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")');
 await open(teacher);await wait('!!('+rosterButton('student')+')&&!!('+practiceButton('S01')+')');
 await ev(rosterButton('student')+'.click()');await confirmRemoval();
 await wait('!('+rosterButton('student')+')&&!('+practiceButton('S01')+')','student and learning records removed');
 assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("HZY")&&document.querySelector("#teacher-panel").textContent.includes("W11T")'));
 await open(allPersonal);await wait('document.querySelector("#catalog-signin-message").textContent.includes("个人学习码无效")','deleted personal link is invalid');
 await open(teacher);await wait('!document.querySelector("#workspace").hidden');
 await click('#trial-link');await wait('document.querySelector("#catalog-account-status").textContent.includes("教师试做")','all-course teacher trial');
 await click('.module.active[data-module=S02]');await wait('document.querySelector("#account-btn").textContent==="教师试做"');
 assert.equal(errors.length,0,JSON.stringify(errors));console.log(JSON.stringify({index:catalog.modules.length,groups:36,choice:c,write:w,student:'HZY mock',task:'completed',grading:'partial',exports:files,teacherTrial:true,W11:{rules:69,wordForms:380,task:'18/18',teacherProgress:true,mobile:true},W01:{choice:103,write:9,task:"6/6"},W03:{choice:50,write:45,audio:18,variants:true},teacherManagement:true,stableRosterLinks:!legacyDatabase,practiceDetails:true,legacyDatabase,numberedExamples,allCourseLinks:published.length,blankWritingCourses:blankScopes.length,successfulRPC:requests.filter(x=>x.ok).length,mobile:true}));
}finally{socket?.close();chrome.kill();await new Promise(r=>server.close(r));await queue;await db.close();await sleep(200);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
