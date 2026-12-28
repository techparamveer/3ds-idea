import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { blendNativeRegion, nativeBlendBounds } from './native-blend-region.ts';
import { blendNativePixel, nativeMultiplyBlend, nativeTextureSamplePixels, rasterNativePicture, type NativeLayout, type NativeMaterial, type NativePane, type NativePicture, type NativePixels } from './native-layout.ts';
import { decodeNativePng } from './native-png.ts';

type Blend=NonNullable<NativeMaterial['colorBlend']>;
type Affine={a:number;b:number;c:number;d:number;e:number;f:number};
const W=400,H=240;
const root=new URL('../../public/os/firmware/10.7.0-32E/',import.meta.url);
type Pack={layouts:Record<string,NativeLayout>;textures:Record<string,{url:string;width:number;height:number;picaFormat?:number}>};
const packs=new Map<string,Pack>();
const pack=(name:string)=>{let value=packs.get(name);if(!value){value=JSON.parse(readFileSync(new URL('packs/'+name,root),'utf8')) as Pack;packs.set(name,value);}return value;};
async function layoutTextures(source:Pack,layout:NativeLayout){
 const map=new Map<string,NativePixels>();
 for(const name of layout.textures){const record=source.textures[name];if(!record)continue;
  map.set(name,nativeTextureSamplePixels(await decodeNativePng(new Uint8Array(readFileSync(new URL(record.url,root))),record),record.picaFormat));}
 return map;
}
const findPicture=(panes:NativePane[],material:number):NativePicture|undefined=>{
 for(const pane of panes){if(pane.picture?.material===material)return pane.picture;const child=findPicture(pane.children,material);if(child)return child;}
};
const white=[255,255,255,255];
const pictureFor=(layout:NativeLayout,index:number):NativePicture=>findPicture(layout.roots,index)??{material:index,colors:[white,white,white,white],uvSets:layout.materials[index].textureMaps.map(()=>[0,0,1,0,0,1,1,1])};

