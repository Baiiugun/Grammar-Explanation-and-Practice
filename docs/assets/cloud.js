const config=window.GEP_CONFIG||{};
const TEACHER_KEY='gep-teacher-session-v1',STUDENT_KEY='gep-student-access-v1';
const localeTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const fileTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function readLocal(key,fallback=null){try{return JSON.parse(localStorage.getItem(key)||'null')??fallback;}catch{return fallback;}}
export function saveLocal(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}}
export function removeLocal(key){try{localStorage.removeItem(key);}catch{}}
export function fmtTime(value){if(!value)return '—';try{return localeTime.format(new Date(value));}catch{return '—';}}
export function fileStamp(value=new Date()){return fileTime.format(new Date(value)).replace(/-/g,'').replace(' ','_').replace(/:/g,'');}
export function toISODate(value){return value?new Date(value+'+08:00').toISOString():null;}
export function uuid(){if(typeof crypto.randomUUID==='function')return crypto.randomUUID();const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;return [...b].map((x,i)=>([4,6,8,10].includes(i)?'-':'')+x.toString(16).padStart(2,'0')).join('');}
export function errorText(error){const msg=String(error?.message||error||'操作失败');if(/Could not find.*function|PGRST202|schema cache/i.test(msg))return '数据库尚未启用或接口缓存未更新，请老师运行语法平台 SQL 后刷新。';if(/Invalid student access code/i.test(msg))return '个人学习码无效，请老师重新提供专属链接。';if(/Student code already registered/i.test(msg))return '该缩写已登记，请使用个人学习链接，或请老师在名册中查看并发送。';if(/Invalid classroom invitation/i.test(msg))return '加入码无效，请向老师索取课堂链接。';if(/Learning progress was reset/i.test(msg))return '老师已清除本组学习进度，请重新作答。';if(/Student confirmation does not match/i.test(msg))return '输入的学生缩写与名册不一致。';if(/Student is not in your roster|Assignment is not in your roster/i.test(msg))return '该学生或任务已变更，请刷新名册后再试。';if(/Assignment unavailable|Assignment is not available/i.test(msg))return '老师已调整该任务，请返回任务列表。';if(/Teacher login required|permission denied/i.test(msg))return '请用老师账户登录，或核对数据库权限。';return msg;}
export function hasBackend(){return Boolean(config.url&&config.anonKey);}
let catalogPromise;
export async function getCatalog(){
 if(!catalogPromise)catalogPromise=fetch('data/catalog.json',{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error('课程目录加载失败');return r.json();}).catch(e=>{catalogPromise=null;throw e;});
 return catalogPromise;
}
async function verifiedLecture(file){
 const response=await fetch(file.path);
 if(!response.ok)throw Error('课堂讲解加载失败');
 const bytes=await response.arrayBuffer();
 if(globalThis.crypto?.subtle){
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
   if(hash!==file.digest)throw Error('课堂讲解版本校验失败，请刷新');
 }
 return JSON.parse(new TextDecoder().decode(bytes));
}
export async function getModule(moduleId,release=null){
 const catalog=await getCatalog(),entry=catalog.modules.find(m=>m.id===moduleId?.toUpperCase()&&m.published);
 if(!entry)throw Error('该课程尚未开放');
 const selected=release||entry.release,version=entry.versions[selected];
 if(!version)throw Error('找不到这个任务所需的课程版本');
 const response=await fetch(version.path);
 if(!response.ok)throw Error('课程内容加载失败');
 const data=await response.json();
 if(data.release!==selected||data.digest!==version.digest)throw Error('课程版本校验失败，请刷新');
 if(version.lecture){
   const revision=await verifiedLecture(version.lecture);
   if(revision.module_id!==data.module_id||revision.release!==selected||
     Object.keys(revision.lectures).length!==data.groups.length||
     data.groups.some(g=>typeof revision.lectures[g.id]!=='string'))throw Error('课堂讲解与题组不一致，请刷新');
   for(const group of data.groups)group.lecture=revision.lectures[group.id];
   data.supplement=revision.supplement;
 }else if(version.supplement){
   data.supplement=await verifiedLecture(version.supplement);
 }
 return data;
}
async function request(path,{method='POST',body,token,keepalive=false}={}){
 if(!hasBackend())throw Error('课堂数据库尚未连接');
 const headers={apikey:config.anonKey,Authorization:'Bearer '+(token||config.anonKey),Accept:'application/json'};
 if(body!==undefined)headers['Content-Type']='application/json';
 const res=await fetch(config.url.replace(/\/$/,'')+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),keepalive});
 const text=await res.text();let data=null;
 if(text){try{data=JSON.parse(text);}catch{data=text;}}
 if(!res.ok){
   const error=Error(typeof data==='object'&&data?data.message||data.msg||data.error_description||data.error||JSON.stringify(data):String(data||res.status));
   error.code=data?.code;error.status=res.status;throw error;
 }
 return data;
}
let refreshing=null;
function teacherSession(result){const session={access_token:result.access_token,refresh_token:result.refresh_token,expires_at:result.expires_at||Math.floor(Date.now()/1000)+(result.expires_in||3600)};saveLocal(TEACHER_KEY,session);return session;}
export function getTeacherSession(){return readLocal(TEACHER_KEY);}
export async function teacherToken(){
 const session=getTeacherSession();
 if(!session?.access_token)throw Error('请先登录教师账户');
 if(session.expires_at>Date.now()/1000+60)return session.access_token;
 if(!refreshing)refreshing=(async()=>{
   if(!session.refresh_token)throw Error('登录已过期，请重新登录');
   try{return teacherSession(await request('/auth/v1/token?grant_type=refresh_token',{body:{refresh_token:session.refresh_token}})).access_token;}
   catch(e){removeLocal(TEACHER_KEY);throw e;}
   finally{refreshing=null;}
 })();
 return refreshing;
}
export async function loginTeacher(email,password){
 const result=await request('/auth/v1/token?grant_type=password',{body:{email,password}});
 teacherSession(result);
 const me=await rpc('gep_me',{p_code:'',p_key:''},{teacher:true});
 if(me.role!=='teacher'){removeLocal(TEACHER_KEY);throw Error('此账户没有教师权限');}
 return me;
}
export async function logoutTeacher(){
 const s=getTeacherSession();removeLocal(TEACHER_KEY);
 if(s?.access_token){try{await request('/auth/v1/logout',{body:{},token:s.access_token});}catch{}}
}
export async function rpc(name,params={}, {teacher=false,keepalive=false}={}){
 return request('/rest/v1/rpc/'+encodeURIComponent(name),{body:params,token:teacher?await teacherToken():null,keepalive});
}
export function getStudent(){return readLocal(STUDENT_KEY);}
export function setStudent(s){saveLocal(STUDENT_KEY,s);}
export function logoutStudent(){removeLocal(STUDENT_KEY);}
export async function registerStudent(code,join){
 const data=await rpc('gep_student_register',{p_join:join.trim(),p_code:code.trim().toUpperCase()});setStudent(data);return data;
}
export async function loginStudent(code,key){
 code=code.trim().toUpperCase();key=key.trim();
 const data=await rpc('gep_me',{p_code:code,p_key:key});
 if(data.role!=='student')throw Error('个人学习码无效');
 const student={student_id:data.student_id,code:data.code,key};setStudent(student);return student;
}
export function actorParams(actor){return actor?.role==='teacher'?{p_code:'',p_key:''}:{p_code:actor?.code||'',p_key:actor?.key||''};}
export function studentRPC(name,actor,extra={},options={}){return rpc(name,{...actorParams(actor),...extra},{teacher:actor?.role==='teacher',...options});}
export function releaseIsReady(module){return rpc('gep_release_status',{p_module:module.module_id,p_version:module.release,p_digest:module.digest});}
export const practiceArgs=(module,group,kind,assignment=null)=>({p_module:module.module_id,p_version:module.release,p_group:group.id,...(kind?{p_kind:kind}:{}),p_assignment:assignment||null});
export function groupLink(module,group=null,view='lecture',assignment=null){
 const u=new URL('study.html',location.href);
 u.searchParams.set('module',module.module_id||module.id);
 if(module.release)u.searchParams.set('version',module.release);
 if(assignment)u.hash=new URLSearchParams({task:assignment,view}).toString();
 else if(group)u.hash='g'+group+'/'+view;
 return u.href;
}
export function inviteLink({join,code,key,module=null,assignment=null}){
 const specific=Boolean(assignment||module&&module!=='ALL');
 const u=new URL(specific?'study.html':'./',location.href);
 if(specific)u.searchParams.set('module',module&&module!=='ALL'?module:'S04');
 const f=new URLSearchParams();if(join)f.set('join',join);if(code)f.set('student',code);if(key)f.set('key',key);if(assignment)f.set('task',assignment);u.hash=f.toString();return u.href;
}
export async function copyText(text){
 try{await navigator.clipboard.writeText(text);}
 catch{const t=document.createElement('textarea');t.value=text;t.style.position='fixed';t.style.opacity='0';document.body.append(t);t.select();document.execCommand('copy');t.remove();}
}
export function downloadBlob(name,blob){
 const u=URL.createObjectURL(blob), a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1500);
}
