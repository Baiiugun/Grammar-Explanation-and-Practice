import {escapeHTML as esc,readLocal,saveLocal,getCatalog,getModule,releaseIsReady,getStudent,loginStudent,registerStudent,logoutStudent,getTeacherSession,studentRPC,practiceArgs,rpc,fmtTime,groupLink,inviteLink,copyText,downloadBlob,errorText,uuid} from './cloud.js?v=20261219-management-write';
import {isWordForms,defaultMixed,firstRule,oldWordRoute,installWordStyles,wordLesson,wireWordExamples,wordOrder,isPair,fromWordAnswer,toWordAnswer,pairComplete,wordPractice,updateWordProgress} from './word-forms.js?v=20261219-management-write';
import {isLexical,oldLexicalRoute,installLexicalStyles,lexicalContent,wireLexicalContent,lexicalPractice,updateLexicalProgress} from './lexical.js?v=20261219-management-write';
const params=new URLSearchParams(location.search);
const panel=document.querySelector('#panel'),sidebar=document.querySelector('#sidebar'),mobile=document.querySelector('#mobile-group'),joinOverlay=document.querySelector('#join-overlay'),joinForm=document.querySelector('#join-form'),accountButton=document.querySelector('#account-btn'),statusLine=document.querySelector('#save');
const TEACHER_TRIAL=params.get('teacher')==='1';
const teacherUrl=()=> '作答与任务-老师登录版本.html?module='+encodeURIComponent(module?.module_id||params.get('module')||'S04');
const accountOverlay=document.querySelector('#account-overlay');
const LOCAL_KEY='gep-learning-drafts-v1';
const typeLabel={lecture:'讲解',choice:'选一选',write:'写一写'},letters='ABCDEFGH';
let module,groups=[],byId=new Map(),actor=null,ready=false,tasks=[],taskRequest=null;
let local=readLocal(LOCAL_KEY,{})||{},current={id:'01',view:'overview',assignment:null},routeSerial=0,pendingJoin=null,pendingSubmit=false;
const stateRequests=new Map(),timers=new Map(),queues=new Map(),contexts=new Map(),sending=new Set();
const mark=s=>esc(s).replace(/&lt;(\/?)(v|s|t|k)&gt;/g,(_,close,k)=>close?'</span>':'<span class="'+({v:'red',s:'blue',t:'orange',k:'gray'}[k])+'">');
const counts=g=>({choice:g.questions.filter(q=>q.type==='choice').length,write:g.questions.filter(q=>q.type==='write').length});
const isSyntaxBlocks=()=>module?.format==='syntax-blocks';
const groupNumber=g=>module?.module_id==='S05'?g.id.split('-').at(-1):isLexical(module)?(g.kind==='lesson'?g.label.split(' ').at(-1):g.id==='all'?'全':'综'):isWordForms(module)?(g.kind==='lesson'?g.label.split(' ').at(-1):g.id):g.kind==='board'?'回'+g.id.slice(1):isSyntaxBlocks()&&/^B\d+W$/.test(g.id)?'开场':g.id;
const groupLabel=g=>g.label+'　'+g.title;
const paperLabel=g=>{const p=module.pdf?.groups?.[g.id];return p?'纸质 Page '+(p[0]===p[1]?p[0]:p.join('–')):'';};
function save(){saveLocal(LOCAL_KEY,local);}
function scopeKey(g,assignment,who=actor){
  return [module.module_id,module.release,who?.role==='teacher'?'teacher-trial':who?.student_id||'guest',assignment||'practice',g.id].join('|');
}
function entry(g,assignment=null,who=actor){
  const key=scopeKey(g,assignment,who);
  return local[key]||(local[key]={answers:{},feedback:{},dirty:{},pending:{}});
}
function context(g,kind,assignment=current.assignment,who=actor){
  const ctx={g,kind,assignment,actor:who,key:scopeKey(g,assignment,who),module};
  contexts.set(ctx.key+'|'+kind,ctx);
  return ctx;
}
function answerIsSet(q,val){return q.type==='choice'?Number.isInteger(val)&&val>=0&&val<q.options.length:isPair(q)?pairComplete(val):typeof val==='string'&&val.trim().length>0;}
function answered(q,e){return answerIsSet(q,e.answers[q.id]);}
function actualAnswer(q,value){
  if(q.type==='choice')return answerIsSet(q,value)?value:undefined;
  if(isPair(q))return Array.isArray(value)&&value.some(v=>typeof v==='string'&&v.trim())?toWordAnswer(q,value):'';
  return typeof value==='string'?value.trim():'';
}
function selectedAnswers(ctx,e=local[ctx.key]){
  const out={};
  for(const q of ctx.g.questions.filter(q=>q.type===ctx.kind)){
    const value=actualAnswer(q,e?.answers[q.id]);
    if(value!==undefined&&value!=='')out[q.id]=value;
  }
  return out;
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function submitted(q,e){
  const feedback=e.feedback[q.id];
  return Boolean(feedback&&same(actualAnswer(q,e.answers[q.id]),actualAnswer(q,fromWordAnswer(q,feedback.given))));
}
function navHash(id,view,assignment=null){
  if(view==='overview')return '#overview';
  if(view==='tasks')return '#tasks';
  if(assignment)return '#'+new URLSearchParams({task:assignment,view}).toString();
  return '#g'+id+'/'+view;
}
function parseRoute(){
  const h=location.hash.slice(1);
  if(h==='tasks')return {id:current.id,view:'tasks',assignment:null};
  if(!h||h==='overview')return {id:current.id,view:'overview',assignment:null};
  if(h.includes('=')){
    const p=new URLSearchParams(h);
    if(p.get('task'))return {id:current.id,view:['lecture','choice','write'].includes(p.get('view'))?p.get('view'):'choice',assignment:p.get('task')};
  }
  const oldRoute=oldWordRoute(h,module)||oldLexicalRoute(h,module);
  if(oldRoute)return {id:oldRoute.id||current.id,view:oldRoute.view,assignment:null};
  const direct=h.match(/^g([A-Za-z0-9-]+)(?:\/(lecture|choice|write))?$/);
  if(direct&&byId.has(direct[1]))return {id:direct[1],view:direct[2]||'lecture',assignment:null};
  if(isSyntaxBlocks()){
    const [block,view,topic]=h.split('/');
    const part=module.parts.findIndex(p=>p.id===block);
    if(part!==-1){
      const id=block.slice(module.module_id.length+1);
      const requested=topic==='board'?id:topic==='warmup'?id+'W':topic?.replace(module.module_id+'-','');
      const group=groups.find(g=>g.part===part&&g.id===requested)||groups.find(g=>g.part===part);
      return {id:group.id,view:['choice','write'].includes(view)?view:'lecture',assignment:null};
    }
  }else if(module.module_id==='S02'){
    const [block,view]=h.split('/');
    const legacy={'S02-B01':'B01','S02-B02':'B04'}[block];
    if(legacy&&byId.has(legacy))return {id:legacy,view:['choice','write'].includes(view)?view:'lecture',assignment:null};
  }
  const m=h.match(/^g?([b]?)(\d{1,2})(?:\/(lecture|choice|write))?$/i);
  if(m){const id=m[1].toUpperCase()+String(m[2]).padStart(2,'0');if(byId.has(id))return {id,view:m[3]||'lecture',assignment:null};}
  return {id:current.id,view:'overview',assignment:null};
}
function route(id,view,assignment=null){const hash=navHash(id,view,assignment);if(location.hash===hash)renderRoute();else location.hash=hash;}
function setStatus(text){statusLine.textContent=text;}
function updateAccount(){
  if(actor?.role==='teacher'){accountButton.textContent='教师试做';setStatus('教师试做记录');return;}
  if(actor){accountButton.textContent=actor.code+' · 学生';setStatus('本机草稿 · 云端提交');}
  else{accountButton.textContent='学生登记';setStatus('本机草稿');}
}
function showJoin(message='',invitation=null){
  if(TEACHER_TRIAL){if(!actor)location.href=teacherUrl();return;}
  joinOverlay.hidden=false;
  document.querySelector('#join-message').textContent=message;
  if(invitation){document.querySelector('#student-secret').value=invitation;document.querySelector('#join-intro').textContent='老师的加入码已填写。输入你的姓名拼音缩写，点击首次加入。';}
  else document.querySelector('#join-intro').textContent='输入姓名拼音缩写和老师发来的加入码，或使用个人学习码登录。';
  document.querySelector('#student-code').focus();
}
function hideJoin(){joinOverlay.hidden=true;}
function migrateGuestDrafts(g,assignment,student){
  const oldKey=scopeKey(g,assignment,null),newKey=scopeKey(g,assignment,student);
  if(local[oldKey]&&!local[newKey]){
    local[newKey]={...local[oldKey],answers:{...local[oldKey].answers},feedback:{},pending:{},dirty:{choice:true,write:true},guestMigrated:true};
    delete local[oldKey];save();
  }
}
async function onJoined(student){
  const g=byId.get(current.id);
  if(g&&!current.assignment)migrateGuestDrafts(g,null,student);
  actor={role:'student',...student};stateRequests.clear();tasks=[];updateAccount();hideJoin();
  await renderRoute();
  if(pendingSubmit){pendingSubmit=false;if(['choice','write'].includes(current.view))await submitCurrent();}
}
document.querySelector('#join-close').addEventListener('click',hideJoin);
joinForm.addEventListener('submit',async e=>{
  e.preventDefault();
  const mode=e.submitter?.value||'register',code=document.querySelector('#student-code').value,secret=document.querySelector('#student-secret').value;
  const buttons=[...joinForm.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
  document.querySelector('#join-message').textContent='正在登记…';
  try{const student=mode==='register'?await registerStudent(code,secret):await loginStudent(code,secret);pendingJoin=null;await onJoined(student);if(mode==='register')showAccount();}
  catch(error){document.querySelector('#join-message').textContent=errorText(error);}
  finally{buttons.forEach(b=>b.disabled=false);}
});
function showAccount(){
  document.querySelector('#account-detail').textContent='当前学生：'+actor.code;
  document.querySelector('#account-message').textContent='';
  accountOverlay.hidden=false;
}
accountButton.addEventListener('click',()=>{
  if(TEACHER_TRIAL){location.href=teacherUrl();return;}
  if(actor)showAccount();else showJoin('',pendingJoin);
});
document.querySelector('#account-close').addEventListener('click',()=>accountOverlay.hidden=true);
document.querySelector('#copy-personal').addEventListener('click',async()=>{
  if(!actor)return;
  await copyText(inviteLink({code:actor.code,key:actor.key}));
  document.querySelector('#account-message').textContent='个人学习链接已复制，请妥善保存。';
});
document.querySelector('#switch-student').addEventListener('click',async()=>{
  if(!confirm('切换学生？本机已保存的作答仍按原学生保留。'))return;
  await flushDrafts();logoutStudent();actor=null;tasks=[];taskRequest=null;stateRequests.clear();contexts.clear();queues.clear();updateAccount();accountOverlay.hidden=true;await renderRoute();showJoin('',pendingJoin);
});
async function refreshTasks(){
  if(!actor||actor.role==='teacher')return [];
  if(!taskRequest){
    const who=actor;
    const request=studentRPC('gep_student_tasks',who).then(v=>{if(actor===who)tasks=v;return v;}).finally(()=>{if(taskRequest===request)taskRequest=null;});
    taskRequest=request;
  }
  return taskRequest;
}
function scheduleSave(ctx){
  const key=ctx.key+'|'+ctx.kind;
  if(timers.has(key))clearTimeout(timers.get(key));
  timers.set(key,setTimeout(()=>{timers.delete(key);sendDraft(ctx);},650));
}
function progressParams(e){
  return typeof e?.progressToken==='string'?{p_progress_token:e.progressToken}:{};
}
function isCurrentScope(ctx){return actor===ctx.actor&&module===ctx.module&&current.id===ctx.g.id&&current.assignment===ctx.assignment;}
function clearLocalScope(ctx,expected){
  if(local[ctx.key]!==expected)return false;
  delete local[ctx.key];
  for(const kind of ['choice','write']){
    const key=ctx.key+'|'+kind;
    if(timers.has(key)){clearTimeout(timers.get(key));timers.delete(key);}
  }
  save();return true;
}
function showReset(ctx){
  if(isCurrentScope(ctx)){
    renderPanel();setStatus('老师已清除本组进度');message('老师已清除本组学习进度，请重新作答。',true);
  }
}
async function handleContextError(ctx,e,error){
  const reason=String(error?.message||error);
  if(/Learning progress was reset/i.test(reason)){
    if(clearLocalScope(ctx,e)){
      // The teacher may have reset the exercise while this page was open.
      stateRequests.delete(ctx.key);
      try{await readScope(ctx);}catch{}
      showReset(ctx);
    }
    return true;
  }
  if(ctx.assignment&&/Assignment unavailable|Assignment is not available/i.test(reason)){
    clearLocalScope(ctx,e);tasks=tasks.filter(t=>t.id!==ctx.assignment);
    if(isCurrentScope(ctx))route(ctx.g.id,'tasks');
    return true;
  }
  if(ctx.actor?.role==='student'&&actor===ctx.actor&&/Invalid student access code/i.test(reason)){
    logoutStudent();actor=null;tasks=[];taskRequest=null;stateRequests.clear();contexts.clear();queues.clear();updateAccount();
    await renderRoute();showJoin(errorText(error));return true;
  }
  return false;
}
function sendDraft(ctx,keepalive=false){
  if(!ctx.actor||!ready)return Promise.resolve(false);
  const key=ctx.key+'|'+ctx.kind,e=local[ctx.key];
  if(!e?.dirty[ctx.kind])return Promise.resolve(true);
  const snapshot=selectedAnswers(ctx,e);
  const previous=queues.get(key)||Promise.resolve();
  const p=previous.catch(()=>{}).then(async()=>{
    const state=stateRequests.get(ctx.key);
    if(state)await state.catch(()=>{});
    if(local[ctx.key]!==e||!e.dirty[ctx.kind])return false;
    try{
      await studentRPC('gep_save_draft',ctx.actor,{...practiceArgs(ctx.module,ctx.g,ctx.kind,ctx.assignment),p_answers:snapshot,...progressParams(e)},{keepalive});
      if(local[ctx.key]===e&&same(snapshot,selectedAnswers(ctx)))e.dirty[ctx.kind]=false;
      save();if(isCurrentScope(ctx))setStatus('草稿已同步');return true;
    }catch(error){if(!await handleContextError(ctx,e,error))setStatus('草稿已存本机');return false;}
  });
  queues.set(key,p);p.finally(()=>{if(queues.get(key)===p)queues.delete(key);});return p;
}
async function flushDrafts(keepalive=false){
  const work=[];
  for(const [key,ctx] of contexts){if(timers.has(key)){clearTimeout(timers.get(key));timers.delete(key);}if(local[ctx.key]?.dirty[ctx.kind])work.push(sendDraft(ctx,keepalive));}
  await Promise.allSettled(work);
}
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')flushDrafts(true);
  else if(actor&&ready&&['choice','write'].includes(current.view))loadState(byId.get(current.id),current.assignment,routeSerial);
});
window.addEventListener('pagehide',()=>{flushDrafts(true);});
function readScope(ctx){
  const {key,g,assignment,actor:who,module:course}=ctx;
  if(stateRequests.has(key))return stateRequests.get(key);
  const request=studentRPC('gep_state',who,practiceArgs(course,g,null,assignment)).then(remote=>{
    if(actor!==who||stateRequests.get(key)!==request)return false;
    let e=entry(g,assignment,who);
    const token=remote.progress_token;
    const reset=typeof token==='string'&&(e.progressToken??'')!==token&&!e.guestMigrated;
    if(reset){clearLocalScope(ctx,e);e=entry(g,assignment,who);}
    if(typeof token==='string')e.progressToken=token;
    delete e.guestMigrated;
    for(const kind of ['choice','write']){
      if(e.dirty[kind])continue;
      for(const q of g.questions.filter(q=>q.type===kind)){
        if(Object.hasOwn(remote.drafts?.[kind]||{},q.id))e.answers[q.id]=fromWordAnswer(q,remote.drafts[kind][q.id]);
        else if(Object.hasOwn(remote.drafts||{},kind)){
          if(!(isWordForms(course)||isLexical(course))||answered(q,e))delete e.answers[q.id];
        }else if(remote.feedback?.[q.id])e.answers[q.id]=fromWordAnswer(q,remote.feedback[q.id].given);
      }
    }
    e.feedback={...e.feedback,...(remote.feedback||{})};save();
    return reset;
  }).finally(()=>{if(stateRequests.get(key)===request)stateRequests.delete(key);});
  stateRequests.set(key,request);return request;
}
async function loadState(g,assignment,serial){
  if(!actor||!ready||!g)return;
  const ctx={g,assignment,actor,module,key:scopeKey(g,assignment)};
  try{
    const reset=await readScope(ctx);
    if(serial===routeSerial&&isCurrentScope(ctx)){
      if(reset)showReset(ctx);
      else if(!(document.activeElement?.matches('textarea,input[data-qid]')))renderPanel();
    }
  }catch(error){if(!await handleContextError(ctx,local[ctx.key],error))setStatus('本机草稿');}
}
function navProgress(g){const e=entry(g,current.assignment&&current.id===g.id?current.assignment:null);return g.questions.filter(q=>answered(q,e)).length;}
function navView(g){
  if((isLexical(module)||module.module_id==='S05')&&['choice','write'].includes(current.view)&&!g.questions.some(q=>q.type===current.view))return 'lecture';
  if(isWordForms(module)&&['ALL','AB','DE'].includes(g.id)&&!['choice','write'].includes(current.view))return 'choice';
  return ['overview','tasks'].includes(current.view)?(isWordForms(module)&&g.id.length===1||g.kind==='lesson'?'lecture':'choice'):current.view;
}
function updateWordNav(){
  const active=byId.get(current.id),isPractice=['choice','write'].includes(current.view);
  const focused=isPractice&&active?.kind==='lesson';
  const categoryGroup=category=>isPractice&&active?.category===category?active:focused?firstRule(module,category):byId.get(isPractice?defaultMixed(category):category);
  const link=(g,label,code,selected)=>{
    const view=navView(g),assignment=selected&&current.id===g.id?current.assignment:null,n=navProgress(g);
    return '<a class="nav-link" href="'+navHash(g.id,view,assignment)+'" data-group="'+esc(g.id)+'" '+(selected?'aria-current="page"':'')+'><span class="num">'+esc(code)+'</span><span class="label">'+esc(label)+'</span><span class="status '+(n===g.questions.length?'done':'')+'">'+n+'/'+g.questions.length+'</span></a>';
  };
  sidebar.innerHTML='<div class="nav-title">词形变化 · '+module.wordForms.total+' 个词形题</div><a class="nav-home" href="#overview" '+(current.view==='overview'?'aria-current="page"':'')+'>全部词形总览</a><div class="nav-group"><h3 class="nav-label">七类词形</h3>'+Object.entries(module.wordForms.names).map(([cat,name])=>{
    const g=categoryGroup(cat),selected=!['overview','tasks'].includes(current.view)&&(active?.category===cat||isPractice&&active?.id==='DE'&&cat==='E');
    return link(g,name,cat,selected);
  }).join('')+'</div><div class="nav-group"><h3 class="nav-label">跨类别综合练习</h3>'+['ALL','AB','DE'].map(id=>link(byId.get(id),byId.get(id).title,id,isPractice&&current.id===id)).join('')+'</div>';
  mobile.innerHTML='<option value="overview">全部词形总览</option>'+Object.entries(module.wordForms.names).map(([cat,name])=>'<option value="'+esc(cat)+'">'+esc(cat+' '+name)+'</option>').join('')+['ALL','AB','DE'].map(id=>'<option value="'+id+'">'+esc(byId.get(id).title)+'</option>').join('');
  mobile.value=['overview','tasks'].includes(current.view)?'overview':active?.kind==='lesson'?active.category:current.id;
}

