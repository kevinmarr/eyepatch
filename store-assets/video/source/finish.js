window.paperScene=bg
function lockupScene(){
 const {ui,lockup,layer}=pages
 // Keep the closing line at full size until it has faded completely.
 const fade=1-q(49.12,49.60)
 if(fade>0)layer(()=>title('Make the web yours.',960,568,137,47.56,55),fade)
 layer(()=>lockup(W/2,H/2,167,false),q(49.60,50.16))
 layer(()=>ui('eyepatch.dev',960,899,41,'#525255',465,-.026,'center'),q(49.81,50.29))
}
// Start each route at a fixed coordinate. Only its reveal length and opacity
// change, so previously laid thread never moves when a pointer turns.
function route(path,progress,alpha,width=4){
 if(alpha<=0||progress<=0)return
 g.save();g.globalAlpha*=alpha;g.beginPath();g.lineCap='round'
 g.setLineDash([width*2.65,width*3.01]);g.lineWidth=width;g.strokeStyle='#151517'
 const n=240
 g.moveTo(...path(0))
 for(let j=1;j<progress*n;j++)g.lineTo(...path(j/n))
 g.lineTo(...path(progress));g.stroke();g.restore()
}
function home(sec){
 t=sec
 g.drawImage(bg,0,0)
 const fade=q(39.5,39.98),arrive=q(39.53,40.77)
 const landing=u=>[2020-1786*(1-(1-u)**1.45),1012-219*s((u-.760)/.240)+33*sin(3.4*pi*u)*sin(pi*u)]
 route(landing,arrive,1-q(41.04,41.66),5.3)
 const [hx,hy]=landing(arrive)
 // Three pairs of glances, then a small flag in answer. The early adopters
 // hold their place while the rest of the grid catches on.
 const first=[0,9,18]
 const exits=[
  43.64,44.57,45.25,44.97,45.81,44.87,45.42,
  44.41,44.89,45.44,45.96,45.51,45.06,44.56,
  45.29,44.18,45.62,44.58,44.36,45.22,44.73]
 const roster=[]
 for(let j=0;j<21;j++){
  const col=j%7,row=Math.floor(j/7),x=560+193*col,y=766-row*219
  const leader=first.indexOf(j),mark=leader<0?42.56+.119*col+.25*row+.22*sin(j*26.95):[41.56,41.99,42.31][leader]
  const check=leader<0?mark-.38:[40.65,40.94,41.29][leader]
  const go=Math.max(exits[j],mark+1.09)
  let turn=-.63*(q(check,check+.19)-q(check+.27,check+.53))+.85*(q(check+.31,check+.6)-q(check+.65,check+.93))
  if(leader<0)turn*=.46
  const v=q(go,go+1.70+.28*cos(j*9.2))
  let a=row===2?-pi/2+.221*(col-3):row===0?pi/2-.226*(col-3):col<3?pi+.19*(col-1):-.12*(6-col)
  if(j===0)a=2.38
  if(j===9)a=pi+.02
  if(j===18)a=-1.14
  // The middle row has a little longer to travel to the edge of the frame.
  const dist=row===1?1550:1020
  let travel=u=>{
   let cross=(26+13*sin(54*j))*sin(7.6*u+j*.4)*Math.min(1,u*6.1)
   return [x+dist*u*cos(a)-cross*sin(a),y+dist*u*sin(a)+cross*cos(a)]
  }
  const [X,Y]=travel(v)
  route(travel,v,.77*(1-q(go+.70,go+1.48)),3.25)
  let launch=q(go-.11,go+.52)
  let tilt=turn+(.59*cos(a)+.18)*launch+.12*sin(8*v)*launch
  const h=74*(1+.09*pulse(mark+.29,mark+.45,mark+.62))
  let hop=15*arc(mark+.1,mark+.48)+19*arc(go-.13,go+.29)
  roster.push({X,Y:Y-hop,h,tilt,launch,mark,go,v,leader})
 }
 for(const {X,Y,h,tilt,launch,mark,go,v,leader} of roster){
  if(X< -204||X>2010||Y< -5||Y>1310)continue
  pages.layer(()=>{
   shadow(X+6,Y+3,53,8,.21*(1-v))
   const saved=t
   t=5.08+(sec-mark)*1.46
   if(sec>mark)mast(X,Y,h,tilt,launch*.64)
   t=saved
   body(X,Y,h,tilt,.14*pulse(mark-.09,mark+.05,mark+.21)+.14*pulse(go-.22,go-.07,go+.10),true)
  },fade)
 }
 // The protagonist waits until the first three flags are up, then sets off.
 const run=q(44.04,45.32)
 const leave=u=>[234-640*u,793-65*u+40*sin(pi*2*u)]
 const [x,y]=run>0?leave(run):[hx,hy]
 route(leave,run,1-q(45.02,45.77),5)
 if(x> -300){
  const h=83+32*s((arrive-.825)/.175)
  const lean=-.52*(1-arrive)+.86*pulse(40.64,40.94,41.45)+.65*pulse(42.03,42.39,42.97)-.55*run
  shadow(x+11,y+4,75,12,.23);mast(x,y,h,lean,.74*(1-arrive)+.49*run)
  body(x,y,h,lean,.13*pulse(41.04,41.16,41.36)+.17*pulse(43.73,43.90,44.16))
 }
 if(sec>=47.56)lockupScene()
}
// Integrate a short velocity ramp at both ends of each faster section.
// The scene clock advances by one extra second across the specified span.
function timeGain(sec,a,b){
 const u=clamp((sec-a)/(b-a)),r=.12
 if(u<r)return u*u/(2*r*(1-r))
 if(u>1-r)return 1-(1-u)**2/(2*r*(1-r))
 return (u-r/2)/(1-r)
}
function film(sec){
 g.save();g.setTransform(1,0,0,1,0,0);t=sec
 // Coast at normal speed under the headline, then accelerate into YouTube.
 if(sec<11.3)draw(sec+.3*timeGain(sec,7.28,8.13)+.7*timeGain(sec,9.52,11.30))
 else if(sec<39)pages.screen(sec+.5)
 else home(sec+.5+timeGain(sec,42.98,46.00))
 g.restore()
}
window.ready=Promise.all([...images.map(i=>i.decode()),...['530 102px Geist','400 32px Geist','700 120px Oxanium','400 18px Roboto','500 18px Roboto','700 18px Roboto','700 32px "Roboto Condensed"'].map(s=>document.fonts.load(s))]).then(()=>film(0))
