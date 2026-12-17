'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const Module=require('node:module');
const {assetInventory,groupResolvedVariables}=require('../src/views');
const dm=require('../src/dm');

const root=path.resolve('example-project');
const abs=(...p)=>path.join(root,...p);
test('asset inventory contains only actual DMI candidates and their ancestors',()=>{
 const inventory=assetInventory(root,[abs('icons','obj','plant.dmi'),abs('icons','obj','plant.dmi'),abs('_horizon','assets','ROCK.DMI'),abs('readme.md'),abs('code','flora.dm'),abs('icons','other','a.png'),abs('.git','x.dmi'),abs('node_modules','x.dmi'),path.resolve(root,'..','outside.dmi'),abs('root.dmi')]);
 assert.deepEqual(inventory.children.get(root).map(n=>n.label),['_horizon','icons','root.dmi']);
 assert.deepEqual(inventory.children.get(abs('icons')).map(n=>n.label),['obj']);
 assert.deepEqual(inventory.children.get(abs('icons','obj')).map(n=>n.label),['plant.dmi']);
 assert.equal(inventory.children.has(abs('code')),false);
 assert.equal(inventory.files.length,3);
});
test('empty inventory contains no folders',()=>assert.deepEqual(assetInventory(root,[abs('code','a.dm')]).children.get(root),[]));
const record=dm.parseDM('/obj/base\n\ticon = \'base.dmi\'\n\tname = "Base"\n\tanchored = TRUE\n/obj/base/child\n\tname = "Child"\n\tdensity = TRUE\n/obj/alternate\n\tparent_type = /obj/base/child\n\ticon_state = "a"\n','sample.dm');
const index=new dm.ObjectIndex([record]),type='/obj/alternate',chain=index.chain(type),vars=[...index.allVars(type).values()].sort((a,b)=>a.name.localeCompare(b.name));
test('variables group by actual inheritance order and source indices, without overridden values',()=>{
 const groups=groupResolvedVariables(chain,vars);
 assert.deepEqual(groups.map(g=>g.type),['/obj/alternate','/obj/base/child','/obj/base']);
 assert.deepEqual(groups.map(g=>g.rows.map(r=>r.variable.name)),[['icon_state','parent_type'],['density','name'],['anchored','icon']]);
 for(const group of groups)for(const row of group.rows)assert.equal(row.variable,vars[row.index]);
 assert.equal(groups[1].rows[1].variable.raw,'"Child"');
});
// Exercise the real extension UI code with a minimal VS Code API substitute.
const fake={window:{tabGroups:{activeTabGroup:{viewColumn:2}},showErrorMessage(e){throw Error(e);}},workspace:{},Uri:{file:fsPath=>({fsPath})},RelativePattern:class{constructor(root,pattern){this.root=root;this.pattern=pattern;}},EventEmitter:class{constructor(){this.event=()=>{};}fire(){}dispose(){}}};
const load=Module._load;
let internals;
try{Module._load=function(name,...args){if(name==='vscode')return fake;return load.call(this,name,...args);};internals=require('../src/extension')._test;}finally{Module._load=load;}
test('inspector HTML has a single declaring-type header per group, source links and valid script',()=>{
 const html=internals.inspectorHtml('abc',type,chain,vars,'',true);
 const groups=[...html.matchAll(/data-declaring-type="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(groups,['/obj/alternate','/obj/base/child','/obj/base']);
 assert.equal((html.match(/>Declared in</g)||[]).length,3);
 assert.equal((html.match(/>Open code</g)||[]).length,vars.length);
 assert.ok(!html.includes('>Go<'));
 assert.ok(html.includes('.resolved td{border:0;'));
 assert.doesNotThrow(()=>new vm.Script(html.match(/<script nonce="abc">([\s\S]*?)<\/script>/)[1]));
});
test('Asset Browser caches discovery and invalidates on inventory refresh',async()=>{
 let calls=0,files=[abs('icons','one.dmi')];
 fake.workspace.findFiles=async pattern=>{calls++;assert.equal(pattern.root.fsPath,root);return files.map(fsPath=>({fsPath}));};
 const assets=new internals.Assets({root,log:{appendLine(){}}});
 let children=await assets.getChildren();assert.deepEqual(children.map(n=>n.label),['icons']);
 assert.deepEqual((await assets.getChildren(children[0])).map(n=>n.label),['one.dmi']);
 assets.refresh(false);await assets.getChildren();assert.equal(calls,1);
 files=[abs('_horizon','two.dmi')];assets.refresh();children=await assets.getChildren();assert.deepEqual(children.map(n=>n.label),['_horizon']);assert.equal(calls,2);
});
test('preview stays in the active editor group, reuses tab and ignores stale messages',async()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-preview-'));
 try{
  const a=path.join(temp,'a.dmi'),b=path.join(temp,'b.dmi');fs.writeFileSync(a,'a');fs.writeFileSync(b,'b');
  const panels=[];let usages=[];let handler;let onDispose;
  fake.window.createWebviewPanel=(kind,title,column)=>{const panel={kind,title,column,reveals:[],webview:{html:'',onDidReceiveMessage(fn){handler=fn;return{dispose(){handler=null;}};}},onDidDispose(fn){onDispose=fn;},dispose(){onDispose();},reveal(col,focus){this.reveals.push([col,focus]);}};panels.push(panel);return panel;};
  const studio=Object.assign(Object.create(internals.Studio.prototype),{root:temp,previewRequest:0,spritePanel:null,metadata:async()=>({meta:{width:1,height:1,sheetWidth:1,sheetHeight:1,columns:1,states:[]}}),usages:(file,state)=>usages.push([file,state])});
  fake.window.tabGroups.activeTabGroup.viewColumn=2;await studio.preview(a,'one');
  const firstView=studio.spriteView.id;assert.equal(panels[0].column,2);
  fake.window.tabGroups.activeTabGroup.viewColumn=3;await studio.preview(b,'two');
  assert.equal(panels.length,1);assert.equal(panels[0].title,'DMI · b.dmi');assert.deepEqual(panels[0].reveals,[[2,false],[3,false]]);
  handler({action:'usages',view:firstView,state:'one'});handler({action:'usages',view:studio.spriteView.id,state:'two'});assert.deepEqual(usages,[[b,'two']]);
  const script=panels[0].webview.html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];assert.doesNotThrow(()=>new vm.Script(script));
  panels[0].dispose();assert.equal(studio.spritePanel,null);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});

function inspectorFixture(){
 const panels=[],opened=[],previews=[];
 fake.ViewColumn={Beside:-2};
 fake.window.activeTextEditor=undefined;
 fake.window.createWebviewPanel=(kind,title,column)=>{
  const panel={kind,title,column,viewColumn:4,reveals:[],webview:{html:'',onDidReceiveMessage(fn){panel.receive=fn;return{dispose(){panel.listenerDisposed=true;}};}},onDidDispose(fn){panel.onClose=fn;},dispose(){panel.onClose();},reveal(col,focus){this.reveals.push([col,focus]);}};
  panels.push(panel);return panel;
 };
 const studio=Object.assign(Object.create(internals.Studio.prototype),{root,ready:true,index,inspectRequest:0,inspectorPanel:null,inspectorView:null,iconFor:()=>({file:abs('base.dmi')}),metadata:async()=>({meta:{states:[]}}),openSource:a=>opened.push(a),preview:(file,state)=>previews.push([file,state])});
 return {studio,panels,opened,previews};
}
test('inspector opens beside code once, updates from cursor, stays in existing group, and routes only current messages',async()=>{
 const {studio,panels,opened,previews}=inspectorFixture();
 await studio.inspect('/obj/alternate');
 assert.equal(panels.length,1);const panel=panels[0],old=studio.inspectorView.id;
 assert.equal(panel.column,fake.ViewColumn.Beside);assert.equal(panel.title,'Inspect · alternate');
 panel.viewColumn=5;fake.window.tabGroups.activeTabGroup.viewColumn=1;
 fake.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:abs('sample.dm')},fileName:abs('sample.dm')},selection:{active:{line:0}}};
 studio.overlay=()=>({contexts:['/obj/base/child'],assignments:[]});
 await studio.inspect();
 assert.equal(panels.length,1);assert.equal(panel.title,'Inspect · child');assert.deepEqual(panel.reveals,[[5,false]]);
 assert.ok(panel.webview.html.includes('data-declaring-type="/obj/base/child"'));
 assert.ok(panel.webview.html.includes('SS13 DREAMLENS / OBJECT INSPECTOR'));
 panel.receive({action:'source',view:old,index:0});assert.equal(opened.length,0);
 const current=studio.inspectorView;panel.receive({action:'source',view:current.id,index:0});assert.deepEqual(opened,[current.vars[0]]);
 panel.receive({action:'preview',view:old});panel.receive({action:'preview',view:current.id});assert.deepEqual(previews,[[abs('base.dmi'),undefined]]);
 panel.dispose();assert.equal(studio.inspectorPanel,null);assert.equal(studio.inspectorView,null);assert.ok(panel.listenerDisposed);
 await studio.inspect('/obj/base');assert.equal(panels.length,2);assert.equal(panels[1].column,fake.ViewColumn.Beside);
 fake.window.activeTextEditor=undefined;
});
test('older inspector requests cannot overwrite newer selection or reopen a closed panel',async()=>{
 const {studio,panels}=inspectorFixture();
 let resolve;studio.metadata=()=>new Promise(r=>{resolve=r;});
 const slow=studio.inspect('/obj/alternate');
 await studio.inspect('/obj/base');
 resolve({meta:{states:[]}});await slow;
 assert.equal(panels.length,1);assert.equal(panels[0].title,'Inspect · base');
 const pending=studio.inspect('/obj/alternate');panels[0].dispose();
 resolve({meta:{states:[]}});await pending;
 assert.equal(panels.length,1);assert.equal(studio.inspectorPanel,null);
});

