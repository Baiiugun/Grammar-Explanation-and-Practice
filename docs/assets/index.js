import { getCatalog,escapeHTML,releaseIsReady,openStudentAccess,hasStudentLink } from './cloud.js?v=student-links-1';
const target=document.querySelector('#catalog');
const status=document.querySelector('#student-access'),homeAction=document.querySelector('#home-action'),tasksLink=document.querySelector('#my-tasks');
if(hasStudentLink()){
  homeAction.hidden=true;tasksLink.hidden=true;
  status.textContent='正在打开你的学习入口…';status.hidden=false;
}
window.addEventListener('hashchange',()=>{if(hasStudentLink())location.reload();});
const access=openStudentAccess().then(({student,notice})=>{
  status.textContent=student?'当前学生 '+student.code:notice;
  status.hidden=!status.textContent;
  if(student){homeAction.href=tasksLink.href;homeAction.textContent='查看我的任务 →';}
  homeAction.hidden=false;tasksLink.hidden=false;
});
try{
  const [catalog]=await Promise.all([getCatalog(),access]);
  target.innerHTML=['词法','句法'].map(category=>{
    const modules=catalog.modules.filter(m=>m.category===category);
    return '<section class="catalog-section"><div class="section-header"><h2>'+category+'</h2><span class="small">'+modules.filter(m=>m.published).length+' / '+modules.length+' 个板块已开放</span></div><div class="catalog-grid">'+modules.map(m=>{
      const body='<span class="module-code">'+escapeHTML(m.id)+'</span><h3>'+escapeHTML(m.format==='word-forms'?m.title+' · 词形变化':m.course_title||m.title)+'</h3>';
      return m.published?'<a class="module active" href="study.html?module='+encodeURIComponent(m.id)+'">'+body+'<small>'+(m.format==='word-forms'?m.rule_count+' 条规则 · '+m.word_form_count+' 个词形题':m.format==='lexical'?m.knowledge_count+' 个知识点 · '+m.question_count+' 题':m.group_count+' 组练习 · '+m.question_count+' 题')+'</small><span class="module-enter" data-module-status="'+escapeHTML(m.id)+'">学习与练习 →</span></a>':'<div class="module pending">'+body+'<small>待开放</small></div>';
    }).join('')+'</div></section>';
  }).join('');
  for(const m of catalog.modules.filter(m=>m.published&&['word-forms','lexical'].includes(m.format))){
    const version=m.versions[m.release],status=target.querySelector('[data-module-status="'+m.id+'"]');
    releaseIsReady({module_id:m.id,release:m.release,digest:version.digest}).then(ready=>{
      if(ready!==true&&status)status.textContent='先看讲解 · 待启用 →';
    }).catch(()=>{if(status)status.textContent='先看讲解 · 连接待确认 →';});
  }
}catch(e){target.innerHTML='<p class="msg error">'+escapeHTML(e.message)+'</p>';}
