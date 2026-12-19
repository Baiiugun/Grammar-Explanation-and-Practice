import {escapeHTML as esc} from './cloud.js?v=20261219-management-write';

const mixedIds=['ALL','AB','A','B','C','DE','D','E','F','G'];
const typeName={choice:'选一选',write:'写一写'};
const labels=['比较级','最高级'];

export const isWordForms=module=>module?.format==='word-forms';
export const defaultMixed=category=>['D','E'].includes(category)?'DE':category;
export const firstRule=(module,category)=>module.groups.find(g=>g.kind==='lesson'&&g.category===category);

export function oldWordRoute(hash,module){
  if(!isWordForms(module))return null;
  const [tab,mode,category,rule]=hash.split('/');
  if(tab==='lesson'){
    if(mode==='overview')return {view:'overview'};
    const id=category?mode+'-'+category:mode;
    if(module.groups.some(g=>g.id===id))return {id,view:'lecture'};
  }
  if(Object.hasOwn(module.wordForms.names,hash))return {id:hash,view:'lecture'};
  if(tab==='choose'||tab==='write'){
    const id=mode==='focused'?category+'-'+rule:category;
    if(module.groups.some(g=>g.id===id))return {id,view:tab==='choose'?'choice':'write'};
  }
  return null;
}

export function installWordStyles(module){
  const style=document.createElement('style');
  style.textContent=module.wordForms.style;
  document.head.append(style);
  document.body.classList.add('word-forms');
}

export function wordLesson(module,group=null){
  const key=!group||group.id==='ALL'?'overview':group.category;
  return '<div class="word-forms-content"><section class="panel lesson-panel">'+module.wordForms.sections[key]+'</section></div>';
}

export function wireWordExamples(root){
  for(const tile of root.querySelectorAll('[data-example]')){
    const word=tile.querySelector('.result-word'),hint=tile.querySelector('.result-hint'),note=tile.querySelector('.example-note'),reset=tile.querySelector('[data-reset-example]');
    for(const button of tile.querySelectorAll('[data-reveal]'))button.onclick=()=>{
      word.hidden=false;hint.hidden=true;if(note)note.hidden=false;reset.hidden=false;
      word.classList.remove('replay');void word.offsetWidth;word.classList.add('replay');
    };
    reset.onclick=()=>{word.hidden=true;hint.hidden=false;if(note)note.hidden=true;reset.hidden=true;tile.querySelector('.letter')?.focus({preventScroll:true});};
  }
}

function shuffle(values){
  const out=[...values];
  for(let i=out.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[out[i],out[j]]=[out[j],out[i]];}
  return out;
}

export function wordOrder(qs,entry,kind,reset=false){
  entry.wordOrder??={};entry.optionOrder??={};
  const ids=qs.map(q=>q.id),old=entry.wordOrder[kind];
  if(reset||!Array.isArray(old)||old.length!==ids.length||new Set(old).size!==ids.length||old.some(id=>!ids.includes(id))){
    const order=shuffle(ids);
    if(old&&order.length>1&&order.every((v,i)=>v===old[i]))order.push(order.shift());
    entry.wordOrder[kind]=order;
    if(kind==='choice')for(const q of qs)entry.optionOrder[q.id]=shuffle(q.options.map((_,i)=>i));
  }
  const byId=new Map(qs.map(q=>[q.id,q]));
  return entry.wordOrder[kind].map(id=>byId.get(id));
}

export function isPair(q){return ['ordered-pair','degree-pair'].includes(q.word_form_mode);}
export function fromWordAnswer(q,value){
  if(!isPair(q))return value;
  const [first,...rest]=String(value??'').split(' / ');
  return [first,rest.join(' / ')];
}
export function toWordAnswer(q,value){return isPair(q)?value.map(v=>v.trim()).join(' / '):typeof value==='string'?value.trim():value;}
export function pairComplete(value){return Array.isArray(value)&&value.length===2&&value.every(v=>typeof v==='string'&&v.trim());}