test('compact inspector keeps full ancestry accessible and isolates its layout from the DMI viewer',()=>{
 const html=internals.inspectorHtml('abc',type,chain,vars,'',true);
 assert.ok(html.includes('<body class="inspector">'));
 assert.ok(html.includes('<details><summary>Inheritance'));
 assert.ok(html.includes(`<div class="parent-summary muted">${chain[1]}</div>`));
 for(const parent of chain.slice(1))assert.ok(html.includes(`<li>${parent}</li>`));
 assert.ok(html.includes('class="variables-toolbar"'));
 assert.ok(html.includes('id="preview"'));
 assert.ok(html.includes('title="Open DMI preview"'));
 assert.ok(html.includes('.inspector .resolved td{padding:2px 5px;'));
 const sprite=internals.spriteHtml('abc',{width:1,height:1,sheetWidth:1,sheetHeight:1,columns:1,states:[]},'',null,'test.dmi');
 assert.ok(!sprite.includes('body.inspector'));
 assert.ok(!sprite.includes('<body class="inspector">'));
 const rootHtml=internals.inspectorHtml('abc','/obj',['/obj'],[],'',false);
 assert.ok(rootHtml.includes('No parent type'));
 assert.ok(!rootHtml.includes('id="preview"'));
});

 test('Asset Browser displays full direction and frame labels',async()=>{
 const assets=new internals.Assets({root,metadata:async()=>({meta:{states:[{name:'beam_splash_e',dirs:1,frames:4},{name:'walk',dirs:8,frames:6,movement:true}]}})});
 const states=await assets.getChildren({kind:'dmi',file:abs('beam_splash.dmi')});
 assert.deepEqual(states.map(n=>n.description),['1 dirs · 4 frames','8 dirs · 6 frames · movement']);
});

