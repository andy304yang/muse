import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareImageInput} from '../dist/image-input.js';
const image='data:image/png;base64,iVBORw0KGgo=';
const messages=[{role:'user',content:[{type:'text',text:'What is visible?'},{type:'image_url',image_url:{url:image}}]}];
test('Codex images are separated from logged text',()=>{
 const r=prepareImageInput(messages,'codex');assert.equal(r.images.length,1);assert.ok(!JSON.stringify(r.messages).includes('iVBOR'));assert.match(r.messages[0].content,/Attached screenshot/);
});
test('rejects remote and local image references and unsupported providers',()=>{
 for(const url of ['https://example.com/x.png','file:///etc/passwd','data:image/png;base64,YQ=='])assert.throws(()=>prepareImageInput([{role:'user',content:[{type:'image_url',image_url:{url}}]}],'codex'));
 assert.throws(()=>prepareImageInput(messages,'claude'));
});