function wordFeedback(q,entry,submitted){
  if(!submitted(q,entry))return '<span class="before">—</span>';
  const f=entry.feedback[q.id],good=f.status==='correct',bad=f.status==='incorrect';
  const status=({correct:'正确',incorrect:'错误',partial:'部分正确',needs_review:'待老师复核',unanswered:'未作答'})[f.status]||f.status;
  const reference=q.type==='choice'?q.options[f.correct]:f.answer;
  const given=q.type==='choice'?q.options[f.given]:f.given;
  return '<div class="feedback-body"><div class="feedback-first"><span class="feedback-tag '+(good?'ok':bad?'bad':'empty')+'">'+esc(status)+'</span><span class="feedback-answer">'+esc(reference)+'</span></div>'+(good||f.status==='unanswered'?'':'<div class="submitted">你的作答 '+esc(given)+'</div>')+((f.variants||[]).length?'<div class="feedback-variant">也接受 '+esc(f.variants.join(' / '))+'</div>':'')+'<div class="feedback-reason">'+esc(f.explanation)+'</div>'+(f.teacher_feedback?'<div class="feedback-reason">老师反馈 '+esc(f.teacher_feedback)+'</div>':'')+'</div>';
}

function wordQuestion(q,index,entry,busy,submitted){
  const val=entry.answers[q.id],graded=submitted(q,entry),f=entry.feedback[q.id];
  let input;
  if(q.type==='choice'){
    const order=entry.optionOrder[q.id]||q.options.map((_,i)=>i);
    input='<div class="options">'+order.map(i=>{
      const cls=graded?(i===f.correct?' key-ok':i===val?' key-bad':''):'';
      return '<label class="option'+cls+'"><input class="radio" type="radio" name="'+esc(q.id)+'" value="'+i+'" data-qid="'+esc(q.id)+'" '+(i===val?'checked ':'')+(busy?'disabled':'')+'><span class="choice-word">'+esc(q.options[i])+'</span></label>';
    }).join('')+'</div>';
  }else{
    const pair=isPair(q),values=pair?(Array.isArray(val)?val:['','']):[typeof val==='string'?val:''];
    input='<div class="input-fields">'+values.map((value,i)=>{
      const label=pair?labels[i]:'',expected=pair&&graded?String(f.answer).split(' / ')[i]:null;
      let cls='';
      if(graded){
        if(pair&&f.status==='incorrect')cls=String(value).trim().toLowerCase()===String(expected).trim().toLowerCase()?' key-ok':' key-bad';
        else if(f.status==='correct'||f.status==='incorrect')cls=f.status==='correct'?' key-ok':' key-bad';
      }
      return '<label class="text-field">'+(label?'<span class="field-label">'+label+'</span>':'')+'<input class="word-input'+cls+'" type="text" data-qid="'+esc(q.id)+'" data-word-index="'+i+'" value="'+esc(value)+'" aria-label="'+esc(q.word+' '+(label||q.form))+'" placeholder="'+esc(q.word_form_mode==='unordered-pair'?'两种形式，用 / 分隔':label||'输入词形')+'" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" '+(busy?'disabled':'')+'></label>';
    }).join('')+'</div>';
  }
  return '<article class="question exercise-row'+(graded&&f.status==='correct'?' row-ok':graded&&f.status==='incorrect'?' row-bad':'')+'" id="'+esc(q.id)+'" data-word-question="'+esc(q.id)+'"><div class="prompt-cell"><span class="q-number" title="题库编号 '+esc(q.display_id)+'">'+String(index+1).padStart(2,'0')+'</span><div class="prompt-text"><span class="word">'+esc(q.word)+'</span><span class="target">'+esc(q.form)+'</span>'+(q.hint?'<span class="hint">'+esc(q.hint)+'</span>':'')+'</div></div><div class="answer-cell">'+input+'</div><div class="feedback-host feedback-cell'+(graded?' graded':'')+'" aria-label="批改与解析">'+wordFeedback(q,entry,submitted)+'</div></article>';
}