function updateNav(){
  if(isWordForms(module))updateWordNav();
  else {
  sidebar.innerHTML='<div class="nav-title">课程知识路线 · '+groups.length+' 组</div><a class="nav-home" href="#overview" '+(current.view==='overview'?'aria-current="page"':'')+'>全部知识点总览</a>'+module.parts.map((part,i)=>'<div class="nav-group"><h3 class="nav-label">'+esc(part.title)+'</h3>'+groups.filter(g=>g.part===i).map(g=>{
     const n=navProgress(g),active=current.id===g.id&&!['overview','tasks'].includes(current.view);
     return '<a class="nav-link '+(g.kind==='board'?'board-link':'')+'" href="'+navHash(g.id,navView(g),active?current.assignment:null)+'" data-group="'+g.id+'" '+(active?'aria-current="page"':'')+'><span class="num">'+esc(groupNumber(g))+'</span><span class="label">'+esc(g.kind==='board'?g.label+' · '+g.title:g.title)+'</span><span class="status '+(n===g.questions.length?'done':'')+'">'+n+'/'+g.questions.length+'</span></a>';
  }).join('')+'</div>').join('');
  mobile.innerHTML='<option value="overview">全部知识点总览</option>'+module.parts.map((part,i)=>'<optgroup label="'+esc(part.title)+'">'+groups.filter(g=>g.part===i).map(g=>'<option value="'+g.id+'">'+esc(groupLabel(g))+'</option>').join('')+'</optgroup>').join('');
  mobile.value=['overview','tasks'].includes(current.view)?'overview':current.id;
  }
  for(const tab of document.querySelectorAll('.tab')){
    const id=(isWordForms(module)||isLexical(module))&&current.view==='overview'&&['choice','write'].includes(tab.dataset.view)?(isWordForms(module)?'ALL':'all'):current.id;
    tab.href=navHash(id,tab.dataset.view,current.assignment);tab.setAttribute('aria-selected',String(tab.dataset.view===current.view));
  }
  const active=sidebar.querySelector('.nav-link[aria-current]');if(active){const sb=sidebar.getBoundingClientRect(),ar=active.getBoundingClientRect();if(ar.bottom>sb.bottom||ar.top<sb.top)sidebar.scrollTop+=ar.top-sb.top-sidebar.clientHeight/2;}
}
function updateNavProgress(){
  for(const a of sidebar.querySelectorAll('[data-group]')){const g=byId.get(a.dataset.group),n=navProgress(g),el=a.querySelector('.status');el.textContent=n+'/'+g.questions.length;el.classList.toggle('done',n===g.questions.length);}
}
function banner(){
  if(!ready)return '<div class="cloud-banner error"><span>课堂数据库尚未启用。你可以先看讲解并保留本机草稿，启用后再提交。</span><button class="btn" data-refresh>刷新连接</button></div>';
  if(!actor)return '<div class="cloud-banner"><span>登记姓名缩写后提交，老师就能看到你的作答与进度。</span><button class="btn primary" data-join>学生登记</button></div>';
  if(TEACHER_TRIAL)return '<div class="cloud-banner"><span>教师试做 · 本次作答不会计入学生进度。</span></div>';
  if(current.assignment){const task=tasks.find(t=>t.id===current.assignment);if(task)return '<div class="cloud-banner"><span>老师布置：'+esc(task.title)+' · 已提交 '+task.submitted+'/'+task.total+' 题</span><a href="#tasks" class="btn">我的任务</a></div>';}
  return '';
}
function wireBanner(){panel.querySelector('[data-join]')?.addEventListener('click',()=>showJoin('',pendingJoin));panel.querySelector('[data-refresh]')?.addEventListener('click',async()=>{const h=new URLSearchParams(location.hash.slice(1));if(h.has('key')||h.has('join')){location.reload();return;}await checkRelease();await renderRoute();});}
async function checkRelease(){try{ready=await releaseIsReady(module)===true;}catch{ready=false;}return ready;}
function header(g,view){return '<div class="section-head"><div class="breadcrumb"><a href="./">课程目录</a><span>›</span><a href="#overview">全讲总览</a><span>›</span>'+esc(module.parts[g.part].title)+'<span>›</span>'+esc(g.label)+'</div><h1>'+esc(g.title)+(view==='lecture'?'':' · '+typeLabel[view])+'</h1><p class="lead">'+esc(g.goal)+(paperLabel(g)?' · '+esc(paperLabel(g)):'')+'</p></div>';}
function simpleCell(id,title,formula,reading=false){return '<td'+(reading?' class="reading"':'')+'><a href="#g'+id+'/lecture"><b>'+title+'</b></a><small>'+formula+'</small></td>';}
function matrix(){
  if(module.module_id!=='S04')return '';
  return '<div class="table-wrap"><table class="map-matrix"><thead><tr><th>方式 / 时间</th><th>过去</th><th>现在</th><th>将来</th></tr></thead><tbody><tr><th>一般</th>'+simpleCell('13','一般过去','was/were · did')+simpleCell('08','一般现在','am/is/are · do/does')+simpleCell('23','一般将来','will / be going to')+'</tr><tr><th>进行</th>'+simpleCell('17','过去进行','was/were doing')+simpleCell('15','现在进行','am/is/are doing')+simpleCell('27','将来进行 · 识读','will be doing',true)+'</tr><tr><th>完成</th>'+simpleCell('22','过去完成','had done/been')+simpleCell('18','现在完成','have/has done/been')+simpleCell('28','将来完成 · 识读','will have done/been',true)+'</tr><tr><th>补充</th>'+simpleCell('26','过去将来 · 识读','would do/be 等',true)+simpleCell('29','现在完成进行 · 识读','have/has been doing',true)+'<td>—</td></tr></tbody></table></div>';
}
function action(g,view,extra=''){return '<a class="action '+extra+'" href="'+navHash(g.id,view)+'">'+typeLabel[view]+'</a>';}
function overview(){
 if(isLexical(module)){panel.innerHTML=banner()+lexicalContent(module,'overview');wireBanner();wireLexicalContent(panel,module);return;}
 if(isWordForms(module)){panel.innerHTML=banner()+wordLesson(module);wireBanner();wireWordExamples(panel);return;}
 const all=groups.flatMap(g=>g.questions),c=all.filter(q=>q.type==='choice').length;
 const studyGuide=module.introduction||('按知识点完成课堂精练，各板块结束后做回练。'+(groups.some(g=>g.kind==='final')?'最后完成全讲综合回练。':'')+'每组作答提交后可以看参考答案与判断依据。');
 panel.innerHTML='<div class="section-head"><div class="breadcrumb"><a href="./">课程目录</a> › '+esc(module.module_id)+'</div><h1>'+esc(module.title.replace(/^[WS]\d+\s*/,''))+'</h1><p class="lead">'+esc(studyGuide)+'</p></div>'+banner()+
 '<div class="card summary-strip"><div class="metric"><span class="big">'+groups.filter(g=>g.kind==='lesson').length+'</span> 课堂精练</div><div class="metric"><span class="big">'+groups.filter(g=>g.kind!=='lesson').length+'</span> 回练</div><div class="metric"><span class="big">'+all.length+'</span> 题</div><div class="caption">'+c+' 选一选 · '+(all.length-c)+' 写一写<br><a href="#tasks">我的任务 ›</a></div></div>'+
 (matrix()?'<div class="card map-card"><h2>时态总览</h2><div class="steps"><span class="step">时间与参照点</span><span class="step-arrow">→</span><span class="step">动作方式</span><span class="step-arrow">→</span><span class="step">完整谓语形式</span></div>'+matrix()+'<p class="map-note">七种时态读写，四种时态只练识读。全部英语练习为肯定陈述句。</p></div>':'')+
 (module.overview?'<article class="card lecture">'+module.overview+'</article>':'')+
 (module.supplement?.overview?'<article class="card lecture">'+module.supplement.overview+'</article>':'')+
 '<div class="card"><h2>讲义与纸质回练</h2><div class="actions">'+(module.paperFiles?.lecture?'<a class="btn" href="'+esc(module.paperFiles.lecture)+'">全讲讲解 PDF</a>':'')+(module.paperFiles?.board?'<a class="btn" href="'+esc(module.paperFiles.board)+'">板块回练 PDF</a>':'')+(module.paperFiles?.review?'<a class="btn" href="'+esc(module.paperFiles.review)+'">板块回练 + 全讲综合回练 PDF</a>':'')+'</div></div>'+
 '<div class="overview-head"><h2>学习路线与练习</h2></div><div class="group-grid">'+module.parts.map((part,i)=>'<section class="card part-card"><h3>'+esc(part.title)+'</h3>'+(part.goal?'<p class="read-instruction">'+esc(part.goal)+'</p>':'')+groups.filter(g=>g.part===i).map(g=>{
  const n=counts(g),lesson=g.kind==='lesson'||g.kind==='final';return '<div class="group-row"><span class="num">'+esc(groupNumber(g))+'</span><a class="group-name" href="'+navHash(g.id,lesson?'lecture':'choice')+'">'+esc(g.kind==='board'?g.label+' · '+g.title:g.title)+'<small>'+n.choice+' 选择'+(n.write?' · '+n.write+' 中译英':'')+(paperLabel(g)?' · '+paperLabel(g):'')+'</small></a><div class="actions">'+(lesson||g.lecture?action(g,'lecture'):'')+(n.choice?action(g,'choice','light'):'')+(n.write?action(g,'write','light'):'')+'</div></div>';
 }).join('')+'</section>').join('')+'</div>';wireBanner();
}
function groupPaging(g,view){
 const i=groups.indexOf(g),p=groups[i-1],n=groups[i+1];let out='';
 if(p)out+='<a class="btn subtle" href="'+navHash(p.id,view)+'">‹ '+esc(p.label)+'</a>';
 if(n)out+='<a class="btn" href="'+navHash(n.id,view)+'">'+esc(n.label)+' ›</a>';
 return out;
}
function practiceAction(g,assignment=null){
 const n=counts(g);
 return '<div class="card practice-action"><div><b>去练习 '+esc(g.label)+'</b><p class="read-instruction">'+n.choice+' 道选一选'+(n.write?' · '+n.write+' 道完整中译英':'')+(paperLabel(g)?' · '+esc(paperLabel(g)):'')+'</p></div><div class="actions">'+(n.choice?'<a class="btn primary" href="'+navHash(g.id,'choice',assignment)+'">选一选</a>':'')+(n.write?'<a class="btn light" href="'+navHash(g.id,'write',assignment)+'">写一写</a>':'')+'</div></div>';
}
function blockLecture(g){
 const part=module.parts[g.part],partGroups=groups.filter(group=>group.part===g.part);
 const topics=partGroups.filter(group=>group.lecture);
 panel.innerHTML='<div class="section-head"><div class="breadcrumb"><a href="./">课程目录</a><span>›</span><a href="#overview">全讲总览</a><span>›</span>'+esc(part.id)+'</div><h1>'+esc(part.title)+'</h1><p class="lead">'+esc(part.goal)+'</p></div>'+banner()+
 '<article class="card lecture syntax-block"><nav class="syntax-topics" aria-label="本板块分节">'+topics.map(topic=>'<a href="'+navHash(topic.id,'lecture',topic.id===g.id?current.assignment:null)+'">'+esc(topic.label+' '+topic.title)+'</a>').join('')+'</nav>'+
 partGroups.map(group=>'<section class="syntax-topic" id="lecture-'+group.id+'"><h2>'+esc(group.title)+'</h2>'+(group.lecture||'')+(group.lecture_source?'<p class="source">'+esc(group.lecture_source)+'</p>':'')+practiceAction(group,group.id===g.id?current.assignment:null)+'</section>').join('')+'</article>';
 wireBanner();
}
function lecture(g){
 if(isLexical(module)){
   panel.innerHTML=banner()+lexicalContent(module,'lecture');wireBanner();wireLexicalContent(panel,module);
   if(current.assignment)for(const a of panel.querySelectorAll('a[href^="#"]')){
     const destination=oldLexicalRoute(a.hash.slice(1),module);
     if(destination?.id===g.id&&['choice','write'].includes(destination.view))a.href=navHash(g.id,destination.view,current.assignment);
   }
   return;
 }
 if(isWordForms(module)){
   panel.innerHTML=banner()+wordLesson(module,g);wireBanner();wireWordExamples(panel);
   if(current.assignment)for(const a of panel.querySelectorAll('a[href^="#"]')){
     const destination=oldWordRoute(a.hash.slice(1),module);
     if(destination?.id===g.id&&['choice','write'].includes(destination.view))a.href=navHash(g.id,destination.view,current.assignment);
   }
   return;
 }
 if(isSyntaxBlocks()){blockLecture(g);return;}
 const formula=g.formula?'<div class="formula"><small>'+esc(module.formula_label||'动作方式与谓语形式')+'</small><b>'+esc(g.formula)+'</b></div>':'';
 const content=g.lecture?formula+'<article class="card lecture">'+g.lecture+'</article>':'<div class="card"><h2>对应课堂讲解</h2><div class="related-links">'+(g.lesson_ids||[]).map(id=>'<a class="btn" href="'+navHash(id,'lecture')+'">'+id+' '+esc(byId.get(id)?.title||'')+'</a>').join('')+'</div></div>';
 const supplement=module.supplement||{};
 const section=html=>html?'<article class="card lecture">'+html+'</article>':'';
 panel.innerHTML=header(g,'lecture')+banner()+section(supplement.before?.[g.id])+content+section(supplement.sources?.[g.id])+practiceAction(g,current.assignment)+section(supplement.after?.[g.id])+'<div class="learn-foot">'+groupPaging(g,'lecture')+'</div>';wireBanner();
}
function feedback(q,e){
 if(!submitted(q,e))return '';
 const f=e.feedback[q.id],good=f.status==='correct',bad=f.status==='incorrect',unanswered=f.status==='unanswered',cls=good?'good':bad?'bad':unanswered?'unanswered':'review';
 const state=unanswered?'未作答 · 参考答案':f.teacher_status?({correct:'老师批改：正确',incorrect:'老师批改：需订正',partial:'老师批改：部分正确',needs_review:'等待老师复核'}[f.status]):q.type==='choice'?(good?'选择正确':'再看判断依据'):(good?'与参考答案一致':'请对照参考答案，合理译法等待老师复核');
 const reference=q.type==='choice'?letters[f.correct]+'. '+q.options[f.correct]:f.answer;
 const variants=q.type==='write'&&(f.variants||[]).length?'<p class="explain">参考变体　'+esc(f.variants.join(' / '))+'</p>':'';
 return '<div class="feedback '+cls+'"><span class="state">'+esc(state)+'</span><div class="reference">'+esc(reference)+'</div>'+variants+(q.type==='write'&&f.target?'<p class="explain"><b>'+ (module.module_id==='S04'?'目标谓语':'目标结构')+'</b>　'+esc(f.target)+'</p>':'')+'<p class="explain">'+esc(f.explanation)+'</p>'+(f.teacher_feedback?'<p class="explain"><b>老师反馈</b>　'+esc(f.teacher_feedback)+'</p>':'')+'<p class="source">'+esc(f.source)+'</p></div>';
}
function question(q,e,busy){
 const num=esc(q.display_id||q.id.split('-').at(-1)),val=e.answers[q.id],checked=submitted(q,e),f=e.feedback[q.id];
 let body='<div class="q-prompt">'+mark(q.prompt)+'</div>';
 if(q.type==='choice'){
   if(q.english)body+='<div class="q-en">'+mark(q.english)+'</div>';
   body+='<div class="options" role="radiogroup" aria-label="第 '+num+' 题">'+q.options.map((op,i)=>{
      const style=checked?(i===f.correct?' correct':(i===val?' wrong':'')):'';
      return '<label class="option'+style+'"><input type="radio" name="'+q.id+'" value="'+i+'" data-qid="'+q.id+'" '+(i===val?'checked':'')+' '+(busy?'disabled':'')+'><span class="letter">'+letters[i]+'.</span><span>'+mark(op)+'</span></label>';
   }).join('')+'</div>';
 }else{
   body+='<div class="word-hints"><span>实词提示</span>'+q.words.map(w=>'<span class="word-chip">'+esc(w)+'</span>').join('')+'</div><textarea class="write-box" data-qid="'+q.id+'" rows="2" aria-label="第 '+num+' 题完整中译英" placeholder="在这里写完整英文句子" '+(busy?'disabled':'')+'>'+esc(typeof val==='string'?val:'')+'</textarea>';
 }
 return '<section class="question card" id="'+q.id+'"><div class="q-head"><span class="q-no'+(num.length>2?' q-no-full':'')+'">'+num+'</span><div class="q-body">'+body+'<div class="feedback-host">'+feedback(q,e)+'</div></div></div></section>';
}
function progress(qs,e){
 const filled=qs.filter(q=>answered(q,e)).length,done=qs.filter(q=>submitted(q,e)).length;
 return '<div class="progress-label">已答 '+filled+' / '+qs.length+' 题</div><div class="progress-text" id="progress-note" aria-live="polite">已提交 '+done+' 题，'+(qs[0]?.type==='write'?'可留空提交查看答案':'答案在提交后显示')+'</div><div class="progress-track"><div class="progress-fill" style="width:'+Math.round(filled/qs.length*100)+'%"></div></div>';
}
function renderPractice(g,view){
 const qs=g.questions.filter(q=>q.type===view),ctx=context(g,view),e=entry(g,current.assignment),busy=sending.has(ctx.key+'|'+view),wordForms=isWordForms(module),lexical=isLexical(module);
 const displayed=wordForms?wordOrder(qs,e,view):qs;
 if(wordForms)save();
 if(!qs.length){const other=view==='choice'?'write':'choice';panel.innerHTML=header(g,view)+banner()+'<div class="card empty"><h2>本组只做'+typeLabel[other]+'</h2><a class="btn primary" href="'+navHash(g.id,other,current.assignment)+'">'+typeLabel[other]+'</a> <a class="btn" href="'+navHash(g.id,'lecture',current.assignment)+'">回看讲解</a></div>';wireBanner();return;}
 if(wordForms)panel.innerHTML=banner()+wordPractice({module,g,kind:view,assignment:current.assignment,ordered:displayed,entry:e,busy,submitted,navHash});
 else if(lexical)panel.innerHTML=banner()+lexicalPractice({module,g,kind:view,assignment:current.assignment,qs,entry:e,busy,submitted,navHash});
 else panel.innerHTML=header(g,view)+banner()+'<div class="card practice-bar"><div id="progress">'+progress(qs,e)+'</div><div class="actions"><a class="btn" href="'+navHash(g.id,'lecture',current.assignment)+'">回看讲解</a><button class="btn primary" data-submit '+(busy?'disabled':'')+'>提交</button></div></div><div id="submit-message" aria-live="polite"></div><div class="questions">'+qs.map(q=>question(q,e,busy)).join('')+'</div><div class="bottom-actions"><div class="actions"><button class="btn primary" data-submit '+(busy?'disabled':'')+'>提交</button><button class="btn" data-download>下载本组作答</button></div><div class="actions">'+(view==='choice'&&counts(g).write?'<a class="btn light" href="'+navHash(g.id,'write',current.assignment)+'">继续写一写 ›</a>':'')+groupPaging(g,view)+'</div></div>';
 wireBanner();
 panel.querySelectorAll('[data-qid]').forEach(input=>{
   const q=qs.find(x=>x.id===input.dataset.qid);
   input.addEventListener(input.type==='radio'?'change':'input',()=>{
     const box=input.closest('.question');
     if(q.type==='choice')e.answers[q.id]=Number(input.value);
     else if(isPair(q))e.answers[q.id]=[...box.querySelectorAll('.word-input')].map(field=>field.value);
     else e.answers[q.id]=input.value;
     e.dirty[view]=true;delete e.pending[view];
     const host=box.querySelector('.feedback-host');
     if(wordForms){
       delete e.feedback[q.id];host.innerHTML='<span class="before">—</span>';host.classList.remove('graded');
       box.classList.remove('row-ok','row-bad');box.querySelectorAll('.option,.word-input').forEach(n=>n.classList.remove('key-ok','key-bad'));
       updateWordProgress(panel,qs,e,view,answered,submitted);
     }else if(lexical){
       delete e.feedback[q.id];host.hidden=true;host.innerHTML='';box.querySelectorAll('.option,.word-input').forEach(n=>n.classList.remove('right','wrong','ok','no'));
       updateLexicalProgress(panel,qs,e,answered,submitted);
     }else{
       delete e.feedback[q.id];host.innerHTML='';box.querySelectorAll('.option').forEach(n=>n.classList.remove('correct','wrong'));
       document.querySelector('#progress').innerHTML=progress(qs,e);
     }
     save();updateNavProgress();scheduleSave(ctx);
   });
 });
 panel.querySelectorAll('[data-submit]').forEach(b=>b.addEventListener('click',submitCurrent));
 panel.querySelector('[data-download]').addEventListener('click',()=>{
   const data={module:module.title,version:module.release,group:groupLabel(g),student:actor?.code||'guest',answers:qs.filter(q=>answered(q,e)||submitted(q,e)||(q.type==='write'&&actualAnswer(q,e.answers[q.id]))).map(q=>({id:q.id,answer:q.type==='choice'?(wordForms?q.options[e.answers[q.id]]:letters[e.answers[q.id]]):actualAnswer(q,e.answers[q.id]),submitted:Boolean(submitted(q,e))}))};
   downloadBlob(module.module_id+'-'+g.id+'-作答.json',new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
 });
 if(lexical){
   wireLexicalContent(panel,module);updateLexicalProgress(panel,qs,e,answered,submitted);
   const scope=panel.querySelector('#lexical-scope');if(scope)scope.onchange=()=>route(scope.value,view);
   panel.querySelector('[data-lexical-reset]').onclick=()=>{
     if(!confirm('重做本组？已提交的历史记录仍可由老师查看。'))return;
     for(const q of qs){delete e.answers[q.id];delete e.feedback[q.id];}
     e.dirty[view]=true;delete e.pending[view];save();scheduleSave(ctx);renderPanel();window.scrollTo(0,0);
   };
   panel.querySelectorAll('.word-input').forEach(input=>input.onkeydown=event=>{
     if(event.key!=='Enter'||event.isComposing)return;
     event.preventDefault();const inputs=[...panel.querySelectorAll('.word-input')];(inputs[inputs.indexOf(input)+1]||panel.querySelector('[data-submit]'))?.focus();
   });
 }
 if(wordForms){
   updateWordProgress(panel,qs,e,view,answered,submitted);
   panel.querySelectorAll('[data-word-mode]').forEach(button=>button.onclick=()=>{
     const next=button.dataset.wordMode==='focused'?firstRule(module,g.category).id:defaultMixed(g.category);
     if((button.dataset.wordMode==='focused')===(g.kind==='lesson'))return;
     route(next,view);
   });
   const category=panel.querySelector('[data-word-category]'),rule=panel.querySelector('[data-word-rule]');
   if(category)category.onchange=()=>route(g.kind==='lesson'?firstRule(module,category.value).id:category.value,view);
   if(rule)rule.onchange=()=>route(rule.value,view);
   panel.querySelector('[data-word-errors]').onchange=event=>{
     e.onlyErrors??={};e.onlyErrors[view]=event.target.checked;save();updateWordProgress(panel,qs,e,view,answered,submitted);
   };
   panel.querySelector('[data-word-reset]').onclick=()=>{
     if(!confirm('重做并打乱本组？已提交的历史记录仍可由老师查看。'))return;
     for(const q of qs){delete e.answers[q.id];delete e.feedback[q.id];}
     delete e.pending[view];e.dirty[view]=true;e.onlyErrors??={};e.onlyErrors[view]=false;
     wordOrder(qs,e,view,true);save();scheduleSave(ctx);renderPanel();window.scrollTo(0,0);
   };
   panel.querySelectorAll('.word-input').forEach(input=>input.onkeydown=event=>{
     if(event.key!=='Enter'||event.isComposing)return;
     event.preventDefault();const visible=[...panel.querySelectorAll('.exercise-row:not([hidden]) .word-input')],next=visible[visible.indexOf(input)+1];
     (next||panel.querySelector('.practice-footer [data-submit]'))?.focus();
   });
 }
}
function message(text,error=false){const node=document.querySelector('#submit-message');if(node){node.innerHTML='<div class="cloud-banner '+(error?'error':'')+'">'+esc(text)+'</div>';}}
async function submitCurrent(){
 const g=byId.get(current.id),kind=current.view;
 if(!g||!['choice','write'].includes(kind))return;
 let ctx=context(g,kind),e=local[ctx.key],answers=selectedAnswers(ctx,e);
 if(kind==='choice'&&!Object.keys(answers).length){message('请先完成一道题。',true);return;}
 if(!actor){pendingSubmit=true;showJoin();return;}
 if(!ready&&!await checkRelease()){message('课堂数据库尚未连接，已保留本机草稿。',true);return;}
 const token=ctx.key+'|'+kind;
 if(sending.has(token))return;
 if(timers.has(token)){clearTimeout(timers.get(token));timers.delete(token);}
 const previous=queues.get(token);if(previous)await previous;
 const state=stateRequests.get(ctx.key);if(state)await state.catch(()=>{});
 if(local[ctx.key]!==e)return;
 const nonce=e.pending[kind]&&same(e.pending[kind].answers,answers)?e.pending[kind].id:uuid();
 e.pending[kind]={id:nonce,answers};save();sending.add(token);renderPanel();
 try{
   const result=await studentRPC('gep_submit',ctx.actor,{...practiceArgs(module,g,kind,ctx.assignment),p_answers:answers,p_request_id:nonce,...progressParams(e)});
   if(local[ctx.key]!==e)return;
   Object.assign(e.feedback,result.feedback);delete e.pending[kind];
   if(same(answers,selectedAnswers(ctx,e)))e.dirty[kind]=false;save();setStatus('已提交');
   if(ctx.assignment&&actor===ctx.actor)await refreshTasks().catch(()=>{});
   if(actor===ctx.actor&&current.id===g.id&&current.view===kind&&current.assignment===ctx.assignment){
     sending.delete(token);renderPanel();
     const allReferences=kind==='write'&&g.questions.filter(q=>q.type==='write').every(q=>Object.hasOwn(result.feedback,q.id));
     message(kind==='write'?(allReferences?'提交成功，已显示本组参考答案。':'提交成功，空白题的参考答案待数据库更新后可查看。'):'提交成功，老师可以查看这次作答。');
     updateNavProgress();
   }
 }catch(error){sending.delete(token);if(!await handleContextError(ctx,e,error)){setStatus('本机草稿 · 待提交');if(isCurrentScope(ctx)){renderPanel();message(kind==='write'&&/Submit at least one answer/i.test(String(error?.message||error))?'空白提交等待数据库更新，请稍后重试。':errorText(error)+'。草稿已保存，可以重试提交。',true);}}}
 finally{if(sending.delete(token)&&isCurrentScope(ctx)){if(local[ctx.key]!==e)showReset(ctx);else renderPanel();}}
}
async function showTasks(){
 const serial=routeSerial;
 panel.innerHTML='<div class="section-head"><div class="breadcrumb"><a href="./">课程目录</a></div><h1>我的任务</h1><p class="lead">'+(isWordForms(module)?'按老师布置的专项或综合练习完成提交。':'按老师布置的课堂精练或回练完成提交。')+'</p></div>'+banner()+'<div id="task-list" class="task-list"></div>';wireBanner();
 const list=document.querySelector('#task-list');
 if(!actor||actor.role==='teacher'){list.innerHTML='<div class="card empty"><h2>'+(!actor?'请先登记学生':'教师试做')+'</h2><p>'+(!actor?'登记后就能查看老师布置的任务。':'老师可以在教师入口布置任务与查看学生进度。')+'</p><button class="btn primary" id="task-login">'+(!actor?'学生登记':'教师入口')+'</button></div>';document.querySelector('#task-login').onclick=()=>!actor?showJoin('',pendingJoin):location.href=teacherUrl();return;}
 list.innerHTML='<p class="loading">正在读取任务…</p>';
 try{
   await refreshTasks();if(serial!==routeSerial||current.view!=='tasks'||!list.isConnected)return;
   list.innerHTML=tasks.length?tasks.map(t=>'<article class="card task-card"><div><span class="task-chip '+(t.status==='completed'?'task-complete':'')+'">'+({completed:'已完成',in_progress:'进行中',not_started:'未开始'}[t.status])+'</span><h3>'+esc(t.title)+'</h3><small>'+esc(t.module_id+' · '+t.label+' · '+t.group_title)+'</small><div class="task-progress"><span>已提交 '+t.submitted+'/'+t.total+' 题</span><span>已答 '+t.answered+' 题</span>'+(t.due_at?'<span>截止 '+fmtTime(t.due_at)+'</span>':'')+'</div></div><a class="btn primary" href="'+esc(groupLink({module_id:t.module_id,release:t.version},t.group_id,'choice',t.id))+'">'+(t.status==='completed'?'查看作答':'开始任务')+' →</a></article>').join(''):'<div class="card empty"><h2>还没有老师布置的任务</h2><a class="btn primary" href="#overview">按课程自主学习</a></div>';
 }catch(error){if(serial===routeSerial&&current.view==='tasks'&&list.isConnected)list.innerHTML='<p class="cloud-banner error">'+esc(errorText(error))+'</p>';}
}
function renderPanel(){updateNav();if(current.view==='overview')overview();else if(current.view==='tasks')showTasks();else if(current.view==='lecture')lecture(byId.get(current.id));else renderPractice(byId.get(current.id),current.view);if(TEACHER_TRIAL)for(const a of panel.querySelectorAll('a[href="./"]'))a.href='./?teacher=1';}
async function renderRoute(){
 const serial=++routeSerial;let next=parseRoute();
 if(next.assignment){
   if(!actor||actor.role==='teacher'){
     current={...next,id:current.id||groups[0].id};updateNav();
     panel.innerHTML='<div class="section-head"><h1>老师布置的任务</h1></div><div class="card empty"><h2>请先登记学生</h2><p>使用个人学习码或课堂加入码后即可开始任务。</p><button class="btn primary" data-join>学生登记</button></div>';wireBanner();showJoin('登记后即可打开老师布置的任务。',pendingJoin);return;
   }
   try{
     if(!tasks.find(t=>t.id===next.assignment))await refreshTasks();
     if(serial!==routeSerial)return;
     const t=tasks.find(t=>t.id===next.assignment);
     if(!t)throw Error('这个任务不属于当前学生。');
     if(t.module_id!==module.module_id||t.version!==module.release){location.href=groupLink({module_id:t.module_id,release:t.version},t.group_id,next.view,t.id);return;}
     next.id=t.group_id;
     const assigned=byId.get(next.id);if(next.view!=='lecture'&&!assigned.questions.some(q=>q.type===next.view))next.view=next.view==='choice'?'write':'choice';
   }catch(error){if(serial===routeSerial){current={...next,view:'tasks',assignment:null};renderPanel();}return;}
 }
 if(serial!==routeSerial)return;
 current=next;renderPanel();window.scrollTo({top:0,behavior:'instant'});
 const g=byId.get(current.id);
 if(isWordForms(module)&&current.view==='lecture'){
   if(g.rule)requestAnimationFrame(()=>{
     const card=document.getElementById('rule-'+g.category+'-'+g.rule);
     if(card){card.classList.add('focused');card.scrollIntoView({block:'start',behavior:'instant'});}
   });
 }else if(isLexical(module)&&current.view==='lecture'){
   if(g.id!=='all')requestAnimationFrame(()=>document.getElementById(g.id==='mixed'?'lesson-review':'lesson-'+g.id)?.scrollIntoView({block:'start',behavior:'instant'}));
 }else if(isSyntaxBlocks()&&current.view==='lecture'){
   if(groups.find(group=>group.part===g.part).id!==g.id)
     requestAnimationFrame(()=>document.getElementById('lecture-'+g.id)?.scrollIntoView({block:'start',behavior:'instant'}));
 }else if(!['overview','tasks'].includes(current.view))await loadState(g,current.assignment,serial);
}
mobile.addEventListener('change',()=>{
 const id=mobile.value;
 if(id==='overview'){route(current.id,'overview');return;}
 let target=byId.get(id);
 if(isWordForms(module)&&['choice','write'].includes(current.view)&&id.length===1){
   target=byId.get(current.id)?.kind==='lesson'?firstRule(module,id):byId.get(defaultMixed(id));
 }
 route(target.id,navView(target));
});
window.addEventListener('hashchange',renderRoute);
async function init(){
 try{
   module=await getModule(params.get('module')||'S04',params.get('version'));
   groups=module.groups;byId=new Map(groups.map(g=>[g.id,g]));current.id=isWordForms(module)?'A':isLexical(module)?'all':groups[0].id;
   if(isWordForms(module))installWordStyles(module);
   if(isLexical(module))installLexicalStyles(module);
   const teacherEntry=joinOverlay.querySelector('a[href*="老师登录版本"]');if(teacherEntry)teacherEntry.href=teacherUrl();
   document.title=module.title+' · Grammar Explanation and Practice';
   document.querySelector('#module-code').textContent=module.module_id;
   document.querySelector('#brand-title').innerHTML=esc(module.title.replace(/^[WS]\d+\s*/,''))+'<small>Grammar · Practice</small>';
   if(TEACHER_TRIAL)document.querySelector('.brand').href='./?teacher=1';
   await checkRelease();
   const h=new URLSearchParams(location.hash.slice(1)),key=h.get('key'),code=h.get('student'),join=h.get('join'),task=h.get('task');
   const destination=task?'#task='+encodeURIComponent(task):h.get('view')==='tasks'?'#tasks':'#overview';
   if(key&&code&&ready){
     history.replaceState(null,'',location.pathname+location.search+destination);
     logoutStudent();
     try{actor={role:'student',...await loginStudent(code,key)};}catch(error){showJoin(errorText(error));}
   }else if(join&&ready){
     pendingJoin=join;history.replaceState(null,'',location.pathname+location.search+destination);
   }
   if(TEACHER_TRIAL&&getTeacherSession()){
     try{const me=await rpc('gep_me',{p_code:'',p_key:''},{teacher:true});if(me.role==='teacher')actor={role:'teacher',code:'TEACHER'};}catch{}
   }else if(!TEACHER_TRIAL&&!actor&&!(key&&code&&ready)){
     const saved=getStudent();if(saved&&ready)try{actor={role:'student',...await loginStudent(saved.code,saved.key)};}catch(error){if(/Invalid student access code/i.test(String(error.message)))logoutStudent();}
   }
   updateAccount();await renderRoute();
   if(pendingJoin&&!actor)showJoin('',pendingJoin);
 }catch(error){panel.innerHTML='<div class="card empty"><h2>课程读取失败</h2><p>'+esc(errorText(error))+'</p><a class="btn" href="./">返回课程目录</a></div>';}
}
init();
