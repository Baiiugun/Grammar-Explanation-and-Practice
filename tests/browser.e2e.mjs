import {PGlite} from '@electric-sql/pglite';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,extname} from 'node:path';
import assert from 'node:assert/strict';

// Manual integration test. Uses an isolated local database, never the live backend.
// Requires the locally generated private S04 and W11 seeds and Chrome (CHROME_BIN may override).
const db=new PGlite(),uid='10000000-0000-4000-8000-000000000001';
const docs=resolve('docs'),catalog=JSON.parse(await readFile(join(docs,'data/catalog.json'))),moduleEntry=catalog.modules.find(m=>m.id==='S04');
const module=JSON.parse(await readFile(join(docs,moduleEntry.versions[moduleEntry.release].path)));
await db.exec(`create role anon; create role authenticated; create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth to anon,authenticated;
create function public.is_teacher() returns boolean language sql stable as $$ select auth.uid()='${uid}'::uuid $$;
grant execute on function public.is_teacher() to authenticated;`);
await db.exec(await readFile('supabase/01-grammar-platform.sql','utf8'));
await db.exec(await readFile('部署-老师执行/02-S04-题库.sql','utf8'));
await db.exec(await readFile('部署-老师执行/W11-上线-老师执行.sql','utf8'));
const wEntry=catalog.modules.find(m=>m.id==='W11'),wModule=JSON.parse(await readFile(join(docs,wEntry.versions[wEntry.release].path)));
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
     });queue=work.catch(e=>{requests.push({name,kind,ok:false});respond(res,400,{message:e.message});});return;
   }
   const path=resolve(docs,'.'+decodeURIComponent(u.pathname==='/'?'/index.html':u.pathname));
   if(!path.startsWith(docs+'/')){respond(res,404,{});return;}
   const data=await readFile(path);res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream'});res.end(data);
 }catch(e){respond(res,404,{message:e.message});}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;const base='http://127.0.0.1:'+port+'/';