/** The renderer's former full-LCD loop, verbatim, with blendNativePixel as the oracle. */
function reference(src:Uint8ClampedArray,dst:Uint8ClampedArray,m:Affine,x:number,y:number,w:number,h:number,blend:Blend){
 const det=m.a*m.d-m.b*m.c;if(!det)return;
 for(let py=0;py<H;py++)for(let px=0;px<W;px++){
  const rx=px+.5-m.e,ry=py+.5-m.f,lx=(m.d*rx-m.c*ry)/det,ly=(-m.b*rx+m.a*ry)/det;
  if(lx<x||ly<y||lx>=x+w||ly>=y+h)continue;
  const at=(py*W+px)*4,a=Array.from(src.subarray(at,at+4),n=>n/255),b=Array.from(dst.subarray(at,at+4),n=>n/255);
  dst.set(blendNativePixel(a,b,blend).map(n=>n*255),at);
  dst[at+3]=255;
 }
}
/** The renderer's new path: read the bounds, blend them, write them back. */
function bounded(src:Uint8ClampedArray,dst:Uint8ClampedArray,m:Affine,x:number,y:number,w:number,h:number,blend:Blend){
 if(!(m.a*m.d-m.b*m.c))return;
 const box=nativeBlendBounds(m,x,y,w,h,W,H);if(!box)return;
 const crop=(data:Uint8ClampedArray)=>{const out=new Uint8ClampedArray(box.width*box.height*4);for(let row=0;row<box.height;row++)out.set(data.subarray(((box.y+row)*W+box.x)*4,((box.y+row)*W+box.x+box.width)*4),row*box.width*4);return out;};
 const s=crop(src),d=crop(dst);
 blendNativeRegion(s,d,box,m,x,y,w,h,blend);
 for(let row=0;row<box.height;row++)dst.set(d.subarray(row*box.width*4,(row+1)*box.width*4),((box.y+row)*W+box.x)*4);
}
/** Tile real raster bytes over the full LCD so every covered pixel has real data. */
function tile(pixels:NativePixels,dx:number,dy:number){
 const out=new Uint8ClampedArray(W*H*4);
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const sx=((x+dx)%pixels.width+pixels.width)%pixels.width,sy=((y+dy)%pixels.height+pixels.height)%pixels.height;out.set(pixels.data.subarray((sy*pixels.width+sx)*4,(sy*pixels.width+sx)*4+4),(y*W+x)*4);}
 return out;
}
/** Byte equality with a compact first-difference report. */
function assertSameBytes(actual:Uint8ClampedArray,expected:Uint8ClampedArray,label:string){
 assert.equal(actual.length,expected.length,label);
 const at=actual.findIndex((value,i)=>value!==expected[i]);
 assert.equal(at,-1,`${label}: first byte difference at ${at} (pixel ${Math.floor(at/4)}): ${actual[at]} vs ${expected[at]}`);
}
const rotate=(deg:number,s:number,e:number,f:number):Affine=>{const r=deg*Math.PI/180;return {a:s*Math.cos(r),b:s*Math.sin(r),c:-s*Math.sin(r),d:s*Math.cos(r),e,f};};
const transforms:[string,Affine,[number,number,number,number]][]=[
 ['integer',{a:1,b:0,c:0,d:1,e:200,f:120},[-50,-50,100,100]],
 ['fractional phase',{a:1,b:0,c:0,d:1,e:200.375,f:119.8125},[-50,-50,100,100]],
 ['close shrink',{a:.8125,b:0,c:0,d:.8125,e:201.3,f:118.7},[-90.5,-40.25,181,80.5]],
 ['grow past the LCD',{a:1.75,b:0,c:0,d:1.75,e:200,f:120},[-160,-90,320,180]],
 ['partly off the left/top edge',{a:1,b:0,c:0,d:1,e:12.5,f:-7.25},[-40,-20,90,60]],
 ['rotated',rotate(17,1.1,203.4,121.6),[-60,-30,120,60]],
 ['mirrored',{a:-1,b:0,c:0,d:1,e:150.5,f:60},[-30,-30,60,60]],
 ['sheared',{a:1,b:.2,c:-.35,d:1,e:180,f:100},[-40,-25,80,50]],
 ['off screen',{a:1,b:0,c:0,d:1,e:900,f:-500},[-10,-10,20,20]],
 ['singular',{a:0,b:0,c:0,d:1,e:0,f:0},[0,0,10,10]],
];

const uncommon=(blend:NativeMaterial['colorBlend'])=>!!blend&&blend.operation!==0&&!(blend.operation===1&&blend.sourceFactor===4&&blend.destinationFactor===5);
const cases:[string,string,number][]=[
 ['home/launcher.json','LncBase_U_00',19],            // CameraBaseS_00, Add(Zero, 1-As)
 ['home/launcher.json','LncIconPickUp_00',3],         // P_Btn_01, Add(As, One)
 ['home/launcher.json','LncIconPickUp_00',5],         // P_Btn_11, two textures
 ['home/launcher.json','LncIconFolder_00',11],        // W_PrizeBlank_00C, Add(One, One)
 ['home/launcher.json','LncBase_D_01',9],             // P_PetitShdw_00, multiply (dst RGB)
 ['home/launcher.json','LncBlln_00',3],               // P_BllnShdwL_00, multiply (src RGB)
 ['home/dialog_happy.json','DlgHappy_D_00',8],        // P_Star_00
];

