import {escapeHTML as esc} from './cloud.js?v=20261219-management-write';
import {isPair} from './word-forms.js';

export const isLexical=module=>module?.format==='lexical';
const typeName={choice:'选一选',write:'写一写'},letters='ABCDEFGH';
let currentAudio=null,audioTimer=null;

export function oldLexicalRoute(hash,module){
  if(!isLexical(module))return null;
  const [tab,group]=hash.split('/');
  if(tab==='lesson'){
    const id=group==='all-review'?'mixed':group||'all';
    return module.groups.some(g=>g.id===id)?{id,view:'lecture'}:null;
  }
  if(tab==='choose'||tab==='write'){
    const id=group||'all';
    return module.groups.some(g=>g.id===id)?{id,view:tab==='choose'?'choice':'write'}:null;
  }
  return null;
}

export function installLexicalStyles(module){
  const style=document.createElement('style');style.textContent=module.lexical.style;document.head.append(style);
  document.body.classList.add('lexical-course');
}

const audioNotice='<div class="audio-status" data-lexical-audio-status hidden role="status"></div>';
export function lexicalContent(module,view){
  return '<div class="lexical-content"><section class="panel" id="'+(view==='overview'?'overview-panel':'lesson-panel')+'">'+module.lexical[view==='overview'?'overview':'lecture']+'</section>'+audioNotice+'</div>';
}

export function wireLexicalContent(root,module){
  for(const link of root.querySelectorAll('[data-course-pdf]')){
    const path=module.paperFiles?.[link.dataset.coursePdf];
    if(path)link.href=path;
  }
  for(const button of root.querySelectorAll('[data-say]'))button.onclick=async()=>{
    const word=button.dataset.say,url=module.lexical.audio[word],notice=root.querySelector('[data-lexical-audio-status]');
    const show=text=>{if(!notice)return;clearTimeout(audioTimer);notice.textContent=text;notice.hidden=false;audioTimer=setTimeout(()=>{notice.hidden=true;},2700);};
    if(!url){show('请根据音标朗读。');return;}
    if(currentAudio)currentAudio.pause();
    currentAudio=new Audio(url);
    try{await currentAudio.play();show('正在朗读：'+word);}catch{show('设备未能播放音频，请按音标朗读。');}
  };
}

function variantsByField(q,f){
  const options=[f.answer,...(f.variants||[])].map(value=>isPair(q)?String(value).split(' / '):[String(value)]);
  return (q.field_labels||['词形']).map((_,i)=>[...new Set(options.map(v=>v[i]))]);
}
function normalizeField(value,index,q){
  let text=String(value??'').trim().toLowerCase().replace(/\s+/g,' ');
  if(q.word_form_mode==='degree-pair'&&index===1)text=text.replace(/^the\s+/,'');
  return text;
}
function lexicalReference(q,f){
  if(q.type==='choice')return letters[f.correct]+'. '+q.options[f.correct];
  return variantsByField(q,f).map((forms,i)=>q.field_labels[i]+'：'+forms.join(' / ')).join('；');
}
function lexicalFeedback(q,e,submitted){
  if(!submitted(q,e))return '<div class="feedback-host feedback" hidden role="status"></div>';
  const f=e.feedback[q.id],state=({correct:'正确',incorrect:'请对照解析',partial:'部分正确',needs_review:'待老师复核',unanswered:'未作答'})[f.status]||f.status;
  return '<div class="feedback-host feedback" role="status"><span class="feedback-state '+(f.status==='correct'?'':f.status==='unanswered'?'unanswered':'bad')+'">'+esc(state)+'</span>参考答案　<span class="answer-text">'+esc(lexicalReference(q,f))+'</span><p>'+esc(f.explanation)+'</p>'+(f.teacher_feedback?'<p>老师反馈　'+esc(f.teacher_feedback)+'</p>':'')+'</div>';
}

function lexicalQuestion(q,e,busy,submitted){
  const value=e.answers[q.id],checked=submitted(q,e),f=e.feedback[q.id];let fields='';
  if(q.type==='choice'){
    fields='<div class="'+esc(q.option_class||'options')+'" role="radiogroup" aria-label="第 '+esc(q.display_id)+' 题">'+q.options.map((option,i)=>{
      const cls=checked?(i===f.correct?' right':i===value?' wrong':''):'';
      return '<label class="option'+cls+'"><input type="radio" name="'+esc(q.id)+'" data-qid="'+esc(q.id)+'" value="'+i+'" '+(i===value?'checked ':'')+(busy?'disabled':'')+'><span class="opt-letter">'+letters[i]+'</span>'+q.option_html[i]+'</label>';
    }).join('')+'</div>';
  }else{
    const values=isPair(q)?(Array.isArray(value)?value:['','']):[typeof value==='string'?value:''];
    const gradeInput=checked&&f.status!=='unanswered',accepted=gradeInput?variantsByField(q,f):[];
    fields='<div class="writing">'+q.field_labels.map((label,i)=>{
      const cls=gradeInput?(accepted[i].some(answer=>normalizeField(answer,i,q)===normalizeField(values[i],i,q))?' ok':' no'):'';
      return '<label class="field"><span>'+esc(label)+'</span><input class="write-input word-input'+cls+'" type="text" data-qid="'+esc(q.id)+'" data-word-index="'+i+'" value="'+esc(values[i])+'" aria-label="'+esc(q.display_id+' '+label)+'" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" '+(busy?'disabled':'')+'></label>';
    }).join('')+'</div>';
  }
  return '<div class="question qcard" id="'+esc(q.id)+'"><div class="qheading"><span class="qno">'+esc(q.display_id)+'</span><div class="qprompt">'+q.prompt_html+'</div>'+(q.audio?'<button type="button" class="listen" data-say="'+esc(q.audio)+'" aria-label="朗读 '+esc(q.audio)+'">听单词</button>':'')+'</div>'+fields+lexicalFeedback(q,e,submitted)+'</div>';
}

