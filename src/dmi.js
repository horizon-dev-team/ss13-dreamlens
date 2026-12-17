'use strict';
const zlib = require('node:zlib');
const SIG = Buffer.from([137,80,78,71,13,10,26,10]);
const DIRECTIONS = ['SOUTH','NORTH','EAST','WEST','SOUTHEAST','SOUTHWEST','NORTHEAST','NORTHWEST'];
const MAX_PIXELS = 16_777_216;
function chunks(buf) {
  if (!Buffer.isBuffer(buf) || !buf.subarray(0,8).equals(SIG)) throw new Error('Not a PNG/DMI file');
  const out=[]; let p=8;
  while (p+12<=buf.length) {
    const n=buf.readUInt32BE(p); if(n>buf.length-p-12) throw new Error('Truncated PNG chunk');
    const type=buf.toString('ascii',p+4,p+8); out.push({type,data:buf.subarray(p+8,p+8+n)}); p+=12+n;
    if(type==='IEND') break;
  }
  if(out[0]?.type!=='IHDR'||out[0].data.length!==13) throw new Error('Missing PNG header');
  return out;
}
function description(cs) {
  for(const {type,data} of cs) {
    if(!['tEXt','zTXt','iTXt'].includes(type)) continue;
    const i=data.indexOf(0); if(i<0||data.toString('latin1',0,i)!=='Description') continue;
    if(type==='tEXt') return data.toString('latin1',i+1);
    if(type==='zTXt') {if(data[i+1]!==0) throw new Error('Unsupported PNG text compression');return zlib.inflateSync(data.subarray(i+2),{maxOutputLength:16*1024*1024}).toString('latin1');}
    const langEnd=data.indexOf(0,i+3), translatedEnd=data.indexOf(0,langEnd+1);
    if(langEnd<0||translatedEnd<0) throw new Error('Malformed iTXt');
    const body=data.subarray(translatedEnd+1);
    return (data[i+1]===1?zlib.inflateSync(body,{maxOutputLength:16*1024*1024}):body).toString('utf8');
  }
  return null;
}
function unquote(s){try{return JSON.parse(s);}catch{return s.slice(1,-1).replace(/\\"/g,'"').replace(/\\\\/g,'\\');}}
function parseDmi(buf) {
  const cs=chunks(buf), h=cs[0].data, sheetWidth=h.readUInt32BE(0), sheetHeight=h.readUInt32BE(4);
  if(!sheetWidth||!sheetHeight) throw new Error('Invalid PNG dimensions');
  const desc=description(cs); let width=32,height=32,states=[],current=null;
  if(desc===null) throw new Error('PNG has no DMI Description metadata');
  if(!/#\s*BEGIN DMI/.test(desc)) throw new Error('Missing DMI metadata header');
  for(const line of desc.split(/\r?\n/)) {
    const m=/^\s*([\w]+)\s*=\s*(.*?)\s*$/.exec(line); if(!m)continue;
    const [,k,v]=m;
    if(k==='state') {if(!/^"(?:\\.|[^"\\])*"$/.test(v))throw new Error('Invalid DMI state');current={name:unquote(v),dirs:1,frames:1,delay:[],movement:false,loop:0,rewind:false};states.push(current);}
    else if(k==='width'&&!current)width=Number(v);
    else if(k==='height'&&!current)height=Number(v);
    else if(current&&['dirs','frames','loop'].includes(k))current[k]=Number(v);
    else if(current&&['movement','rewind'].includes(k))current[k]=Number(v)===1;
    else if(current&&k==='delay')current.delay=v.split(',').map(Number);
  }
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||sheetWidth%width||sheetHeight%height)throw new Error('Invalid DMI cell dimensions');
  const columns=sheetWidth/width, rows=sheetHeight/height; let offset=0;
  for(const s of states){if(![1,4,8].includes(s.dirs)||!Number.isSafeInteger(s.frames)||s.frames<1)throw new Error('Invalid DMI state dimensions');s.offset=offset;offset+=s.dirs*s.frames;}
  if(offset>columns*rows)throw new Error('DMI metadata exceeds sprite sheet');
  return {width,height,sheetWidth,sheetHeight,columns,rows,states};
}
function findState(meta,name,movement=false){return meta.states.find(s=>s.name===name&&s.movement===movement)||meta.states.find(s=>s.name===name);}
function cell(meta,state,direction=0,frame=0){const idx=state.offset+Math.max(0,Math.min(state.frames-1,Math.trunc(frame)||0))*state.dirs+Math.max(0,Math.min(state.dirs-1,Math.trunc(direction)||0));return{x:(idx%meta.columns)*meta.width,y:Math.floor(idx/meta.columns)*meta.height,width:meta.width,height:meta.height};}
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
function decodePng(buf){
  const cs=chunks(buf),h=cs[0].data,w=h.readUInt32BE(0),height=h.readUInt32BE(4),depth=h[8],type=h[9],channels={0:1,2:3,3:1,4:2,6:4}[type];
  if(!channels||![1,2,4,8,16].includes(depth)||h[12]!==0||!w||!height||w*height>MAX_PIXELS)throw new Error('Unsupported or oversized PNG preview');
  const rowBytes=Math.ceil(w*channels*depth/8),bpp=Math.max(1,Math.ceil(channels*depth/8));
  const raw=zlib.inflateSync(Buffer.concat(cs.filter(c=>c.type==='IDAT').map(c=>c.data)),{maxOutputLength:(rowBytes+1)*height});
  if(raw.length!==(rowBytes+1)*height)throw new Error('Invalid PNG scanlines');
  const scan=Buffer.alloc(rowBytes*height);
  for(let y=0;y<height;y++){
    const filter=raw[y*(rowBytes+1)];if(filter>4)throw new Error('Invalid PNG filter');
    for(let x=0;x<rowBytes;x++){const i=y*rowBytes+x,a=x>=bpp?scan[i-bpp]:0,b=y?scan[i-rowBytes]:0,c=y&&x>=bpp?scan[i-rowBytes-bpp]:0;scan[i]=(raw[y*(rowBytes+1)+1+x]+(filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):paeth(a,b,c)))&255;}
  }
  const pal=cs.find(c=>c.type==='PLTE')?.data,trns=cs.find(c=>c.type==='tRNS')?.data,rgba=Buffer.alloc(w*height*4),max=2**depth-1;
  const sample=(row,n)=>{if(depth===8)return row[n];if(depth===16)return row.readUInt16BE(n*2);const bit=n*depth;return(row[bit>>3]>>(8-depth-(bit%8)))&max;};
  const scale=v=>Math.round(v*255/max);
  for(let y=0;y<height;y++){const row=scan.subarray(y*rowBytes,(y+1)*rowBytes);for(let x=0;x<w;x++){let k=x*channels,i=(y*w+x)*4,v=sample(row,k),r,g,b,a=255;
    if(type===3){if(!pal||v*3+2>=pal.length)throw new Error('Invalid palette');r=pal[v*3];g=pal[v*3+1];b=pal[v*3+2];a=trns?.[v]??255;}
    else if(type===0||type===4){r=g=b=scale(v);if(type===4)a=scale(sample(row,k+1));else if(trns?.length>=2&&v===trns.readUInt16BE(0))a=0;}
    else{const gv=sample(row,k+1),bv=sample(row,k+2);r=scale(v);g=scale(gv);b=scale(bv);if(type===6)a=scale(sample(row,k+3));else if(trns?.length>=6&&v===trns.readUInt16BE(0)&&gv===trns.readUInt16BE(2)&&bv===trns.readUInt16BE(4))a=0;}
    rgba[i]=r;rgba[i+1]=g;rgba[i+2]=b;rgba[i+3]=a;
  }}return{width:w,height,rgba};
}
const CRC_TABLE=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function pngChunk(type,data){const tag=Buffer.from(type),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);let c=0xffffffff;for(const b of tag)c=CRC_TABLE[(c^b)&255]^(c>>>8);for(const b of data)c=CRC_TABLE[(c^b)&255]^(c>>>8);tail.writeUInt32BE((c^0xffffffff)>>>0);return Buffer.concat([head,tag,data,tail]);}
function encodePng(width,height,rgba){const h=Buffer.alloc(13);h.writeUInt32BE(width);h.writeUInt32BE(height,4);h[8]=8;h[9]=6;const raw=Buffer.alloc(height*(width*4+1));for(let y=0;y<height;y++)rgba.copy(raw,y*(width*4+1)+1,y*width*4,(y+1)*width*4);return Buffer.concat([SIG,pngChunk('IHDR',h),pngChunk('IDAT',zlib.deflateSync(raw)),pngChunk('IEND',Buffer.alloc(0))]);}
function cropPng(decoded,c,scale=1){const w=c.width*scale,h=c.height*scale;if(w*h>MAX_PIXELS||c.x+c.width>decoded.width||c.y+c.height>decoded.height)throw new Error('Invalid preview crop');const rgba=Buffer.alloc(w*h*4);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=((c.y+Math.floor(y/scale))*decoded.width+c.x+Math.floor(x/scale))*4;decoded.rgba.copy(rgba,(y*w+x)*4,i,i+4);}return encodePng(w,h,rgba);}
module.exports={parseDmi,findState,cell,decodePng,encodePng,cropPng,pngChunk,DIRECTIONS};