test('bounded uncommon blend is byte-identical to the full-LCD loop on real decoded materials', async()=>{
 const background=pack('home/launcher.json').layouts.LncBase_U_00;
 const bgTextures=await layoutTextures(pack('home/launcher.json'),background);
 // A real opaque upper LCD and a real translucent one as destinations.
 const bgPicture=pictureFor(background,0);
 const opaque=rasterNativePicture(background,bgPicture,96,64,bgTextures,1);
 for(let i=3;i<opaque.data.length;i+=4)opaque.data[i]=255;
 const translucent=rasterNativePicture(background,pictureFor(background,19),64,48,bgTextures,.6);
 let compared=0;
 for(const [file,name,index] of cases){
  const source=pack(file),layout=source.layouts[name],material=layout.materials[index];
  assert.ok(uncommon(material.colorBlend),`${name}/${material.name} is an uncommon blend`);
  const picture=pictureFor(layout,index);
  const textures=await layoutTextures(source,layout);
  for(const alpha of [1,.375]){
   const raster=rasterNativePicture(layout,picture,72,56,textures,alpha,material);
   const src=tile(raster,alpha===1?0:13,alpha===1?0:7);
   for(const [label,m,[x,y,w,h]] of transforms)for(const dst0 of [tile(opaque,3,5),tile(translucent,-11,2)]){
    const before=dst0.slice(),after=dst0.slice();
    reference(src,before,m,x,y,w,h,material.colorBlend!);
    bounded(src,after,m,x,y,w,h,material.colorBlend!);
    assertSameBytes(after,before,`${name}/${material.name} alpha ${alpha} ${label}`);
    compared++;
   }
  }
 }
 assert.equal(compared,cases.length*2*transforms.length*2);
});

test('every real uncommon blend configuration matches the oracle', ()=>{
 const seen=new Map<string,Blend>();
 for(const file of ['home/launcher.json','home/dialog_happy.json','home/news.json','home/petit.json'])for(const layout of Object.values(pack(file).layouts))for(const material of layout.materials)
  if(uncommon(material.colorBlend))seen.set(JSON.stringify(material.colorBlend),material.colorBlend!);
 assert.ok(seen.size>=4);
 // Every byte pair at a coarse grid, including alpha endpoints.
 const values=[0,1,2,63,127,128,129,191,254,255],n=values.length**2;
 const src=new Uint8ClampedArray(W*H*4),dst=new Uint8ClampedArray(W*H*4);
 for(let i=0;i<W*H;i++){const j=i%(n*n);src.set([values[j%10],values[Math.floor(j/10)%10],values[(j*7)%10],values[Math.floor(j/100)%10]],i*4);dst.set([values[(j*3)%10],values[Math.floor(j/10)%10],values[j%10],values[(j*9)%10]],i*4);}
 for(const blend of [...seen.values(),{operation:2,sourceFactor:2,destinationFactor:7} as Blend,{operation:3,sourceFactor:3,destinationFactor:6} as Blend,{operation:0,sourceFactor:0,destinationFactor:0} as Blend]){
  const m={a:1,b:0,c:0,d:1,e:0,f:0},before=dst.slice(),after=dst.slice();
  reference(src,before,m,0,0,W,H,blend);bounded(src,after,m,0,0,W,H,blend);
  assertSameBytes(after,before,JSON.stringify(blend));
 }
 assert.ok([...seen.values()].some(nativeMultiplyBlend));
});

test('unsupported blend factors and operations still fail explicitly', ()=>{
 const src=new Uint8ClampedArray(W*H*4).fill(128),m={a:1,b:0,c:0,d:1,e:0,f:0};
 for(const blend of [{operation:1,sourceFactor:9,destinationFactor:5},{operation:1,sourceFactor:4,destinationFactor:8},{operation:4,sourceFactor:4,destinationFactor:5}] as Blend[]){
  let expected:unknown;try{reference(src,src.slice(),m,10,10,5,5,blend);}catch(error){expected=error;}
  assert.ok(expected instanceof Error);
  assert.throws(()=>bounded(src,src.slice(),m,10,10,5,5,blend),{message:expected.message});
 }
 // No covered pixel: neither path evaluates the blend.
 assert.doesNotThrow(()=>bounded(src,src.slice(),m,900,900,5,5,{operation:4,sourceFactor:0,destinationFactor:0}));
});
