const W=1920,H=1080,cv=document.querySelector('canvas'),g=cv.getContext('2d',{alpha:false})
// Keep choreography in logical coordinates and rasterize directly at the delivery size.
function setSceneTransform(zoom=1){
 const k=renderScale*zoom
 g.setTransform(k,0,0,k,0,0)
}
const pi=Math.PI,{sin,cos,exp,pow,abs}=Math
let t
const clamp=x=>Math.max(0,Math.min(1,x)),mix=(a,b,k)=>a+k*(b-a),s=x=>(x=clamp(x),x*x*x*(10+x*(-15+6*x))),q=(a,b)=>s((t-a)/(b-a)),ease=(a,b)=>clamp((t-a)/(b-a)),pulse=(a,b,c)=>q(a,b)-q(b,c),arc=(a,b)=>sin(pi*ease(a,b)),ring=(start,f,d)=>t<start?0:sin(f*(t-start))*exp(-d*(t-start))
const fill=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h)}
function circle(x,y,r,c){g.fillStyle=c;g.beginPath();g.arc(x,y,r,0,2*pi);g.fill()}
function grad(x,y,u,v,...stops){let gg=g.createLinearGradient(x,y,u,v);for(let i=0;i<stops.length;i++)gg.addColorStop(i/(stops.length-1),stops[i]);return gg}
const bg=document.createElement('canvas');bg.width=cv.width;bg.height=cv.height
const bc=bg.getContext('2d'),paper=bc.createImageData(bg.width,bg.height)
for(let row=0;row<bg.height;row++)for(let col=0;col<bg.width;col++){
 let x=col/renderScale,y=row/renderScale
 let k=(col+row*bg.width)*4, a=253-4*(y/H)**2-4.9*((x-860)/1050)**2-3.6*((y-420)/755)**2+(rand()-.5)*4.3
 paper.data[k]=a;paper.data[k+1]=a;paper.data[k+2]=a-.7;paper.data[k+3]=255
}
bc.putImageData(paper,0,0)
const arrow=new Path2D('M-38 -99 Q-38 -101 -36.45 -99.65 L34.2 -35.5 Q35.7 -34.1 33.6 -34.1 L5.6 -34.1 L20 -6.2 Q20.5 -5.2 19.5 -4.8 L7.9 1 Q6.8 1.5 6.3 .5 L-8 -27.8 L-36.4 -7.1 Q-38 -6 -38 -8Z')
function shadow(x,y,w,h,str){
 g.save();g.translate(x,y);g.scale(w,h)
 let a=g.createRadialGradient(0,0,0,0,0,1)
 a.addColorStop(0,'rgba(12,10,8,'+str+')');a.addColorStop(.43,'rgba(20,18,14,'+(.52*str)+')');a.addColorStop(1,'rgba(32,30,28,0)')
 fill(-1,-1,2,2,a);g.restore()
}
function body(x,y,h,ang,squash=0,depth=true){
 g.save();g.translate(x,y);g.rotate(ang);g.scale(h/100*(1+squash*.19),h/100*(1-squash))
 if(depth){
 g.save();g.translate(.95,1.28);g.fillStyle=grad(-38,-60,15,-34,'#464649','#101012','#6a6a6b','#313132');g.fill(arrow);g.restore()
 }
 g.fillStyle=grad(-38,-100,20,-6,'#1c1c1e','#121214','#080809','#111113');g.fill(arrow)
 if(depth){g.strokeStyle=grad(-33,-88,12,-47,'#48484a','#171718','#080809');g.lineWidth=.53;g.stroke(arrow)}
 g.restore()
}
function click(x,y,h,when){
 let u=ease(when,when+.25)
 if(u===0||u===1)return
 g.save();g.translate(x-h*.38,y-h)
 g.lineCap='round';g.strokeStyle='#111';g.lineWidth=h*.042*(1-u*u)
 for(let a of [-3.05,-2.36,-1.67]){
  let r=h*(.09+.24*u),f=r+h*.151*sin(pi*u)**.58
  g.beginPath();g.moveTo(cos(a)*r,sin(a)*r);g.lineTo(cos(a)*f,sin(a)*f);g.stroke()
 }
 g.restore()
}
function title(txt,cx,y,n,a,b){
 if(t<a||t>b+.42)return
 g.save();g.font='530 '+n+'px Geist';g.letterSpacing=(-.043*n)+'px';g.fillStyle='#121214'
 const opacity=g.globalAlpha
 let x=cx-g.measureText(txt).width/2,words=txt.split(' ')
 for(let i=0;i<words.length;i++){
  let offset=i*.047,start=q(a+offset,a+offset+.43),end=q(b+.024*i,b+.024*i+.34)
  g.globalAlpha=opacity*clamp(start*(1-end))
  g.fillText(words[i],x,y+29*(1-start)-24*end)
  x+=g.measureText(words[i]+' ').width
 }
 g.restore()
}
function mast(x,y,h,rotation,rush,fold=0){
 if(fold>=1)return
 const rise=q(5.08,5.62)*(1-s((fold-.42)/.58)), a=q(5.48,6.19)*(1-s(fold/.68))
 if(!rise)return
 g.save()
 g.translate(x-h*.128,y-h*.32);g.rotate(.094+rotation*.18+.056*ring(5.57,18,3.9)+rush*.16-.06*arc(7,7.54))
 let length=h*(2.04*rise+.118*ring(5.59,15,5.5)),r=h*.016
 fill(-r,-length,r*2,length,grad(-r,0,r,0,'#0b0b0c','#4a4a49','#171718','#050505'))
 g.translate(0,-length)
 let knob=r*3.12
 let spec=g.createRadialGradient(-knob*.37,-knob*.46,.3,0,0,knob)
 for(let [p,c] of [[0,'#b1aca3'],[.19,'#716e69'],[.38,'#2c2928'],[.77,'#0b0b0b'],[.96,'#242426'],[1,'#090909']])spec.addColorStop(p,c)
 circle(0,0,knob,spec)
 fill(-r*1.44,knob*.88,2.88*r,r*1.29,grad(-r,0,r,0,'#151515','#85837e','#191919'))
 g.translate(r*.48,h*.109)
 let size=h*2.01*rise
 if(rise>.04){
  cloth(g,t,size,Math.max(.003,a),rush)
  for(let y of [.03,.636]){fill(-r*2.35,y*size,3.55*r,r*.92,grad(-r,0,r,0,'#151515','#86837d','#161616'))}
 }
 g.restore()
}

