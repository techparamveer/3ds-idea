import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import { nativeTextureSamplePixels, type NativeLayout, type NativePack, type NativePixels } from './native-layout.ts';
import { decodeNativePng } from './native-png.ts';

// The renderer uses parameter properties and extensionless imports, which
// --experimental-strip-types cannot load. Transpile src/ modules for this file.
register('data:text/javascript,'+encodeURIComponent(`
import { createRequire } from 'node:module';import { readFile } from 'node:fs/promises';
const ts=createRequire(${JSON.stringify(import.meta.url)})('typescript');
export async function resolve(specifier,context,next){
 try{return await next(specifier,context);}catch(error){if(specifier.startsWith('.')&&!/\\.[cm]?[jt]s$/.test(specifier))return next(specifier+'.ts',context);throw error;}
}
export async function load(url,context,next){
 if(!url.startsWith('file:')||!url.endsWith('.ts')||!url.includes('/src/'))return next(url,context);
 const source=ts.transpileModule(await readFile(new URL(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return {format:'module',source,shortCircuit:true};
}`));

/** Deterministic straight-RGBA stand-in for Canvas 2D. Real Canvas exactness of
 * opaque 1:1 copies is checked by browser LCD captures; this checks the
 * renderer's own readback bookkeeping against the per-pane readback path. */
type M={a:number;b:number;c:number;d:number;e:number;f:number};
const mul=(m:M,n:M):M=>({a:m.a*n.a+m.c*n.b,b:m.b*n.a+m.d*n.b,c:m.a*n.c+m.c*n.d,d:m.b*n.c+m.d*n.d,e:m.a*n.e+m.c*n.f+m.e,f:m.b*n.e+m.d*n.f+m.f});
class FakeImageData{data:Uint8ClampedArray;width:number;height:number;constructor(width:number,height:number){this.width=width;this.height=height;this.data=new Uint8ClampedArray(width*height*4);}}
class FakeCanvas{
 private w=0;private h=0;ctx?:FakeContext;data=new Uint8ClampedArray(0);
 get width(){return this.w;}set width(v){this.w=v;this.data=new Uint8ClampedArray(this.w*this.h*4);}
 get height(){return this.h;}set height(v){this.h=v;this.data=new Uint8ClampedArray(this.w*this.h*4);}
 getContext(){return this.ctx??=new FakeContext(this);}
}
class FakeContext{
 m:M={a:1,b:0,c:0,d:1,e:0,f:0};globalAlpha=1;globalCompositeOperation='source-over';imageSmoothingEnabled=true;
 private stack:{m:M;globalAlpha:number;globalCompositeOperation:string}[]=[];
 reads=0;readArea=0;canvas:FakeCanvas;
 constructor(canvas:FakeCanvas){this.canvas=canvas;}
 save(){this.stack.push({m:this.m,globalAlpha:this.globalAlpha,globalCompositeOperation:this.globalCompositeOperation});}
 restore(){const s=this.stack.pop();if(s)Object.assign(this,s);}
 getTransform(){return {...this.m};}
 setTransform(m:M){this.m={...m};}resetTransform(){this.m={a:1,b:0,c:0,d:1,e:0,f:0};}
 translate(x:number,y:number){this.m=mul(this.m,{a:1,b:0,c:0,d:1,e:x,f:y});}
 scale(x:number,y:number){this.m=mul(this.m,{a:x,b:0,c:0,d:y,e:0,f:0});}
 rotate(r:number){const c=Math.cos(r),s=Math.sin(r);this.m=mul(this.m,{a:c,b:s,c:-s,d:c,e:0,f:0});}
 beginPath(){}rect(){}clip(){}
 clearRect(){this.canvas.data.fill(0);}
 createImageData(w:number,h:number){return new FakeImageData(w,h);}
 getImageData(x:number,y:number,w:number,h:number){
  this.reads++;this.readArea+=w*h;const out=new FakeImageData(w,h),W=this.canvas.width;
  for(let row=0;row<h;row++)for(let col=0;col<w;col++){const sx=x+col,sy=y+row;if(sx<0||sy<0||sx>=W||sy>=this.canvas.height)continue;out.data.set(this.canvas.data.subarray((sy*W+sx)*4,(sy*W+sx)*4+4),(row*w+col)*4);}
  return out;
 }
 putImageData(image:FakeImageData,x:number,y:number){
  const W=this.canvas.width;
  for(let row=0;row<image.height;row++)for(let col=0;col<image.width;col++){const dx=x+col,dy=y+row;if(dx<0||dy<0||dx>=W||dy>=this.canvas.height)continue;this.canvas.data.set(image.data.subarray((row*image.width+col)*4,(row*image.width+col)*4+4),(dy*W+dx)*4);}
 }
 drawImage(source:FakeCanvas,...args:number[]){
  let [sx,sy,sw,sh,dx,dy,dw,dh]=args.length===2?[0,0,source.width,source.height,args[0],args[1],source.width,source.height]:args.length===4?[0,0,source.width,source.height,...args]:args;
  const m=this.m,det=m.a*m.d-m.b*m.c;if(!det||!dw||!dh)return;
  const xs=[dx,dx+dw].flatMap(x=>[dy,dy+dh].map(y=>m.a*x+m.c*y+m.e)),ys=[dx,dx+dw].flatMap(x=>[dy,dy+dh].map(y=>m.b*x+m.d*y+m.f));
  const W=this.canvas.width,H=this.canvas.height,data=this.canvas.data;
  for(let py=Math.max(0,Math.floor(Math.min(...ys)));py<Math.min(H,Math.ceil(Math.max(...ys)));py++)for(let px=Math.max(0,Math.floor(Math.min(...xs)));px<Math.min(W,Math.ceil(Math.max(...xs)));px++){
   const rx=px+.5-m.e,ry=py+.5-m.f,lx=(m.d*rx-m.c*ry)/det,ly=(-m.b*rx+m.a*ry)/det;
   if(lx<Math.min(dx,dx+dw)||lx>=Math.max(dx,dx+dw)||ly<Math.min(dy,dy+dh)||ly>=Math.max(dy,dy+dh))continue;
   const tx=Math.floor(sx+(lx-dx)/dw*sw),ty=Math.floor(sy+(ly-dy)/dh*sh);if(tx<0||ty<0||tx>=source.width||ty>=source.height)continue;
   const s=(ty*source.width+tx)*4,d=(py*W+px)*4,a=source.data[s+3]/255*this.globalAlpha;
   if(this.globalCompositeOperation==='copy'){data.set(source.data.subarray(s,s+4),d);continue;}
   for(let c=0;c<3;c++)data[d+c]=source.data[s+c]*a+data[d+c]*(1-a);
   data[d+3]=(a+data[d+3]/255*(1-a))*255;
  }
 }
}
Object.assign(globalThis,{ImageData:FakeImageData,document:{createElement:()=>new FakeCanvas()}});
const { NativeLayoutRenderer } = await import('./native-renderer.ts');

