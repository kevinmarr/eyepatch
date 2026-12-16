const fs=require('fs')
const rate=48000,len=rate*51.5,L=new Float64Array(len),R=new Float64Array(len)
const {sin,PI,exp,sqrt,abs}=Math,T=2*PI
let seed=4173
const noise=()=>((seed=(1664525*seed+1013904223)>>>0)/2147483648)-1
function play(at,d,amp,pan,gen){
 let l=Math.cos((pan+1)*PI/4)*amp,r=Math.sin((pan+1)*PI/4)*amp
 for(let i=Math.round(at*rate),j=0;i<len&&j<d*rate;i++,j++){
  let u=j/rate,v=gen(u,u/d)*Math.min(1,(d-u)*rate/100)
  if(i>=0){L[i]+=v*l;R[i]+=v*r}
 }
}
// CC0 location recordings, mono signed 16-bit PCM at 48 kHz.
// The mechanical travel and the release are part of a single mouse recording.
function sample(name){
 const file=fs.readFileSync('assets/'+name+'.pcm')
 return new Int16Array(file.buffer,file.byteOffset,file.length/2)
}
const mouse=sample('mouse')
function click(at,amp,pan=0,speed=1){
 play(at-.072/speed,(mouse.length-2)/(rate*speed),amp,pan,(s,u)=>{
  let k=s*rate*speed,i=Math.floor(k)
  const v=(mouse[i]+(k-i)*(mouse[i+1]-mouse[i]))/32768
  return v*(s*speed>.088?.75:1)*Math.min(1,u*34,(1-u)*10)
 })
}
function fabric(name,at,speed,volume,pan){
 const file=sample(name)
 let lo=0,air=0
 play(at,(file.length-2)/(rate*speed),volume,pan,(s,u)=>{
   const k=s*rate*speed,i=Math.floor(k)
   const v=(file[i]+(k-i)*(file[i+1]-file[i]))/32768
   lo+=.010*(v-lo)
   air+=.095*(v-air)
   const env=Math.min(1,u*12,(1-u)*4.5)
   return Math.tanh(4.1*(v-lo+.41*(v-air)))*env
 })
}
function brush(at,d,a,low,high,pan=0,flap=0){
 let s=0,b=0,c=0
 play(at,d,a,pan,(t,u)=>{
  let f=(low+(high-low)*u)*T/rate
  s+=(noise()-s)*f;b+=(s-b)*f*.69;c+=(b-c)*f*.34
  return (b-c)*sin(PI*u)**2*(1+flap*(.49*sin(t*95)+.3*sin(t*216)))*4
 })
}

// One physical keyboard throughout. The takes start on different key-downs.
// The trims follow the first and final letters, with space before the click.
const data=fs.readFileSync('assets/447909.pcm')
const keyboard=new Int16Array(data.buffer,data.byteOffset,data.length/2)
function typing(at,d,offset,speed){
  let prev=0,dc=0,peak=0,energy=0
  let take=new Float32Array(Math.floor(d*rate))
  for(let j=0;j<take.length;j++){
   let k=offset*rate+j*speed,i=Math.floor(k)
   let v=(keyboard[i]+(k-i)*(keyboard[i+1]-keyboard[i]))/32768
   dc+=.022*(v-dc);prev+=.73*(v-dc-prev)
   let x=prev*Math.min(1,j/210,(take.length-j)/1010)
   take[j]=x;peak=Math.max(peak,Math.abs(x));energy+=x*x
  }
  const gain=Math.min(.46/peak,.053/Math.sqrt(energy/take.length))
  for(let j=0;j<take.length;j++){
   let i=Math.round(at*rate)+j
   L[i]+=take[j]*gain*.94;R[i]+=take[j]*gain
  }
}
for(let at of [.65,1.47,2.225,4.37]) click(at,.68,0,1)
fabric('flag-open',5.4,1.16,.53,.09)
typing(12.226,2.565,.071,1.019)
typing(23.481,2.036,1.098,.982)
typing(33.818,1.315,.431,1.043)
for(let at of [15.88,20.24,26.74,30.06,36.20])click(at,.77,at<21.5?.20:.08)
// One brief swish on impact. Camera moves are silent.
brush(17.106,.278,.153,1770,290,.43,.07)
fabric('flag-answer',41.22,1.28,.325,-.12)
let peak=0,sum=0
for(let i=0;i<len;i++){
 let f=Math.min(1,(len-i)/16500)
 L[i]=.9*Math.tanh(L[i]*1.48)*f;R[i]=.9*Math.tanh(R[i]*1.48)*f
 peak=Math.max(peak,abs(L[i]),abs(R[i]));sum+=L[i]**2+R[i]**2
}
const gain=1
let wav=Buffer.alloc(44+len*4)
wav.write('RIFF');wav.writeUInt32LE(36+len*4,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(2,22)
wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*4,28);wav.writeUInt16LE(4,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(len*4,40)
console.log('peak',peak*gain,'rms',sqrt(sum/len/2)*gain)
for(let i=0;i<len;i++){wav.writeInt16LE(Math.round(32767*gain*L[i]),44+i*4);wav.writeInt16LE(Math.round(32767*gain*R[i]),46+i*4)}
fs.writeFileSync('Effects.wav',wav)