function trail(launch,zoom,x,y,ex,ey,travel){
 if(t<7.22)return
 const f=clamp((t-7.22)/3.78)

 g.save();g.lineWidth=6.6;g.strokeStyle='#151516';g.lineCap='round'
 g.setLineDash([16.5,20.5])
 g.beginPath()
 // A stitched wake, evaluated on the cursor's path in camera space.
 for(let i=0;i<=Math.ceil(f*400);i++){
  let u=Math.min(f,i/400),p=fly(u)
  let X=ex-p.dx - 10,Y=ey+p.dy-19
  if(i===0)g.moveTo(X,Y);else g.lineTo(X,Y)
 }
 g.stroke();g.restore()
}
function fly(f){
 let d=f*(1-exp(-5.14*f))
 return {dx:3460*d,dy:-92*sin(2*pi*d*2.12)+61*sin(pi*d)-85*d}
}
function draw(sec){
 t=sec
 g.globalAlpha=1;g.drawImage(bg,0,0,W,H)
 g.imageSmoothingQuality='high'
 let enter=q(-.16,.53),move1=q(.85,1.39),move2=q(1.56,2.15),move3=q(2.38,3.23)
 let push=q(2.37,3.24),split=q(4.38,5.01),close=q(4.82,5.88),wide=q(6.97,7.93)
 let clicks=[.65,1.47,2.225,4.37]
 let dip=clicks.reduce((a,c)=>a+.14*pulse(c-.095,c,c+.142),0)
 let xx=-44*(1-enter)+56*move1-56*move2+38*move3+19*split
 let yy=26*(1-enter)-48*move1+48*move2-16*move3+10*split
 let h0=84, gsize=1+1.04*push+.99*close-1.79*wide
 let launch=clamp((t-7.22)/3.78),ff=fly(launch),rush=q(7.21,7.88)
 let panX=ff.dx-444*q(7.55,8.98)-58*arc(7.71,8.98)
 let startX=165+908*push+291*split+987*close-1032*wide+panX
 let startY=902-6*push-106*split+66*close-50*wide

 // The corner pointer shares the ensemble's exact position and scale through both glances.
 const sharedX=startX+gsize*xx, sharedY=startY+gsize*yy
 let heroX=mix(sharedX,604+87*close+270*wide+panX,split)
 let heroY=mix(sharedY,740+127*close-97*wide,split)
 let Hh=mix(h0*gsize*(.88+.12*enter),172+141*close-156*wide,split)
 // The ensemble keeps time after the soloist misses the third click.
 for(let j=3;j>=0;j--)for(let i=0;i<11;i++){
  if(i===0&&j===0)continue
  let x=startX+gsize*(i*159+xx),y=startY+gsize*(yy-j*155)
  if(x>2050||y< -30||x< -130||y>1300)continue
  let H=h0*gsize*(.88+.12*enter)
  let lift=(arc(.85,1.39)+arc(1.56,2.15)+arc(2.38,3.23)+arc(4.38,5.01))*H*.115
  shadow(x+H*.05,y+H*.05,H*.69,H*.099,.215)
  shadow(x+H*.11,y+H*.029,H*.255,H*.047,.28*(1-lift/H*5))
  let ang=.079*arc(.85,1.39)-.105*arc(1.56,2.15)+.115*arc(2.38,3.23)
  body(x,y-lift,H,ang,dip,false)
  for(let a of clicks)click(x,y,H,a)
 }
 title('The web is made for everyone.',960,218,102,.06,2.23)
 title('But you’re not everyone.',550,261,84,2.99,4.87)
 title('Customize any website.',960,221,106,8.06,9.76)
 // Pivot on the foot. Hold the backward glance just long enough to see the decision.
 let turn=-.445*(q(3.17,3.43)-q(3.61,3.92))+1.045*(q(3.66,3.97)-q(4.12,4.41))-.43*pulse(4.23,4.52,4.98)
 turn+=.052*ring(3.43,25,8)-.087*ring(3.97,24,8)+.042*ring(4.45,21,7)
 let heroDip=.14*(pulse(.555,.65,.792)+pulse(1.375,1.47,1.612))+.115*pulse(4.17,4.35,4.5)+.172*pulse(4.88,5.035,5.24)+.089*pulse(5.48,5.56,5.76)+.18*pulse(6.91,7.17,7.43)

 let hop=(arc(.85,1.39)+arc(1.56,2.15)+arc(2.38,3.23))*.115*Hh+77*sin(pi*split)+67*arc(5.05,5.56)+16*arc(5.56,5.79)+39*arc(7.2,7.81)
 let hx=heroX-ff.dx+Hh*.115*(1-cos(turn))+9*pulse(4.20,4.35,4.55)+23*pulse(6.92,7.19,7.49)
 // The lowest corner bears the weight as the pointer tilts.
 const grounded=q(3.10,3.17)-q(4.4,4.55)
 const toe=grounded*s((-turn-.11)/.18)
 const contact=grounded*Math.max(-.38*sin(turn)-.07*cos(turn),.07*sin(turn)+.01*cos(turn),.2*sin(turn)-.05*cos(turn))
 let by=heroY+ff.dy,hy=by-hop-Hh*contact
 let bank=turn+.079*arc(.85,1.39)-.105*arc(1.56,2.15)+.115*arc(2.38,3.23)-.18*arc(5.05,5.56)+.051*ring(5.55,17,4)+.18*arc(6.94,7.26)-rush*(.61-.26*cos(ff.dx*.00389))
 if(sec>=9.60){
  // Track left alongside the flag. The window catches up from the left
  // while the camera eases from the desktop into the watch page.
  const pan=q(9.60,11.46),push=q(11.02,12.30),land=q(9.93,12.12)
  const fold=q(10.92,11.67),mini=q(11.00,11.94)
  const z=.789+.411*push
  const winX=960-1710*(1-pan)-800*z,winY=540-450*z+54*sin(pi*pan)
  const x=mix(hx,1548,land)+107*sin(pi*land)
  const y=mix(hy,678,land)+112*sin(pi*land)-28*sin(2*pi*land)
  const size=mix(Hh,61,mini)
  const tilt=bank*(1-mini)
  g.save()
  g.translate(x-hx,y-hy)
  trail(launch,wide,hx,hy,heroX,heroY,ff.dx)
  g.restore()
  if(winX+1600*z>-72)pages.windowAt(winX,winY,z)
  if(mini<1){
   shadow(x+4,y+6,size*.77,size*.097,.106*(1-mini))
   mast(x,y,size,tilt,1-mini,fold)
   body(x,y,size,tilt,0)
  }else{
   // The pointer tip is continuous with the protagonist's top corner.
   pages.cur(1525,617,1.34)
  }
  return
 }
 let low=q(7.2,7.77)
 shadow(hx+Hh*(.1-.32*toe),by+(heroY-by)*low+Hh*.052,Hh*(.78+low*.35),Hh*.108,.235*(1-.7*low))
 shadow(hx+Hh*(.116-.51*toe),by+(heroY-by)*low+Hh*.029,Hh*.28,Hh*.05,.41*(1-.92*low)*(1-hop*.011))
 if(launch>0)trail(launch,wide,hx,hy,heroX,heroY,ff.dx)
 mast(hx,hy,Hh,bank,rush)
 body(hx,hy,Hh,bank,heroDip)
 click(hx,hy,Hh,.65);click(hx,hy,Hh,1.47)
}
