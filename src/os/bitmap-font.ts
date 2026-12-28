import { assetUrl } from './asset-url.ts';
/** Bitmap glyphs keep the CFNT bearings and advances instead of tracing to WOFF. */
export type Glyph = { sheet: number; sourceSheet?:number; x: number; y: number; width: number; height: number; left: number; advance: number };
export type FontManifest = {
  schema: 1;
  sourceSha256: string;
  height: number;
  width?: number;
  baseline: number;
  ascent?: number;
  lineFeed?: number;
  colorMode?: 'alpha' | 'luminance-alpha';
  sheets: string[];
  glyphs: Record<string, Glyph>;
  fallback: Glyph | null;
};

export type NativeCursorAdvance={index:number;advance:number};
export type NativeTextScaleSpan={start:number;end:number;scale:number};
/** Fixed character pitch: each glyph in the span advances `width` and is centred on its own scaled advance. */
export type NativeTextFixedWidthSpan={start:number;end:number;width:number};
export type NativeGlyphQuad={glyph:Glyph;x:number;y:number;width:number;height:number;right?:number;bottom?:number};
/** Camera `code.bin` setter `0x1cdb2c` stores writer flags at pane writer `+0x5c`
 * (`str` at `0x1cdbd0`). Line alignment 1, 2 and 3 are explicit left, centre
 * and right (`mov r0,#0` / `#1` at `0x1cdb78` / `#2` at `0x1cdb80`). Every
 * other line-alignment byte uses alignment % 3 (`umull` by `0xaaaaaaab` at
 * pool `0x1cdc48`). Alignment % 3 then sets `0x10` or `0x20`, and
 * `(alignment * 0xab) >> 9` sets `0x100` or `0x200`. Alignment 4 stores
 * `0x111` for line alignment 0, 2, and every other byte except 1 and 3. */
export function nativeTextWriterFlags(alignment:number,lineAlignment:number):number{
  if(!Number.isInteger(alignment)||!Number.isInteger(lineAlignment)||alignment<0||lineAlignment<0||alignment>255||lineAlignment>255)return 0;
  const mod3=(n:number)=>{
    const quot=Number((BigInt(n)*0xaaaaaaabn>>32n)&0xffffffffn)>>>1;
    return (n+((quot-(quot<<2))|0))&0xff;
  };
  const div3=(n:number)=>Math.imul(n,0xab)>>>9;
  let flags=0;
  if(lineAlignment===2)flags=1;
  else if(lineAlignment===3)flags=2;
  else if(lineAlignment!==1){
    const line=mod3(alignment);
    flags=line===1?1:line===2?2:0;
  }
  const horizontal=mod3(alignment);
  if(horizontal===1)flags|=0x10;
  else if(horizontal===2)flags|=0x20;
  const vertical=div3(alignment);
  if(vertical===1)flags|=0x100;
  else if(vertical===2)flags|=0x200;
  return flags>>>0;
}
/** Bounded NW writer flags 0x100 (middle-left) and 0x111 (middle-center):
 * one line, automatic line alignment and no added character spacing. */
function nativeSingleLineGlyphQuads(manifest:FontManifest,value:string,width:number,height:number,size:number[],alignment:3|4,cursorAdvances:readonly NativeCursorAdvance[]=[]):NativeGlyphQuad[]{
  const f=Math.fround,sx=f(size[0]/(manifest.width??manifest.height)),sy=f(size[1]/manifest.height);
  const chars=Array.from(value),glyphs=chars.map(char=>manifest.glyphs[String(char.codePointAt(0))]??manifest.fallback);
  const runWidth=glyphs.reduce((n,g)=>f(n+f((g?.advance??0)*sx)),0);
  const rectHeight=f((manifest.lineFeed??manifest.height)*sy);
  let x=alignment===4?-Math.ceil(f(runWidth*.5)):0;
  const y=f(f(-Math.ceil(f(rectHeight*.5))+f((manifest.ascent??manifest.baseline)*sy))-f(manifest.baseline*sy));
  const quads:NativeGlyphQuad[]=[];
  let utf16=0;
  for(const [index,glyph] of glyphs.entries()){
    for(const control of cursorAdvances)if(control.index===utf16)x=f(x+control.advance);
    utf16+=chars[index].length;
    if(!glyph)continue;
    if(glyph.width){
      const left=f(x+f(glyph.left*sx)),glyphWidth=f(glyph.width*sx),glyphHeight=f(glyph.height*sy),offsetX=alignment===4?width/2:0,offsetY=height/2;
      // The writer emits float32 endpoints before the pane-origin translation.
      // Keep those vertices; screen-space rounding would also affect callers
      // such as Health whose coordinates already include a transform/scroll.
      quads.push({glyph,x:offsetX+left,y:offsetY+y,width:glyphWidth,height:glyphHeight,
        right:offsetX+f(left+glyphWidth),bottom:offsetY+f(y+glyphHeight)});
    }
    x=f(x+f(glyph.advance*sx));
  }
  return quads;
}
export function nativeCenteredGlyphQuads(manifest:FontManifest,value:string,width:number,height:number,size:number[]):NativeGlyphQuad[]{
  return nativeSingleLineGlyphQuads(manifest,value,width,height,size,4);
}
/** Vertically centred NW origin (HOME `0x2ffc90`): `height/2 − ceil(float32(block × 0.5))`.
 * float64 `ceil(blockHeight/2)` jumps a whole pixel when MSBT `fontScale` leaves
 * the measured block one ulp above an integer (Notifications `0.6` → 18.000000715). */
