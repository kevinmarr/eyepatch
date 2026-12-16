// Cloth coordinates are measured in units of the undisturbed fly length.
// Each row is integrated along its tangent, keeping the weave from stretching in a gust.
const material = document.createElement('canvas')
material.width=1440;material.height=960
const mc=material.getContext('2d',{willReadFrequently:true})
mc.fillStyle='#fff'; mc.strokeStyle='#fff'
mc.save()
mc.translate(718,333);mc.rotate(-.038);mc.scale(4.84,4.10)
mc.fill(new Path2D('M-39 -51L36 14 5 14 23 49 5 57 -12 21 -37 43Z'))
mc.restore()
for(let s of [-1,1]){
 mc.save();mc.translate(711,701);mc.rotate(.345*s)
 mc.beginPath();mc.moveTo(-246,0);mc.lineTo(246,0);mc.lineWidth=48;mc.stroke()
 for(let e of [-1,1]){
  mc.beginPath();mc.arc(e*254,-29,39,0,Math.PI*2);mc.arc(e*254,29,39,0,Math.PI*2);mc.fill()
  mc.fillRect(e*235-22,-32,44,64)
 }
 mc.restore()
}
const white=mc.getImageData(0,0,1440,960).data
const fabric=new Float32Array(1440*960)
let seed=379
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
const warp=Array.from({length:1440},()=>rand()-.5)
for(let y=0;y<960;y++){
 let weft=rand()-.5
 for(let x=0;x<1440;x++){
  let a=x+y*1440
  let val=(rand()-.5)*.54+.15*weft+.16*warp[x]+.25*Math.sin(y*1.26)*Math.cos(x*1.36+y*.56)+.21*Math.sin((y+x)*1.75)
  let e=Math.min(x,1439-x,y,959-y)
  if(e<26)val-=.19
  if((e>=13&&e<=16||e>=26&&e<29)&&((y+x)%17)<12)val+=.92
  if(e<4)val+=.28
  if(x<42)val+=.38*Math.cos(x*.32)
  fabric[a]=val
 }
}
const flagCanvas=document.createElement('canvas')
flagCanvas.width=1000*renderScale;flagCanvas.height=750*renderScale
const fc=flagCanvas.getContext('2d')
const buf=fc.createImageData(flagCanvas.width,flagCanvas.height),dd=buf.data
function cloth(g,t,L,open,rush){
 if(open<.001)return
 let S=Math.min(820*renderScale,Math.ceil(L*(renderScale===2?2.2:1.85))),ox=8,oy=Math.round(.207*S),N=L<170?48:150,M=L<170?24:76
 const tau=2*Math.PI,elapsed=t-5.66
 const phase=elapsed*6.2+1.5*rush, ripple=Math.sin(phase)
 const release=1-open, gust=Math.exp(-Math.max(0,elapsed-.52)*2.8)
 let rows=[],xmax=0
 for(let j=0;j<=M;j++){
  let v=j/M, row=[],x=0,z=0,last=0
  for(let i=0;i<=N;i++){
   let u=i/N,d=u*8.3-phase+v*.94+.36*Math.sin(u*7+4*v+elapsed*1.6)
   let dog=u*14.2-phase*1.18-1.4*v
   let A=.56*Math.sin(d)+.28*Math.sin(dog)+.38*Math.sin(3.7*u+v*1.8-phase*.68)+.10*Math.sin(29*u+5*v-phase*1.54)+.08*Math.sin(41*u-v*5-phase*.8)
   A+=.9*release*Math.sin(24*u-1.9*phase+2*v)+.18*gust*Math.sin(11*u-1.7*phase)
   if(i){x+=Math.cos(A)/N;z+=Math.sin(A)/N}
   let fall=(-.067-.096*rush)*u+.022*Math.sin(u*3.3)
   let wave=(.042+.024*gust)*Math.sin(d-.97)*u+.012*Math.sin(dog+1.3)*u+.016*Math.sin(d*.58+.8)*Math.sin(u*Math.PI)
   let y=v*2/3 + fall+wave + (v-.48)*.03*Math.sin(dog)*u-.059*gust*u
   let X=ox+S*(x*(.052+.948*open)+(.044+.072*release)*(v-.5)*u*Math.sin(d)+.011*v*u+z*.066*open)
   let Y=oy+S*(y+.015*z +.013*u*v*Math.sin(dog))
   // Velvet-black twill. Long soft key light, narrow silver glints on little folds.
   let n=A+.21*Math.cos(4*u+v*4-phase*.5)
   let hi=Math.exp(-((n+.65)**2)*7.8), rim=Math.exp(-((n-1.15)**2)*12)
   let edge=Math.exp(-((n+.93)**2)*42)
   let occlusion=.5+.5*Math.sin(d+.7)
   let b=(15+10*Math.cos(n*3.8+1.1)+34*hi+18*rim+7*edge+7*occlusion+12*Math.exp(-u*17)*Math.sin(v*34-u*13))*(1-.23*v)
   let light=.885+.095*Math.cos(n*2+1.05)-.042*v+.037*hi+.024*occlusion
   row.push([X,Y,b,light])
   xmax=Math.max(X,xmax)
  }
  rows.push(row)
 }
 dd.fill(0,0,Math.min(dd.length,(S+24)*flagCanvas.width*4))
 for(let j=0;j<M;j++){
  let a=rows[j],b=rows[j+1]
  for(let i=0;i<N;i++){
   let A=a[i],B=a[i+1],C=b[i],D=b[i+1]
   let lx=Math.max(0,Math.floor(Math.min(A[0],B[0],C[0],D[0]))),rx=Math.ceil(Math.max(A[0],B[0],C[0],D[0]))
   let ly=Math.max(0,Math.floor(Math.min(A[1],B[1],C[1],D[1]))),ry=Math.min(flagCanvas.height,Math.ceil(Math.max(A[1],B[1],C[1],D[1])))
   let dx=B[0]-A[0],dy=B[1]-A[1],ex=C[0]-A[0],ey=C[1]-A[1],fx=D[0]-C[0]-dx,fy=D[1]-C[1]-dy
   let inv=1/(dx*ey-dy*ex)
   for(let y=ly;y<ry;y++)for(let x=lx;x<rx;x++){
    let px=x+.5-A[0],py=y+.5-A[1]
    let u=(px*ey-py*ex)*inv,v=(py*dx-px*dy)*inv
    let p=u*v
    u-=(fx*ey-fy*ex)*p*inv;v-=(fy*dx-fx*dy)*p*inv
    if(u<-.025||v<-.025||u>1.025||v>1.025)continue
    let u0=(i+u)/N, u1=u0*(.055+.945*open);if(open<1&&u0>.907)u1+=.10*(1-open)*Math.sin((u0-.907)*31);let xx=Math.max(0,Math.min(1439,Math.floor(1440*u1))),yy=Math.max(0,Math.min(959,Math.floor(960*(j+v)/M)))
    let idx=xx+1440*yy, weave=fabric[idx], ink=white[4*idx+3]/255
    let base=A[2]+(B[2]-A[2])*u+(C[2]-A[2])*v
    let lum=A[3]+(B[3]-A[3])*u+(C[3]-A[3])*v
    if(open<.99&&u0>.84)base+=Math.sin((u0-.84)*41)*17*(1-open);let val=(base+weave*(16+.39*base))*(1-ink)+(lum*254+weave*32)*ink
    let ix=(y*flagCanvas.width+x)*4;dd[ix]=val;dd[ix+1]=val+.25;dd[ix+2]=val+2-ink*4;dd[ix+3]=255
   }
  }
 }
 fc.putImageData(buf,0,0,0,0,Math.min(flagCanvas.width,S+24),Math.min(flagCanvas.height,S+24))
 let ww=Math.min(flagCanvas.width,Math.ceil(xmax)+12),hh=Math.min(S+10,flagCanvas.height)
 g.drawImage(flagCanvas,0,0,ww,hh,(-ox+.4)*L/S,-oy*L/S,ww*L/S,hh*L/S)
}