export function lexicalPractice({module,g,kind,assignment,qs,entry,busy,submitted,navHash}){
  const available=module.groups.filter(x=>x.questions.some(q=>q.type===kind));
  const orderedScopes=[...available.filter(x=>x.id==='all'),...available.filter(x=>x.id!=='all')];
  const options=orderedScopes.map(x=>'<option value="'+esc(x.id)+'" '+(x.id===g.id?'selected':'')+'>'+esc(x.id==='all'?'全部'+typeName[kind]:x.source_title)+'（'+x.questions.filter(q=>q.type===kind).length+' 题）</option>').join('');
  const render=questions=>questions.map(q=>lexicalQuestion(q,entry,busy,submitted)).join('');
  const list=g.id==='all'?module.groups.filter(x=>x.id!=='all'&&x.questions.some(q=>q.type===kind)).map(x=>'<h2 class="practice-block-heading">'+esc(x.source_title)+'</h2>'+render(x.questions.filter(q=>q.type===kind))).join(''):render(qs);
  const intro=kind==='choice'?module.lexical.chooseIntro:module.lexical.writeIntro+' 可留空提交查看参考答案。';
  const other=kind==='choice'?'write':'choice';
  return '<div class="lexical-content"><section class="panel practice-panel"><div class="practice-heading"><div><div class="eyebrow">'+esc(module.module_id)+' · '+typeName[kind]+'</div><h1>'+esc(g.id==='all'?'全部'+typeName[kind]:g.source_title)+'</h1><p class="lead">'+esc(intro)+'</p>'+(g.id==='mixed'?'<p class="lead">'+esc(module.lexical.mixedIntro)+'</p>':'')+'</div><div class="button-row"><a class="btn" href="'+navHash(g.id,'lecture',assignment)+'">回看讲解</a>'+(g.questions.some(q=>q.type===other)?'<a class="btn btn-outline" href="'+navHash(g.id,other,assignment)+'">切换'+typeName[other]+' →</a>':'')+'</div></div>'+
  '<div class="scope-card">'+(assignment?'<strong>老师布置的题组</strong>':'<label for="lexical-scope">练习知识点</label><select id="lexical-scope">'+options+'</select>')+'<span class="lead">本组 '+qs.length+' 题</span></div><div class="batch-toolbar"><div class="batch-info"><span id="lexical-count"></span><span class="meter"><span id="lexical-meter"></span></span><span class="result-count" id="lexical-result" role="status" aria-live="polite"></span></div><div class="button-row"><button type="button" class="btn" data-lexical-reset '+(busy?'disabled':'')+'>重做本组</button><button type="button" class="btn btn-primary" data-submit '+(busy?'disabled':'')+'>提交</button></div></div><div id="submit-message" aria-live="polite"></div><div class="question-list">'+list+'</div><div class="button-row"><button class="btn" data-download>下载本组作答</button><button type="button" class="btn btn-primary" data-submit '+(busy?'disabled':'')+'>提交</button></div></section>'+audioNotice+'</div>';
}

export function updateLexicalProgress(root,qs,e,answered,submitted){
  const filled=qs.filter(q=>answered(q,e)).length,checked=qs.filter(q=>submitted(q,e));
  const correct=checked.filter(q=>e.feedback[q.id].status==='correct').length;
  const incorrect=checked.filter(q=>e.feedback[q.id].status==='incorrect').length;
  const unanswered=checked.filter(q=>e.feedback[q.id].status==='unanswered').length;
  const review=checked.length-correct-incorrect-unanswered;
  root.querySelector('#lexical-count').textContent='已答 '+filled+' / '+qs.length;
  root.querySelector('#lexical-meter').style.width=100*filled/qs.length+'%';
  root.querySelector('#lexical-result').textContent=checked.length?'已提交 '+checked.length+' · 正确 '+correct+' · 错误 '+incorrect+(unanswered?' · 未作答 '+unanswered:'')+(review?' · 待复核 '+review:''):'';
}