export function wordPractice({module,g,kind,assignment,ordered,entry,busy,submitted,navHash}){
  const focused=g.kind==='lesson',category=g.category;
  const mixed=mixedIds.map(id=>module.groups.find(x=>x.id===id));
  const categories=Object.entries(module.wordForms.names);
  const scopes=focused?categories.map(([id,name])=>({id,title:id+' '+name})):mixed.map(x=>({id:x.id,title:x.id==='ALL'?x.title:x.id+' '+x.title}));
  const options=(items,selected)=>items.map(x=>'<option value="'+esc(x.id)+'" '+(x.id===selected?'selected':'')+'>'+esc(x.title)+'</option>').join('');
  const rules=module.groups.filter(x=>x.kind==='lesson'&&x.category===category).map(x=>({id:x.id,title:x.short+'（'+x.questions.length/2+' 题）'}));
  return '<div class="word-forms-content"><section class="practice-panel"><header class="practice-heading"><div><div class="eyebrow">'+(focused?'专项练习 · 同一规则':'综合练习 · 随机混排')+'</div><h1>'+(kind==='choice'?'练一练 · 选一选':'写一写 · 独立拼写')+'</h1><p class="lead">'+(kind==='choice'?'逐题选择正确形式，整组提交后查看每题解析。':'根据语法要求写出完整词形。可留空提交查看参考答案。Tab 或 Enter 可移到下一空。')+'</p></div><div class="heading-actions"><a class="btn btn-muted" href="'+navHash(g.id,'lecture',assignment)+'">返回讲解</a><a class="btn btn-outline" href="'+navHash(g.id,kind==='choice'?'write':'choice',assignment)+'">切换'+typeName[kind==='choice'?'write':'choice']+' →</a></div></header>'+
  '<section class="scope-card" aria-label="练习范围"><div class="scope-line">'+(assignment?'<strong>老师布置的题组</strong>':'<div class="segmented"><button type="button" data-word-mode="mixed" aria-pressed="'+!focused+'">综合练习</button><button type="button" data-word-mode="focused" aria-pressed="'+focused+'">专项练习</button></div><label class="scope-field">词形类别<select data-word-category>'+options(scopes,focused?category:g.id)+'</select></label>'+(focused?'<label class="scope-field">专项规则<select data-word-rule>'+options(rules,g.id)+'</select></label>':''))+'</div><div class="scope-detail"><strong>'+esc(g.label+' · '+g.title)+'</strong><span class="scope-count">'+ordered.length+' 题</span><span class="scope-subtext">'+(focused?'集中练同一个词尾结构。':'所有相关规则已打乱。')+'</span></div></section>'+
  '<div class="batch-toolbar"><div class="batch-info"><span class="batch-count" id="word-count"></span><div class="meter" aria-hidden="true"><span id="word-progress"></span></div><div class="result-counts" id="word-results" role="status"></div></div><div class="batch-controls"><label class="error-filter" id="word-error-filter" hidden><input type="checkbox" data-word-errors>只看错题 / 未答</label><button class="btn btn-muted batch-button" type="button" data-word-reset '+(busy?'disabled':'')+'>重做并打乱</button><button class="btn btn-primary batch-button" type="button" data-submit '+(busy?'disabled':'')+'>提交</button></div></div><div id="submit-message" aria-live="polite"></div>'+
  '<div class="exercise-list"><div class="exercise-header"><div>题目与要求</div><div>'+(kind==='choice'?'选择正确形式':'写出正确形式')+'</div><div>批改与解析 · 提交后显示</div></div><div id="word-rows">'+ordered.map((q,i)=>wordQuestion(q,i,entry,busy,submitted)).join('')+'</div><div class="empty-message" id="word-empty" hidden>这组题全部答对了。</div></div>'+
  '<div class="practice-footer"><small>本组 '+ordered.length+' 题 · 统一提交</small><div class="button-row"><button class="btn btn-muted" data-download>下载本组作答</button><button class="btn btn-primary" data-submit '+(busy?'disabled':'')+'>提交</button></div></div></section></div>';
}

export function updateWordProgress(root,qs,entry,kind,answered,submitted){
  let filled=0,correct=0,incorrect=0,unanswered=0,review=0,visible=0;
  const filter=Boolean(entry.onlyErrors?.[kind]);
  const rows=new Map([...root.querySelectorAll('[data-word-question]')].map(row=>[row.dataset.wordQuestion,row]));
  for(const q of qs){
    if(answered(q,entry))filled++;
    const row=rows.get(q.id),f=submitted(q,entry)?entry.feedback[q.id]:null;
    if(f?.status==='correct')correct++;
    else if(f?.status==='incorrect')incorrect++;
    else if(f?.status==='unanswered')unanswered++;
    else if(f)review++;
    const hide=filter&&f?.status==='correct';
    row.hidden=hide;if(!hide)visible++;
  }
  const graded=correct+incorrect+unanswered+review;
  root.querySelector('#word-count').textContent='已答 '+filled+' / '+qs.length;
  root.querySelector('#word-progress').style.width=100*filled/qs.length+'%';
  root.querySelector('#word-results').innerHTML=graded?'<span class="stat ok">正确 '+correct+'</span><span class="stat bad">错误 '+incorrect+'</span>'+(unanswered?'<span class="stat empty">未作答 '+unanswered+'</span>':'')+(review?'<span class="stat empty">待复核 '+review+'</span>':'')+'<span class="stat empty">未提交 '+(qs.length-graded)+'</span>':'';
  root.querySelector('#word-error-filter').hidden=!graded&&!filter;
  root.querySelector('[data-word-errors]').checked=filter;
  root.querySelector('#word-empty').hidden=visible!==0;
}