export function nativeCenteredBlockY(height:number, blockHeight:number):number{
  return height/2-Math.ceil(Math.fround(blockHeight*Math.fround(.5)));
}
export function nativeLeftGlyphQuads(manifest:FontManifest,value:string,width:number,height:number,size:number[],cursorAdvances:readonly NativeCursorAdvance[]=[]):NativeGlyphQuad[]{
  return nativeSingleLineGlyphQuads(manifest,value,width,height,size,3,cursorAdvances);
}
/** Top-left text panes use the glyph writer's uncentered origin. */
export function nativeTopLeftGlyphQuads(manifest:FontManifest,value:string,size:number[],spacing=0):NativeGlyphQuad[]{
  const f=Math.fround,sx=f(size[0]/(manifest.width??manifest.height)),sy=f(size[1]/manifest.height);
  let x=0;const quads:NativeGlyphQuad[]=[];
  for(const char of value){
    const glyph=manifest.glyphs[String(char.codePointAt(0))]??manifest.fallback;
    if(glyph?.width){
      const left=f(x+f(glyph.left*sx)),width=f(glyph.width*sx),height=f(glyph.height*sy);
      quads.push({glyph,x:left,y:0,width,height,right:f(left+width),bottom:height});
    }
    x=f(x+f(f((glyph?.advance??0)*sx)+spacing));
  }
  return quads;
}
/** Cached NintendoWare text scans source textures in first-use order. */
function sourceSheetBatches<T extends {glyph:Glyph}>(draws:T[]):T[]{
  const groups=new Map<number,T[]>();
  for(const draw of draws){const key=draw.glyph.sourceSheet??draw.glyph.sheet,group=groups.get(key);if(group)group.push(draw);else groups.set(key,[draw]);}
  return [...groups.values()].flat();
}
export type AlphaSurface={width:number;height:number;data:Uint8ClampedArray};
/** Bilinear font coverage at pixel centres; fractional quad edges are not
 * antialiased. In upright LCD coordinates horizontal ties belong to the
 * right edge, not the left (see settings-footer-glyph-edge-2026-09-26.md).
 * Source includes one unscaled atlas texel around every edge. */
export function rasterNativeAlphaGlyph(target:AlphaSurface,source:AlphaSurface,quad:NativeGlyphQuad,verticalEdges:'top'|'bottom'='top',coverageAdaptation?:'azahar-12p4-fit'){
  const {x,y,width,height,glyph}=quad;
  if(width<=0||height<=0||source.width!==glyph.width+2||source.height!==glyph.height+2)throw new Error('Invalid native glyph raster bounds');
  // Only the native writer supplies rounded local endpoints. Other callers
  // retain their own coordinate arithmetic, including transformed Health text.
  const right=quad.right??x+width,bottom=quad.bottom??y+height;
  // Capture-fitted Health/Other title adaptation, not a proven native GPU rule.
  // Snap coverage only; retain original positions for atlas interpolation.
  const edge=(value:number)=>coverageAdaptation==='azahar-12p4-fit'?Math.round(value*16)/16:value;
  const firstY=verticalEdges==='bottom'?Math.floor(edge(y)-.5)+1:Math.ceil(y-.5),lastY=verticalEdges==='bottom'?Math.floor(edge(bottom)-.5)+1:Math.ceil(bottom-.5);
  for(let py=Math.max(0,firstY);py<Math.min(target.height,lastY);py++)for(let px=Math.max(0,Math.floor(edge(x)-.5)+1);px<Math.min(target.width,Math.floor(edge(right)-.5)+1);px++){
    const u=(px+.5-x)/width*glyph.width+.5,v=(py+.5-y)/height*glyph.height+.5,ix=Math.floor(u),iy=Math.floor(v),fx=u-ix,fy=v-iy;
    let alpha=0;
    for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)alpha+=source.data[((iy+dy)*source.width+ix+dx)*4+3]*(dx?fx:1-fx)*(dy?fy:1-fy);
    const at=(py*target.width+px)*4,a=alpha/255,b=target.data[at+3]/255;
    // Alpha fonts are white coverage masks; don't interpolate Canvas's zero RGB
    // under transparent pixels into the material's text color.
    const result=a+b*(1-a);target.data[at]=target.data[at+1]=target.data[at+2]=result?255:0;target.data[at+3]=result*255;
  }
}

