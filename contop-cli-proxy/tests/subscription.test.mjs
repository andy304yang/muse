import test from 'node:test';
import assert from 'node:assert/strict';
import { toCliMessage } from '../dist/openai-adapter.js';
import { codexProvider } from '../dist/providers/codex.js';
import { createServer } from '../dist/server.js';

test('Codex uses stateless official CLI with own shell and apps disabled', () => {
 const args = codexProvider.buildSpawnArgs('previous-customer');
 assert.ok(args.includes('--ignore-user-config'));
 assert.ok(args.includes('read-only'));
 assert.ok(args.includes('shell_tool'));
 assert.equal(codexProvider.useResume, false);
 assert.ok(!args.includes('resume'));
});
test('large tool catalog retains required parameters and multimodal input fails explicitly', () => {
 const tools = Array.from({length:15}, (_,i) => ({type:'function',function:{name:'tool'+i,parameters:{type:'object',required:['observed_id'],properties:{observed_id:{type:'string'}}}}}));
 assert.ok(toCliMessage([{role:'user',content:'test'}],tools).includes('observed_id'));
 assert.ok(toCliMessage([{role:'user',content:[{type:'text',text:'visible text'}]}]).includes('visible text'));
 assert.throws(() => toCliMessage([{role:'user',content:[{type:'image_url',image_url:{url:'x'}}]}]), /CLI/);
});
test('loopback proxy rejects foreign origins and forwards structured-output requirements', async () => {
 let received;
 const session = {isAlive:()=>true,getModel:()=> 'test',getProvider:()=>codexProvider,
 sendMessage:async(messages)=>{received=messages;return {text:'{"title":"Example Domain"}',toolCalls:[],usage:null,events:[]}}};
 const server=createServer(session,'/tmp').listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/v1/chat/completions';
 try {
  assert.equal((await fetch(url,{method:'POST',headers:{Origin:'https://untrusted.example'}})).status,403);
  const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:[{role:'user',content:'title'}],response_format:{type:'json_schema',json_schema:{schema:{type:'object',required:['title']}}}})});
  assert.equal(res.status,200);
  assert.match(received.at(-1).content,/"required":\["title"\]/);
 } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('CLI binary override does not change other provider executables', async () => {
 const { resolveCliBinary } = await import('../dist/cli-binary.js');
 const before = process.env.JERRY_CODEX_BINARY;
 try {
  process.env.JERRY_CODEX_BINARY = '/tmp/custom official codex';
  assert.equal(resolveCliBinary('codex'), '/tmp/custom official codex');
  assert.equal(resolveCliBinary('claude'), 'claude');
  assert.equal(codexProvider.defaultModel, 'gpt-6.1-terra');
 } finally {
  if (before === undefined) delete process.env.JERRY_CODEX_BINARY;
  else process.env.JERRY_CODEX_BINARY = before;
 }
});
