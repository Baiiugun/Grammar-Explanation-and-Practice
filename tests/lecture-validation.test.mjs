import {spawnSync} from 'node:child_process';
import {copyFile, cp, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

const root=fileURLToPath(new URL('../',import.meta.url));
const python=process.env.PYTHON||'python3';
const run=(script,...args)=>{
 const result=spawnSync(python,['-B','-O',script,...args],{encoding:'utf8',cwd:root});
 assert.notEqual(result.error?.code,'ENOENT','Course lecture validation requires Python 3. Add python3 to PATH or set PYTHON to a Python 3 executable.');
 assert.ifError(result.error);
 return result;
};

test('all published courses pass numbered-example validation on their effective lectures and supplements',()=>{
 const result=run('scripts/validate_lecture.py','--catalog','docs/data/catalog.json');
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/[1-9]\d* 门有效课程、[1-9]\d* 组讲解及补充、[1-9]\d* 张编号例句卡/);
});

test('course exports reject broken example numbering before publishing, even with Python optimization',async()=>{
 const fixture=await mkdtemp(join(tmpdir(),'gep-lecture-'));
 try{
   const scripts=join(fixture,'scripts');
   await mkdir(scripts);
   await cp(join(root,'supabase'),join(fixture,'supabase'),{recursive:true});
   for(const name of ['export_module.py','validate_lecture.py'])await copyFile(join(root,'scripts',name),join(scripts,name));
   const source=join(fixture,'course.json'),supplement=join(fixture,'supplement.json'),script=join(scripts,'export_module.py');
   const example=contents=>'<div class="example">'+contents+'</div>';
   const english=contents=>'<p class="en">'+contents+'</p>';
   const number='<small class="index">08</small>';
   const course=lecture=>({module_id:'S99',version:'v1',title:'Test',groups:[{
     id:'C01',label:'Group',title:'Examples',kind:'lesson',lecture,questions:[{
       id:'S99-C01-01',type:'choice',prompt:'Pick one.',options:['A','B'],correct:0
     }]
   }]});
   const cases=[
     [example(english('For us, '+number+' <b>to learn English</b> is easy.')), /例 08.*开头/],
     [example(english('It is easy. '+number)), /例 08.*开头/],
     [example(english('It is easy.')), /第 1 张例句卡.*有且只有一个编号/],
     [example(english('<small class="index">　</small> It is easy.')), /空编号.*不能为空/],
     [example(english(number+'<b>It</b> is easy.')), /例 08.*需要空格/],
     [example(english(number+' ')), /例 08.*缺少英文句子/],
     [example(english(number+' It is easy.'))+example(english(number+' It was easy.')), /例 08.*编号重复/],
     [example(english(number+' It is easy.')+english('For us, '+number+' it was easy.')), /例 08 \/ 08.*后续英文变体/],
     ['<p><span class="idx">4</span> It was easy. <span class="idx">5</span></p>', /例 5.*引用的编号必须在本行开头/]
   ];
   for(const [content,diagnostic] of cases){
     await writeFile(source,JSON.stringify(course(content)));
     const result=run(script,'--source',source,'--module','S99');
     assert.equal(result.status,1,result.stdout);
     assert.match(result.stderr,/S99 \/ C01/);
     assert.match(result.stderr,diagnostic);
   }
   await writeFile(source,JSON.stringify(course(cases[0][0])));
   const lectureOnly=run(script,'--source',source,'--module','S99','--lecture-only');
   assert.equal(lectureOnly.status,1,lectureOnly.stdout);
   assert.match(lectureOnly.stderr,/S99 \/ C01.*例 08.*开头/);

   const valid='<p>I have 8 apples, and she has 4.</p>'+
     '<p><span class="idx">4</span> <span class="idx">5</span> 两条例句并列。</p>'+
     example(english(number+'　<b>It</b> is easy.')+english('It was easy.'));
   await writeFile(source,JSON.stringify(course(valid)));
   await writeFile(supplement,JSON.stringify({before:{C01:cases[0][0]}}));
   const invalidSupplement=run(script,'--source',source,'--module','S99','--supplement',supplement);
   assert.equal(invalidSupplement.status,1,invalidSupplement.stdout);
   assert.match(invalidSupplement.stderr,/S99 \/ 讲解补充 \/ before \/ C01.*例 08.*开头/);
   assert.deepEqual((await readdir(fixture)).sort(),['course.json','scripts','supabase','supplement.json']);
   const accepted=run(script,'--source',source,'--module','S99');
   assert.equal(accepted.status,0,accepted.stderr);
   const invalidRevisionSupplement=run(script,'--source',source,'--module','S99','--lecture-only','--supplement',supplement);
   assert.equal(invalidRevisionSupplement.status,1,invalidRevisionSupplement.stdout);
   assert.match(invalidRevisionSupplement.stderr,/S99 \/ 讲解补充 \/ before \/ C01.*例 08.*开头/);
   await writeFile(supplement,'{}');
   const acceptedRevision=run(script,'--source',source,'--module','S99','--lecture-only','--supplement',supplement);
   assert.equal(acceptedRevision.status,0,acceptedRevision.stderr);
 }finally{
   await rm(fixture,{recursive:true,force:true});
 }
});
