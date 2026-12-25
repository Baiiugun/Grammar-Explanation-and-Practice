import {escapeHTML as esc,getCatalog,getModule,releaseIsReady,getTeacherSession,loginTeacher,logoutTeacher,rpc,fmtTime,fileStamp,toISODate,groupLink,inviteLink,copyText,downloadBlob,errorText} from './cloud.js?v=20261225-practice-links';
import {createPracticeDetails} from './practice-details.js?v=20261225-practice-links';
import {zipMarkdown} from './zip.js';
import {isWordForms} from './word-forms.js?v=20261219-management-write';
import {isLexical} from './lexical.js?v=20261219-management-write';
const loginPanel=document.querySelector('#login-panel'),workspace=document.querySelector('#workspace'),loginForm=document.querySelector('#login-form'),loginMessage=document.querySelector('#login-message'),panel=document.querySelector('#teacher-panel'),siteMessage=document.querySelector('#site-message');
const letters='ABCDEFGH',statusText={completed:'已完成',in_progress:'进行中',not_started:'未开始',correct:'正确',incorrect:'需订正',partial:'部分正确',needs_review:'待批改',unanswered:'未作答'};
let data={students:[],assignments:[],practice:[]},catalog=null,classInfo=null,tab='progress',assignmentModule=null,pickedStudents=new Set(),pickedGroups=new Set(),assignType='review',assignTitle='',assignDue='';
const requestedModule=(new URLSearchParams(location.search).get('module')||'').toUpperCase();
let linkModuleId=requestedModule,managementReady=false,pendingRemoval=null,removing=false;
let filterStudent=null,reviewFilter='all',attempts=[],offset=0,hasMore=false,reviewLoading=false,reviewGeneration=0,selectedWrites=new Set(),draftFeedback=new Map(),bulkFeedback='';
const teacherRPC=(name,params={})=>rpc(name,params,{teacher:true});
const practiceDetails=createPracticeDetails(teacherRPC);
const removeDialog=document.querySelector('#remove-dialog'),removeForm=document.querySelector('#remove-form'),removeInput=document.querySelector('#remove-confirm'),removeSubmit=document.querySelector('#remove-submit'),removeCancel=document.querySelector('#remove-cancel'),removeMessage=document.querySelector('#remove-message');
const studentLinkDialog=document.querySelector('#student-link-dialog'),studentLinkTitle=document.querySelector('#student-link-title'),studentLinkStatus=document.querySelector('#student-link-status'),studentLinkResult=document.querySelector('#student-link-result'),studentLinkUrl=document.querySelector('#student-link-url'),studentLinkCopy=document.querySelector('#student-link-copy'),studentLinkReset=document.querySelector('#student-link-reset'),studentLinkReissue=document.querySelector('#student-link-reissue');
let studentLinkRequest=0,teacherSignouts=0;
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
document.querySelector('#logout').addEventListener('click',async()=>{practiceDetails.close();await logoutTeacher();workspace.hidden=true;loginPanel.hidden=false;document.querySelector('#logout').hidden=true;data={students:[],assignments:[],practice:[]};attempts=[];reviewGeneration++;reviewLoading=false;selectedWrites.clear();draftFeedback.clear();bulkFeedback='';filterStudent=null;reviewFilter='all';pickedStudents.clear();pickedGroups.clear();classInfo=null;assignmentModule=null;managementReady=false;setLinkModule(requestedModule);tab='progress';loginError('');});
loginForm.addEventListener('submit',async e=>{
 e.preventDefault();const button=loginForm.querySelector('button');button.disabled=true;loginError('');
 try{await loginTeacher(document.querySelector('#email').value.trim(),document.querySelector('#password').value);document.querySelector('#password').value='';await openTeacher();}
 catch(error){loginError(errorText(error));}finally{button.disabled=false;}
});
async function openTeacher(){
 await Promise.all([getCatalog().then(c=>catalog=c),refresh(false)]);
 classInfo=await teacherRPC('gep_teacher_class',{p_reset:false});
 const selected=catalog.modules.find(m=>m.id===linkModuleId&&m.published);
 setLinkModule(selected?.id||'');
 const first=selected||catalog.modules.find(m=>m.id==='S04'&&m.published)||catalog.modules.find(m=>m.published);
 if(first&&!assignmentModule)assignmentModule=await getModule(first.id);
 workspace.hidden=false;loginPanel.hidden=true;document.querySelector('#logout').hidden=false;
 selectTab(tab);
}
async function refresh(renderNow=true){
 const [overview,enabled]=await Promise.all([teacherRPC('gep_teacher_overview'),rpc('gep_management_status').catch(()=>false)]);
 data=overview;managementReady=enabled===true;
 document.querySelector('#refresh-status').textContent='更新 '+fmtTime(new Date());
 if(renderNow)render();
}
function overviewStats(){
 const finished=data.assignments.filter(a=>a.status==='completed').length,active=data.assignments.filter(a=>a.status==='in_progress').length;
 return '<div class="grid3"><div class="card"><p class="small">已登记学生</p><h1>'+data.students.length+'</h1></div><div class="card"><p class="small">任务已完成 / 全部</p><h1>'+finished+' / '+data.assignments.length+'</h1></div><div class="card"><p class="small">进行中任务</p><h1>'+active+'</h1></div></div>';
}
function removeButton(scope,target,label){
 return '<button class="btn small danger" type="button" data-remove="'+scope+'" data-target="'+esc(target)+'" '+(managementReady?'':'disabled title="数据库删除权限待启用"')+'>'+label+'</button>';
}
const practiceKey=p=>JSON.stringify([p.student_id,p.module_id,p.version,p.group_id]);
function practiceProgress(p){
 const percent=p.total?Math.min(100,Math.round(p.submitted/p.total*100)):0;
 return '<button class="practice-progress" type="button" data-practice-progress="'+esc(practiceKey(p))+'" aria-label="'+
   esc(p.code+' · '+p.title+' · 已提交 '+p.submitted+'/'+p.total+' · 已答 '+p.answered+'/'+p.total+' · 查看逐题明细')+'">'+
   '<span class="progress"><span class="bar" aria-hidden="true"><i style="width:'+percent+'%"></i></span><b>已提交 '+p.submitted+'/'+p.total+
   '</b></span><span class="small">已答 '+p.answered+'/'+p.total+'</span></button>';
}
function assignmentsTable(items=data.assignments){
 if(!items.length)return '<p class="muted">暂未布置任务。</p>';
 return '<div class="table-wrap"><table><thead><tr><th>学生</th><th>任务与题组</th><th>进度</th><th>状态</th><th>截止</th><th>操作</th></tr></thead><tbody>'+items.map(a=>'<tr><td><b>'+esc(a.code)+'</b></td><td>'+esc(a.title)+'<p class="small">'+esc(a.module_id+' · '+a.label)+'</p></td><td>'+progress(a.submitted,a.total,a.answered)+'</td><td>'+stateTag(a.status)+'</td><td>'+fmtTime(a.due_at)+'</td><td><div class="row"><button class="btn small" data-task-link="'+esc(a.id)+'">复制链接</button>'+removeButton('assignment-progress',a.id,'清空进度')+removeButton('assignment',a.id,'删除任务')+'</div></td></tr>').join('')+'</tbody></table></div>';
}
function wireTaskLinks(){
 panel.querySelectorAll('[data-task-link]').forEach(b=>b.onclick=async()=>{
  const a=data.assignments.find(x=>x.id===b.dataset.taskLink);if(!a)return;
  await copyText(groupLink({module_id:a.module_id,release:a.version},a.group_id,'choice',a.id));message('已复制 '+a.code+' 的任务链接；学生使用自己的学习码打开。');
 });
}
function describeRemoval(scope,target){
 let student,task,practice;
 if(scope==='student'||scope==='all-progress')student=data.students.find(s=>s.id===target);
 else if(scope==='practice'){practice=data.practice.find(p=>practiceKey(p)===target);student=data.students.find(s=>s.id===practice?.student_id);}
 else{task=data.assignments.find(a=>a.id===target);student=data.students.find(s=>s.id===task?.student_id);}
 if(!student)return null;
 let title,summary;
 if(scope==='student'){
   const tasks=data.assignments.filter(a=>a.student_id===student.id).length;
   title='删除学生 '+student.code;
   summary='永久删除该学生的名册、全部课程草稿、作答、批改和 '+tasks+' 个任务（当前 '+student.submissions+' 次提交），其个人学习链接将失效。';
 }else if(scope==='all-progress'){
   title='清空 '+student.code+' 的全部进度';
   summary='清除该学生所有课程的草稿、提交记录与批改结果。保留名册和已布置任务，任务进度归零，可以重新作答。';
 }else if(scope==='practice'){
   title='删除 '+student.code+' 的自主练习进度';
   summary='清除 '+practice.module_id+' · '+practice.label+' · '+practice.title+' 的全部自主作答、草稿与反馈（版本 '+practice.version+'）。';
 }else{
   title=(scope==='assignment'?'删除任务':'清空任务进度')+' · '+student.code;
   summary=(scope==='assignment'?'删除此任务及对应的草稿、提交和批改。':'清除此任务的草稿、提交和批改，保留任务以便学生重新作答。')+' '+task.module_id+' · '+task.label+' · '+task.title+'。';
 }
 return {student,scope,task,practice,title,summary};
}
function wireRemoval(){
 for(const button of panel.querySelectorAll('[data-remove]'))button.onclick=()=>{
   if(!managementReady||removing)return;
   const details=describeRemoval(button.dataset.remove,button.dataset.target);
   if(!details){message('该学生或记录已变更，请刷新。',true);return;}
   pendingRemoval=details;
   document.querySelector('#remove-title').textContent=details.title;
   document.querySelector('#remove-summary').textContent=details.summary;
   removeInput.value='';removeInput.placeholder='输入 '+details.student.code;
   removeSubmit.textContent=details.scope.includes('progress')?'确认清空进度':'确认删除';
   removeSubmit.disabled=true;removeCancel.disabled=false;removeMessage.hidden=true;
   removeDialog.showModal();removeInput.focus();
 };
}
removeInput.oninput=()=>{removeSubmit.disabled=removing||removeInput.value.trim().toUpperCase()!==pendingRemoval?.student.code;};
removeCancel.onclick=()=>{if(!removing)removeDialog.close();};
removeDialog.addEventListener('cancel',event=>{if(removing)event.preventDefault();});
removeDialog.addEventListener('close',()=>{pendingRemoval=null;});
removeForm.addEventListener('submit',async event=>{
 event.preventDefault();
 const request=pendingRemoval,confirmation=removeInput.value.trim().toUpperCase();
 if(!request||removing||confirmation!==request.student.code)return;
 removing=true;removeSubmit.disabled=true;removeCancel.disabled=true;removeMessage.hidden=true;
 let result;
 try{
   result=await teacherRPC('gep_teacher_remove',{
     p_student:request.student.id,p_confirmation:confirmation,p_scope:request.scope,
     p_module:request.practice?.module_id||null,p_version:request.practice?.version||null,
     p_group:request.practice?.group_id||null,p_assignment:request.task?.id||null
   });
 }catch(error){
   removeMessage.textContent=errorText(error);removeMessage.hidden=false;return;
 }finally{removing=false;removeCancel.disabled=false;removeSubmit.disabled=removeInput.value.trim().toUpperCase()!==pendingRemoval?.student.code;}
 removeDialog.close();
 if(result.student_removed){pickedStudents.delete(request.student.id);if(filterStudent===request.student.id)filterStudent=null;}
 reviewGeneration++;reviewLoading=false;attempts=[];selectedWrites.clear();draftFeedback.clear();bulkFeedback='';
 const status=result.student_removed?'已删除 '+request.student.code+' 及其全部学习记录。':request.scope==='assignment'?'已删除 '+request.student.code+' 的任务。':'已清除 '+request.student.code+' 的指定学习进度。';
 try{await refresh(false);render();if(tab==='review')await loadAttempts(true);message(status);}
 catch(error){message(status+' 刷新时遇到问题，请点击刷新。',true);}
});
function setLinkModule(id){
 linkModuleId=id;
 document.querySelector('#trial-link').href=id?'study.html?module='+encodeURIComponent(id)+'&teacher=1':'./?teacher=1';
}
setLinkModule(linkModuleId);
function clearStudentLink(){
 studentLinkRequest++;
 studentLinkUrl.value='';
 studentLinkResult.hidden=true;
 studentLinkCopy.hidden=true;
 studentLinkReset.open=false;
 studentLinkReissue.onclick=null;
}
function closeStudentLink(){
 clearStudentLink();
 studentLinkDialog.close();
}
document.querySelector('#student-link-close').onclick=closeStudentLink;
studentLinkDialog.addEventListener('close',()=>{if(!studentLinkDialog.open)clearStudentLink();});
document.querySelector('#logout').addEventListener('click',()=>{
 teacherSignouts++;
 closeStudentLink();
 panel.querySelector('#student-link-box')?.replaceChildren();
});
studentLinkCopy.onclick=async()=>{
 const request=studentLinkRequest,link=studentLinkUrl.value;
 if(!link)return;
 try{
   await navigator.clipboard.writeText(link);
   if(studentLinkDialog.open&&request===studentLinkRequest)studentLinkStatus.textContent='已复制个人学习链接。';
 }catch{
   if(!studentLinkDialog.open||request!==studentLinkRequest)return;
   studentLinkUrl.focus();
   studentLinkUrl.select();
   studentLinkStatus.textContent='请复制已选中的完整链接。';
 }
};
async function showStudentLink(student,issue){
 clearStudentLink();
 const request=studentLinkRequest,module=linkModuleId;
 studentLinkTitle.textContent=student.code+' 的个人学习链接';
 studentLinkStatus.textContent='正在读取个人学习链接…';
 studentLinkReissue.onclick=()=>{
   if(!confirm('为 '+student.code+' 重新生成个人学习码？此前发出的个人学习链接将失效，原作答记录保留。'))return;
   closeStudentLink();
   issue(student.code,true);
 };
 studentLinkDialog.showModal();
 try{
   const credential=await teacherRPC('gep_teacher_student_link',{p_student:student.id});
   if(!studentLinkDialog.open||request!==studentLinkRequest)return;
   studentLinkUrl.value=inviteLink({code:credential.code,key:credential.key,module});
   studentLinkResult.hidden=false;
   studentLinkCopy.hidden=false;
   studentLinkStatus.textContent='链接入口 · '+(module||'全部课程');
 }catch(error){
   if(studentLinkDialog.open&&request===studentLinkRequest){
     studentLinkStatus.textContent=error.code==='PGRST202'||error.status===404
       ? '暂不能从名册查看个人学习链接。请在 Supabase SQL Editor 执行「学生直登链接与自主练习明细-老师执行.sql」后刷新。无需重置学习码。'
       : errorText(error);
   }
 }
}
function renderProgress(){
 const linkOptions='<option value="" '+(!linkModuleId?'selected':'')+'>全部课程（课程目录）</option>'+(catalog?.modules||[]).filter(m=>m.published).map(m=>'<option value="'+esc(m.id)+'" '+(m.id===linkModuleId?'selected':'')+'>'+esc(m.id+' '+(m.format==='word-forms'?'词形变化':m.course_title||m.title))+'</option>').join('');
 panel.innerHTML=overviewStats()+'<div class="card"><h2>学生加入课堂</h2><div class="row between"><div><p class="small">默认发全部课程链接。新同学填写姓名缩写后，可在同一目录学习所有已开放课程。</p></div><div class="row"><label for="link-module" class="small">链接入口（可选）</label><select id="link-module" class="field inline">'+linkOptions+'</select><button class="btn primary" id="copy-class">复制课堂加入链接</button></div></div><div class="row block-gap"><input class="field inline" id="new-code" maxlength="8" placeholder="学生缩写，例如 HZY"><button class="btn" id="issue-student">生成个人链接</button></div><div id="student-link-box"></div></div>'+
 '<div class="card"><h2>学生名册</h2>'+(!managementReady?'<p class="small">删除权限待数据库更新启用，完成后点击刷新。</p>':'')+(data.students.length?'<div class="table-wrap"><table><thead><tr><th>姓名缩写</th><th>最近活动</th><th>提交次数</th><th>待批写一写</th><th>操作</th></tr></thead><tbody>'+data.students.map(s=>'<tr><td><b>'+esc(s.code)+'</b></td><td>'+fmtTime(s.last_activity_at)+'</td><td>'+s.submissions+'</td><td>'+s.pending_writes+'</td><td><div class="row"><button class="btn small" data-student-review="'+s.id+'">查看作答</button><button class="btn small" type="button" data-student-link="'+esc(s.id)+'" aria-label="查看 '+esc(s.code)+' 的个人学习链接" '+(s.active?'':'disabled')+'>查看个人链接</button>'+removeButton('all-progress',s.id,'清空进度')+removeButton('student',s.id,'删除学生')+'</div></td></tr>').join('')+'</tbody></table></div>':'<p class="muted">还没有登记学生。复制课堂链接或生成个人链接即可开始。</p>')+'</div>'+
 '<div class="card"><h2>已布置任务</h2>'+assignmentsTable()+'</div>'+
 '<div class="card"><h2>自主练习进度</h2>'+(data.practice.length?'<p class="small">已提交按题号计数，包含留空提交。已答按完整作答的题号计数。</p><div class="table-wrap"><table class="practice-table"><thead><tr><th>学生</th><th>课程 / 题组</th><th>进度</th><th>最近活动</th><th>操作</th></tr></thead><tbody>'+data.practice.map(p=>'<tr><td>'+esc(p.code)+'</td><td>'+esc(p.module_id+' · '+p.label+' · '+p.title)+'<div><button class="btn small" type="button" data-practice-detail="'+esc(practiceKey(p))+'">查看逐题明细</button></div></td><td>'+practiceProgress(p)+'</td><td>'+fmtTime(p.last_activity)+'</td><td>'+removeButton('practice',practiceKey(p),'删除进度')+'</td></tr>').join('')+'</tbody></table></div>':'<p class="muted">学生自主做题后会显示进度。</p>')+'</div>';
 panel.querySelector('#link-module').onchange=e=>setLinkModule(e.target.value);
 panel.querySelector('#copy-class').onclick=async()=>{if(!classInfo)return;await copyText(inviteLink({join:classInfo.join_token,module:linkModuleId}));message('已复制'+(linkModuleId?' '+linkModuleId+' ':'全部课程')+'课堂加入链接。');};
 async function issue(code,reset){
   const signouts=teacherSignouts,module=linkModuleId;
   try{
     const result=await teacherRPC('gep_teacher_issue_student',{p_code:code,p_reset:reset});
     if(signouts!==teacherSignouts)return;
     const link=inviteLink({code:result.code,key:result.key,module});
     await refresh(false);
     if(signouts!==teacherSignouts||tab!=='progress')return;
     renderProgress();
     panel.querySelector('#student-link-box').innerHTML='<div class="msg good"><b>'+esc(result.code)+' 的个人学习链接已生成 · '+esc(module||'全部课程')+'</b><div class="linkbox">'+esc(link)+'</div><div class="row" style="margin-top:8px"><button class="btn small" id="copy-new-link">复制个人链接</button></div></div>';
     panel.querySelector('#copy-new-link').onclick=async()=>{await copyText(link);message('已复制 '+result.code+' 的个人学习链接。');};
   }catch(error){
     if(signouts!==teacherSignouts)return;
     const duplicate=/Student already exists/i.test(error.message);
     message(duplicate?'该缩写已登记，请在学生名册点击「查看个人链接」。':errorText(error),true);
   }
 }
 panel.querySelector('#issue-student').onclick=()=>issue(panel.querySelector('#new-code').value.trim().toUpperCase(),false);
 panel.querySelectorAll('[data-student-link]').forEach(b=>b.onclick=()=>{
   const student=data.students.find(s=>s.id===b.dataset.studentLink);
   if(student?.active)showStudentLink(student,issue);
 });
 panel.querySelectorAll('[data-practice-detail], [data-practice-progress]').forEach(button=>button.onclick=()=>{
   const group=data.practice.find(p=>practiceKey(p)===(button.dataset.practiceDetail||button.dataset.practiceProgress));
   if(group)practiceDetails.open(group);
 });
 panel.querySelectorAll('[data-student-review]').forEach(b=>b.onclick=()=>{filterStudent=b.dataset.studentReview;reviewFilter='all';selectedWrites.clear();draftFeedback.clear();selectTab('review',true);});
 wireTaskLinks();
 wireRemoval();
}
function renderAssign(){
 if(!catalog||!assignmentModule){panel.innerHTML='<p class="muted">没有已开放的课程。</p>';return;}
 const module=assignmentModule,available=module.groups.filter(g=>assignType==='all'||(assignType==='review'?g.kind!=='lesson':g.kind==='lesson'));
 panel.innerHTML='<div class="card"><h2>1　选择学生</h2><div class="row" style="margin-bottom:10px"><button class="btn small" id="all-students">全选</button><button class="btn small" id="clear-students">清空</button><span class="small" id="student-count">已选 '+pickedStudents.size+' 人</span></div><div class="pick-grid">'+data.students.filter(s=>s.active).map(s=>'<label class="pick"><input type="checkbox" data-pick-student="'+s.id+'" '+(pickedStudents.has(s.id)?'checked':'')+'><b>'+esc(s.code)+'</b></label>').join('')+'</div>'+(data.students.length?'':'<p class="muted">先到学生与进度生成课堂链接，让学生登记。</p>')+'</div>'+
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
 panel.querySelectorAll('[data-module]').forEach(b=>b.onclick=async()=>{try{assignmentModule=await getModule(b.dataset.module);pickedGroups.clear();renderAssign();}catch(e){message(errorText(e),true);}});
 panel.querySelector('#assign-title').oninput=e=>assignTitle=e.target.value;panel.querySelector('#assign-due').oninput=e=>assignDue=e.target.value;
 panel.querySelector('#assign-submit').onclick=async()=>{
   if(!pickedStudents.size||!pickedGroups.size){message('请先选择学生和题组。',true);return;}
   const b=panel.querySelector('#assign-submit');b.disabled=true;
   try{if(!await releaseIsReady(module))throw Error('课程题库尚未启用，请先在 Supabase 安装对应版本。');const result=await teacherRPC('gep_teacher_assign',{p_students:[...pickedStudents],p_module:module.module_id,p_version:module.release,p_groups:[...pickedGroups],p_due:toISODate(assignDue),p_title:assignTitle.trim()});pickedGroups.clear();assignTitle='';await refresh(false);renderAssign();message('已布置 '+result.created+' 个任务。');}
   catch(error){message(errorText(error),true);b.disabled=false;}
 };
 wireTaskLinks();
 wireRemoval();
}
function reviewKey(a,r){return a.id+'|'+r.question_id;}
function answerText(r){if(r.auto_status==='unanswered')return '（空白）';return r.question.type==='choice'?(r.question.word?'':letters[r.given]+'. ')+r.question.options[r.given]:String(r.given??'');}
function referenceText(r){return r.question.type==='choice'?(r.question.word?'':letters[r.correct]+'. ')+r.question.options[r.correct]:r.answer+(r.question.word_form_mode&&r.variants?.length?'（也接受 '+r.variants.join('；')+'）':'');}
function visibleAttempts(){
 return attempts.map(a=>({...a,responses:reviewFilter==='pending'?a.responses.filter(r=>a.kind==='write'&&r.status==='needs_review'):reviewFilter==='write'?a.responses.filter(()=>a.kind==='write'):a.responses})).filter(a=>a.responses.length);
}
function renderReview(){
 const visible=visibleAttempts();
 panel.innerHTML='<div class="card"><h2>筛选学生及作答记录</h2><div class="row">'+[{id:null,code:'全部学生'},...data.students].map(s=>'<button class="btn '+(filterStudent===s.id?'primary':'')+'" data-filter-student="'+(s.id||'')+'">'+esc(s.code)+'</button>').join('')+'</div><div class="row" style="margin-top:10px">'+[['all','全部作答'],['write','写一写'],['pending','待批改']].map(([k,t])=>'<button class="btn small '+(reviewFilter===k?'primary':'')+'" data-review-filter="'+k+'">'+t+'</button>').join('')+'<button class="btn" id="export-one" '+(!filterStudent?'disabled':'')+'>导出本生 Markdown</button><button class="btn" id="export-all">批量导出 Markdown</button></div></div>'+
 '<div class="card"><div class="row"><button class="btn small" id="select-writes">选中当前可见已答写题</button><button class="btn small" id="clear-writes">清空选择</button><span id="selected-count" class="small">已选 '+selectedWrites.size+' 题</span></div><div class="row" style="margin-top:10px"><input id="bulk-feedback" class="field inline" style="flex:1" placeholder="统一反馈（可选）" value="'+esc(bulkFeedback)+'"><button class="btn primary" data-grade="correct">批量通过</button><button class="btn" data-grade="partial">部分正确</button><button class="btn danger" data-grade="incorrect">需订正</button><button class="btn small" data-grade="needs_review">待批改</button></div></div>'+
 '<div id="attempt-list">'+visible.map(a=>'<article class="attempt"><div class="attempt-header"><div><h3>'+esc(a.code+' · '+a.module_id+' · '+a.label+' · '+a.title)+'</h3><small class="muted">'+fmtTime(a.submitted_at)+' · '+esc(a.assignment_title||'自主练习')+' · '+(a.kind==='choice'?'选一选':'写一写')+'</small></div>'+tag(a.responses.length+' 题')+'</div>'+a.responses.map(r=>{
   const id=reviewKey(a,r),write=a.kind==='write'&&r.auto_status!=='unanswered';
   return '<div class="answer-row"><div class="row between"><div class="q">'+(write?'<label><input type="checkbox" class="check" data-write-key="'+id+'" '+(selectedWrites.has(id)?'checked':'')+'> </label>':'')+esc((r.question.display_id||r.question_id.split('-').at(-1))+'. '+mark(r.question.prompt))+'</div>'+stateTag(r.status)+'</div>'+(r.question.english?'<div class="en">'+esc(mark(r.question.english))+'</div>':'')+'<div class="answer-detail"><div><b>原答</b>'+esc(answerText(r))+'</div><div><b>参考答案</b>'+esc(referenceText(r))+'</div></div>'+(write?'<div class="grade-line"><label class="small">老师反馈</label><input class="field" data-feedback-key="'+id+'" placeholder="对该题的反馈（可选）" value="'+esc(draftFeedback.has(id)?draftFeedback.get(id):r.teacher_feedback||'')+'"></div>':'')+'</div>';
 }).join('')+'</article>').join('')+(visible.length?'':'<div class="card"><p class="muted">'+(reviewLoading?'正在读取作答…':'此筛选范围暂无记录。')+'</p></div>')+'</div>'+(hasMore?'<button class="btn" id="load-more">加载更多</button>':'');
 panel.querySelectorAll('[data-filter-student]').forEach(b=>b.onclick=()=>{filterStudent=b.dataset.filterStudent||null;selectedWrites.clear();draftFeedback.clear();loadAttempts(true);});
 panel.querySelectorAll('[data-review-filter]').forEach(b=>b.onclick=()=>{reviewFilter=b.dataset.reviewFilter;selectedWrites.clear();renderReview();});
 panel.querySelector('#select-writes').onclick=()=>{for(const a of visible)if(a.kind==='write')for(const r of a.responses)if(r.auto_status!=='unanswered')selectedWrites.add(reviewKey(a,r));renderReview();};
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
