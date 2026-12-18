import { getCatalog,escapeHTML } from './cloud.js';
const target=document.querySelector('#catalog');
try{
  const catalog=await getCatalog();
  target.innerHTML=['词法','句法'].map(category=>{
    const modules=catalog.modules.filter(m=>m.category===category);
    return '<section class="catalog-section"><div class="section-header"><h2>'+category+'</h2><span class="small">'+modules.filter(m=>m.published).length+' / '+modules.length+' 个板块已开放</span></div><div class="catalog-grid">'+modules.map(m=>{
      const body='<span class="module-code">'+escapeHTML(m.id)+'</span><h3>'+escapeHTML(m.title)+'</h3>';
      return m.published?'<a class="module active" href="study.html?module='+encodeURIComponent(m.id)+'">'+body+'<small>'+m.group_count+' 组练习 · '+m.question_count+' 题</small><span class="module-enter">学习与练习 →</span></a>':'<div class="module pending">'+body+'<small>待开放</small></div>';
    }).join('')+'</div></section>';
  }).join('');
}catch(e){target.innerHTML='<p class="msg error">'+escapeHTML(e.message)+'</p>';}
