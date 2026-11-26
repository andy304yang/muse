import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
const context={exports:{}};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/chat-view.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
const {progressLabel,replyText}=context.exports;
test('browser steps describe recorded actions and preserve failure',()=>{
 assert.equal(progressLabel({detail:'Browser Use · read_page'}),'读取页面内容');
 assert.equal(progressLabel({detail:'Browser Use · done'}),'整理浏览器任务结果');
 assert.equal(progressLabel({tool:'run_browser_task',status:'failed',detail:"{'task': '读取当前标签页标题，不要导航'}"}),'未完成：读取当前标签页标题');
});
test('old title fixture is readable without rewriting ordinary answers',()=>{
 const reply={answer:'PHONECLOUDOK Example Domain'};
 assert.equal(replyText(reply,{answer:'Read the actual title of the current cloud browser tab. Reply PHONECLOUDOK followed by the title.'}),'当前标签页的标题是：Example Domain。');
 assert.equal(replyText(reply,{answer:'其他任务'}),reply.answer);
});
