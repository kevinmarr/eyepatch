const fs=require('fs'),assert=require('node:assert/strict')
const source=fs.readFileSync('pages.js','utf8').split('function layer')[0].split('const pages=(()=>{')[1].replace('im=images','im=[]')
const camera=fs.readFileSync('scenes.js','utf8').split('function desktopCamera(')[1].split('function screen(sec)')[0]
const view=new Function(source+'\nfunction desktopCamera('+camera+'\nreturn desktopCamera')()
const at=t=>view(t+.5)
function pt(t,x,y){const {tx,ty,z}=at(t);return [tx+x*z,ty+y*z]}
const sample=(a,b)=>Array.from({length:Math.round((b-a)*60)+1},(_,i)=>a+i/60)
for(const [a,b] of [[20.79,22.65],[31.59,33.44]]){
 const ts=sample(a,b),scales=ts.map(s=>at(s).z)
 const signs=scales.slice(1).map((s,i)=>Math.sign(s-scales[i]))
 const turns=signs.filter((s,i)=>i===0||s!==signs[i-1])
 console.log('Camera direction by shot',turns,'min',Math.min(...scales))
 assert.deepEqual(turns,a<25?[-1,1]:[-1])
 const slopes=scales.slice(1).map((z,i)=>60*(z-scales[i]))
 const speeds=slopes.filter((v,i)=>i%12===0)
 console.log('Rate of zoom (per second)',speeds.map(x=>x.toFixed(3)).join(' '))
 for(const t of ts){
  const [x,y]=pt(t,1078-863,91)
  const [r,f]=pt(t,1548-863,91+738*.915)
  assert(Math.abs((r-x)/(f-y)-470/(738*.915))<1e-10)
  if(a>30){
   const point=u=>pt(u,1140,994+779), [ax,ay]=point(a),[bx,by]=point(b),[px,py]=point(t)
   assert(Math.abs((px-ax)*(by-ay)-(py-ay)*(bx-ax))<1e-6)
  }
 }
}
for(const t of [20.79,22.65,31.59,33.44]){
 for(const key of ['z','tx','ty']){
 const delta=Math.abs(at(t+1e-6)[key]-at(t-1e-6)[key])
 assert(delta<1e-6)
 }
}
console.log('Shot boundaries continuous')
