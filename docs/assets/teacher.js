import {escapeHTML as esc,getCatalog,getModule,releaseIsReady,getTeacherSession,loginTeacher,logoutTeacher,rpc,fmtTime,fileStamp,toISODate,studentLink,copyText,downloadBlob,errorText} from './cloud.js?v=student-links-1';
import {zipMarkdown} from './zip.js';
import {isWordForms} from './word-forms.js';
import {isLexical} from './lexical.js';
const loginPanel=document.querySelector('#login-panel'),workspace=document.querySelector('#workspace'),loginForm=document.querySelector('#login-form'),loginMessage=document.querySelector('#login-message'),panel=document.querySelector('#teacher-panel'),siteMessage=document.querySelector('#site-message');
const letters='ABCDEFGH',statusText={completed:'已完成',in_progress:'进行中',not_started:'未开始',correct:'正确',incorrect:'需订正',partial:'部分正确',needs_review:'待批改'};
let data={students:[],assignments:[],practice:[]},catalog=null,tab='progress',assignmentModule=null,pickedStudents=new Set(),pickedGroups=new Set(),assignType='review',assignTitle='',assignDue='';
let trialModuleId=(new URLSearchParams(location.search).get('module')||'S04').toUpperCase();
let filterStudent=null,reviewFilter='all',attempts=[],offset=0,hasMore=false,reviewLoading=false,reviewGeneration=0,selectedWrites=new Set(),draftFeedback=new Map(),bulkFeedback='';
let issuingLinks=false;
const teacherRPC=(name,params={})=>rpc(name,params,{teacher:true});
const tag=(text,cls='')=>'<span class="tag '+cls+'">'+esc(text)+'</span>';
const initials=id=>data.students.find(s=>s.id===id)?.code||'—';
const mark=s=>String(s??'').replace(/<\/?[vstkba]>/g,'');
function message(text,error=false){siteMessage.hidden=!text;siteMessage.className='msg '+(error?'error':'good');siteMessage.textContent=text;}
function loginError(text){loginMessage.hidden=!text;loginMessage.className='msg error';loginMessage.textContent=text;}
function stateTag(s){return tag(statusText[s]||s,s==='completed'||s==='correct'?'good':s==='in_progress'||s==='needs_review'||s==='partial'?'pending':s==='incorrect'?'bad':'');}
function progress(submitted,total,answered){const percent=total?Math.min(100,Math.round(submitted/total*100)):0;return '<div class="progress"><span class="bar"><i style="width:'+percent+'%"></i></span><b>'+submitted+'/'+total+'</b></div><p class="small">已答 '+answered+'/'+total+'</p>';}
function selectTab(next,reloadReview=false){tab=next;for(const b of document.querySelectorAll('[data-tab]'))b.setAttribute('aria-selected',String(b.dataset.tab===next));render();if(next==='review'&&(reloadReview||!attempts.length))loadAttempts(true);}
for(const b of document.querySelectorAll('[data-tab]'))b.addEventListener('click',()=>selectTab(b.dataset.tab));
document.querySelector('#refresh').addEventListener('click',async()=>{try{await refresh();if(tab==='review')await loadAttempts(true);message('已刷新课堂记录。');}catch(e){message(errorText(e),true);}});
document.querySelector('#logout').addEventListener('click',async()=>{
 workspace.hidden=true;panel.replaceChildren();message('');
 await logoutTeacher();loginPanel.hidden=false;document.querySelector('#logout').hidden=true;
 data={students:[],assignments:[],practice:[]};attempts=[];reviewGeneration++;reviewLoading=false;
 selectedWrites.clear();draftFeedback.clear();bulkFeedback='';filterStudent=null;reviewFilter='all';pickedStudents.clear();pickedGroups.clear();tab='progress';loginError('');
});
loginForm.addEventListener('submit',async e=>{
 e.preventDefault();const button=loginForm.querySelector('button');button.disabled=true;loginError('');
 try{await loginTeacher(document.querySelector('#email').value.trim(),document.querySelector('#password').value);document.querySelector('#password').value='';await openTeacher();}
 catch(error){loginError(errorText(error));}finally{button.disabled=false;}
});
async function openTeacher(){
 await Promise.all([getCatalog().then(c=>catalog=c),refresh(false)]);
 const first=catalog.modules.find(m=>m.id===trialModuleId&&m.published)||catalog.modules.find(m=>m.published);
 if(first){setTrialModule(first.id);if(!assignmentModule)assignmentModule=await getModule(first.id);}
 workspace.hidden=false;loginPanel.hidden=true;document.querySelector('#logout').hidden=false;
 selectTab(tab);
}
async function refresh(renderNow=true){
 data=await teacherRPC('gep_teacher_overview');
 document.querySelector('#refresh-status').textContent='更新 '+fmtTime(new Date());
 if(renderNow)render();
}
function overviewStats(){
 const finished=data.assignments.filter(a=>a.status==='completed').length,active=data.assignments.filter(a=>a.status==='in_progress').length;
 return '<div class="grid3"><div class="card"><p class="small">已登记学生</p><h1>'+data.students.length+'</h1></div><div class="card"><p class="small">任务已完成 / 全部</p><h1>'+finished+' / '+data.assignments.length+'</h1></div><div class="card"><p class="small">进行中任务</p><h1>'+active+'</h1></div></div>';
}
function assignmentsTable(items=data.assignments){
 if(!items.length)return '<p class="muted">暂未布置任务。</p>';
 return '<div id="task-link-box"></div><div class="table-wrap"><table><thead><tr><th>学生</th><th>任务与题组</th><th>进度</th><th>状态</th><th>截止</th><th>学生链接</th></tr></thead><tbody>'+items.map(a=>'<tr><td><b>'+esc(a.code)+'</b></td><td>'+esc(a.title)+'<p class="small">'+esc(a.module_id+' · '+a.label)+'</p></td><td>'+progress(a.submitted,a.total,a.answered)+'</td><td>'+stateTag(a.status)+'</td><td>'+fmtTime(a.due_at)+'</td><td><button class="btn small" data-task-link="'+esc(a.id)+'">复制任务链接</button></td></tr>').join('')+'</tbody></table></div>';
}
function showStudentLinks(box,links,assignment){
 const rows=links.map(link=>({code:link.code,url:studentLink(link,assignment)}));
 box.innerHTML='<div class="block-gap">'+rows.map(({code,url},i)=>
  '<div class="row block-gap"><b>'+esc(code)+'</b><input class="field linkbox" style="flex:1 1 15rem" type="text" readonly aria-label="'+esc(code)+' 的学习链接" value="'+esc(url)+'"><button class="btn small" data-copy-issued="'+i+'">复制</button></div>'
 ).join('')+'</div>';
 box.querySelectorAll('[data-copy-issued]').forEach(button=>button.onclick=()=>copyStudentLink(rows[Number(button.dataset.copyIssued)],assignment));
 return rows;
}
async function copyStudentLink({code,url},assignment){
 try{await copyText(url);message('已复制 '+code+' 的'+(assignment?'任务':'学习')+'链接。');}
 catch{message('请选中 '+code+' 的链接手动复制。',true);}
}
async function issueStudentLinks(box,students,{reset=false,assignment=null,copy=false}={}){
 if(issuingLinks||!students.length)return;
 issuingLinks=true;
 const buttons=panel.querySelectorAll('button:is([data-student-link],[data-task-link],[data-reissue],#issue-roster):enabled');
 buttons.forEach(button=>{button.disabled=true;});
 message('正在生成学生链接…');
 try{
   const links=await teacherRPC('gep_teacher_student_links',{p_students:students,p_reset:reset});
   if(!box.isConnected||workspace.hidden)return;
   const rows=showStudentLinks(box,links.sort((a,b)=>a.code.localeCompare(b.code)),assignment);
   if(copy)await copyStudentLink(rows[0],assignment);
   else message('已生成 '+rows.length+' 条学生链接，可逐条复制。');
 }catch(error){if(box.isConnected&&!workspace.hidden)message(errorText(error),true);}
 finally{
   issuingLinks=false;
   buttons.forEach(button=>{button.disabled=button.id==='issue-roster'&&!panel.querySelector('[data-roster-student]:checked');});
 }
}
function wireTaskLinks(){
 const box=panel.querySelector('#task-link-box');
 panel.querySelectorAll('[data-task-link]').forEach(button=>button.onclick=()=>{
   const assignment=data.assignments.find(item=>item.id===button.dataset.taskLink);
   if(assignment)issueStudentLinks(box,[assignment.student_id],{assignment,copy:true});
 });
}
function setTrialModule(id){
 trialModuleId=id;
 document.querySelector('#trial-link').href='study.html?module='+encodeURIComponent(id)+'&teacher=1';
}
setTrialModule(trialModuleId);
function renderProgress(){
 const trialOptions=(catalog?.modules||[]).filter(m=>m.published).map(m=>'<option value="'+esc(m.id)+'" '+(m.id===trialModuleId?'selected':'')+'>'+esc(m.id+' '+(m.format==='word-forms'?'词形变化':m.course_title||m.title))+'</option>').join('');
 panel.innerHTML=overviewStats()+'<div class="card"><div class="row between"><h2>学生名册</h2><div class="row"><label for="trial-module" class="small">试做课程</label><select id="trial-module" class="field inline">'+trialOptions+'</select></div></div>'+
 '<form id="add-student" class="row block-gap"><label for="new-code">学生缩写</label><input class="field inline" id="new-code" maxlength="8" placeholder="例如 HZY" required autocapitalize="characters"><button class="btn primary" type="submit">添加学生</button></form>'+
 '<p class="muted small">每位学生用自己的链接，打开后即可学习所有已开放课程。</p><div id="student-link-box"></div>'+
 (data.students.length?'<div class="row block-gap"><button class="btn small" id="select-roster">全选学生</button><button class="btn small" id="issue-roster" disabled>批量生成链接</button></div>'+
 '<div class="table-wrap"><table><thead><tr><th>学生</th><th>最近活动</th><th>提交次数</th><th>待批写一写</th><th>操作</th></tr></thead><tbody>'+data.students.map(s=>'<tr><td><label class="row"><input type="checkbox" data-roster-student="'+esc(s.id)+'" aria-label="选择 '+esc(s.code)+'" '+(s.active?'':'disabled')+'><b>'+esc(s.code)+'</b></label></td><td>'+fmtTime(s.last_activity_at)+'</td><td>'+s.submissions+'</td><td>'+s.pending_writes+'</td><td><div class="row"><button class="btn small" data-student-link="'+esc(s.id)+'" '+(s.active?'':'disabled')+'>复制学生链接</button><button class="btn small" data-student-review="'+esc(s.id)+'">查看作答</button><button class="btn small" data-reissue="'+esc(s.id)+'">换发链接</button></div></td></tr>').join('')+'</tbody></table></div>':'<p class="muted">添加学生后即可复制学习链接。</p>')+'</div>'+
 '<div class="card"><h2>已布置任务</h2>'+assignmentsTable()+'</div>'+
 '<div class="card"><h2>自主练习进度</h2>'+(data.practice.length?'<div class="table-wrap"><table><thead><tr><th>学生</th><th>板块 / 题组</th><th>已答与已提交</th><th>最近活动</th></tr></thead><tbody>'+data.practice.map(p=>'<tr><td>'+esc(p.code)+'</td><td>'+esc(p.module_id+' · '+p.label+' · '+p.title)+'</td><td>'+progress(p.submitted,p.total,p.answered)+'</td><td>'+fmtTime(p.last_activity)+'</td></tr>').join('')+'</tbody></table></div>':'<p class="muted">学生自主做题后会显示进度。</p>')+'</div>';
 panel.querySelector('#trial-module').onchange=async e=>{
   const id=e.target.value;setTrialModule(id);
   try{if(assignmentModule?.module_id!==id){assignmentModule=await getModule(id);pickedGroups.clear();}}catch(error){message(errorText(error),true);}
 };
 const box=panel.querySelector('#student-link-box'),addForm=panel.querySelector('#add-student');
 addForm.onsubmit=async event=>{
   event.preventDefault();
   const button=addForm.querySelector('button'),code=addForm.querySelector('#new-code').value.trim().toUpperCase();
   button.disabled=true;
   try{
     await teacherRPC('gep_teacher_issue_student',{p_code:code,p_reset:false});
     if(addForm.isConnected&&!workspace.hidden){await refresh();message('已添加 '+code+'。可从名册复制学生链接。');}
   }catch(error){if(addForm.isConnected&&!workspace.hidden)message(errorText(error),true);}
   finally{button.disabled=false;}
 };
 const checks=[...panel.querySelectorAll('[data-roster-student]:enabled')];
 const batch=panel.querySelector('#issue-roster'),selectAll=panel.querySelector('#select-roster');
 if(batch){
   const updateSelection=()=>{batch.disabled=issuingLinks||!checks.some(check=>check.checked);};
   for(const check of checks)check.onchange=updateSelection;
   selectAll.disabled=!checks.length;
   selectAll.onclick=()=>{checks.forEach(check=>{check.checked=true;});updateSelection();};
   batch.onclick=async()=>{
     await issueStudentLinks(box,checks.filter(check=>check.checked).map(check=>check.dataset.rosterStudent));
     updateSelection();
   };
 }
 panel.querySelectorAll('[data-student-link]').forEach(button=>button.onclick=()=>issueStudentLinks(box,[button.dataset.studentLink],{copy:true}));
 panel.querySelectorAll('[data-reissue]').forEach(button=>button.onclick=()=>{
   if(confirm('为 '+initials(button.dataset.reissue)+' 换发链接？此前发给该学生的学习链接和任务链接将失效，作答记录保留。')){
     issueStudentLinks(box,[button.dataset.reissue],{reset:true,copy:true});
   }
 });
 panel.querySelectorAll('[data-student-review]').forEach(b=>b.onclick=()=>{filterStudent=b.dataset.studentReview;reviewFilter='all';selectedWrites.clear();draftFeedback.clear();selectTab('review',true);});
 wireTaskLinks();
}
function renderAssign(){
 if(!catalog||!assignmentModule){panel.innerHTML='<p class="muted">没有已开放的课程。</p>';return;}
 const module=assignmentModule,available=module.groups.filter(g=>assignType==='all'||(assignType==='review'?g.kind!=='lesson':g.kind==='lesson'));
 panel.innerHTML='<div class="card"><h2>1　选择学生</h2><div class="row" style="margin-bottom:10px"><button class="btn small" id="all-students">全选</button><button class="btn small" id="clear-students">清空</button><span class="small" id="student-count">已选 '+pickedStudents.size+' 人</span></div><div class="pick-grid">'+data.students.filter(s=>s.active).map(s=>'<label class="pick"><input type="checkbox" data-pick-student="'+s.id+'" '+(pickedStudents.has(s.id)?'checked':'')+'><b>'+esc(s.code)+'</b></label>').join('')+'</div>'+(data.students.length?'':'<p class="muted">先在「学生与进度」添加学生。</p>')+'</div>'+
 '<div class="card"><h2>2　选择课程与练习</h2><div class="row" style="margin-bottom:12px">'+catalog.modules.filter(m=>m.published).map(m=>'<button class="btn '+(m.id===module.module_id?'primary':'')+'" data-module="'+m.id+'">'+esc(m.id+' '+(m.format==='word-forms'?'词形变化':m.course_title||m.title))+'</button>').join('')+'</div><div class="row" style="margin-bottom:12px">'+[['review',(isWordForms(module)||isLexical(module))?'综合练习':'回练'],['lesson',(isWordForms(module)||isLexical(module))?'专项练习':'课堂精练'],['all','全部']].map(([k,v])=>'<button type="button" class="btn '+(assignType===k?'primary':'')+'" data-assign-type="'+k+'">'+v+'</button>').join('')+'<button class="btn small" id="all-groups">全选当前范围</button><button class="btn small" id="clear-groups">清空</button><span class="small" id="group-count">已选 '+pickedGroups.size+' 组</span></div><div class="pick-grid">'+available.map(g=>'<label class="pick"><input type="checkbox" data-pick-group="'+g.id+'" '+(pickedGroups.has(g.id)?'checked':'')+'><span><b>'+esc(g.label)+'</b>'+esc(g.title)+'<small>'+g.questions.length+' 题</small></span></label>').join('')+'</div></div>'+
 '<div class="card"><h2>3　任务信息</h2><div class="grid2"><label><span class="form-label">任务标题（可选）</span><input class="field" id="assign-title" placeholder="默认使用对应题组名" maxlength="200" value="'+esc(assignTitle)+'"></label><label><span class="form-label">截止时间（可选）</span><input type="datetime-local" class="field" id="assign-due" value="'+esc(assignDue)+'"></label></div><p class="small" id="assign-count" style="margin:12px 0">将布置 '+pickedStudents.size*pickedGroups.size+' 个学生任务。</p><button class="btn primary" id="assign-submit">布置任务</button></div>'+
 '<div class="card"><h2>已有任务</h2>'+assignmentsTable()+'</div>';
 function counts(){panel.querySelector('#student-count').textContent='已选 '+pickedStudents.size+' 人';panel.querySelector('#group-count').textContent='已选 '+pickedGroups.size+' 组';panel.querySelector('#assign-count').textContent='将布置 '+pickedStudents.size*pickedGroups.size+' 个学生任务。';}
 panel.querySelectorAll('[data-pick-student]').forEach(e=>e.onchange=()=>{e.checked?pickedStudents.add(e.dataset.pickStudent):pickedStudents.delete(e.dataset.pickStudent);counts();});
 panel.querySelectorAll('[data-pick-group]').forEach(e=>e.onchange=()=>{e.checked?pickedGroups.add(e.dataset.pickGroup):pickedGroups.delete(e.dataset.pickGroup);counts();});
 panel.querySelector('#all-students').onclick=()=>{pickedStudents=new Set(data.students.filter(s=>s.active).map(s=>s.id));renderAssign();};
 panel.querySelector('#clear-students').onclick=()=>{pickedStudents.clear();renderAssign();};
 panel.querySelector('#all-groups').onclick=()=>{for(const g of available)pickedGroups.add(g.id);renderAssign();};
 panel.querySelector('#clear-groups').onclick=()=>{pickedGroups.clear();renderAssign();};
 panel.querySelectorAll('[data-assign-type]').forEach(b=>b.onclick=()=>{assignType=b.dataset.assignType;renderAssign();});
 panel.querySelectorAll('[data-module]').forEach(b=>b.onclick=async()=>{try{assignmentModule=await getModule(b.dataset.module);setTrialModule(assignmentModule.module_id);pickedGroups.clear();renderAssign();}catch(e){message(errorText(e),true);}});
 panel.querySelector('#assign-title').oninput=e=>assignTitle=e.target.value;panel.querySelector('#assign-due').oninput=e=>assignDue=e.target.value;
 panel.querySelector('#assign-submit').onclick=async()=>{
   if(!pickedStudents.size||!pickedGroups.size){message('请先选择学生和题组。',true);return;}
   const b=panel.querySelector('#assign-submit');b.disabled=true;
   try{if(!await releaseIsReady(module))throw Error('课程题库尚未启用，请先在 Supabase 安装对应版本。');const result=await teacherRPC('gep_teacher_assign',{p_students:[...pickedStudents],p_module:module.module_id,p_version:module.release,p_groups:[...pickedGroups],p_due:toISODate(assignDue),p_title:assignTitle.trim()});pickedGroups.clear();assignTitle='';await refresh(false);renderAssign();message('已布置 '+result.created+' 个任务。');}
   catch(error){message(errorText(error),true);b.disabled=false;}
 };
 wireTaskLinks();
}
function reviewKey(a,r){return a.id+'|'+r.question_id;}
function answerText(r){return r.question.type==='choice'?(r.question.word?'':letters[r.given]+'. ')+r.question.options[r.given]:String(r.given??'');}
function referenceText(r){return r.question.type==='choice'?(r.question.word?'':letters[r.correct]+'. ')+r.question.options[r.correct]:r.answer+(r.question.word_form_mode&&r.variants?.length?'（也接受 '+r.variants.join('；')+'）':'');}
function visibleAttempts(){
 return attempts.map(a=>({...a,responses:reviewFilter==='pending'?a.responses.filter(r=>a.kind==='write'&&r.status==='needs_review'):reviewFilter==='write'?a.responses.filter(()=>a.kind==='write'):a.responses})).filter(a=>a.responses.length);
}
function renderReview(){
 const visible=visibleAttempts();
 panel.innerHTML='<div class="card"><h2>筛选学生及作答记录</h2><div class="row">'+[{id:null,code:'全部学生'},...data.students].map(s=>'<button class="btn '+(filterStudent===s.id?'primary':'')+'" data-filter-student="'+(s.id||'')+'">'+esc(s.code)+'</button>').join('')+'</div><div class="row" style="margin-top:10px">'+[['all','全部作答'],['write','写一写'],['pending','待批改']].map(([k,t])=>'<button class="btn small '+(reviewFilter===k?'primary':'')+'" data-review-filter="'+k+'">'+t+'</button>').join('')+'<button class="btn" id="export-one" '+(!filterStudent?'disabled':'')+'>导出本生 Markdown</button><button class="btn" id="export-all">批量导出 Markdown</button></div></div>'+
 '<div class="card"><div class="row"><button class="btn small" id="select-writes">选中当前可见写题</button><button class="btn small" id="clear-writes">清空选择</button><span id="selected-count" class="small">已选 '+selectedWrites.size+' 题</span></div><div class="row" style="margin-top:10px"><input id="bulk-feedback" class="field inline" style="flex:1" placeholder="统一反馈（可选）" value="'+esc(bulkFeedback)+'"><button class="btn primary" data-grade="correct">批量通过</button><button class="btn" data-grade="partial">部分正确</button><button class="btn danger" data-grade="incorrect">需订正</button><button class="btn small" data-grade="needs_review">待批改</button></div></div>'+
 '<div id="attempt-list">'+visible.map(a=>'<article class="attempt"><div class="attempt-header"><div><h3>'+esc(a.code+' · '+a.module_id+' · '+a.label+' · '+a.title)+'</h3><small class="muted">'+fmtTime(a.submitted_at)+' · '+esc(a.assignment_title||'自主练习')+' · '+(a.kind==='choice'?'选一选':'写一写')+'</small></div>'+tag(a.responses.length+' 题')+'</div>'+a.responses.map(r=>{
   const id=reviewKey(a,r),write=a.kind==='write';
   return '<div class="answer-row"><div class="row between"><div class="q">'+(write?'<label><input type="checkbox" class="check" data-write-key="'+id+'" '+(selectedWrites.has(id)?'checked':'')+'> </label>':'')+esc((r.question.display_id||r.question_id.split('-').at(-1))+'. '+mark(r.question.prompt))+'</div>'+stateTag(r.status)+'</div>'+(r.question.english?'<div class="en">'+esc(mark(r.question.english))+'</div>':'')+'<div class="answer-detail"><div><b>原答</b>'+esc(answerText(r))+'</div><div><b>参考答案</b>'+esc(referenceText(r))+'</div></div>'+(write?'<div class="grade-line"><label class="small">老师反馈</label><input class="field" data-feedback-key="'+id+'" placeholder="对该题的反馈（可选）" value="'+esc(draftFeedback.has(id)?draftFeedback.get(id):r.teacher_feedback||'')+'"></div>':'')+'</div>';
 }).join('')+'</article>').join('')+(visible.length?'':'<div class="card"><p class="muted">'+(reviewLoading?'正在读取作答…':'此筛选范围暂无记录。')+'</p></div>')+'</div>'+(hasMore?'<button class="btn" id="load-more">加载更多</button>':'');
 panel.querySelectorAll('[data-filter-student]').forEach(b=>b.onclick=()=>{filterStudent=b.dataset.filterStudent||null;selectedWrites.clear();draftFeedback.clear();loadAttempts(true);});
 panel.querySelectorAll('[data-review-filter]').forEach(b=>b.onclick=()=>{reviewFilter=b.dataset.reviewFilter;selectedWrites.clear();renderReview();});
 panel.querySelector('#select-writes').onclick=()=>{for(const a of visible)if(a.kind==='write')for(const r of a.responses)selectedWrites.add(reviewKey(a,r));renderReview();};
 panel.querySelector('#clear-writes').onclick=()=>{selectedWrites.clear();renderReview();};
 panel.querySelectorAll('[data-write-key]').forEach(e=>e.onchange=()=>{e.checked?selectedWrites.add(e.dataset.writeKey):selectedWrites.delete(e.dataset.writeKey);panel.querySelector('#selected-count').textContent='已选 '+selectedWrites.size+' 题';});
 panel.querySelectorAll('[data-feedback-key]').forEach(e=>e.oninput=()=>draftFeedback.set(e.dataset.feedbackKey,e.value));
 panel.querySelector('#bulk-feedback').oninput=e=>bulkFeedback=e.target.value;
 panel.querySelectorAll('[data-grade]').forEach(b=>b.onclick=()=>gradeSelected(b.dataset.grade));
 panel.querySelector('#load-more')?.addEventListener('click',()=>loadAttempts(false));
 panel.querySelector('#export-one').onclick=()=>exportStudents(data.students.filter(s=>s.id===filterStudent),false);
 panel.querySelector('#export-all').onclick=()=>exportStudents(data.students,true);
}
async function loadAttempts(reset){
 const generation=++reviewGeneration;
 if(reset){offset=0;attempts=[];hasMore=false;}const start=offset,student=filterStudent;reviewLoading=true;if(tab==='review')renderReview();
 try{
   const latest=await teacherRPC('gep_teacher_attempts',{p_student:student,p_limit:50,p_offset:start});
   if(generation!==reviewGeneration)return;
   attempts=reset?latest:[...attempts,...latest];offset=start+latest.length;hasMore=latest.length===50;
 }catch(error){if(generation===reviewGeneration)message(errorText(error),true);}
 finally{if(generation===reviewGeneration){reviewLoading=false;if(tab==='review')renderReview();}}
}
async function gradeSelected(status){
 if(!selectedWrites.size){message('请先选中需要批改的写一写题目。',true);return;}
 const reviews=[...selectedWrites].map(id=>{
   const [attempt_id,question_id]=id.split('|');
   const previous=attempts.find(a=>a.id===attempt_id)?.responses.find(r=>r.question_id===question_id)?.teacher_feedback||'';
   const feedback=draftFeedback.has(id)?draftFeedback.get(id):bulkFeedback||previous;
   return {attempt_id,question_id,status,feedback};
 });
 try{const result=await teacherRPC('gep_teacher_grade',{p_reviews:reviews});selectedWrites.clear();draftFeedback.clear();bulkFeedback='';await refresh(false);await loadAttempts(true);message('已批改 '+result.graded+' 道写一写。');}
 catch(error){message(errorText(error),true);}
}
function markdownEscape(s){return String(s??'').replace(/[<>]/g,c=>c==='<'?'&lt;':'&gt;').replace(/\r?\n/g,' ');}
function markdownFor(student,list,stamp){
 const lines=['# '+student.code+' · 语法学习记录','','导出时间：'+fmtTime(stamp),'','## 任务情况',''];
 const tasks=data.assignments.filter(a=>a.student_id===student.id);
 if(!tasks.length)lines.push('暂无已布置任务。','');
 for(const a of tasks)lines.push('- '+markdownEscape(a.title)+'（'+a.module_id+' '+a.label+'） · '+statusText[a.status]+' · '+a.submitted+'/'+a.total+' 题'+(a.due_at?' · 截止 '+fmtTime(a.due_at):''));
 lines.push('','## 作答记录','');
 for(const a of list){
  lines.push('### '+fmtTime(a.submitted_at)+' · '+markdownEscape(a.module_id+' '+a.label+' '+a.title),'',a.assignment_title?'任务：'+markdownEscape(a.assignment_title):'自主练习','');
  for(const r of a.responses){
   lines.push('**'+r.question_id+'** '+markdownEscape(mark(r.question.prompt)));
   if(r.question.english)lines.push('- 英文：'+markdownEscape(mark(r.question.english)));
   lines.push('- 原答：'+markdownEscape(answerText(r)),'- 参考答案：'+markdownEscape(referenceText(r)),'- 状态：'+(statusText[r.status]||r.status));
   if(r.teacher_feedback)lines.push('- 教师反馈：'+markdownEscape(r.teacher_feedback));
   lines.push('');
  }
 }
 if(!list.length)lines.push('暂无提交记录。');
 return lines.join('\n')+'\n';
}
async function exportStudents(students,zip){
 if(!students.length){message('请选择要导出的学生。',true);return;}
 message('正在整理 Markdown 作答记录…');
 try{
  const stamp=new Date(),files=[];
  for(const s of students){
    const list=[];let i=0;
    for(;;){const part=await teacherRPC('gep_teacher_attempts',{p_student:s.id,p_limit:100,p_offset:i});list.push(...part);if(part.length<100)break;i+=part.length;}
    files.push({name:s.code+'_'+fileStamp(stamp)+'.md',text:markdownFor(s,list,stamp)});
  }
  if(zip)downloadBlob('语法学习记录_'+fileStamp(stamp)+'.zip',zipMarkdown(files));
  else downloadBlob(files[0].name,new Blob([files[0].text],{type:'text/markdown;charset=utf-8'}));
  message('已整理 '+files.length+' 位学生的 Markdown 记录。');
 }catch(error){message(errorText(error),true);}
}
function render(){if(tab==='progress')renderProgress();else if(tab==='assign')renderAssign();else renderReview();}
if(getTeacherSession()){openTeacher().catch(error=>loginError(errorText(error)));}
