import {escapeHTML as esc,errorText,fmtTime,getModule} from './cloud.js?v=20261225-practice-links';

const kinds=[['choice','选一选'],['write','写一写']];
const marks={correct:['答对','good'],incorrect:['答错','bad'],partial:['部分正确','pending'],needs_review:['待批改','pending']};
const clean=value=>String(value??'').replace(/<\/?[vstkba]>/g,'');
const blank=r=>r.auto_status==='unanswered';
const hasDraft=draft=>draft&&Boolean(draft.filled||String(draft.given??'').replace(/[\s/]/g,''));
const filters=[
 ['all','全部',()=>true],
 ['answered','已答',row=>row.answered===true],
 ['not_answered','未答',row=>row.answered===false],
 ['correct','答对',row=>row.latest?.status==='correct'],
 ['incorrect','答错',row=>row.latest?.status==='incorrect'],
 ['blank','留空提交',row=>row.latest&&blank(row.latest)],
 ['draft','有草稿',row=>hasDraft(row.draft)],
 ['needs_review','待批改',row=>row.latest?.status==='needs_review'],
 ['partial','部分正确',row=>row.latest?.status==='partial']
];
const detailTag=(label,style='')=>'<span class="tag '+style+'">'+label+'</span>';
const block=(label,value)=>'<div><b>'+label+'</b>'+esc(value)+'</div>';
const optionText=(question,index)=>{
 const option=question.options?.[index];
 return option==null?String(index??''):(question.word?'':'ABCDEFGH'[index]+'. ')+option;
};

function responseMark(response){
 if(blank(response))return detailTag('留空提交');
 return detailTag(...(marks[response.status]||['已提交']));
}

function responseDetails(question,response){
 const given=blank(response)?'（空白）':question.type==='choice'?optionText(question,response.given):response.given;
 const reference=question.type==='choice'?optionText(question,response.correct):response.answer;
 return '<div class="answer-detail">'+block('提交原答',given)+block('参考答案',reference||'—')+'</div>'+
   (response.variants?.length?'<p class="small">可接受答案 · '+esc(response.variants.join('；'))+'</p>':'')+
   (response.explanation?'<p class="small">解析 · '+esc(clean(response.explanation))+'</p>':'')+
   (response.teacher_feedback?'<p>老师反馈 · '+esc(response.teacher_feedback)+'</p>':'')+
   (response.graded_at?'<p class="small">批改时间 · '+fmtTime(response.graded_at)+'</p>':'');
}

function questionMaterials(question){
 const options=question.options||[];
 const words=Array.isArray(question.words)?question.words.join(' · '):question.words;
 if(!options.length&&!words&&!question.hint)return '';
 return '<details class="practice-materials"><summary>'+(
   options.length?'查看选项':'查看提示'
 )+'</summary>'+(options.length?'<ul>'+options.map((_,index)=>'<li>'+esc(optionText(question,index))+'</li>').join('')+'</ul>':'')+
   (words?'<p>'+esc(clean(words))+'</p>':'')+(question.hint?'<p>'+esc(clean(question.hint))+'</p>':'')+'</details>';
}

function questionRow(row,{legacy=false,history=false}={}){
 const {prompt:question,question_id,latest,draft}=row;
 const draftHasText=hasDraft(draft);
 const draftStatus=draftHasText?detailTag(draft.filled?'已答未交':'草稿未填完整','pending'):'';
 const status=(latest?responseMark(latest):draftStatus?'':detailTag(history?'本次未提交':legacy?'暂无提交记录':'未作答'))+draftStatus;
 return '<li class="answer-row"><div class="row between"><div class="q">'+
   esc((question.display_id||question_id)+'. '+clean(question.prompt))+'</div><div class="row">'+status+'</div></div>'+
   (question.english?'<div class="en">'+esc(clean(question.english))+'</div>':'')+
   questionMaterials(question)+(latest?responseDetails(question,latest):'')+
   (latest?.submitted_at&&!history?'<p class="small">最近提交 · '+fmtTime(latest.submitted_at)+'</p>':'')+
   (!history&&latest&&blank(latest)&&row.answered&&!draft?.filled?'<p class="small">此前有完整作答。</p>':'')+
   (draftHasText?'<div class="answer-detail">'+block('当前草稿',question.type==='choice'?optionText(question,draft.given):draft.given)+'</div>'+
     '<p class="small">草稿更新 · '+fmtTime(draft.updated_at)+'</p>':'')+'</li>';
}

