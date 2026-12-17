'use strict';
const vscode=require('vscode');const fs=require('node:fs');const fsp=fs.promises;const path=require('node:path');const crypto=require('node:crypto');const {Worker}=require('node:worker_threads');
const dm=require('./dm');const dmi=require('./dmi');const {assetInventory,groupResolvedVariables}=require('./views');
const PREFIX='ss13studio.';const SELECTOR=[{scheme:'file',pattern:'**/*.dm'},{scheme:'file',pattern:'**/*.dme'}];
const CMD=n=>PREFIX+n;const DMI_GLOB='**/*.[dD][mM][iI]';const EXCLUDE='**/{.git,node_modules,.venv,build,dist,target}/**';
function escapeMd(s){return String(s).replace(/[\\`*_{}\[\]()#+.!<>|]/g,'\\$&');}
function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function commandLink(cmd,args,label){return `[${label}](command:${CMD(cmd)}?${encodeURIComponent(JSON.stringify(args))})`;}
function sourceRange(a){return new vscode.Range(a.line,Math.max(0,a.column),a.line,Math.max(a.column,a.endColumn??a.column+1));}
function rel(root,p){return dm.normalize(path.relative(root,p));}
function trusted(md){md.isTrusted={enabledCommands:['previewSprite','inspectObject','findUsages','openSource'].map(CMD)};return md;}
class Studio{
 constructor(ctx){this.ctx=ctx;this.root=null;this.dme=null;this.index=new dm.ObjectIndex();this.files=new Set();this.ready=false;this.generation=0;this.cache=new Map();this.overlayCache=new WeakMap();this.log=vscode.window.createOutputChannel('SS13 DreamLens');this.status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left,10);this.status.command=CMD('rebuildIndex');this.diag=vscode.languages.createDiagnosticCollection('SS13 Assets');this.tree=new Assets(this);this.watchers=[];this.pending=new Set();this.spritePanel=null;this.previewRequest=0;this.inspectorPanel=null;this.inspectorView=null;this.inspectRequest=0;ctx.subscriptions.push(this.log,this.status,this.diag,this.tree,vscode.window.registerTreeDataProvider('ss13studio.assets',this.tree));}
 async start(){await this.select(false);}
 async select(ask=true){const files=await vscode.workspace.findFiles('**/*.dme',EXCLUDE,100);if(!files.length){this.log.appendLine('No .dme found. Open a SS13 workspace.');if(ask)vscode.window.showInformationMessage('SS13 DreamLens: open a folder containing a .dme file.');return;}const active=vscode.window.activeTextEditor?.document.uri;let options=files.filter(u=>!active||vscode.workspace.getWorkspaceFolder(active)?.uri.toString()===vscode.workspace.getWorkspaceFolder(u)?.uri.toString());if(!options.length)options=files;options.sort((a,b)=>{const depth=u=>vscode.workspace.asRelativePath(u,false).split(/[\\/]/).length;return depth(a)-depth(b)||a.fsPath.localeCompare(b.fsPath);});let choice=options.find(u=>u.fsPath===this.dme)||options[0];if(ask||options.length>1&&vscode.workspace.asRelativePath(options[0],false).split(/[\\/]/).length===vscode.workspace.asRelativePath(options[1],false).split(/[\\/]/).length){const picked=await vscode.window.showQuickPick(options.map(u=>({label:path.basename(u.fsPath),description:vscode.workspace.asRelativePath(u),uri:u})),{placeHolder:'Select the DreamMaker environment (.dme)'});if(!picked)return;choice=picked.uri;}this.dme=choice.fsPath;this.root=path.dirname(this.dme);this.cache.clear();this.diag.clear();this.previewRequest++;this.spritePanel?.dispose();this.inspectRequest++;this.inspectorPanel?.dispose();this.tree.refresh();this.installWatchers();await this.rebuild();}
 installWatchers(){for(const w of this.watchers)w.dispose();this.watchers=[];if(!this.root)return;const pattern=g=>new vscode.RelativePattern(vscode.Uri.file(this.root),g);const src=vscode.workspace.createFileSystemWatcher(pattern('**/*.{dm,dme}'));const changed=u=>this.schedule(u.fsPath);for(const ev of [src.onDidCreate,src.onDidChange,src.onDidDelete])ev(changed);const assets=vscode.workspace.createFileSystemWatcher(pattern(DMI_GLOB));const assetChanged=(u,rescan)=>{this.cache.delete(u.fsPath);this.tree.refresh(rescan);this.refreshDiagnostics();};assets.onDidCreate(u=>assetChanged(u,true));assets.onDidDelete(u=>assetChanged(u,true));assets.onDidChange(u=>assetChanged(u,false));this.watchers.push(src,assets);}
 schedule(p){if(!this.root||!dm.inside(this.root,p))return;this.pending.add(p);clearTimeout(this.timer);this.timer=setTimeout(()=>void this.flush(),350);}
 async flush(){const paths=[...this.pending];this.pending.clear();if(!this.ready||this.worker||paths.some(p=>/\.dme$/i.test(p)||!this.files.has(p)))return this.rebuild();let records=[];const gen=this.generation;for(const p of paths){try{const text=await fsp.readFile(p,'utf8');const old=this.index.files.get(p);if(!old||JSON.stringify(old.includes||[])!==JSON.stringify(dm.includes(text)))return this.rebuild();const record=dm.parseDM(text,p);record.includes=dm.includes(text);records.push(record);}catch{return this.rebuild();}}if(gen!==this.generation)return;for(const r of records)this.index.files.set(r.file,r);this.index.rebuild();this.log.appendLine(`Updated ${records.length} DM file(s).`);this.refreshDiagnostics();}
 async rebuild(){if(!this.dme)return this.select(true);const gen=++this.generation;this.ready=false;if(this.worker)void this.worker.terminate();this.status.text='$(sync~spin) SS13 indexing';this.status.show();this.log.appendLine(`Indexing ${this.dme}`);const worker=new Worker(path.join(__dirname,'index-worker.js'),{workerData:{dme:this.dme}});this.worker=worker;return new Promise(resolve=>{let done=false;const finish=()=>{if(done)return;done=true;resolve();};worker.on('message',result=>{if(gen!==this.generation)return finish();this.worker=null;if(!result.ok){this.fail(result.error);return finish();}this.index=new dm.ObjectIndex(result.records);this.files=new Set(result.files);this.ready=true;this.status.text=`$(symbol-class) SS13: ${this.index.types.size.toLocaleString()} types`;this.status.tooltip='SS13 DreamLens: click to rebuild the index';this.log.appendLine(`Indexed ${result.records.length} DM files, ${this.index.types.size} types. Missing includes: ${result.missing.length}; outside root: ${result.skipped.length}.`);if(result.missing.length)this.log.appendLine(result.missing.slice(0,20).join('\n'));this.refreshDiagnostics();finish();});worker.on('error',e=>{if(gen===this.generation){this.worker=null;this.fail(String(e));}finish();});worker.on('exit',code=>{if(!done&&gen===this.generation){this.worker=null;if(code!==0)this.fail(`Worker exited: ${code}`);}finish();});});}
 fail(error){this.ready=false;this.status.text='$(warning) SS13 index failed';this.log.appendLine(error);}
 overlay(doc){const cached=this.overlayCache.get(doc);if(cached?.version===doc.version)return cached.data;const data=dm.parseDM(doc.getText(),doc.uri.fsPath);this.overlayCache.set(doc,{version:doc.version,data});return data;}
 validDoc(doc){return this.root&&doc.uri.scheme==='file'&&/\.dm$/i.test(doc.fileName)&&dm.inside(this.root,doc.uri.fsPath);}
 async metadata(file){const st=await fsp.stat(file);if(st.size>128*1024*1024)throw new Error('DMI file too large');const key=`${st.size}:${st.mtimeMs}`;let c=this.cache.get(file);if(c?.key===key)return c;const bytes=await fsp.readFile(file);c={key,meta:dmi.parseDmi(bytes)};this.cache.set(file,c);if(this.cache.size>256)this.cache.delete(this.cache.keys().next().value);return c;}
 iconFor(type,overlay){if(!type)return null;const a=this.index.resolve(type,'icon',overlay);if(!a||a.ambiguous||a.parsed.kind!=='resource')return null;const file=dm.resourcePath(this.root,a.parsed.value);return file?{file,relative:dm.normalize(a.parsed.value),a}:null;}
 async complete(doc,pos,token){if(!this.validDoc(doc))return;const line=doc.lineAt(pos.line).text,c=dm.stringContext(line,pos.character);if(!c)return;const range=new vscode.Range(pos.line,c.start,pos.line,c.end);if(c.quote==="'"){return this.pathItems(c,range);}
  if(c.name!=='icon_state'||!this.ready)return;const overlay=this.overlay(doc),type=overlay.contexts[pos.line],icon=this.iconFor(type,overlay);if(!icon)return;try{const {meta}=await this.metadata(icon.file);if(token.isCancellationRequested)return;return [...new Set(meta.states.map(s=>s.name))].map(name=>{const s=dmi.findState(meta,name),item=new vscode.CompletionItem(name||'(empty state)',vscode.CompletionItemKind.EnumMember);item.insertText=name.replace(/(["\\\[])/g,'\\$1');item.filterText=name;item.range=range;item.detail=`${meta.width}×${meta.height} · ${s.dirs} dir · ${s.frames} frame`;item.documentation=icon.relative;return item;});}catch{return;}}
 async pathItems(c,range){const prefix=dm.normalize(c.prefix),i=prefix.lastIndexOf('/'),dir=i<0?'':prefix.slice(0,i+1),partial=prefix.slice(i+1).toLowerCase(),folder=dm.resourcePath(this.root,dir);if(!folder)return;try{const entries=await fsp.readdir(folder,{withFileTypes:true});return entries.filter(e=>!e.name.startsWith('.')&&e.name.toLowerCase().startsWith(partial)&&(e.isDirectory()||c.name==='icon'?e.isDirectory()||/\.dmi$/i.test(e.name):/\.(dmi|png|jpg|jpeg|ogg|wav|mp3|mid|webp|json|txt|html)$/i.test(e.name))).map(e=>{const val=dir+e.name+(e.isDirectory()?'/':''),item=new vscode.CompletionItem(e.name,vscode.CompletionItemKind[e.isDirectory()?'Folder':'File']);item.insertText=val;item.filterText=val;item.range=range;if(e.isDirectory())item.command={command:'editor.action.triggerSuggest',title:'Continue path'};return item;});}catch{return;}}
 async hover(doc,pos){if(!this.validDoc(doc)||!this.ready)return;const overlay=this.overlay(doc);const hand=overlay.assignments.find(a=>a.line===pos.line&&['lefthand_file','righthand_file','inhand_icon_state'].includes(a.name));if(hand){const nameStart=doc.lineAt(pos.line).text.slice(0,hand.column).lastIndexOf(hand.name);if(nameStart>=0&&pos.character>=nameStart&&pos.character<=hand.endColumn)return this.handHover(hand,overlay,nameStart);}const a=overlay.assignments.find(a=>a.line===pos.line&&pos.character>=a.column&&pos.character<=a.endColumn&&['icon','icon_state'].includes(a.name));if(!a)return;const icon=this.iconFor(a.type,overlay);if(!icon)return;const md=trusted(new vscode.MarkdownString());md.appendMarkdown(`**SS13 · ${escapeMd(a.type)}**\n\n`);md.appendMarkdown(`\`${icon.relative.replace(/`/g,'\\`')}\`\n\n`);let state;try{const {meta}=await this.metadata(icon.file);const s=this.index.resolve(a.type,'icon_state',overlay);state=s&&!s.ambiguous&&s.parsed.kind==='string'?s.parsed.value:undefined;const found=state===undefined?null:dmi.findState(meta,state);md.appendMarkdown(`${meta.width} × ${meta.height} px · ${meta.states.length} states\n\n`);if(found){md.appendMarkdown(`**${escapeMd(found.name||'(empty state)')}** · ${found.dirs} directions · ${found.frames} frames\n\n`);try{const thumbnail=await this.thumbnail(icon.file,meta,found);md.appendMarkdown(`![Sprite](${vscode.Uri.file(thumbnail).toString()})\n\n`);}catch{/* preview command remains available */}}else if(state!==undefined)md.appendMarkdown(`State not found: ${escapeMd(state)}\n\n`);}catch(e){md.appendMarkdown(`Unable to read DMI: ${escapeMd(e.message)}\n\n`);}md.appendMarkdown(`${commandLink('previewSprite',[icon.file,state??null],'Open sprite preview')} · ${commandLink('inspectObject',[a.type],'Inspect object')} · ${commandLink('findUsages',[icon.file,state??null],'Find static usages')}`);return new vscode.Hover(md,sourceRange(a));}
 async handHover(a,overlay,nameStart){
  // The held sprite is independent of the item's ground icon.
  // Never substitute icon_state or a sample sprite when a reference is unknown.
  if(a.conditional)return;
  const inhand=this.index.resolve(a.type,'inhand_icon_state',overlay);
  if(!inhand||inhand.ambiguous||inhand.parsed.kind!=='string'||!inhand.parsed.value)return;
  const both=a.name==='inhand_icon_state';
  if(both&&(a.parsed.kind!=='string'||a.parsed.value!==inhand.parsed.value))return;
  if(!both&&(a.parsed.kind!=='resource'||!a.parsed.value))return;
  const state=inhand.parsed.value;
  const sides=both?['lefthand_file','righthand_file']:[a.name];
  const previews=await Promise.all(sides.map(async name=>{
   const resource=this.index.resolve(a.type,name,overlay);
   if(!resource||resource.ambiguous||resource.parsed.kind!=='resource'||!/\.dmi$/i.test(resource.parsed.value))return;
   if(!both&&resource.parsed.value!==a.parsed.value)return;
   const file=dm.resourcePath(this.root,resource.parsed.value);if(!file)return;
   try{
    const {meta}=await this.metadata(file);
    const found=dmi.findState(meta,state);if(!found)return;
    const thumbnail=await this.thumbnail(file,meta,found);
    return {side:name==='lefthand_file'?'Left hand':'Right hand',relative:dm.normalize(resource.parsed.value),meta,found,thumbnail};
   }catch{return;}
  }));
  const valid=previews.filter(Boolean);if(!valid.length)return;
  const md=new vscode.MarkdownString();
  md.appendMarkdown(`**${escapeMd(state)}** · \`inhand_icon_state\`\n\n`);
  if(valid.length===2){
   // Native Markdown tables keep the two hand sprites aligned in VS Code's hover.
   const row=cells=>`| ${cells.join(' | ')} |\n`;
   md.appendMarkdown(row(valid.map(p=>escapeMd(p.relative)))+
    row(valid.map(()=>':---:'))+
    row(valid.map(p=>`![${p.side} sprite](${vscode.Uri.file(p.thumbnail).toString()})`))+
    row(valid.map(p=>`**${p.side}**`))+
    row(valid.map(({meta,found})=>`${meta.width} × ${meta.height} px · ${found.dirs} directions · ${found.frames} frames`))+'\n');
  }else{
   for(const {side,relative,meta,found,thumbnail} of valid){
    md.appendMarkdown(`**${side}**\n\n`);
    md.appendMarkdown(`\`${relative.replace(/`/g,'\\`')}\`\n\n`);
    md.appendMarkdown(`${meta.width} × ${meta.height} px · ${found.dirs} directions · ${found.frames} frames\n\n`);
    md.appendMarkdown(`![${side} sprite](${vscode.Uri.file(thumbnail).toString()})\n\n`);
   }
  }
  // Hover only: no preview tab, commands or other UI side effects.
  return new vscode.Hover(md,new vscode.Range(a.line,nameStart,a.line,a.endColumn));
 }

 async thumbnail(file,meta,state){const c=await this.metadata(file),id=crypto.createHash('sha256').update(file+c.key+state.offset).digest('hex'),folder=path.join(this.ctx.globalStorageUri.fsPath,'thumbnails'),target=path.join(folder,id+'.png');try{await fsp.access(target);return target;}catch{}const bytes=await fsp.readFile(file);if(meta.sheetWidth*meta.sheetHeight>2_000_000)throw new Error('Large sprite sheet');const decoded=dmi.decodePng(bytes),scale=Math.max(1,Math.min(3,Math.floor(128/Math.max(meta.width,meta.height))));await fsp.mkdir(folder,{recursive:true});await fsp.writeFile(target,dmi.cropPng(decoded,dmi.cell(meta,state),scale));return target;}
 async definition(doc,pos){if(!this.validDoc(doc)||!this.ready)return;const overlay=this.overlay(doc),a=overlay.assignments.find(a=>a.line===pos.line&&a.name==='icon'&&pos.character>=a.column&&pos.character<=a.endColumn);if(!a||a.parsed.kind!=='resource')return;const file=dm.resourcePath(this.root,a.parsed.value);if(!file)return;try{await fsp.access(file);return new vscode.Location(vscode.Uri.file(file),new vscode.Position(0,0));}catch{return;}}
 refreshDiagnostics(){if(!this.ready)return;for(const doc of vscode.workspace.textDocuments)if(this.validDoc(doc))void this.validate(doc);}
 async validate(doc){if(!this.validDoc(doc)||!this.ready||!vscode.workspace.getConfiguration('ss13studio').get('diagnostics',true)) {this.diag.delete(doc.uri);return;}const version=doc.version,gen=this.generation,out=[],overlay=this.overlay(doc);for(const a of overlay.assignments){if(a.conditional||!['icon','icon_state'].includes(a.name))continue;let message=null;if(a.name==='icon'&&a.parsed.kind==='resource'){const f=dm.resourcePath(this.root,a.parsed.value);if(f)try{await fsp.access(f);}catch{message=`Resource not found: ${a.parsed.value}`;}}else if(a.name==='icon_state'&&a.parsed.kind==='string'){const icon=this.iconFor(a.type,overlay);if(icon&&/\.dmi$/i.test(icon.file))try{const {meta}=await this.metadata(icon.file);if(!dmi.findState(meta,a.parsed.value))message=`Static icon_state ${JSON.stringify(a.parsed.value)} not found in ${icon.relative}`;}catch{/* report missing icon at declaration only */}}if(message){const d=new vscode.Diagnostic(sourceRange(a),message,vscode.DiagnosticSeverity.Warning);d.source='SS13 DreamLens (static)';out.push(d);}}if(doc.version===version&&gen===this.generation&&!doc.isClosed)this.diag.set(doc.uri,out);}
 async preview(file,state){
  if(!this.root)return;
  file=file?.file||file;
  if(typeof file!=='string'){
   const active=vscode.window.activeTextEditor?.document.uri.fsPath;
   if(active&&/\.dmi$/i.test(active))file=active;else return this.quickAssets();
  }
  const root=this.root, column=vscode.window.tabGroups.activeTabGroup.viewColumn;
  file=path.resolve(file);
  if(!dm.inside(root,file))return;
  const request=++this.previewRequest;
  try{
   const {meta}=await this.metadata(file),bytes=await fsp.readFile(file);
   if(request!==this.previewRequest||root!==this.root)return;
   if(bytes.length>24*1024*1024)throw new Error('Preview supports sheets up to 24 MiB');
   let panel=this.spritePanel;
   if(!panel){
    panel=vscode.window.createWebviewPanel('ss13studio.sprite','DMI preview',column,{enableScripts:true,retainContextWhenHidden:false});
    this.spritePanel=panel;
    const messages=panel.webview.onDidReceiveMessage(m=>{
     if(panel!==this.spritePanel||!this.spriteView||m?.view!==this.spriteView.id)return;
     const current=this.spriteView.file;
     if(m.action==='usages'&&typeof m.state==='string')void this.usages(current,m.state);
     if(m.action==='copy'&&typeof m.state==='string')void vscode.env.clipboard.writeText(m.state);
    });
    panel.onDidDispose(()=>{messages.dispose();if(this.spritePanel===panel){this.spritePanel=null;this.spriteView=null;}});
   }
   const nonce=crypto.randomBytes(16).toString('hex');
   this.spriteView={file,id:nonce};
   panel.title=`DMI · ${path.basename(file)}`;
   panel.webview.html=spriteHtml(nonce,meta,bytes.toString('base64'),state,rel(root,file));
   panel.reveal(column,false);
  }catch(e){if(request===this.previewRequest)vscode.window.showErrorMessage(`SS13: ${e.message}`);}
 }
 async openSource(a){if(!a||typeof a.file!=='string'||!this.root||!dm.inside(this.root,a.file))return;const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(a.file)),ed=await vscode.window.showTextDocument(doc);const r=sourceRange(a);ed.selection=new vscode.Selection(r.start,r.start);ed.revealRange(r,vscode.TextEditorRevealType.InCenter);}
 async inspect(type){
  if(!this.ready){vscode.window.showInformationMessage('SS13 DreamLens: index is not ready');return;}
  const request=++this.inspectRequest,root=this.root;
  let overlay;
  const editor=vscode.window.activeTextEditor;
  if(editor&&this.validDoc(editor.document)){
   overlay=this.overlay(editor.document);
   if(typeof type!=='string')type=overlay.contexts[editor.selection.active.line];
  }
  if(typeof type!=='string'){
   const pick=await vscode.window.showQuickPick([...this.index.types.keys()].sort(),{placeHolder:'Find DM type'});
   if(!pick)return;
   type=pick;
  }
  if(request!==this.inspectRequest||root!==this.root||!this.ready)return;
  const vars=[...this.index.allVars(type,overlay).values()].sort((a,b)=>a.name.localeCompare(b.name));
  const chain=this.index.chain(type,overlay),icon=this.iconFor(type,overlay);
  const state=this.index.resolve(type,'icon_state',overlay)?.parsed;
  let preview='';
  if(icon&&state?.kind==='string')try{
   const {meta}=await this.metadata(icon.file),s=dmi.findState(meta,state.value);
   if(s){const thumb=await this.thumbnail(icon.file,meta,s);preview=(await fsp.readFile(thumb)).toString('base64');}
  }catch{/* Inspector remains useful without a sprite. */}
  // An older thumbnail request must never replace a newer inspection, or reopen a closed panel.
  if(request!==this.inspectRequest||root!==this.root||!this.ready)return;
  let panel=this.inspectorPanel;
  if(!panel){
   panel=vscode.window.createWebviewPanel('ss13studio.inspector','Object Inspector',vscode.ViewColumn.Beside,{enableScripts:true});
   this.inspectorPanel=panel;
   const messages=panel.webview.onDidReceiveMessage(m=>{
    const view=this.inspectorView;
    if(panel!==this.inspectorPanel||!view||m?.view!==view.id)return;
    if(m.action==='source'&&Number.isInteger(m.index)&&view.vars[m.index])void this.openSource(view.vars[m.index]);
    if(m.action==='preview'&&view.icon)void this.preview(view.icon.file,view.state?.kind==='string'?view.state.value:undefined);
   });
   panel.onDidDispose(()=>{
    messages.dispose();
    if(this.inspectorPanel===panel){this.inspectRequest++;this.inspectorPanel=null;this.inspectorView=null;}
   });
  }else{
   // Keep the existing inspector in its own editor group, including after a manual move.
   panel.reveal(panel.viewColumn,false);
  }
  const nonce=crypto.randomBytes(16).toString('hex');
  this.inspectorView={id:nonce,vars,icon,state};
  panel.title=`Inspect · ${type.split('/').at(-1)}`;
  panel.webview.html=inspectorHtml(nonce,type,chain,vars,preview,!!icon);
 }
 async usages(file,state){if(!this.ready||!this.root)return;file=file?.file||file;if(typeof file!=='string'){const active=vscode.window.activeTextEditor?.document.uri.fsPath;if(active&&/\.dmi$/i.test(active))file=active;else{const picked=await this.pickAsset();if(!picked)return;file=picked;}}if(!dm.inside(this.root,file))return;const list=await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Finding static SS13 icon references'},async()=>this.index.usages(rel(this.root,file),typeof state==='string'?state:undefined));const pick=await vscode.window.showQuickPick(list.map(r=>({label:r.type,description:r.inherited?'inherited':'static',detail:`${rel(this.root,r.source.file)}:${r.source.line+1}`,source:r.source})),{placeHolder:list.length?`${list.length} static type matches (runtime usage not included)`:'No static type matches found'});if(pick)await this.openSource(pick.source);}
 async pickAsset(){if(!this.root)return;const root=this.root,inventory=await this.tree.inventory();if(root!==this.root)return;const pick=await vscode.window.showQuickPick(inventory.files.map(file=>({label:path.basename(file),description:rel(root,file),file})),{matchOnDescription:true,placeHolder:'Search DMI assets'});return pick?.file;}
 async quickAssets(){const file=await this.pickAsset();if(file)await this.preview(file);}
 dispose(){clearTimeout(this.timer);this.previewRequest++;this.spritePanel?.dispose();this.inspectRequest++;this.inspectorPanel?.dispose();this.generation++;if(this.worker)void this.worker.terminate();for(const w of this.watchers)w.dispose();}
}
class Assets{
 constructor(studio){this.studio=studio;this.emitter=new vscode.EventEmitter();this.onDidChangeTreeData=this.emitter.event;this.scan=null;this.scanRoot=null;}
 refresh(rescan=true){if(rescan){this.scan=null;this.scanRoot=null;}this.emitter.fire();}
 dispose(){this.scan=null;this.emitter.dispose();}
 async inventory(){
  const root=this.studio.root;
  if(!root)return assetInventory('',[]);
  if(!this.scan||this.scanRoot!==root){
   this.scanRoot=root;
   const scan=vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(root),DMI_GLOB),EXCLUDE)
    .then(uris=>assetInventory(root,uris.map(uri=>uri.fsPath)));
   this.scan=scan;
  }
  const scan=this.scan;
  try{const result=await scan;return this.scan===scan&&this.studio.root===root?result:this.inventory();}
  catch(e){if(this.scan!==scan||this.studio.root!==root)return this.inventory();this.scan=null;this.studio.log.appendLine(`DMI discovery failed: ${e.message}`);return assetInventory(root,[]);}
 }
 getTreeItem(n){
  const item=new vscode.TreeItem(n.label,n.kind==='folder'||n.kind==='dmi'?vscode.TreeItemCollapsibleState.Collapsed:vscode.TreeItemCollapsibleState.None);
  item.contextValue=n.kind;item.tooltip=n.file;
  if(n.kind==='folder'||n.kind==='dmi')item.id=n.file;
  if(n.kind==='folder')item.iconPath=new vscode.ThemeIcon('folder');
  if(n.kind==='dmi'){item.iconPath=new vscode.ThemeIcon('file-media');item.resourceUri=vscode.Uri.file(n.file);}
  if(n.kind==='state'){item.iconPath=new vscode.ThemeIcon('symbol-enum-member');item.description=n.description;item.command={command:CMD('previewSprite'),title:'Preview sprite',arguments:[n.file,n.state]};}
  return item;
 }
 async getChildren(n){
  const root=this.studio.root;
  if(!root)return[];
  if(n?.kind==='dmi')try{const {meta}=await this.studio.metadata(n.file);return meta.states.map(s=>({kind:'state',label:s.name||'(empty state)',description:`${s.dirs} dirs · ${s.frames} frames${s.movement?' · movement':''}`,state:s.name,file:n.file}));}catch(e){return[{kind:'info',label:e.message,file:n.file}];}
  if(n&&n.kind!=='folder')return[];
  const inventory=await this.inventory();
  if(root!==this.studio.root)return[];
  return inventory.children.get(n?.file||root)||[];
 }
}
function webHead(nonce,title,extraCss=''){return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><title>${escapeHtml(title)}</title><style nonce="${nonce}">*{box-sizing:border-box}body{font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground);background:var(--vscode-editor-background);margin:0;padding:24px}h1{font-size:22px;font-weight:600;margin:0 0 6px;overflow-wrap:anywhere}h2{font-size:14px;margin:22px 0 10px}small,.muted{color:var(--vscode-descriptionForeground)}.eyebrow{font-size:10px;font-weight:700;letter-spacing:1.6px;color:var(--vscode-textLink-foreground);margin-bottom:8px}.box{border:1px solid var(--vscode-panel-border);border-radius:5px;padding:14px;background:var(--vscode-sideBar-background)}.layout{display:grid;grid-template-columns:minmax(160px,1fr) minmax(200px,1.3fr);gap:14px;margin-top:18px}button,select,input{font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);padding:7px 10px;border-radius:3px}button{cursor:pointer;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}button:hover{background:var(--vscode-button-secondaryHoverBackground)}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}button:focus-visible,select:focus-visible,input:focus-visible{outline:1px solid var(--vscode-focusBorder)}.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}.checker{background-color:#252932;background-image:conic-gradient(#343943 25%,#252932 0 50%,#343943 0 75%,#252932 0);background-size:20px 20px;display:grid;place-items:center;min-height:180px;padding:14px;overflow:auto;border-radius:3px}canvas,img{image-rendering:pixelated;max-width:100%;object-fit:contain}select,input{max-width:100%;width:100%}select.states{height:240px;padding:4px}option{padding:4px}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:14px 0}.stats div{padding:9px;border:1px solid var(--vscode-panel-border);border-radius:3px}.stats strong{display:block;font-size:17px;font-weight:500}.stats span{font-size:10px;color:var(--vscode-descriptionForeground);text-transform:uppercase;letter-spacing:.5px}table{border-collapse:collapse;width:100%;table-layout:fixed}td,th{text-align:left;padding:9px 5px;border-bottom:1px solid var(--vscode-panel-border);vertical-align:top;overflow-wrap:anywhere}th{font-size:10px;text-transform:uppercase;color:var(--vscode-descriptionForeground)}td code{font-family:var(--vscode-editor-font-family);font-size:12px;white-space:pre-wrap}td button{font-size:11px;padding:4px 6px}.resolved{margin-top:12px}.resolved col.var-name{width:32%}.resolved col.var-source{width:104px}.resolved thead th{padding:9px 10px;border-bottom:1px solid var(--vscode-panel-border)}.resolved td{border:0;padding:5px 10px;vertical-align:middle}.resolved .group-head th{padding:12px 10px 8px;border:0;text-transform:none;font-size:12px;font-weight:600;color:var(--vscode-foreground);background:var(--vscode-sideBar-background);text-align:left}.resolved tbody+tbody .group-head th{border-top:10px solid var(--vscode-editor-background)}.resolved .group-label{display:block;color:var(--vscode-descriptionForeground);font-size:10px;font-weight:400;margin-bottom:3px}.resolved .group-head code{font-family:var(--vscode-editor-font-family);overflow-wrap:anywhere}.resolved .group-head .group-kind{margin-left:8px;font-size:10px;font-weight:400;color:var(--vscode-descriptionForeground)}.resolved .var-row:hover{background:var(--vscode-list-hoverBackground)}.resolved .source-link{color:var(--vscode-textLink-foreground);background:transparent;border:0;padding:4px 0;text-align:left;white-space:nowrap}.resolved .source-link:hover{color:var(--vscode-textLink-activeForeground);text-decoration:underline;background:transparent}.resolved tbody[hidden],.resolved tr[hidden]{display:none}.chain{display:flex;gap:5px;flex-wrap:wrap;overflow-wrap:anywhere}.chain span{padding:4px 6px;background:var(--vscode-editor-inactiveSelectionBackground);border-radius:3px}.notice{font-size:11px;color:var(--vscode-descriptionForeground);margin:14px 0}.split{display:flex;justify-content:space-between;align-items:center;gap:10px}@media(max-width:550px){body{padding:14px}.layout{grid-template-columns:1fr}.stats{grid-template-columns:1fr 1fr 1fr}}${extraCss}</style></head>`;}
function jsData(x){return JSON.stringify(x).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');}
function spriteHtml(nonce,meta,b64,state,relative){return `${webHead(nonce,'Sprite preview')}<body><div class="eyebrow">SS13 DREAMLENS / DMI</div><h1>${escapeHtml(relative.split('/').at(-1))}</h1><div class="muted">${escapeHtml(relative)}</div><div class="stats"><div><strong>${meta.width} × ${meta.height}</strong><span>Cell size</span></div><div><strong>${meta.states.length}</strong><span>States</span></div><div><strong>${meta.sheetWidth} × ${meta.sheetHeight}</strong><span>Atlas</span></div></div><div class="layout"><section class="box"><div class="split"><strong>States</strong><small id="count"></small></div><div class="row"><input id="search" placeholder="Filter state names…" aria-label="Filter states"></div><div class="row"><select id="states" class="states" size="12" aria-label="Sprite states"></select></div></section><section class="box"><strong id="name">Select a state</strong><div class="row"><div class="checker"><canvas id="canvas" width="128" height="128"></canvas></div></div><div class="row"><label for="direction">Direction</label><select id="direction"></select></div><div class="row"><button id="prev">Previous</button><button id="play" class="primary">Play</button><button id="next">Next</button><small id="frame"></small></div><div class="row"><button id="copy">Copy state</button><button id="usages">Find static usages</button></div><p id="details" class="muted"></p></section></div><div class="notice">Preview uses the DMI atlas, not runtime overlays or game-side initialization. Animation approximates metadata delays.</div><script nonce="${nonce}">const vscode=acquireVsCodeApi(),meta=${jsData(meta)},initial=${jsData(state??null)},directions=${jsData(dmi.DIRECTIONS)};const image=new Image();const $=id=>document.getElementById(id);let selected=Math.max(0,meta.states.findIndex(s=>s.name===initial&&!s.movement)),frame=0,direction=0,timer=null,playing=false,step=1;const ctx=$('canvas').getContext('2d');function draw(){const s=meta.states[selected];if(!s||!image.complete||!image.naturalWidth)return;const idx=s.offset+frame*s.dirs+direction,zoom=Math.max(1,Math.min(6,Math.floor(230/Math.max(meta.width,meta.height))));$('canvas').width=meta.width*zoom;$('canvas').height=meta.height*zoom;ctx.imageSmoothingEnabled=false;ctx.clearRect(0,0,$('canvas').width,$('canvas').height);ctx.drawImage(image,(idx%meta.columns)*meta.width,Math.floor(idx/meta.columns)*meta.height,meta.width,meta.height,0,0,$('canvas').width,$('canvas').height);$('frame').textContent=(frame+1)+' / '+s.frames;}
function stop(){playing=false;clearTimeout(timer);$('play').textContent='Play';}function select(i){if(!meta.states[i])return;stop();selected=i;frame=0;direction=0;step=1;const s=meta.states[i];$('name').textContent=s.name||'(empty state)';$('direction').replaceChildren(...directions.slice(0,s.dirs).map((d,j)=>new Option(d,j)));$('details').textContent=s.frames+' frames · '+s.dirs+' directions'+(s.movement?' · movement':'')+(s.rewind?' · rewind':'');draw();}
function filter(){const q=$('search').value.toLowerCase();const found=meta.states.map((s,i)=>({s,i})).filter(({s})=>s.name.toLowerCase().includes(q));$('states').replaceChildren(...found.map(({s,i})=>new Option((s.name||'(empty state)')+(s.movement?' [movement]':''),i)));$('count').textContent=found.length+' states';if(found.some(x=>x.i===selected))$('states').value=selected;else if(found.length){select(found[0].i);$('states').value=selected;}}
function tick(){if(!playing)return;const s=meta.states[selected];if(!s||s.frames<2){stop();return;}const delay=Math.max(30,(s.delay[frame]||1)*100);timer=setTimeout(()=>{if(s.rewind){if(frame===s.frames-1)step=-1;else if(frame===0)step=1;frame+=step;}else frame=(frame+1)%s.frames;draw();tick();},delay);}$('search').oninput=filter;$('states').onchange=()=>select(Number($('states').value));$('direction').onchange=()=>{direction=Number($('direction').value);draw();};$('prev').onclick=()=>{stop();const s=meta.states[selected];if(s){frame=(frame+s.frames-1)%s.frames;draw();}};$('next').onclick=()=>{stop();const s=meta.states[selected];if(s){frame=(frame+1)%s.frames;draw();}};$('play').onclick=()=>{if(playing){stop();return;}playing=true;$('play').textContent='Pause';tick();};$('copy').onclick=()=>{if(meta.states[selected])vscode.postMessage({action:'copy',view:${jsData(nonce)},state:meta.states[selected].name});};$('usages').onclick=()=>{if(meta.states[selected])vscode.postMessage({action:'usages',view:${jsData(nonce)},state:meta.states[selected].name});};image.onload=draw;image.onerror=()=>{$('details').textContent='PNG preview failed';};image.src='data:image/png;base64,${b64}';filter();select(selected);</script></body></html>`;}
// Keep inspector density separate from the DMI viewer, which benefits from larger controls.
const INSPECTOR_CSS = `
body.inspector{padding:10px 12px;line-height:1.35}
.inspector .eyebrow{font-size:10px;letter-spacing:.7px;margin:0 0 3px}
.inspector h1{font-size:17px;line-height:1.25;margin:0 0 2px}
.inspector .type-path{overflow-wrap:anywhere;font-family:var(--vscode-editor-font-family);font-size:11px}
.inspector .overview{display:grid;grid-template-columns:minmax(160px, .75fr) minmax(0,1fr);gap:8px;margin:9px 0 0;align-items:start}
.inspector .box{min-width:0;padding:7px 8px;border-radius:4px}
.inspector .appearance{display:grid;grid-template-columns:64px minmax(0,1fr);gap:7px;align-items:center}
.inspector .appearance .checker{width:64px;height:64px;min-height:0;padding:3px;background-size:12px 12px;overflow:hidden}
.inspector .appearance img{max-width:100%;max-height:58px;width:auto;height:auto}
.inspector .appearance-info{display:grid;gap:4px;min-width:0}
.inspector .appearance-info strong,.inspector summary{font-weight:600;font-size:12px}
.inspector .appearance-info small{font-size:11px;overflow-wrap:anywhere}
.inspector #preview{font-size:11px;padding:3px 5px;text-align:left;overflow-wrap:anywhere;max-width:100%}
.inspector details{min-width:0}
.inspector summary{cursor:pointer;overflow-wrap:anywhere}
.inspector summary:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
.inspector .parent-summary,.inspector .ancestor-list{margin:4px 0 0;font:11px/1.35 var(--vscode-editor-font-family);overflow-wrap:anywhere}
.inspector details[open]+.parent-summary{display:none}
.inspector .ancestor-list{padding-left:14px;list-style-type:none}
.inspector .ancestor-list li{position:relative;padding-left:9px;margin:2px 0}
.inspector .ancestor-list li::before{content:'↳';position:absolute;left:0;color:var(--vscode-descriptionForeground)}
.inspector .variables-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:10px}
.inspector .variables-toolbar h2{font-size:13px;margin:0;white-space:nowrap}
.inspector .var-count{font-size:11px;color:var(--vscode-descriptionForeground)}
.inspector #filter{flex:1 1 160px;min-width:0;width:auto;padding:3px 6px;font-size:12px}
.inspector .resolved{margin-top:5px}
.inspector .resolved col.var-name{width:33%}
.inspector .resolved col.var-source{width:74px}
.inspector .resolved thead th{padding:4px 5px}
.inspector .resolved td{padding:2px 5px;line-height:1.35}
.inspector .resolved td code{font-size:inherit}
.inspector .resolved .group-head th{padding:4px 5px 3px;font-size:11px;line-height:1.35}
.inspector .resolved tbody+tbody .group-head th{border-top-width:4px}
.inspector .resolved .group-label{display:inline;margin:0 5px 0 0;font-size:10px}
.inspector .resolved .group-kind{margin-left:5px}
.inspector .resolved .source-link{padding:1px 0;font-size:11px;line-height:1.35}
.inspector .notice{font-size:10px;line-height:1.35;margin:7px 0 0}
.inspector #no-results{margin:6px 0}
@media(max-width:390px){body.inspector{padding:8px}.inspector .overview{grid-template-columns:minmax(0,1fr);gap:5px}.inspector .resolved col.var-name{width:34%}.inspector .resolved col.var-source{width:66px}.inspector .resolved td,.inspector .resolved thead th,.inspector .resolved .group-head th{padding-left:3px;padding-right:3px}}
`;
function inspectorHtml(nonce,type,chain,vars,preview,hasIcon){
 const groups=groupResolvedVariables(chain,vars);
 const rows=groups.map(group=>`<tbody class="var-group" data-declaring-type="${escapeHtml(group.type)}"><tr class="group-head"><th colspan="3" scope="rowgroup"><span class="group-label">Declared in</span><code>${escapeHtml(group.type)}</code><span class="group-kind">${group.type===type?'Current type':'Inherited'}</span></th></tr>${group.rows.map(({variable:a,index:i})=>`<tr class="var-row" data-search="${escapeHtml([a.name,a.raw,a.type].join(' ').toLowerCase())}"><td><code>${escapeHtml(a.name)}</code>${a.ambiguous?'<br><small>conditional</small>':''}</td><td><code>${escapeHtml(a.raw)}</code></td><td><button class="source-link" data-source="${i}" title="${escapeHtml(a.file+':'+(a.line+1))}" aria-label="Open code for ${escapeHtml(a.name)}">Open code</button></td></tr>`).join('')}</tbody>`).join('');
 const parents=chain.slice(1);
 const inheritance=parents.length?`<details><summary>Inheritance <span class="muted">(${parents.length})</span></summary><ol class="ancestor-list">${parents.map(t=>`<li>${escapeHtml(t)}</li>`).join('')}</ol></details><div class="parent-summary muted">${escapeHtml(parents[0])}</div>`:'<strong>Inheritance</strong><div class="muted">No parent type</div>';
 return `${webHead(nonce,'Object inspector',INSPECTOR_CSS)}<body class="inspector"><div class="eyebrow">SS13 DREAMLENS / OBJECT INSPECTOR</div><h1>${escapeHtml(type.split('/').at(-1))}</h1><div class="type-path muted">${escapeHtml(type)}</div><div class="overview"><section class="box appearance">${preview?`<div class="checker"><img alt="Static sprite preview" src="data:image/png;base64,${preview}"></div>`:'<div class="checker"><small>No sprite</small></div>'}<div class="appearance-info"><strong>Appearance</strong>${hasIcon?'<button id="preview" title="Open DMI preview">Open DMI</button>':'<small>No resolved icon</small>'}</div></section><section class="box">${inheritance}</section></div><div class="variables-toolbar"><h2>Resolved variables</h2><span class="var-count" title="Statically assigned variables, including inherited values">${vars.length}</span><input id="filter" placeholder="Filter variables…" aria-label="Filter name, value or declaring type"></div><table class="resolved"><colgroup><col class="var-name"><col><col class="var-source"></colgroup><thead><tr><th scope="col">Name</th><th scope="col">Value / expression</th><th scope="col">Source</th></tr></thead>${rows}</table><p id="no-results" class="muted"${vars.length?' hidden':''}>No matching variables.</p><div class="notice">Read-only static snapshot. Runtime values, conditional preprocessing and computed expressions may differ.</div><script nonce="${nonce}">const vscode=acquireVsCodeApi();document.querySelectorAll('[data-source]').forEach(b=>b.onclick=()=>vscode.postMessage({action:'source',view:${jsData(nonce)},index:Number(b.dataset.source)}));document.getElementById('preview')?.addEventListener('click',()=>vscode.postMessage({action:'preview',view:${jsData(nonce)}}));document.getElementById('filter').oninput=e=>{const q=e.target.value.trim().toLowerCase();let total=0;document.querySelectorAll('.var-group').forEach(group=>{let count=0;group.querySelectorAll('.var-row').forEach(row=>{row.hidden=!row.dataset.search.includes(q);if(!row.hidden)count++;});group.hidden=count===0;total+=count;});document.getElementById('no-results').hidden=total!==0;};</script></body></html>`;
}
function activate(ctx){const studio=new Studio(ctx);ctx.subscriptions.push(studio);const register=(name,fn)=>ctx.subscriptions.push(vscode.commands.registerCommand(CMD(name),fn));register('rebuildIndex',()=>studio.rebuild());register('selectDme',()=>studio.select(true));register('inspectObject',t=>studio.inspect(t));register('previewSprite',(p,s)=>studio.preview(p?.fsPath||p,s));register('openSource',a=>studio.openSource(a));register('findUsages',(p,s)=>studio.usages(p?.fsPath||p,s));register('browseAssets',()=>studio.quickAssets());register('refreshAssets',()=>studio.tree.refresh());ctx.subscriptions.push(vscode.languages.registerCompletionItemProvider(SELECTOR,{provideCompletionItems:(d,p,t)=>studio.complete(d,p,t)},'"',"'",'/'),vscode.languages.registerHoverProvider(SELECTOR,{provideHover:(d,p)=>studio.hover(d,p)}),vscode.languages.registerDefinitionProvider(SELECTOR,{provideDefinition:(d,p)=>studio.definition(d,p)}),vscode.workspace.onDidOpenTextDocument(d=>void studio.validate(d)),vscode.workspace.onDidCloseTextDocument(d=>studio.diag.delete(d.uri)),vscode.workspace.onDidSaveTextDocument(d=>{if(studio.validDoc(d))studio.schedule(d.uri.fsPath);}),vscode.workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration('ss13studio.diagnostics'))studio.refreshDiagnostics();}));let timer;ctx.subscriptions.push(vscode.workspace.onDidChangeTextDocument(e=>{if(!studio.validDoc(e.document))return;clearTimeout(timer);timer=setTimeout(()=>void studio.validate(e.document),450);}),{dispose:()=>clearTimeout(timer)});void studio.start().catch(e=>studio.fail(String(e)));}
module.exports={activate,deactivate(){},_test:{Studio,Assets,inspectorHtml,spriteHtml}};
