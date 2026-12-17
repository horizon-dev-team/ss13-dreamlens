'use strict';
const fs=require('node:fs');const path=require('node:path');
// Static subset, intentionally not a DM compiler. Preserve columns and line numbers.
function stripComments(text){let out='',quote='',block=false,line=false;for(let i=0;i<text.length;i++){const c=text[i],n=text[i+1];if(c==='\n'){line=false;out+=c;continue;}if(line){out+=' ';continue;}if(block){if(c==='*'&&n==='/'){out+='  ';i++;block=false;}else out+=' ';continue;}if(quote){out+=c;if(c==='\\'&&n!==undefined){out+=n;i++;}else if(c===quote)quote='';continue;}if(c==='/'&&n==='/'){out+='  ';i++;line=true;}else if(c==='/'&&n==='*'){out+='  ';i++;block=true;}else{out+=c;if(c==='"'||c==="'")quote=c;}}return out;}
const ID='[A-Za-z_][A-Za-z0-9_]*',PATH=new RegExp(`^/?${ID}(?:/${ID})*$`);
const CORE_PARENT={'/atom':'/datum','/atom/movable':'/atom','/obj':'/atom/movable','/mob':'/atom/movable','/turf':'/atom','/area':'/atom','/datum':null,'/world':null,'/client':null,'/list':null};
function implicitParent(type){if(Object.hasOwn(CORE_PARENT,type))return CORE_PARENT[type];const i=type.lastIndexOf('/');return i>0?type.slice(0,i):'/datum';}
function scalar(raw){raw=raw.trim().replace(/;\s*$/,'');if(/^'(?:\\.|[^'\\])*'$/.test(raw))return{kind:'resource',value:raw.slice(1,-1).replace(/\\'/g,"'")};if(/^"(?:\\.|[^"\\])*"$/.test(raw)&&!/(?<!\\)\[/.test(raw))return{kind:'string',value:raw.slice(1,-1).replace(/\\(["\\\[\]])/g,'$1')};if(/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw))return{kind:'number',value:Number(raw)};if(raw==='TRUE'||raw==='FALSE')return{kind:'boolean',value:raw==='TRUE'};if(raw==='null')return{kind:'null',value:null};if(raw.startsWith('/')&&PATH.test(raw))return{kind:'type',value:raw};return{kind:'expression',value:raw};}
function parseDM(text,file=''){
  const lines=stripComments(text).split(/\r?\n/),stack=[],types=[],assignments=[],contexts=[];let conditional=0,continuation=0;
  const indentOf=s=>{let n=0;for(const c of s){if(c===' ')n++;else if(c==='\t')n+=4-(n%4);else break;}return n;};
  const typeScope=()=>[...stack].reverse().find(x=>x.kind==='type');
  for(let line=0;line<lines.length;line++){
    const source=lines[line],s=source.trim(),indent=indentOf(source),column=source.search(/\S/);
    if(!s){contexts[line]=typeScope()?.type;continue;}
    if(s.startsWith('#')){if(/^#\s*(if|ifdef|ifndef)\b/.test(s))conditional++;else if(/^#\s*endif\b/.test(s))conditional=Math.max(0,conditional-1);contexts[line]=typeScope()?.type;continue;}
    // Multiline list/function expressions: ignore continuation lines rather than treating them as type scopes.
    if(continuation>0){contexts[line]=typeScope()?.type;continuation=Math.max(0,continuation+parenDelta(s));continue;}
    while(stack.length&&stack.at(-1).indent>=indent)stack.pop();
    const parent=typeScope(), blocked=stack.some(x=>x.kind==='proc'||x.kind==='other');
    contexts[line]=parent?.type;
    if(blocked){continue;}
    // Explicit proc/verb or implicit procedure, including absolute path declarations.
    if(/^(?:\/?[\w/]+)\s*\(/.test(s)||/^(?:proc|verb)\s*$/.test(s)){
      const absolute=/^(\/[\w/]+)\s*\(/.exec(s);let owner=parent?.type;
      if(absolute){let p=absolute[1].split('/');p.pop();if(['proc','verb'].includes(p.at(-1)))p.pop();owner=p.join('/')||undefined;}
      if(owner)contexts[line]=owner;stack.push({kind:'proc',indent,type:owner});continue;
    }
    const assign=/^((?:var\/)?[\w/]+)\s*=\s*(.*)$/.exec(s);
    if(assign&&parent){const name=assign[1].split('/').at(-1),raw=assign[2],eq=source.indexOf('=',column),valueColumn=eq+1+(source.slice(eq+1).match(/^\s*/)?.[0].length||0);const a={type:parent.type,name,raw,parsed:scalar(raw),file,line,column:valueColumn,endColumn:source.trimEnd().length,conditional:conditional>0||parent.conditional};assignments.push(a);continuation=Math.max(0,parenDelta(raw));continue;}
    // Uninitialized explicit vars: informative only, do not erase inherited values.
    if(/^var(?:\/|$)/.test(s)){if(s==='var'||s==='var/list')stack.push({kind:'other',indent});continue;}
    if(PATH.test(s)&&!['else','return','break','continue','proc','verb','var'].includes(s)){
      if(!s.startsWith('/')&&!parent)continue;
      if(/\/(proc|verb|var)(\/|$)/.test(s)){stack.push({kind:'other',indent});continue;}
      const type=s.startsWith('/')?s:parent.type+'/'+s;
      const t={type,file,line,column,conditional:conditional>0||!!parent?.conditional};types.push(t);stack.push({kind:'type',indent,type,conditional:t.conditional});contexts[line]=type;continue;
    }
    if(parent&&/^(if|else|for|while|switch|spawn|try|catch)\b/.test(s))stack.push({kind:'other',indent});
  }
  return{file,types,assignments,contexts};
}
function parenDelta(s){let q='',d=0;for(let i=0;i<s.length;i++){const c=s[i];if(q){if(c==='\\')i++;else if(c===q)q='';}else if(c==='"'||c==="'")q=c;else if(c==='('||c==='['||c==='{')d++;else if(c===')'||c===']'||c==='}')d--;}return d;}
function includes(text){const out=[];for(const l of stripComments(text).split(/\r?\n/)){const m=/^\s*#\s*include\s+["']([^"']+)["']/.exec(l);if(m)out.push(m[1].replace(/\\/g,'/'));}return out;}
function inside(root,target){const rel=path.relative(root,target);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
function resourcePath(root,relative){if(typeof relative!=='string'||path.isAbsolute(relative)||/^[A-Za-z]:/.test(relative))return null;const p=path.resolve(root,relative.replace(/\\/g,'/'));return inside(root,p)?p:null;}
function collectProject(dme){const root=path.dirname(dme),visited=new Set(),records=[],missing=[],skipped=[];function visit(file){if(visited.has(file))return;visited.add(file);if(!inside(root,file)){skipped.push(file);return;}let text;try{text=fs.readFileSync(file,'utf8');}catch{missing.push(file);return;}if(/\.dm$/i.test(file)){const record=parseDM(text,file);record.includes=includes(text);records.push(record);}for(const inc of includes(text)){if(!/\.(dm|dme)$/i.test(inc))continue;let target=path.resolve(path.dirname(file),inc);if(!fs.existsSync(target))target=path.resolve(root,inc);visit(target);}}visit(dme);return{root,records,missing,skipped,files:[...visited]};}
class ObjectIndex{
  constructor(records=[]){this.files=new Map(records.map(r=>[r.file,r]));this.rebuild();}
  rebuild(){this.types=new Map();for(const r of this.files.values()){for(const t of r.types){const n=this.ensure(t.type);n.definitions.push(t);}for(const a of r.assignments){const n=this.ensure(a.type);if(!n.vars.has(a.name))n.vars.set(a.name,[]);n.vars.get(a.name).push(a);}}}
  ensure(type){if(!this.types.has(type))this.types.set(type,{type,definitions:[],vars:new Map()});return this.types.get(type);}
  replace(record){this.files.set(record.file,record);this.rebuild();}
  remove(file){this.files.delete(file);this.rebuild();}
  local(type,name,overlay){let entries=this.types.get(type)?.vars.get(name)||[];if(overlay){entries=entries.filter(a=>a.file!==overlay.file);entries=[...entries,...overlay.assignments.filter(a=>a.type===type&&a.name===name)];}if(!entries.length)return null;const a=entries.at(-1);const ambiguous=entries.some(e=>e.conditional);return {...a,ambiguous};}
  parent(type,overlay){const p=this.local(type,'parent_type',overlay);if(p){if(p.ambiguous||p.parsed.kind!=='type')return{type:null,uncertain:true};return{type:p.parsed.value,uncertain:false};}return{type:implicitParent(type),uncertain:false};}
  resolve(type,name,overlay){const seen=new Set();while(type&&!seen.has(type)){seen.add(type);const a=this.local(type,name,overlay);if(a)return a;const p=this.parent(type,overlay);if(p.uncertain)return null;type=p.type;}return null;}
  chain(type,overlay){const out=[],seen=new Set();while(type&&!seen.has(type)){seen.add(type);out.push(type);type=this.parent(type,overlay).type;}return out;}
  allVars(type,overlay){const result=new Map();for(const t of this.chain(type,overlay)){const keys=new Set(this.types.get(t)?.vars.keys()||[]);for(const a of overlay?.assignments||[])if(a.type===t)keys.add(a.name);for(const k of keys)if(!result.has(k)){const v=this.local(t,k,overlay);if(v)result.set(k,v);}}return result;}
  usages(relative,state){const out=[];for(const t of this.types.keys()){const i=this.resolve(t,'icon');if(!i||i.ambiguous||i.parsed.kind!=='resource'||normalize(i.parsed.value)!==normalize(relative))continue;const s=this.resolve(t,'icon_state');if(state!==undefined&&(!s||s.ambiguous||s.parsed.kind!=='string'||s.parsed.value!==state))continue;out.push({type:t,source:this.types.get(t).definitions.at(-1)||s||i,inherited:!!s&&s.type!==t});}return out;}
}
function normalize(p){return p.replace(/\\/g,'/');}
function stringContext(line,column){const before=line.slice(0,column);const m=/\b(icon_state|icon|sound|[\w]+)\s*=\s*(['"])((?:\\.|[^'"\\])*)$/.exec(before);if(!m)return null;const quote=m[2],start=column-m[3].length;let end=column;while(end<line.length&&line[end]!==quote){if(line[end]==='\\')end++;end++;}return{name:m[1],quote,prefix:m[3],start,end};}
module.exports={stripComments,scalar,parseDM,includes,collectProject,ObjectIndex,implicitParent,resourcePath,inside,stringContext,normalize};