function renderQuestions(rows,legacy){
 return kinds.map(([kind,label])=>{
   const questions=rows.filter(row=>row.kind===kind);
   return questions.length?'<section><h3>'+label+' · '+questions.length+' 题</h3><ol class="practice-questions">'+
     questions.map(row=>questionRow(row,{legacy})).join('')+'</ol></section>':'';
 }).join('');
}

function renderAttempt(attempt,rows){
 const responses=new Map(attempt.responses.map(response=>[response.question_id,response]));
 const label=kinds.find(([kind])=>kind===attempt.kind)?.[1];
 const entry=document.createElement('details');
 entry.className='practice-attempt';
 entry.innerHTML='<summary>'+fmtTime(attempt.submitted_at)+' · '+label+' · 提交 '+responses.size+' 题</summary>';
 entry.addEventListener('toggle',()=>{
   if(entry.open&&entry.children.length===1){
     entry.insertAdjacentHTML('beforeend','<ol class="practice-questions">'+
       rows.filter(row=>row.kind===attempt.kind).map(row=>
         questionRow({...row,latest:responses.get(row.question_id),draft:null},{history:true})).join('')+'</ol>');
   }
 });
 return entry;
}

function matchesGroup(attempt,group){
 return attempt.student_id===group.student_id&&attempt.module_id===group.module_id&&attempt.version===group.version&&
   attempt.group_id===group.group_id&&attempt.assignment_id===null;
}

