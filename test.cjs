const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
let source=readFileSync(__dirname+'/tencent-meeting-export.user.js','utf8');
const normalizer=source.slice(source.indexOf('  function normalizeTs('),source.indexOf('  // ============ UI 杂质'));
source=source.slice(0,source.indexOf('  (function installHooks()'))+normalizer+'const btnApi={}; globalThis.test={extractSentences,pageRecordingData,fetchTranscript};})();';
const ctx={window:{},document:{getElementById:()=>null},console,setTimeout,URL,URLSearchParams,AbortSignal,location:{origin:'https://meeting.tencent.com',search:''}}; vm.createContext(ctx); vm.runInContext(source,ctx);
const data={minutes:{paragraphs:[{pid:'0',start_time:8937,speaker:{user_name:'测试人'},sentences:[{words:[{text:'第一句。'}]},{words:[{text:'第二句。'}]}]}]}};
const rows=ctx.test.extractSentences(data);
assert.equal(rows.length,1);
assert.equal(rows[0].body,'第一句。第二句。');
assert.equal(rows[0].sp,'测试人');
assert.equal(rows[0].time,8.937);
console.log('Nested transcript regression passed');
if (process.argv[2]) {
 const real=JSON.parse(readFileSync(process.argv[2],'utf8'));
 const parsed=ctx.test.extractSentences(real);
 assert.equal(real.more,false);
 assert.equal(parsed.length,real.minutes.paragraphs.filter(p=>p.sentences.some(s=>s.words.some(w=>w.text))).length);
 assert.ok(parsed[0].time<60);
 console.log(`Real response: ${parsed.length} nonempty paragraphs parsed`);
}
if (process.argv[3]) {
 const html=readFileSync(process.argv[3],'utf8');
 ctx.document={querySelectorAll:()=>[...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m=>({textContent:m[1]}))};
 assert.ok(ctx.test.pageRecordingData()?.recordings.length);
 console.log('Real Next.js page metadata parsed');
}
const serverData={meeting_info:{meeting_id:'12345678901234567890'},recordings:[{id:'22345678901234567890'}],short_url_info:{long_url:'id=test-share'}};
const flight='19:'+JSON.stringify(['$',null,null,{data:{serverData}}])+'\n';
ctx.document={querySelectorAll:()=>[{textContent:'self.__next_f.push('+JSON.stringify([1,flight])+')'}]};
assert.equal(ctx.test.pageRecordingData().meeting_info.meeting_id,serverData.meeting_info.meeting_id);
(async()=>{
 let count=0;
 ctx.fetch=async url=>{
   const u=new URL(url); assert.equal(u.searchParams.get('meeting_id'),serverData.meeting_info.meeting_id);
   assert.equal(u.searchParams.get('id'),'test-share');
   if(count++) assert.equal(u.searchParams.get('pid'),'0');
   const paragraph={...data.minutes.paragraphs[0],pid:String(count-1),start_time:count===1?8937:8999};
   return {ok:true,json:async()=>({code:0,minutes:{paragraphs:[paragraph]},more:count===1})};
 };
 const text=await ctx.test.fetchTranscript();
 assert.equal(text.split('第一句。').length-1,2,'same-second paragraphs must survive');
 assert.ok(text.includes('测试人 00:08'));
 ctx.fetch=async()=>({ok:true,json:async()=>({code:403,message:'denied'})});
 await assert.rejects(ctx.test.fetchTranscript(),/denied/);
 ctx.fetch=async()=>({ok:true,json:async()=>({...data,code:0,more:true})});
 await assert.rejects(ctx.test.fetchTranscript(),/分页没有进展/);
 console.log('SSR, pagination, timestamps, permission and stalled-page checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