const root=new URL('../../public/os/firmware/10.7.0-32E/',import.meta.url);
async function loadPack(file:string){
 const pack=JSON.parse(readFileSync(new URL('packs/health-and-safety/'+file,root),'utf8')) as NativePack&{textures:Record<string,{url:string;width:number;height:number;picaFormat?:number}>};
 const textures=new Map<string,NativePixels>();
 for(const layout of Object.values(pack.layouts) as NativeLayout[])for(const name of layout.textures){const record=pack.textures[name];if(!record||textures.has(name))continue;
  textures.set(name,nativeTextureSamplePixels(await decodeNativePng(new Uint8Array(readFileSync(new URL(record.url,root))),record),record.picaFormat));}
 for(const animation of Object.values(pack.animations))for(const name of animation.textures??[]){const record=pack.textures[name];if(!record||textures.has(name))continue;
  textures.set(name,nativeTextureSamplePixels(await decodeNativePng(new Uint8Array(readFileSync(new URL(record.url,root))),record),record.picaFormat));}
 return {pack,textures};
}
const bg=await loadPack('bg.json'),slide=await loadPack('slidebar.json');
const renderer=()=>new NativeLayoutRenderer({'health-bg':bg.pack,'health-slidebar':slide.pack},{'health-bg':new Map(bg.textures),'health-slidebar':new Map(slide.textures)},new Map());
function lcd(width:number,height:number,canvas=new FakeCanvas()){canvas.width=width;canvas.height=height;canvas.data=new Uint8ClampedArray(width*height*4);for(let i=0;i<canvas.data.length;i+=4){canvas.data[i]=(i/4)%251;canvas.data[i+1]=(i/4)%113;canvas.data[i+2]=97;canvas.data[i+3]=255;}return canvas;}
// A shared draw passes the renderer and target it keeps across frames, as on
// screen; the target is refilled with the same pattern before each draw.
function draw(layout:'Bg_U_00'|'SlideBar',options:Record<string,unknown>,shared:boolean,native=renderer(),target?:FakeCanvas){
 const canvas=layout==='Bg_U_00'?lcd(400,240,target):lcd(320,240,target),ctx=canvas.getContext();const reads=ctx.reads,readArea=ctx.readArea;
 const ok=native.draw(ctx as unknown as CanvasRenderingContext2D,layout==='Bg_U_00'?'health-bg':'health-slidebar',layout,{...options,...(shared?{shareProjectedReadback:true}:{})});
 assert.ok(ok,native.diagnostics.join('\n'));
 return {data:canvas.data,reads:ctx.reads-reads,readArea:ctx.readArea-readArea,canvasArea:canvas.width*canvas.height};
}
function assertSameBytes(actual:Uint8ClampedArray,expected:Uint8ClampedArray,label:string){
 assert.equal(actual.length,expected.length,label);
 const at=actual.findIndex((value,i)=>value!==expected[i]);
 assert.equal(at,-1,`${label}: first byte difference at ${at}`);
}

