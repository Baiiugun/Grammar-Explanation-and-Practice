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
export const studentLinkRequired='请打开老师发给你的个人学习链接。';
const expiredStudentLink='这条学习链接已失效，请向老师要一条新的链接。';
export function errorText(error){
 const msg=String(error?.message||error||'操作失败');
 if(/Could not find.*function|PGRST202|schema cache/i.test(msg))return '数据库尚未启用或接口缓存未更新，请老师运行语法平台 SQL 后刷新。';
 if(/Invalid student access code/i.test(msg))return expiredStudentLink;
 if(/Student already exists/i.test(msg))return '这名学生已在名册中，可直接复制学生链接。';
 if(/Student code must contain/i.test(msg))return '学生缩写请填写 2–8 个字母或数字。';
 if(/Student is not in your roster/i.test(msg))return '这名学生已不在你的可用名册中。';
 if(/Teacher login required|permission denied/i.test(msg))return '请用老师账户登录，或核对数据库权限。';
 return msg;
}
export function hasBackend(){return Boolean(config.url&&config.anonKey);}
let catalogPromise;
export async function getCatalog(){
 if(!catalogPromise)catalogPromise=fetch('data/catalog.json').then(r=>{if(!r.ok)throw Error('课程目录加载失败');return r.json();}).catch(e=>{catalogPromise=null;throw e;});
 return catalogPromise;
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
 if(version.supplement){
   const response=await fetch(version.supplement.path);
   if(!response.ok)throw Error('课堂开场内容加载失败');
   const bytes=await response.arrayBuffer();
   if(globalThis.crypto?.subtle){
     const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
     if(hash!==version.supplement.digest)throw Error('课堂开场内容版本校验失败，请刷新');
   }
   data.supplement=JSON.parse(new TextDecoder().decode(bytes));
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
 if(!res.ok)throw Error(typeof data==='object'&&data?data.message||data.msg||data.error_description||data.error||JSON.stringify(data):String(data||res.status));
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
function getStudent(){
 try{
   const value=sessionStorage.getItem(STUDENT_KEY);
   if(value!==null)return JSON.parse(value);
 }catch{}
 return readLocal(STUDENT_KEY);
}
function rememberStudent(student){
 try{sessionStorage.setItem(STUDENT_KEY,JSON.stringify(student));}catch{}
 if(student)saveLocal(STUDENT_KEY,student);
}
export function logoutStudent(){
 if(readLocal(STUDENT_KEY)?.student_id===getStudent()?.student_id)removeLocal(STUDENT_KEY);
 rememberStudent(null);
}
const accessKeys=['access','student','key','join'];
export function hasStudentLink(){const params=new URLSearchParams(location.hash.slice(1));return accessKeys.some(key=>params.has(key));}
export async function openStudentAccess(){
 const params=new URLSearchParams(location.hash.slice(1));
 const personal=params.has('access')||params.has('student')||params.has('key');
 const classroom=params.has('join');
 let credentials=getStudent();
 if(personal){
   // The link always takes precedence over the student remembered on a shared device.
   logoutStudent();
   credentials=params.has('access')?{token:params.get('access').trim()}:{code:params.get('student'),key:params.get('key')?.trim()};
 }
 if(personal||classroom){
   for(const key of accessKeys)params.delete(key);
   const hash=params.toString();
   history.replaceState(null,'',location.pathname+location.search+(hash?'#'+hash:''));
 }
 if(!credentials)return {student:null,notice:classroom?'这是旧版课堂链接。'+studentLinkRequired:''};
 const args=actorParams(credentials);
 if(!args.p_key||(!credentials.token&&!args.p_code))return {student:null,notice:expiredStudentLink};
 try{
   const data=await rpc('gep_me',args);
   if(data.role!=='student')throw Error('Invalid student access code');
   const student={role:'student',student_id:data.student_id,code:data.code,...(credentials.token?{token:credentials.token}:{key:credentials.key})};
   rememberStudent(student);
   return {student,notice:''};
 }catch(error){
   if(/Invalid student access code/i.test(error.message)){
     logoutStudent();
     return {student:null,notice:expiredStudentLink};
   }
   return {student:null,notice:'暂时无法连接。请稍后重新打开老师发给你的学习链接。'};
 }
}
function actorParams(actor){
 if(actor?.role==='teacher')return {p_code:'',p_key:''};
 return {p_code:actor?.token?'':actor?.code||'',p_key:actor?.token||actor?.key||''};
}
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
export function studentLink({token,code,key},assignment=null){
 const url=new URL(assignment?groupLink({module_id:assignment.module_id,release:assignment.version},assignment.group_id,'choice',assignment.id):'./',location.href);
 const params=new URLSearchParams(url.hash.slice(1));
 if(token)params.set('access',token);
 else{params.set('student',code);params.set('key',key);}
 url.hash=params.toString();
 return url.href;
}
export async function copyText(text){
 try{await navigator.clipboard.writeText(text);}
 catch{
   const input=document.createElement('textarea');
   input.value=text;input.style.position='fixed';input.style.opacity='0';document.body.append(input);
   try{input.select();if(!document.execCommand('copy'))throw Error('复制失败');}
   finally{input.remove();}
 }
}
export function downloadBlob(name,blob){
 const u=URL.createObjectURL(blob), a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1500);
}
