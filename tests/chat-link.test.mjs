import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {CHAT_LINK_FORMAT,OLD_CHAT_PARAMS,makeChatLink,readChatFragment,readPastedLink} from '../chat/transfer/chat-link.mjs';
import {LEGACY_PARAMS,toBase64Url} from '../chat/transfer/settings-transfer.mjs';

const BASE='https://chat.example/';
const encode=value=>'#chat='+toBase64Url(new TextEncoder().encode(typeof value==='string'?value:JSON.stringify(value)));

test('a chat link keeps everything after the # and reads back exactly',()=>{
 const values={title:'Plan',system:'Be brief. é 漢 🙂',prompt:'100% & # ? =\nnext line'};
 const url=new URL(makeChatLink(BASE,values));
 assert.equal(url.search,'');assert.equal(url.pathname,'/');
 assert.deepEqual(readChatFragment(url.hash),{ok:true,chat:values});
 assert.equal(makeChatLink(BASE,{title:' ',system:'',prompt:undefined}),BASE);
 assert.throws(()=>makeChatLink(BASE,{prompt:'x'.repeat(70_000)}),/too long for a link/);
});

test('damaged, oversized, wrongly typed and unknown chat links are refused whole',()=>{
 assert.equal(readChatFragment('#settings=abc'),null);assert.equal(readChatFragment(''),null);
 for(const hash of ['#chat=','#chat=%%%','#chat=A','#chat='+'A'.repeat(100_000),encode('nonsense'),encode([]),encode('null'),encode({format:CHAT_LINK_FORMAT}),
  encode({format:CHAT_LINK_FORMAT,prompt:{}}),encode({format:'plc-chat-link/2',prompt:'x'})]){
  const r=readChatFragment(hash);assert.equal(r.ok,false,hash.slice(0,40));assert.equal(typeof r.message,'string');assert.equal(r.chat,undefined);
 }
});

test('a pasted link is read whatever its age',()=>{
 for(const [field,names] of Object.entries(OLD_CHAT_PARAMS))for(const name of names){
  const r=readPastedLink(`  ${BASE}?${name}=100%25+sure \n`);assert.equal(r.chat.chat[field],'100% sure');assert.equal(r.settings,null);
 }
 const old=readPastedLink(BASE+'?endpoint=https%3A%2F%2Fapi.example%2Fv1&token=sk-old&prompt=hi');
 assert.equal(old.settings.settings.endpoint,'https://api.example/v1');assert.equal(old.settings.token.value,'sk-old');assert.equal(old.chat.chat.prompt,'hi');
 assert.equal(readPastedLink(makeChatLink(BASE,{prompt:'new'})).chat.chat.prompt,'new');
 for(const text of ['','hello',BASE,BASE+'?other=1',null])assert.deepEqual(readPastedLink(text),{chat:null,settings:null});
});

test('the first script of the page takes every private parameter out of the address and keeps no value',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const first=html.indexOf('<script>');
 const script=html.slice(first+8,html.indexOf('</script>',first));
 assert.ok(script.includes('plcOldLink'),'it is the first script');
 assert.ok(!/<link|<script[^>]+src/.test(html.slice(0,first)),'nothing is requested before it');
 const open=address=>{
  const url=new URL(address);let now=address;
  const window={};
  vm.runInNewContext(script,{URL,window,location:{href:address,search:url.search,pathname:url.pathname},history:{replaceState:(a,b,to)=>{now=new URL(to,address).href;}}});
  return {now,window};
 };
 for(const key of [...LEGACY_PARAMS,...Object.values(OLD_CHAT_PARAMS).flat()]){
  const r=open(BASE+'?about=1&'+key+'=SECRET#preset=x');
  assert.equal(r.now,BASE+'?about=1#preset=x',key);assert.deepEqual({...r.window},{plcOldLink:true});
 }
 for(const same of [BASE,BASE+'?about=1',BASE+'#chat=abc',BASE+'connect/return?code=1&state=2&token=3']){const r=open(same);assert.equal(r.now,same);assert.deepEqual({...r.window},{});}
});