/** Positions use native font units scaled to size; baseline is first-line baseline. */
export function measureBitmapText(manifest: FontManifest, value: string, size: number, align: CanvasTextAlign = 'left') {
  if (!Number.isFinite(size) || size <= 0) throw new Error('Invalid font size');
  const scale = size / manifest.height;
  const lineFeed = (manifest.lineFeed ?? manifest.height) * scale;
  const lines = value.replace(/\r\n?/g, '\n').split('\n').map(line => {
    const glyphs = Array.from(line, char => manifest.glyphs[String(char.codePointAt(0))] ?? manifest.fallback);
    return { glyphs, width: glyphs.reduce((sum, glyph) => sum + (glyph?.advance ?? 0), 0) * scale };
  });
  const placed: { glyph: Glyph; x: number; y: number; width: number; height: number }[] = [];
  lines.forEach((line, row) => {
    let cursor = align === 'center' ? -line.width / 2 : align === 'right' || align === 'end' ? -line.width : 0;
    for (const glyph of line.glyphs) {
      if (!glyph) continue;
      placed.push({ glyph, x: cursor + glyph.left * scale, y: row * lineFeed - manifest.baseline * scale,
        width: glyph.width * scale, height: glyph.height * scale });
      cursor += glyph.advance * scale;
    }
  });
  return { width: lines.reduce((maximum, line) => Math.max(maximum, line.width), 0), lineWidths: lines.map(line => line.width),
    height: size + (lines.length - 1) * lineFeed, placed };
}

export function validateBitmapFont(value: unknown, dimensions?: { width: number; height: number }[]): FontManifest {
  if (!value || typeof value !== 'object') throw new Error('Invalid bitmap font manifest');
  const m = value as FontManifest;
  if (m.schema !== 1 || !/^[a-f0-9]{64}$/.test(m.sourceSha256) || !Number.isInteger(m.height) || m.height < 1 || m.height > 255 ||
      (m.width!==undefined&&(!Number.isInteger(m.width)||m.width<1||m.width>255)) ||
      !Number.isInteger(m.baseline) || m.baseline < 0 || m.baseline > 255 ||
      (m.ascent !== undefined && (!Number.isInteger(m.ascent) || m.ascent < 0 || m.ascent > 255)) ||
      (m.lineFeed !== undefined && (!Number.isInteger(m.lineFeed) || m.lineFeed < 0 || m.lineFeed > 255)) ||
      !Array.isArray(m.sheets) || !m.sheets.length || m.sheets.length > 64 ||
      m.sheets.some(name => typeof name !== 'string' || !/^sheet-\d+\.png$/.test(name)) ||
      new Set(m.sheets).size !== m.sheets.length || !m.glyphs || typeof m.glyphs !== 'object' || Array.isArray(m.glyphs))
    throw new Error('Invalid bitmap font manifest');
  const entries = Object.entries(m.glyphs);
  if (entries.length > 65536 || entries.some(([code]) => !/^(0|[1-9]\d*)$/.test(code) || Number(code) > 65535))
    throw new Error('Invalid CFNT character map');
  if (m.fallback === undefined) throw new Error('Missing fallback declaration');
  for (const glyph of [...entries.map(([, glyph]) => glyph), ...(m.fallback === null ? [] : [m.fallback])]) {
    if (!glyph || (glyph.sourceSheet!==undefined&&(!Number.isInteger(glyph.sourceSheet)||glyph.sourceSheet<0)) || !['sheet', 'x', 'y', 'width', 'height', 'left', 'advance'].every(key => Number.isInteger(glyph[key as keyof Glyph])) ||
        glyph.sheet < 0 || glyph.sheet >= m.sheets.length || glyph.x < 0 || glyph.y < 0 || glyph.width < 0 || glyph.width > 255 ||
        glyph.height < 1 || glyph.height > 255 || glyph.left < -128 || glyph.left > 127 || glyph.advance < 0 || glyph.advance > 255)
      throw new Error('Invalid glyph metrics');
    if (dimensions) {
      const sheet = dimensions[glyph.sheet];
      if (!sheet || glyph.x + glyph.width > sheet.width || glyph.y + glyph.height > sheet.height)
        throw new Error('Glyph outside bitmap sheet');
    }
  }
  return m;
}

export class BitmapFont {
  private tinted = new Map<string, {canvas:HTMLCanvasElement;x:number;y:number}>();
  private tintedBytes=0;
  private glyphMasks=new Map<Glyph,AlphaSurface>();
  private glyphMaskBytes=0;
  readonly manifest: FontManifest;
  private sheets: HTMLImageElement[];
  constructor(manifest: FontManifest, sheets: HTMLImageElement[]) {
    if (sheets.length !== manifest.sheets.length) throw new Error('Font sheet count mismatch');
    this.manifest = structuredClone(validateBitmapFont(manifest, sheets.map(sheet => ({ width: sheet.naturalWidth, height: sheet.naturalHeight }))));
    this.sheets = [...sheets];
  }