export function createPracticeDetails(teacherRPC){
 const dialog=document.querySelector('#practice-dialog'),title=dialog.querySelector('#practice-title'),
   subtitle=dialog.querySelector('#practice-subtitle'),notice=dialog.querySelector('#practice-notice'),
   questions=dialog.querySelector('#practice-questions'),history=dialog.querySelector('#practice-history'),
   list=dialog.querySelector('#practice-attempts'),more=dialog.querySelector('#practice-more'),
   historyError=dialog.querySelector('#practice-history-error'),filterBar=dialog.querySelector('#practice-filters'),
   historyJump=dialog.querySelector('#practice-history-jump'),historyTitle=dialog.querySelector('#practice-history-title');
 let active=null;

 function clear(){
   active=null;
   questions.innerHTML='';list.innerHTML='';filterBar.innerHTML='';notice.textContent='';subtitle.textContent='';title.textContent='自主练习明细';
 }
 function close(){
   clear();
   if(dialog.open)dialog.close();
 }
 dialog.querySelector('#practice-close').onclick=close;
 dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
 dialog.addEventListener('close',()=>{if(!dialog.open)clear();});

 historyJump.onclick=()=>{
   historyTitle.focus({preventScroll:true});
   historyTitle.scrollIntoView({block:'start'});
 };
 filterBar.onclick=event=>{
   if(!active||!event.target.dataset.filter)return;
   active.filter=event.target.dataset.filter;
   updateQuestions(active);
   filterBar.querySelector('[data-filter="'+active.filter+'"]').focus();
 };

 function updateQuestions(current){
   const available=current.legacy?filters.filter(([key])=>key!=='answered'&&key!=='not_answered'):filters;
   const counts=available.map(([key,label,test])=>[key,label,current.questions.filter(test)]);
   filterBar.innerHTML=counts.map(([key,label,items])=>
     '<button type="button" class="btn small" data-filter="'+key+'" aria-pressed="'+(current.filter===key)+'">'+label+' '+items.length+'</button>'
   ).join('');
   const rows=counts.find(([key])=>key===current.filter)[2];
   questions.innerHTML=rows.length?renderQuestions(rows,Boolean(current.legacy)):'<p class="muted">没有符合此筛选的题目。</p>';
 }

 function append(current,attempts){
   list.append(...attempts.map(a=>renderAttempt(a,current.questions)));
   more.hidden=!current.hasMore;
 }

 async function fetchPage(current,cursor=null){
   const p=current.group;
   return teacherRPC('gep_teacher_practice_details',{p_student:p.student_id,p_module:p.module_id,p_version:p.version,
     p_group:p.group_id,p_before_time:cursor?.submitted_at||null,p_before_id:cursor?.id||null});
 }

 async function loadLegacy(current){
   const group=current.group;
   const module=await getModule(group.module_id,group.version);
   if(active!==current)return;
   const source=module.groups.find(item=>item.id===group.group_id);
   if(!source)throw Error('找不到该版本的题组。');
   const attempts=[],latest=new Map(),seen=new Set();
   for(let offset=0;active===current;offset+=100){
     const batch=await teacherRPC('gep_teacher_attempts',{p_student:group.student_id,p_limit:100,p_offset:offset});
     if(active!==current)return;
     for(const attempt of batch.filter(a=>matchesGroup(a,group))){
       if(seen.has(attempt.id))continue;
       seen.add(attempt.id);attempts.push(attempt);
       for(const response of attempt.responses){
         const key=attempt.kind+'|'+response.question_id;
         if(!latest.has(key))latest.set(key,{...response,submitted_at:attempt.submitted_at});
       }
     }
     if(batch.length<100)break;
   }
   current.questions=source.questions.map(prompt=>({
     question_id:prompt.id,kind:prompt.type,prompt,latest:latest.get(prompt.type+'|'+prompt.id)
   }));
   current.legacy=attempts;
   current.hasMore=attempts.length>10;
   current.shown=10;
   notice.textContent='当前可查阅提交记录。请在 Supabase SQL Editor 执行「学生直登链接与自主练习明细-老师执行.sql」后刷新，即可查看同步草稿。无需重置学习码。暂无提交记录的题可能已经填写。';
   append(current,attempts.slice(0,10));
 }

 async function open(group){
   const current={group,questions:[],hasMore:false,cursor:null,filter:'all'};
   active=current;
   title.textContent=group.code+' · 自主练习明细';
   subtitle.textContent=group.module_id+' · '+group.label+' · '+group.title+' · 版本 '+group.version;
   questions.innerHTML='';list.innerHTML='';filterBar.innerHTML='';history.hidden=true;historyJump.hidden=true;more.hidden=true;more.disabled=false;
   historyError.textContent='';more.textContent='加载更早的提交';
   notice.className='small';notice.textContent='正在读取作答…';
   if(!dialog.open)dialog.showModal();
   try{
     let result;
     try{result=await fetchPage(current);}
     catch(error){
       if(active!==current)return;
       if(error.code!=='PGRST202'&&error.status!==404)throw error;
       await loadLegacy(current);
     }
     if(active!==current)return;
     if(result){
       current.questions=result.questions;
       current.cursor=result.attempts.at(-1);
       current.hasMore=result.has_more;
       const answered=result.questions.filter(q=>q.answered).length,submitted=result.questions.filter(q=>q.submitted).length;
       const total=result.questions.length;
       notice.textContent='已提交 '+submitted+'/'+total+' · 已答 '+answered+'/'+total+'。留空提交计入已提交。已答统计已同步草稿和历次提交中完整作答的题，重复作答只计一次。';
       if(result.questions.some(q=>q.latest&&hasDraft(q.draft)))notice.textContent+=' 同一道题可同时有提交结果和新草稿。';
       append(current,result.attempts);
     }
     updateQuestions(current);
     historyJump.hidden=false;
     if(!list.children.length)list.innerHTML='<p class="muted">暂无自主练习提交记录。</p>';
     history.hidden=false;
   }catch(error){
     if(active===current){notice.className='msg error';notice.textContent=errorText(error);}
   }
 }

 more.onclick=async()=>{
   const current=active;
   if(!current?.hasMore||more.disabled)return;
   if(current.legacy){
     const items=current.legacy.slice(current.shown,current.shown+10);
     current.shown+=items.length;
     current.hasMore=current.shown<current.legacy.length;
     append(current,items);
     return;
   }
   historyError.textContent='';more.disabled=true;more.textContent='正在读取…';
   try{
     const result=await fetchPage(current,current.cursor);
     if(active!==current)return;
     current.cursor=result.attempts.at(-1);
     current.hasMore=result.has_more;
     append(current,result.attempts);
   }catch(error){
     if(active===current)historyError.textContent=errorText(error);
   }finally{
     if(active===current){more.disabled=false;more.textContent='加载更早的提交';}
   }
 };

 return {open,close};
}
