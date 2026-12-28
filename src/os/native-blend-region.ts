import type { NativeMaterial } from './native-layout';

/** Uncommon native blend over the device pixels a transformed pane can cover.
 * Scalar form of blendNativePixel (native-layout.ts): the same factors, the
 * same float operations in the same order, the same clamp and byte packing.
 * Only the visible RGB is written; the alpha byte becomes 255 for covered
 * pixels, as the renderer's full-canvas loop did. */
type Blend=NonNullable<NativeMaterial['colorBlend']>;
type Affine={readonly a:number;readonly b:number;readonly c:number;readonly d:number;readonly e:number;readonly f:number};
export type NativeBlendBounds={x:number;y:number;width:number;height:number};

/** Device-pixel rectangle that contains every pixel whose centre maps inside
 * [x,y,w,h] through `m`, plus one pixel of margin, clamped to the target.
 * Non-finite geometry returns the whole target, as the per-pixel test decides. */
export function nativeBlendBounds(m:Affine,x:number,y:number,w:number,h:number,targetWidth:number,targetHeight:number):NativeBlendBounds|null{
 let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
 for(let corner=0;corner<4;corner++){
  const cx=corner&1?x+w:x,cy=corner&2?y+h:y,px=m.a*cx+m.c*cy+m.e,py=m.b*cx+m.d*cy+m.f;
  if(px<minX)minX=px;if(px>maxX)maxX=px;if(py<minY)minY=py;if(py>maxY)maxY=py;
 }
 if(![minX,minY,maxX,maxY].every(Number.isFinite))return targetWidth>0&&targetHeight>0?{x:0,y:0,width:targetWidth,height:targetHeight}:null;
 const left=Math.max(0,Math.floor(minX-.5)-1),top=Math.max(0,Math.floor(minY-.5)-1);
 const right=Math.min(targetWidth,Math.ceil(maxX+.5)+1),bottom=Math.min(targetHeight,Math.ceil(maxY+.5)+1);
 return right>left&&bottom>top?{x:left,y:top,width:right-left,height:bottom-top}:null;
}

// CLYT's compact enums are role-specific: source 2/3 use destination RGB;
// destination 2/3 use source RGB. They are not the PICA register enum.
function factor(kind:number,other:number,sourceAlpha:number,destinationAlpha:number):number{
 switch(kind){case 0:return 0;case 1:return 1;case 2:return other;case 3:return 1-other;case 4:return sourceAlpha;case 5:return 1-sourceAlpha;case 6:return destinationAlpha;case 7:return 1-destinationAlpha;default:throw new Error(`Unsupported native blend factor ${kind}`);}
}
function channel(blend:Blend,source:number,destination:number,sourceAlpha:number,destinationAlpha:number):number{
 if(blend.operation===0)return source;
 const s=source*factor(blend.sourceFactor,destination,sourceAlpha,destinationAlpha),d=destination*factor(blend.destinationFactor,source,sourceAlpha,destinationAlpha);
 if(blend.operation===1)return Math.max(0,Math.min(1,s+d));
 if(blend.operation===2)return Math.max(0,Math.min(1,s-d));
 if(blend.operation===3)return Math.max(0,Math.min(1,d-s));
 throw new Error(`Unsupported native blend operation ${blend.operation}`);
}

/** `source` and `destination` are straight RGBA bytes of `bounds` (row-major,
 * bounds.width wide). Pixels whose centre maps inside [x,y,w,h] are blended in
 * place into `destination`; all others are left untouched. */
export function blendNativeRegion(source:Uint8ClampedArray,destination:Uint8ClampedArray,bounds:NativeBlendBounds,m:Affine,x:number,y:number,w:number,h:number,blend:Blend):void{
 const det=m.a*m.d-m.b*m.c;if(!det)return;
 if(source.length!==bounds.width*bounds.height*4||destination.length!==source.length)throw new Error('Invalid native blend region');
 for(let py=bounds.y;py<bounds.y+bounds.height;py++)for(let px=bounds.x;px<bounds.x+bounds.width;px++){
  const rx=px+.5-m.e,ry=py+.5-m.f,lx=(m.d*rx-m.c*ry)/det,ly=(-m.b*rx+m.a*ry)/det;
  if(lx<x||ly<y||lx>=x+w||ly>=y+h)continue;
  const at=((py-bounds.y)*bounds.width+(px-bounds.x))*4;
  const sa=source[at+3]/255,da=destination[at+3]/255;
  const r=channel(blend,source[at]/255,destination[at]/255,sa,da),g=channel(blend,source[at+1]/255,destination[at+1]/255,sa,da),b=channel(blend,source[at+2]/255,destination[at+2]/255,sa,da);
  destination[at]=r*255;destination[at+1]=g*255;destination[at+2]=b*255;
  // This target is the LCD's visible RGB. Retaining native blend alpha here
  // would attenuate edge RGB again when the screen CanvasTexture is sampled.
  destination[at+3]=255;
 }
}