  draw(c: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign) {
    const run = measureBitmapText(this.manifest, value, size, align);
    // Preserve existing single-line middle positioning; baseline-aware clients can
    // use measureBitmapText directly without losing the original baseline metric.
    const baselineY = y - size / 2 + this.manifest.baseline * size / this.manifest.height;
    const key=JSON.stringify([value,size,color,align]);
    let cached=this.tinted.get(key);
    if(!cached){
      const left=Math.floor(Math.min(0,...run.placed.map(p=>p.x))),top=Math.floor(Math.min(0,...run.placed.map(p=>p.y)));
      const width=Math.max(1,Math.ceil(Math.max(0,...run.placed.map(p=>p.x+p.width))-left));
      const height=Math.max(1,Math.ceil(Math.max(0,...run.placed.map(p=>p.y+p.height))-top));
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d')!;
      for(const p of run.placed)if(p.glyph.width)ctx.drawImage(this.sheets[p.glyph.sheet],p.glyph.x,p.glyph.y,p.glyph.width,p.glyph.height,p.x-left,p.y-top,p.width,p.height);
      if(this.manifest.colorMode==='luminance-alpha'){
        const pixels=ctx.getImageData(0,0,width,height);ctx.clearRect(0,0,width,height);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
        const tint=ctx.getImageData(0,0,1,1).data;
        for(let at=0;at<pixels.data.length;at+=4){for(let i=0;i<3;i++)pixels.data[at+i]*=tint[i]/255;pixels.data[at+3]*=tint[3]/255;}
        ctx.putImageData(pixels,0,0);
      }else{ctx.globalCompositeOperation='source-in';ctx.fillStyle=color;ctx.fillRect(0,0,width,height);}
      // Cache short painted text runs, never four full copies of the six shared-font atlases.
      const bytes=width*height*4;
      while(this.tintedBytes+bytes>1024*1024&&this.tinted.size){const [oldKey,old]=this.tinted.entries().next().value!;this.tintedBytes-=old.canvas.width*old.canvas.height*4;old.canvas.width=old.canvas.height=0;this.tinted.delete(oldKey);}
      cached={canvas,x:left,y:top};if(bytes<=1024*1024){this.tinted.set(key,cached);this.tintedBytes+=bytes;}
    }
    c.drawImage(cached.canvas,x+cached.x,baselineY+cached.y);
  }