test('Health top loop: one shared readback gives the per-pane readback bytes at every sampled frame', ()=>{
 // One renderer across frames, as on screen: the first draw learns the region.
 const shared=renderer(),target=new FakeCanvas();
 for(const [index,frame] of [0,18,97,250,431,719].entries()){
  const options={bindings:[{name:'Bg_U_00_TopLoop',frame}],overrides:{TextBoxTitle_00:{visible:false}}};
  const before=draw('Bg_U_00',options,false),after=draw('Bg_U_00',options,true,shared,target);
  assertSameBytes(after.data,before.data,`TopLoop frame ${frame}`);
  assert.ok(before.reads>=15,`per-pane path read ${before.reads} times`);
  assert.ok(after.reads<before.reads,`frame ${frame}: shared path read ${after.reads} times`);
 }
 // Once the loop has been seen, every frame takes exactly one readback.
 for(const frame of [0,18,97,250,431,719]){
  const options={bindings:[{name:'Bg_U_00_TopLoop',frame}],overrides:{TextBoxTitle_00:{visible:false}}};
  const before=draw('Bg_U_00',options,false),after=draw('Bg_U_00',options,true,shared,target);
  assertSameBytes(after.data,before.data,`TopLoop frame ${frame}, second pass`);
  assert.equal(after.reads,1,`frame ${frame}: second pass read ${after.reads} times`);
 }
});

test('Health slide bar: integer and fractional thumb phases match with one small readback', ()=>{
 const shared=renderer(),target=new FakeCanvas();let warm=false;
 const sizes={SBBaseWndw:{size:[16,176]},SBBaseLine_00:{size:[8,152],visible:true},B_Groove_00:{size:[16,176]}};
 for(const thumbY of [0,-8,-8.25,-8.5,-31.75,-64.4375]){
  for(const selectFrame of [0,1])for(const center of [[300.5,120.25],[300,120]]){
   const options={pictureSampling:'lcd',center,bindings:[{name:'SlideBar_Select',frame:selectFrame}],overrides:{...sizes,B_Slide_00:{size:[24,22],translation:[0,thumbY,0]},N_Slide_00:{visible:true,translation:[0,thumbY,0]}}};
   const before=draw('SlideBar',options,false),after=draw('SlideBar',options,true,shared,target);
   assertSameBytes(after.data,before.data,`thumb ${thumbY} select ${selectFrame} centre ${center}`);
   assert.ok(after.reads<=Math.max(1,before.reads),`thumb ${thumbY}: ${after.reads} vs ${before.reads} reads`);
   // Once the region is learned, a draw reads only the bar's neighbourhood.
   if(warm)assert.ok(after.readArea<=after.canvasArea/8*after.reads,`thumb ${thumbY}: read ${after.readArea} of ${after.canvasArea} pixels`);
   warm||=before.reads>0;
  }
 }
});

test('a fractional clip keeps the per-pane readback', ()=>{
 const options={clip:[0,0,200.5,240],bindings:[{name:'Bg_U_00_TopLoop',frame:97}],overrides:{TextBoxTitle_00:{visible:false}}};
 const before=draw('Bg_U_00',options,false),after=draw('Bg_U_00',options,true);
 assert.equal(after.reads,before.reads);
 assertSameBytes(after.data,before.data,'fractional clip');
});