function handHoverFixture(source, states=['held','floor','example']){
 const file=abs('code','hands.dm'), overlay=dm.parseDM(source,file), lines=source.split('\n'), calls=[];
 fake.MarkdownString=class{constructor(){this.value='';}appendMarkdown(text){this.value+=text;return this;}};
 fake.Hover=class{constructor(contents,range){this.contents=contents;this.range=range;}};
 fake.Range=class{constructor(...args){this.args=args;}};
 const studio=Object.assign(Object.create(internals.Studio.prototype),{root,ready:true,index:new dm.ObjectIndex([overlay]),overlay:()=>overlay,
  metadata:async file=>({meta:{width:32,height:32,states:states.map((name,offset)=>({name,offset,dirs:4,frames:1}))}}),
  thumbnail:async(file,meta,state)=>{calls.push([file,state.name]);return abs('cache',state.name+'.png');},
  preview:()=>assert.fail('Hover must not open preview panels')});
 const doc={fileName:file,uri:{scheme:'file',fsPath:file},lineAt:line=>({text:lines[line]})};
 return{studio,doc,calls,hover:(line,character=3)=>studio.hover(doc,{line,character})};
}
test('hand file hover shows only its matching DMI and inherited state, never opens a panel',async()=>{
 const f=handHoverFixture(`/obj/item/base\n\tinhand_icon_state = "held"\n\ticon_state = "floor"\n/obj/item/base/child\n\tlefthand_file = 'icons/left.dmi'\n\trighthand_file = 'icons/right.dmi'`);
 const left=await f.hover(4),right=await f.hover(5,25);
 assert.deepEqual(f.calls,[[abs('icons','left.dmi'),'held'],[abs('icons','right.dmi'),'held']]);
 assert.match(left.contents.value,/Left hand/);assert.doesNotMatch(left.contents.value,/Right hand/);
 assert.match(right.contents.value,/Right hand/);assert.doesNotMatch(right.contents.value,/Left hand/);
 for(const h of [left,right]){assert.match(h.contents.value,/\*\*held\*\*/);assert.match(h.contents.value,/!\[(?:Left|Right) hand sprite\]/);assert.ok(!h.contents.value.includes('command:'));assert.ok(!h.contents.isTrusted);}
 assert.equal(await f.hover(4,0),undefined);
});
test('inhand state hover resolves both inherited and local files with ordered labels',async()=>{
 const f=handHoverFixture(`/obj/item/base\n\tlefthand_file = 'icons/left.dmi'\n\trighthand_file = 'icons/old.dmi'\n/obj/item/base/child\n\tinhand_icon_state = "held"\n\trighthand_file = 'icons/right.dmi'`);
 const h=await f.hover(4);assert.deepEqual(f.calls,[[abs('icons','left.dmi'),'held'],[abs('icons','right.dmi'),'held']]);
 const rows=h.contents.value.split('\n').filter(line=>line.startsWith('| '));
 assert.equal(rows.length,5);
 assert.equal(rows[0], '| icons/left\\.dmi | icons/right\\.dmi |');
 assert.equal(rows[1], '| :---: | :---: |');
 assert.match(rows[2], /!\[Left hand sprite\].*\| !\[Right hand sprite\]/);
 assert.equal(rows[3], '| **Left hand** | **Right hand** |');
 assert.match(rows[4], /32 × 32 px · 4 directions · 1 frames.*32 × 32 px · 4 directions · 1 frames/);
 assert.equal(await f.hover(4,0),undefined);
 assert.ok(!h.contents.value.includes('command:'));
});
test('unset, empty and dynamic inhand state never falls back to icon_state',async()=>{
 for(const assignment of ['', '\tinhand_icon_state = null\n', '\tinhand_icon_state = ""\n', '\tinhand_icon_state = "[dynamic]"\n']){
  const f=handHoverFixture(`/obj/item/test\n\ticon_state = "floor"\n${assignment}\tlefthand_file = 'icons/left.dmi'\n\trighthand_file = 'icons/right.dmi'`);
  const line=assignment?3:2;
  assert.equal(await f.hover(line),undefined);assert.equal(await f.hover(line+1),undefined);
  if(assignment)assert.equal(await f.hover(2),undefined);
  assert.deepEqual(f.calls,[]);
 }
});
test('missing matching state does not show any example sprite',async()=>{
 const f=handHoverFixture(`/obj/item/test\n\tinhand_icon_state = "missing"\n\ticon_state = "floor"\n\trighthand_file = 'icons/right.dmi'`,['example','floor']);
 assert.equal(await f.hover(1),undefined);assert.equal(await f.hover(3),undefined);assert.deepEqual(f.calls,[]);
});
test('state hover shows only available side when the other resource is unset or unreadable',async()=>{
 for(const right of ['null',"'icons/missing.dmi'", "'icons/sound.ogg'", "'../outside.dmi'", 'DYNAMIC_FILE']){
  const f=handHoverFixture(`/obj/item/test\n\tinhand_icon_state = "held"\n\tlefthand_file = 'icons/left.dmi'\n\trighthand_file = ${right}`);
  const meta=f.studio.metadata;f.studio.metadata=async file=>{if(file.endsWith('missing.dmi'))throw Error('missing');return meta(file);};
  const h=await f.hover(1);assert.match(h.contents.value,/Left hand/);assert.doesNotMatch(h.contents.value,/Right hand/);
  assert.equal(await f.hover(3),undefined);assert.deepEqual(f.calls,[[abs('icons','left.dmi'),'held']]);
 }
});
test('state hover returns nothing without any hand file even with ordinary icon',async()=>{
 const f=handHoverFixture(`/obj/item/test\n\tinhand_icon_state = "held"\n\ticon = 'icons/floor.dmi'`);
 assert.equal(await f.hover(1),undefined);assert.deepEqual(f.calls,[]);
});
test('one missing matching state does not suppress the other side',async()=>{
 const f=handHoverFixture(`/obj/item/test\n\tinhand_icon_state = "held"\n\tlefthand_file = 'icons/left.dmi'\n\trighthand_file = 'icons/right.dmi'`);
 const meta=f.studio.metadata;f.studio.metadata=async file=>file.endsWith('left.dmi')?{meta:{width:32,height:32,states:[]}}:meta(file);
 const h=await f.hover(1);assert.match(h.contents.value,/Right hand/);assert.doesNotMatch(h.contents.value,/Left hand/);
 assert.deepEqual(f.calls,[[abs('icons','right.dmi'),'held']]);
});