  /** CLYT font size is a two-axis native cell size, not a CSS font size. */
  drawNative(c: CanvasRenderingContext2D, value: string, width: number, height: number,
    size: number[], alignment: number, spacing=0, lineSpacing=0, lineAlignment=0, rasterPhase:readonly [number,number]=[0,0],lcdBottomEdge=false,coverageAdaptation?:'azahar-12p4-fit',inkRange?:readonly [number,number],cursorAdvances:readonly NativeCursorAdvance[]=[],sourceSize=false,sourceTopLeftSampling=false,lineAdvanceScales?:readonly number[],multilineBlockOrigin?:'writer-0x110'|'writer-0x111',glyphScaleSpans?:readonly NativeTextScaleSpan[],fixedWidthSpans?:readonly NativeTextFixedWidthSpan[],singleLineBlockOrigin?:'writer-0x110') {
    const sx=size[0]/(this.manifest.width??this.manifest.height), sy=size[1]/this.manifest.height;
    if(glyphScaleSpans?.length){
      if(fixedWidthSpans?.length||cursorAdvances.length||sourceSize||sourceTopLeftSampling||lineAdvanceScales||multilineBlockOrigin||singleLineBlockOrigin||lcdBottomEdge||rasterPhase[0]!==0||rasterPhase[1]!==0)throw new Error('Unsupported native scaled glyph writer combination');
      const boundaries=new Set([0]);
      for(let at=0;at<value.length;){
        if(value[at]==='\r'&&value[at+1]==='\n')at+=2;
        else at+=String.fromCodePoint(value.codePointAt(at)!).length;
        boundaries.add(at);
      }
      let previousEnd=0;
      for(const span of glyphScaleSpans){
        if(!Number.isInteger(span.start)||!Number.isInteger(span.end)||span.start<previousEnd||span.end<=span.start||span.end>value.length||!boundaries.has(span.start)||!boundaries.has(span.end)||!Number.isFinite(span.scale)||span.scale<=0)throw new Error('Invalid native text scale span');
        previousEnd=span.end;
      }
      const scaleAt=(index:number)=>glyphScaleSpans.find(span=>index>=span.start&&index<span.end)?.scale??1;
      type ScaledGlyph={glyph:Glyph|null;index:number;scale:number};
      const lines:ScaledGlyph[][]=[],lineStarts:number[]=[],newlineScales:number[]=[];let line:ScaledGlyph[]=[],at=0;
      lineStarts.push(0);
      while(at<value.length){
        if(value[at]==='\r'||value[at]==='\n'){
          const length=value[at]==='\r'&&value[at+1]==='\n'?2:1;
          lines.push(line);line=[];newlineScales.push(scaleAt(at));at+=length;lineStarts.push(at);continue;
        }
        const char=String.fromCodePoint(value.codePointAt(at)!),scale=scaleAt(at);
        line.push({glyph:this.manifest.glyphs[String(char.codePointAt(0))]??this.manifest.fallback,index:at,scale});at+=char.length;
      }
      lines.push(line);
      const lineCellScales=lines.map((glyphs,row)=>Math.max(scaleAt(lineStarts[row]),...glyphs.map(entry=>entry.scale)));
      const advances=newlineScales.map(scale=>(this.manifest.lineFeed??this.manifest.height)*sy*scale+lineSpacing);
      const blockHeight=advances.reduce((sum,advance)=>sum+advance,size[1]*lineCellScales.at(-1)!);
      const vertical=Math.floor(alignment/3),y0=vertical===1?nativeCenteredBlockY(height,blockHeight):vertical*(height-blockHeight)/2;
      const widths=lines.map(glyphs=>glyphs.reduce((sum,entry)=>sum+(entry.glyph?.advance??0)*sx*entry.scale+spacing,0)-(glyphs.length?spacing:0));
      const blockWidth=Math.max(0,...widths),draws:{glyph:Glyph;x:number;y:number;width:number;height:number}[]=[];
      const baseline=(this.manifest.baseline??this.manifest.height)*sy;
      let lineY=0;
      lines.forEach((glyphs,row)=>{
        const runWidth=widths[row],horizontal=lineAlignment===0?alignment%3:lineAlignment-1;
        let x=horizontal===1&&alignment%3===1?width/2-Math.ceil(runWidth/2):(alignment%3)*(width-blockWidth)/2+horizontal*(blockWidth-runWidth)/2;
        for(const entry of glyphs){const glyph=entry.glyph;
          // MSBT size changes scale the glyph cell around the current writer
          // baseline. Keep the source baseline fixed instead of top-aligning a
          // smaller cell; Camera Close captures corroborate this fractional
          // font-derived offset, while the native call site remains untraced.
          if(glyph?.width&&(!inkRange||entry.index>=inkRange[0]&&entry.index<inkRange[1]))draws.push({glyph,x:x+glyph.left*sx*entry.scale,y:y0+lineY+baseline*(1-entry.scale),width:glyph.width*sx*entry.scale,height:glyph.height*sy*entry.scale});
          x+=(glyph?.advance??0)*sx*entry.scale+spacing;
        }
        lineY+=advances[row]??0;
      });
      for(const draw of this.manifest.colorMode==='luminance-alpha'?sourceSheetBatches(draws):draws){const glyph=draw.glyph;c.drawImage(this.sheets[glyph.sheet],glyph.x,glyph.y,glyph.width,glyph.height,draw.x,draw.y,draw.width,draw.height);}
      return;
    }
    let sourceOffset=0;
    const selected:boolean[][]=[];
    const lines=value.split(/(\r\n|\r|\n)/).filter((line,i)=>{if(i%2){sourceOffset+=line.length;return false;}
      const row:boolean[]=[];for(const char of line){row.push(!inkRange||sourceOffset>=inkRange[0]&&sourceOffset<inkRange[1]);sourceOffset+=char.length;}selected.push(row);return true;
    }).map(line=>Array.from(line,char=>this.manifest.glyphs[String(char.codePointAt(0))]??this.manifest.fallback));
    // Writer flags 0x110 (centre origin, left lines) and 0x111 store the same
    // single-line X when the measured rectangle starts at 0: 0x2ffc90 low bits 0
    // keep the block origin; low bit 1 adds ceil(block/2)-ceil(line/2).
    const singleLine0110=singleLineBlockOrigin==='writer-0x110';
    if(singleLineBlockOrigin!==undefined&&(!singleLine0110||lines.length!==1||alignment!==4||lineAlignment!==1||spacing!==0||this.manifest.colorMode!=='alpha'||
      lcdBottomEdge||rasterPhase[0]!==0||rasterPhase[1]!==0||coverageAdaptation!==undefined||
      multilineBlockOrigin!==undefined||cursorAdvances.length||fixedWidthSpans?.length||sourceTopLeftSampling||lines[0].some(glyph=>!glyph||glyph.left<0||glyph.advance<0||glyph.left+glyph.width>glyph.advance)))throw new Error('Unsupported native single-line block origin');
    // Writer flags 0x101 (alignment 3, line alignment 2 → 0x16b080 mov r0,#1)
    // keep the 0x100 one-line origin when the measured line starts at 0. Low bit
    // 1 is the centre-in-block add; line alignment 3 is mov r0,#2 (block − line).
    // The renderer enables it only for an allowlisted pane on its direct LCD sampler.
    const writer0101=lcdBottomEdge&&lines.length===1&&alignment===3&&lineAlignment===2&&this.manifest.colorMode==='alpha'&&!sourceSize&&!sourceTopLeftSampling&&!cursorAdvances.length&&!lineAdvanceScales&&multilineBlockOrigin===undefined&&singleLineBlockOrigin===undefined;
    if(writer0101&&lines[0].some(glyph=>glyph&&glyph.left<0))throw new Error('Unsupported native writer-0x101 line');
    const nativeAlignedLine=(alignment===4||alignment===3&&this.manifest.colorMode==='alpha')&&lineAlignment===0
      ||alignment===3&&lineAlignment===1&&this.manifest.colorMode==='luminance-alpha'||singleLine0110||writer0101;
    if(lineAdvanceScales&&(lineAdvanceScales.length!==Math.max(0,lines.length-1)||lineAdvanceScales.some(scale=>!Number.isFinite(scale)||scale<=0)))throw new Error('Invalid native line advance scales');
    const writer0110=multilineBlockOrigin==='writer-0x110',writer0111=multilineBlockOrigin==='writer-0x111';
    if(multilineBlockOrigin!==undefined&&(
      writer0110&&(lines.length<2||alignment!==4||lineAlignment!==1||spacing!==0||this.manifest.colorMode!=='alpha')||
      writer0111&&(lines.length<2||alignment!==4||nativeTextWriterFlags(alignment,lineAlignment)!==0x111||spacing!==0||lineSpacing!==0||lineAdvanceScales!==undefined||this.manifest.colorMode!=='alpha')||
      !writer0110&&!writer0111))throw new Error('Unsupported native multiline block origin');
    if(cursorAdvances.length){
      if(lines.length!==1||alignment!==3||lineAlignment!==1||spacing!==0||this.manifest.colorMode!=='luminance-alpha')throw new Error('Unsupported native cursor-advance text run');
      const boundaries=new Set([0]);let offset=0;for(const char of value){offset+=char.length;boundaries.add(offset);}
      if(cursorAdvances.some(control=>!boundaries.has(control.index)||!Number.isInteger(control.advance)||control.advance < -32768||control.advance > 32767))throw new Error('Invalid native cursor advance');
    }
    // Fixed pitch is bounded to one unspaced line on the generic writer path.
    const fixedWidthAt:(number|undefined)[]=[];
    if(fixedWidthSpans?.length){
      if(lines.length!==1||spacing!==0||cursorAdvances.length||sourceTopLeftSampling||lineAdvanceScales||multilineBlockOrigin||lcdBottomEdge)throw new Error('Unsupported native fixed-width text run');
      const starts:number[]=[];let offset=0;for(const char of value){starts.push(offset);offset+=char.length;}
      const boundaries=new Set([...starts,offset]);let previousEnd=0;
      for(const span of fixedWidthSpans){
        if(!Number.isInteger(span.start)||!Number.isInteger(span.end)||span.start<previousEnd||span.end<=span.start||!boundaries.has(span.start)||!boundaries.has(span.end)||!Number.isFinite(span.width)||span.width<=0)throw new Error('Invalid native fixed-width span');
        previousEnd=span.end;
      }
      starts.forEach((start,column)=>{fixedWidthAt[column]=fixedWidthSpans.find(span=>start>=span.start&&start<span.end)?.width;});
    }
    // An explicit centered line uses the same one-line writer origin as automatic
    // centering. Enable that route only for the caller's direct LCD sampler.
    const sourceTopLeft=sourceTopLeftSampling&&alignment===0&&lineAlignment===0&&this.manifest.colorMode==='alpha'&&/^(?:[^\r\n]*)(?:\r\n|\r|\n)?$/.test(value);
    if(!fixedWidthSpans?.length&&(lines.length===1&&(nativeAlignedLine||lcdBottomEdge&&alignment===4&&lineAlignment===2&&this.manifest.colorMode==='alpha')&&spacing===0||sourceTopLeft)){
      // NW writer flags 0x100/0x111: only the centered axis subtracts ceil
      // half the measured rectangle before FINF ascent and TGLP baseline
      // (0x2ffc90/0x300340). Explicit left line alignment is equivalent
      // for a single middle-left LA run, including Camera HudNOTES.
      // Keep fractional advances. Line
      // spacing cannot change a single line, even when an MSBT style sets it.
      const allQuads=sourceTopLeft?nativeTopLeftGlyphQuads(this.manifest,value.replace(/(?:\r\n|\r|\n)$/,''),size,spacing):alignment===3?nativeLeftGlyphQuads(this.manifest,value,width,height,size,cursorAdvances):nativeCenteredGlyphQuads(this.manifest,value,width,height,size);
      const ink=selected[0].filter((_keep,i)=>lines[0][i]?.width);
      const quads=allQuads.filter((_quad,i)=>ink[i]);
      if(this.manifest.colorMode==='luminance-alpha'){
        for(const q of sourceSheetBatches(quads)){const g=q.glyph;c.drawImage(this.sheets[g.sheet],g.x,g.y,g.width,g.height,q.x,q.y,q.width,q.height);}
      }else{
        const [dx,dy]=rasterPhase;
        const image=c.createImageData(Math.ceil(width)+Math.ceil(dx),Math.ceil(height)+Math.ceil(dy));
        // Sample original atlas coverage at final LCD centers. Moving an
        // already sampled pane image would perform a second linear filter.
        for(const q of quads)rasterNativeAlphaGlyph(image,this.glyphMask(q.glyph),{...q,x:q.x+dx,y:q.y+dy,right:q.right===undefined?undefined:q.right+dx,bottom:q.bottom===undefined?undefined:q.bottom+dy},lcdBottomEdge?'bottom':'top',coverageAdaptation);
        c.putImageData(image,0,0);
      }
      return;
    }
    const lineHeight=(this.manifest.lineFeed??this.manifest.height)*sy+lineSpacing;
    const scaledAdvance=(scale:number)=>(this.manifest.lineFeed??this.manifest.height)*sy*scale+lineSpacing;
    const blockHeight=lineAdvanceScales?size[1]+lineAdvanceScales.reduce((sum,scale)=>sum+scaledAdvance(scale),0):size[1]+(lines.length-1)*lineHeight;
    const vertical=Math.floor(alignment/3);
    // The centred NW writer rounds the block and each line's half-width up.
    // Keeping fractional half-widths shifts some Settings lines by one pixel.
    // Vertical origin uses the traced float32 half-block ceil, not float64
    // ceil(blockHeight/2). Top/bottom alignment does not take that ceil.
    const y0=vertical===1?nativeCenteredBlockY(height,blockHeight):vertical*(height-blockHeight)/2;
    const widths=lines.map(glyphs=>glyphs.reduce((n,g,column)=>n+(fixedWidthAt[column]??(g?.advance??0)*sx)+spacing,0)-(glyphs.length?spacing:0));
    const blockWidth=Math.max(0,...widths);
    const exactWriter=writer0110||writer0111;
    let writerOrigin=0,writerScaleX=0,writerScaleY=0,writerBlockHalf=0,writerY0=0;
    const writerLineWidths:number[]=[],writerLineYs:number[]=[];
    if(exactWriter){
      // HOME writer flags 0x110/0x111 centre the complete measured rectangle.
      // 0x110 leaves each line left-aligned; 0x111 applies the separately
      // measured line width. CWDH bearings, glyph widths and final advances
      // retain the source VFP float32 order.
      const f=Math.fround;writerScaleX=f(size[0]/(this.manifest.width??this.manifest.height));writerScaleY=f(size[1]/this.manifest.height);
      let blockLeft=0,blockRight=0;
      for(const glyphs of lines){
        let cursor=0,lineLeft=0,lineRight=0;
        for(const glyph of glyphs){if(!glyph)continue;
          if(glyph.width){const left=f(cursor+f(glyph.left*writerScaleX)),right=f(left+f(glyph.width*writerScaleX));lineLeft=Math.min(lineLeft,left);lineRight=Math.max(lineRight,right);}
          cursor=f(cursor+f(glyph.advance*writerScaleX));lineLeft=Math.min(lineLeft,cursor);lineRight=Math.max(lineRight,cursor);
        }
        writerLineWidths.push(f(lineRight-lineLeft));
        blockLeft=Math.min(blockLeft,lineLeft);blockRight=Math.max(blockRight,lineRight);
      }
      writerBlockHalf=Math.ceil(f(f(blockLeft+blockRight)*f(.5)));writerOrigin=width/2-writerBlockHalf;
      if(writer0111){
        const advance=f((this.manifest.lineFeed??this.manifest.height)*writerScaleY);
        let lineY=0,blockHeight=advance;for(let row=1;row<lines.length;row++)blockHeight=f(blockHeight+advance);
        writerY0=height/2-Math.ceil(f(blockHeight*f(.5)));
        for(let row=0;row<lines.length;row++){writerLineYs.push(lineY);lineY=f(lineY+advance);}
      }
    }
    const draws:{glyph:Glyph;x:number;y:number}[]=[];
    let lineY=0;
    lines.forEach((glyphs,row)=>{
      const runWidth=widths[row],horizontal=lineAlignment===0?alignment%3:lineAlignment-1;
      let x=writer0110?writerOrigin:writer0111?writerOrigin+writerBlockHalf-Math.ceil(Math.fround(writerLineWidths[row]*Math.fround(.5))):horizontal===1&&alignment%3===1?width/2-Math.ceil(runWidth/2)
        :(alignment%3)*(width-blockWidth)/2+horizontal*(blockWidth-runWidth)/2;
      for(const [column,g] of glyphs.entries()){if(!g)continue;
        // A fixed cell centres the glyph's own scaled advance, then advances by the cell.
        const fixed=fixedWidthAt[column],margin=fixed===undefined?0:(fixed-g.advance*sx)/2;
        if(g.width&&selected[row][column])draws.push({glyph:g,x:exactWriter?Math.fround(x+Math.fround(g.left*writerScaleX)):x+margin+g.left*sx,y:writer0111?Math.fround(writerY0+writerLineYs[row]):y0+(lineAdvanceScales?lineY:row*lineHeight)});
        x=exactWriter?Math.fround(x+Math.fround(g.advance*writerScaleX)):fixed!==undefined?x+fixed:x+g.advance*sx+spacing;
      }
      if(lineAdvanceScales&&row<lineAdvanceScales.length)lineY+=scaledAdvance(lineAdvanceScales[row]);
    });
    if(writer0111&&lcdBottomEdge){
      const f=Math.fround,[dx,dy]=rasterPhase,image=c.createImageData(Math.ceil(width)+Math.ceil(dx),Math.ceil(height)+Math.ceil(dy));
      // The source 0x111 writer emits float32 endpoints before the upright
      // LCD's established right-edge/bottom-edge pixel-centre ownership.
      for(const {glyph:g,x,y} of draws){const glyphWidth=f(g.width*writerScaleX),glyphHeight=f(g.height*writerScaleY);
        rasterNativeAlphaGlyph(image,this.glyphMask(g),{glyph:g,x:x+dx,y:y+dy,width:glyphWidth,height:glyphHeight,right:f(x+glyphWidth)+dx,bottom:f(y+glyphHeight)+dy},'bottom',coverageAdaptation);}
      c.putImageData(image,0,0);return;
    }
    // Native cached text batches by source texture in first-use order. Atlas
    // compaction must not erase that identity for overlapping LA glyphs.
    for(const {glyph:g,x,y} of this.manifest.colorMode==='luminance-alpha'?sourceSheetBatches(draws):draws)c.drawImage(this.sheets[g.sheet],g.x,g.y,g.width,g.height,x,y,exactWriter?Math.fround(g.width*writerScaleX):g.width*sx,writer0111?Math.fround(g.height*writerScaleY):g.height*sy);
  }

