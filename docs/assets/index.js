import {getCatalog,escapeHTML,releaseIsReady,getStudent,loginStudent,registerStudent,logoutStudent,inviteLink,copyText,errorText} from './cloud.js?v=20261219-management-write';
const target=document.querySelector('#catalog');
const trial=new URLSearchParams(location.search).get('teacher')==='1';
const fragment=new URLSearchParams(location.hash.slice(1));
let pendingJoin=fragment.get('join');
let pendingPersonal=fragment.get('student')&&fragment.get('key')?{code:fragment.get('student'),key:fragment.get('key')}:null;
let student=null;
const accountButton=document.querySelector('#catalog-account'),copyButton=document.querySelector('#catalog-copy-personal'),accountStatus=document.querySelector('#catalog-account-status');
const signin=document.querySelector('#catalog-signin'),form=document.querySelector('#catalog-signin-form');
const codeInput=document.querySelector('#catalog-student-code'),secretInput=document.querySelector('#catalog-student-secret'),signinMessage=document.querySelector('#catalog-signin-message');
const secretField=document.querySelector('#catalog-secret-field'),registerButton=document.querySelector('#catalog-register'),loginButton=document.querySelector('#catalog-login'),useKeyButton=document.querySelector('#catalog-use-key');

function courseHref(id,tasks=false){
  const url=new URL('study.html',location.href);
  url.searchParams.set('module',id);
  if(trial)url.searchParams.set('teacher','1');
  if(!trial&&!student&&(pendingJoin||pendingPersonal)){
    const credential=pendingPersonal?{student:pendingPersonal.code,key:pendingPersonal.key}:{join:pendingJoin};
    if(tasks)credential.view='tasks';
    url.hash=new URLSearchParams(credential).toString();
  }else if(tasks)url.hash='tasks';
  return url.href;
}
function updateLinks(){
  for(const link of target.querySelectorAll('.module.active'))link.href=courseHref(link.dataset.module);
  document.querySelector('#catalog-tasks').href=courseHref('S04',true);
}
function showMessage(text){signinMessage.textContent=text;signinMessage.hidden=!text;}
function showSignin(personal=false,message=''){
  const joining=Boolean(pendingJoin&&!personal);
  signin.hidden=false;
  document.querySelector('#catalog-signin-title').textContent=joining?'首次加入课堂':'学生登记 / 登录';
  document.querySelector('#catalog-signin-intro').textContent=joining?'输入姓名拼音缩写即可加入课堂，登记后可学习所有已开放课程。':'输入姓名缩写及老师提供的加入码或个人学习码。';
  codeInput.value=personal&&pendingPersonal?pendingPersonal.code:'';
  secretInput.value=joining?pendingJoin:personal&&pendingPersonal?pendingPersonal.key:'';
  secretField.hidden=joining;
  registerButton.hidden=personal;
  loginButton.hidden=joining;
  useKeyButton.hidden=!joining;
  showMessage(message);codeInput.focus();
}
function updateAccount(){
  accountStatus.textContent=trial?'教师试做 · 选择任意课程':student?student.code+' · 学生':'';
  accountButton.textContent=student?'切换学生':'学生登记 / 登录';
  accountButton.hidden=trial;copyButton.hidden=trial||!student;
  document.querySelector('#catalog-tasks').hidden=trial;
  updateLinks();
}
function clearFragment(){
  if(fragment.has('join')||fragment.has('key'))history.replaceState(null,'',location.pathname+location.search);
}
function verifiedIdentity(value,{keepJoin=false}={}){
  student=value;pendingPersonal=null;
  if(!keepJoin)pendingJoin=null;
  signin.hidden=true;clearFragment();updateAccount();
}
accountButton.onclick=()=>showSignin();
copyButton.onclick=async()=>{
  if(student){await copyText(inviteLink({code:student.code,key:student.key}));accountStatus.textContent=student.code+' · 已复制全部课程个人链接';}
};
useKeyButton.onclick=()=>showSignin(true);
document.querySelector('#catalog-cancel').onclick=()=>{signin.hidden=true;};
form.addEventListener('submit',async event=>{
  event.preventDefault();
  const mode=event.submitter?.value||(registerButton.hidden?'login':'register');
  const buttons=[...form.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);showMessage('');
  try{
    const account=mode==='login'?await loginStudent(codeInput.value,secretInput.value):await registerStudent(codeInput.value,secretInput.value);
    verifiedIdentity(account);
  }catch(error){showMessage(errorText(error));}
  finally{buttons.forEach(b=>b.disabled=false);}
});

async function restoreIdentity(){
  if(trial){
    document.querySelector('.site-brand').href='./?teacher=1';
    document.querySelector('.nav-link.active').href='./?teacher=1';
    updateAccount();return;
  }
  if(pendingPersonal){
    logoutStudent();
    accountStatus.textContent='正在确认个人学习码…';
    try{verifiedIdentity(await loginStudent(pendingPersonal.code,pendingPersonal.key));}
    catch(error){updateAccount();showSignin(true,errorText(error));}
    return;
  }
  const saved=getStudent();
  if(saved){
    try{verifiedIdentity(await loginStudent(saved.code,saved.key),{keepJoin:true});return;}
    catch(error){if(/Invalid student access code/i.test(String(error.message)))logoutStudent();}
  }
  updateAccount();
  if(pendingJoin)showSignin();
}
try{
  const catalog=await getCatalog();
  target.innerHTML=['词法','句法'].map(category=>{
    const modules=catalog.modules.filter(m=>m.category===category);
    return '<section class="catalog-section"><div class="section-header"><h2>'+category+'</h2><span class="small">'+modules.filter(m=>m.published).length+' / '+modules.length+' 个板块已开放</span></div><div class="catalog-grid">'+modules.map(m=>{
      const body='<span class="module-code">'+escapeHTML(m.id)+'</span><h3>'+escapeHTML(m.format==='word-forms'?m.title+' · 词形变化':m.course_title||m.title)+'</h3>';
      return m.published?'<a class="module active" data-module="'+escapeHTML(m.id)+'" href="'+escapeHTML(courseHref(m.id))+'">'+body+'<small>'+(m.format==='word-forms'?m.rule_count+' 条规则 · '+m.word_form_count+' 个词形题':m.format==='lexical'?m.knowledge_count+' 个知识点 · '+m.question_count+' 题':m.group_count+' 组练习 · '+m.question_count+' 题')+'</small><span class="module-enter" data-module-status="'+escapeHTML(m.id)+'">'+(trial?'教师试做 →':'学习与练习 →')+'</span></a>':'<div class="module pending">'+body+'<small>待开放</small></div>';
    }).join('')+'</div></section>';
  }).join('');
  for(const m of catalog.modules.filter(m=>m.published)){
    const version=m.versions[m.release],status=target.querySelector('[data-module-status="'+m.id+'"]');
    releaseIsReady({module_id:m.id,release:m.release,digest:version.digest}).then(ready=>{
      if(ready!==true&&status)status.textContent='先看讲解 · 待启用 →';
    }).catch(()=>{if(status)status.textContent='先看讲解 · 连接待确认 →';});
  }
}catch(e){target.innerHTML='<p class="msg error">'+escapeHTML(e.message)+'</p>';}
await restoreIdentity();