const profile=await mkdtemp(join(tmpdir(),'gep-e2e-')),downloads=join(profile,'downloads');
const chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
let socket;const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try{
 let debugPort;for(let i=0;i<80;i++){try{debugPort=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];break;}catch{await sleep(100);}}
 assert.ok(debugPort,'Chrome started');const tabs=await(await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();socket=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
 let seq=0;const pending=new Map(),errors=[];
 socket.addEventListener('message',event=>{const x=JSON.parse(event.data);if(x.id){const p=pending.get(x.id);if(p){pending.delete(x.id);x.error?p.reject(Error(x.error.message)):p.resolve(x.result);}}else if(x.method==='Runtime.exceptionThrown')errors.push(x.params.exceptionDetails);});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
 async function ev(expression){const x=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(JSON.stringify(x.exceptionDetails));return x.result.value;}
 async function wait(expression,description=expression){for(let i=0;i<120;i++){try{if(await ev(expression))return;}catch{}await sleep(50);}throw Error('Timed out: '+description+' · '+await ev('document.body?.innerText.slice(0,600)'));}
 async function click(selector){await wait('!!document.querySelector('+JSON.stringify(selector)+')');await ev('document.querySelector('+JSON.stringify(selector)+').click()');}
 async function value(selector,text){await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(text)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);}
 async function open(path){await send('Page.navigate',{url:new URL(path,base).href});await wait('document.readyState==="complete"');}
 const route=async(id,view)=>{await ev('location.hash='+JSON.stringify('#g'+id+'/'+view));await wait(`document.querySelector('.nav-link[aria-current]')?.dataset.group===${JSON.stringify(id)}&&document.querySelector('.tab[aria-selected=true]')?.dataset.view===${JSON.stringify(view)}`,id+' '+view);};
 const trial=()=>send('Page.captureScreenshot',{format:'png'}).then(x=>Buffer.from(x.data,'base64'));
 await send('Runtime.enable');await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:1360,height:920,deviceScaleFactor:1,mobile:false});
 await send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
 await open('');await wait('document.querySelectorAll(".module").length===24','course index');assert.equal(await ev('document.querySelectorAll(".module.active").length'),catalog.modules.filter(m=>m.published).length);
 await writeFile('/tmp/gep-home.png',await trial());
 const teacher='作答与任务-老师登录版本.html';await open(teacher);await wait('!!document.querySelector("#login-form")');
 await value('#email','test@example.org');await value('#password','offline-test');await click('#login-form button[type=submit]');await wait('!document.querySelector("#workspace").hidden','teacher login');
 await value('#new-code','HZY');await click('#issue-student');await wait('!!document.querySelector("#student-link-box .linkbox")','issue student');
 const studentLink=await ev('document.querySelector("#student-link-box .linkbox").textContent');
 await click('[data-tab=assign]');await click('[data-pick-student]');await click('[data-pick-group=B03]');await value('#assign-title','板块回练测试');await value('#assign-due','2026-12-20T19:30');await click('#assign-submit');await wait('document.querySelector("#site-message").textContent.includes("已布置 1 个任务")','assignment');
 await writeFile('/tmp/gep-teacher-assign.png',await trial());
 await open(studentLink);await wait('document.querySelector("#account-btn")?.textContent.includes("HZY")','student authentication');await wait('document.querySelectorAll(".group-row").length===36','course groups');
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
 await open(teacher);await wait('!document.querySelector("#workspace").hidden','teacher session restored');await wait('document.querySelector("#teacher-panel").textContent.includes("已完成")','teacher progress');await click('[data-student-review]');await wait('document.querySelectorAll(".answer-row").length===12','student answers');
 await click('[data-review-filter=pending]');await wait('document.querySelectorAll("[data-write-key]").length===1','pending writing');await click('[data-write-key]');await value('[data-feedback-key]','检查第三人称单数');await click('[data-grade=partial]');await wait('document.querySelector("#site-message").textContent.includes("已批改 1")','batch grade');
 await click('[data-review-filter=all]');await wait('document.querySelectorAll(".answer-row").length===12');assert.ok(await ev('document.querySelector("#teacher-panel").textContent.includes("部分正确")'));
 await writeFile('/tmp/gep-teacher-review.png',await trial());
 await click('#export-one');await wait('document.querySelector("#site-message").textContent.includes("已整理 1")','Markdown export');
 await click('#export-all');await wait('document.querySelector("#site-message").textContent.includes("已整理 1")','ZIP export');
 let files=[];for(let i=0;i<30;i++){files=await readdir(downloads).catch(()=>[]);if(files.some(f=>f.endsWith('.md'))&&files.some(f=>f.endsWith('.zip')))break;await sleep(100);}
 assert.ok(files.some(f=>/^HZY_\d{8}_\d{6}\.md$/.test(f)),JSON.stringify(files));const markdown=await readFile(join(downloads,files.find(f=>f.endsWith('.md'))),'utf8');assert.ok(markdown.includes('检查第三人称单数'));assert.ok(markdown.includes('部分正确'));assert.ok(files.some(f=>f.endsWith('.zip')));await writeFile('/tmp/gep-test-export.zip',await readFile(join(downloads,files.find(f=>f.endsWith('.zip')))));
 await open(assignedURL);await wait('document.querySelector("#panel").textContent.includes("检查第三人称单数")','student receives teacher feedback');
 await open('study.html?module=S04&teacher=1#g09/write');await wait('document.querySelector("#account-btn").textContent==="教师试做"','teacher trial');
 const q=module.groups.find(g=>g.id==='09').questions.find(q=>q.type==='write');await value(`textarea[data-qid="${q.id}"]`,'This is a teacher trial.');await click('[data-submit]');await wait('document.querySelector("#submit-message")?.textContent.includes("提交成功")','teacher trial submit');
 await open(teacher);await wait('!document.querySelector("#workspace").hidden');await wait('document.querySelector("#teacher-panel").textContent.includes("HZY")');assert.equal(await ev('document.querySelector("[data-student-review]")?.closest("tr")?.children[2].textContent'),'2');
 await open('study.html?module=S04');await wait('document.querySelectorAll(".group-row").length===36');let c=0,w=0;
 for(const g of module.groups){for(const view of ['lecture','choice','write']){await route(g.id,view);const n=await ev('document.querySelectorAll(".question").length');if(view==='choice')c+=n;if(view==='write')w+=n;if(view!=='lecture'){assert.equal(n,g.questions.filter(q=>q.type===view).length,g.id+' '+view);if(n)assert.ok(await ev('[...document.querySelectorAll("[data-submit]")].every(b=>b.textContent==="提交")'));}}}
 assert.deepEqual([c,w],[192,90]);await route('12','lecture');assert.ok(await ev('document.querySelector("#panel").textContent.includes("一般现在时小结")'));await route('30','lecture');assert.ok(await ev('document.querySelector("#panel").textContent.includes("回看全讲")'));await route('24','lecture');await wait('!!document.querySelector(".lecture img")&&document.querySelector(".lecture img").naturalWidth>0','lecture illustration');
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
 assert.equal(errors.length,0,JSON.stringify(errors));console.log(JSON.stringify({index:24,groups:36,choice:c,write:w,student:'HZY mock',task:'completed',grading:'partial',exports:files,teacherTrial:true,W11:{rules:69,wordForms:380,task:'18/18',teacherProgress:true,mobile:true},successfulRPC:requests.filter(x=>x.ok).length,mobile:true}));
}finally{socket?.close();chrome.kill();await new Promise(r=>server.close(r));await queue;await db.close();await sleep(200);await rm(profile,{recursive:true,force:true}).catch(()=>{});}