  /** Padded coverage for rasterNativeAlphaGlyph. */
  glyphMask(glyph:Glyph):AlphaSurface{
    const cached=this.glyphMasks.get(glyph);if(cached)return cached;
    const canvas=document.createElement('canvas');canvas.width=glyph.width+2;canvas.height=glyph.height+2;
    try{
      const ctx=canvas.getContext('2d',{willReadFrequently:true})!,sheet=this.sheets[glyph.sheet];
      ctx.drawImage(sheet,glyph.x-1,glyph.y-1,canvas.width,canvas.height,0,0,canvas.width,canvas.height);
      const image=ctx.getImageData(0,0,canvas.width,canvas.height);
      // Native font atlases contain padding. Clamp at the sheet boundary too,
      // so a valid edge glyph never samples an invented transparent texel.
      for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
        const sx=glyph.x+x-1,sy=glyph.y+y-1;
        if(sx>=0&&sx<sheet.naturalWidth&&sy>=0&&sy<sheet.naturalHeight)continue;
        const cx=Math.max(0,Math.min(sheet.naturalWidth-1,sx))-glyph.x+1,cy=Math.max(0,Math.min(sheet.naturalHeight-1,sy))-glyph.y+1;
        image.data[(y*image.width+x)*4+3]=image.data[(cy*image.width+cx)*4+3];
      }
      const bytes=image.data.byteLength;
      while(this.glyphMaskBytes+bytes>1024*1024&&this.glyphMasks.size){const [key,old]=this.glyphMasks.entries().next().value!;this.glyphMasks.delete(key);this.glyphMaskBytes-=old.data.byteLength;}
      if(bytes<=1024*1024){this.glyphMasks.set(glyph,image);this.glyphMaskBytes+=bytes;}return image;
    }finally{canvas.width=canvas.height=0;}
  }

  dispose(){for(const {canvas} of this.tinted.values())canvas.width=canvas.height=0;this.tinted.clear();this.glyphMasks.clear();this.tintedBytes=0;this.glyphMaskBytes=0;this.sheets=[];}
}

/** Explicit opt-in: absent firmware assets must not cause a silent authenticity claim. */
export async function loadBitmapFont(url: string, signal?: AbortSignal): Promise<BitmapFont> {
  const response = await fetch(assetUrl(url),{signal});
  if (!response.ok) throw new Error(`Font manifest: HTTP ${response.status}`);
  const manifest = validateBitmapFont(await response.json());
  const sheets = await Promise.all(manifest.sheets.map(async name => {
    if (!/^sheet-\d+\.png$/.test(name)) throw new Error('Invalid font sheet name');
    return loadNativeImage(new URL(name,new URL(url,window.location.href)).href,signal);
  }));
  return new BitmapFont(manifest, sheets);
}

/** Fetch allows an abandoned title load to cancel its pending image transfers. */
export async function loadNativeImage(url:string,signal?:AbortSignal):Promise<HTMLImageElement>{
 const response=await fetch(assetUrl(url),{signal});if(!response.ok)throw new Error(`Image HTTP ${response.status}: ${url}`);
 const blob=await response.blob();signal?.throwIfAborted();const objectUrl=URL.createObjectURL(blob),image=new Image();
 try{image.src=objectUrl;await image.decode();signal?.throwIfAborted();return image;}finally{URL.revokeObjectURL(objectUrl);}
}
