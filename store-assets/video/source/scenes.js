const serif=(s,x,y,n,c=fg,w=400,ls=-.02,a='left')=>tx(s,x,y,n,c,w,'Georgia',ls,a)
const press=(at,d=.21)=>Math.sin(PI*q(at-d/2,d))
function stitch(fn,a,b,width=4,color='#141414',dash=12,gap=11){
 if(b<=a)return
 layer(()=>{g.lineWidth=width;g.strokeStyle=color;g.lineCap='round';g.setLineDash([dash,gap]);g.beginPath()
 let steps=Math.ceil(210*(b-a))
 for(let i=0;i<=steps;i++){let [x,y]=fn(a+(b-a)*i/steps);if(i)g.lineTo(x,y);else g.moveTo(x,y)}
 g.stroke()})
}
function reveal(msg,at,send,speed,wide=0){
 let show=q(at,.47),away=q(send+.035,.34),push=press(send)
 if(t<at||t>send+.42)return
 layer(()=>box(0,0,1600,900,'#0c0b0b'),.563*show*(1-away))
 g.font='400 32px Geist';g.letterSpacing='-.288px'
 const lines=msg.split('\n'),extra=(lines.length-1)*23
 const w=Math.max(wide,Math.ceil(Math.max(...lines.map(l=>g.measureText(l).width))+246))
 const scale=1.32*(.94+.06*show)*(1-.12*away),y=724+68*(1-show)+37*away-10*Math.sin(PI*show)
 layer(()=>{
   g.translate(800,y);g.scale(scale,scale);g.translate(-w/2,0)
   layer(()=>{shadow(53,15,.2);box(0,-59.5-extra,w,119+extra*2,'#fff',40)})
   layer(()=>{shadow(12,3,.1);box(0,-59.5-extra,w,119+extra*2,'#fff',40)})
   box(0,-59.5-extra,w,119+extra*2,'#0000001c',40,1.3)
   logo(32,-24,48)
   let u=clamp((t-at-.47)/speed)
   let n=Math.floor((u+.014*Math.sin(4*PI*u))*msg.length+.002)
   let tw=0,ty=11-extra
   msg.slice(0,n).split('\n').forEach((l,j)=>{ty=11-extra+j*46;tw=ui(l,106,ty,32,ink,400,-.009)})
   if(u<1||Math.floor((t-at)*3.6)%2===1)box(108+tw,ty-29,2.3,37,ink,1)
   dot(w-60,0,36-4.8*push,'#ccc')
   layer(()=>dot(w-60,0,36-4.8*push,ink),q(at+.43,.22))
   icon('up',w-60,0,38-5*push,'#fff',2)
 },show*(1-away))
 const p=q(send-.95,.83)
 const pos=800+1.32*(w/2-60)+6
 if(!msg.includes('recommendations')&&(t<send||msg.includes('dark mode')))layer(()=>cur(pos+123*(1-p),724+10+177*(1-p)-31*Math.sin(PI*p),1.22-.2*push),span(send-.97,send+.28,.2))
 return pos
}
function palette(night){
 dark=night
 ;[bg,fg,grey,sub,hair]=night?['#101011','#f6f6f7','#303033','#b1b1b4','#49494c']:['#fff','#0f0f0f','#f2f2f2','#606060','#d6d6d6']
}
function windowAt(x,y,z){
 layer(()=>{
  g.translate(x,y);g.scale(z,z)
  const r=25*clamp((1.2-z)*12)
  if(r>0){
   layer(()=>{shadow(52*z,18*z,.22);box(0,-52,1600,952,'#f6f6f7',r)})
   crop(0,-52,1600,952,r)
   box(0,-52,1600,52,'#f4f4f5')
   for(let j=0;j<3;j++)dot(30+27*j,-26,8,'#c1c1c2')
   ui('youtube.com',800,-17,25,'#505054',480,-.015,'center')
  }
  crop(0,0,1600,900)
  t=-2;youtube(false)
 })
}
// The composer floats in display coordinates while the page moves under it.
function overlayPrompt(...args){
 g.save();g.setTransform(1.2,0,0,1.2,0,0)
 const pos=reveal(...args)
 g.restore()
 return pos
}
function youtube(night){
 // Leave the scene clock running. The pointer arrives before the kick,
 // while one smooth camera move follows it and settles before contact.
 const promptStart=-.60, send=3.98
 palette(night)
 box(0,0,1600,900,bg)
 // The finished patch keeps the dimensions of its original stitching.
 const heightScale=.915
 const launch=q(5.24,.39),stitching=q(5.70,1.27),ready=q(6.96,.39)
 // Start exactly at the divider junction. Go around once and continue
 // straight across the divider. The needle follows the very same polyline.
 const corners=[[0,211],[0,19],[17,0],[453,0],[470,18],[470,720],[452,738],[17,738],[0,720],[0,211],[470,211]]
 const points=corners.map(([x,y])=>[1078+x,91+y*heightScale])
 const distance=[0]
 for(let i=1;i<points.length;i++)distance.push(distance[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]))
 const edge=distance[distance.length-2],length=edge+470
 const pitch=edge/Math.round(edge/24)
 function seam(p,draw=false){
  const d=p*length
  if(draw){g.beginPath();g.moveTo(...points[0])}
  for(let i=1;i<points.length;i++){
   if(d>=distance[i]){
    if(draw)g.lineTo(...points[i])
   }else{
    const f=clamp((d-distance[i-1])/(distance[i]-distance[i-1]))
    const end=points[i].map((v,j)=>lerp(points[i-1][j],v,f))
    if(draw)g.lineTo(...end)
    return end
   }
  }
  return points[points.length-1]
 }
 layer(()=>{
  layer(()=>{g.translate(0,-99);topbar()})
  layer(()=>{g.translate(51,91);player(1000)})
  if(launch<1)layer(()=>{
   g.translate(1078+656*launch,91+353*heightScale-36*Math.sin(launch*PI))
   g.rotate(.139*launch);g.translate(0,-353*heightScale);recommendations()
  })
  if(ready)layer(()=>{
   g.translate(1313,91+369*heightScale);let k=.96+.04*ready+.017*Math.sin(PI*ready);g.scale(k,k*heightScale);g.translate(-235,-369);chapters()
  },ready)
  if(t>5.70&&t<7.38)layer(()=>{
   g.setLineDash([pitch*.54,pitch*.46]);g.lineDashOffset=pitch*.27
   g.lineWidth=4.5;g.strokeStyle=ink;g.lineJoin='round';g.lineCap='round'
   seam(stitching,true);g.stroke()
  },1-ready)
  if(t>=5.24&&t<5.57)layer(()=>{
   for(let j of [-1,0,1])line(1084+launch*91,91+353*heightScale+j*27,1115+launch*164,91+353*heightScale+j*57,ink,4)
  },1-q(5.28,.27))
 })
 const start=overlayPrompt('Replace recommendations with\nthe video description and chapters.',promptStart+.45,send,2.55,810)
 if(t>=promptStart-1e-6&&t<send){
  const travel=q(promptStart+2.91,1.51),tip=1525/1.2
  let tx=lerp(tip,start||tip,travel)+67*Math.sin(PI*travel)
  let ty=lerp(617/1.2,734,travel)+13*Math.sin(PI*q(promptStart,2.91))
  cur(tx,ty,1.34/1.2+.103*travel-.20*press(send))
 }
 if(t>=send&&t<9.2)layer(()=>{
  const lean=q(send,.48),hit=q(5.055,.19),spring=q(5.24,.44)
  const windup=q(4.65,.35)*(1-hit)
  let x=lerp(start||1261,929,lean)-35*windup+149*hit-94*Math.sin(PI*spring)
  let y=lerp(734,91+353*heightScale,lean)-74*Math.sin(PI*lean)+19*Math.sin(PI*spring)-142*heightScale*spring
  let turn=-.38*windup+1.87*hit-.56*Math.sin(PI*lean)-1.87*spring
  if(t>=5.7){
   let [u,v]=seam(stitching),seek=q(7.41,.79)
   x=lerp(u,1312,seek)-49*Math.sin(PI*seek);y=lerp(v,91+533*heightScale,seek)
   turn=.26*Math.sin(stitching*PI*10)
  }
  g.translate(x,y);g.rotate(turn)
  cur(0,0,1.16-.16*press(send)+.37*Math.sin(PI*hit)-.18*press(8.34))
 },1-q(8.69,.4))
}
function watch(x,y,size,col,sec){
 layer(()=>{g.translate(x,y);g.scale(size/32,size/32);g.lineWidth=2.3;g.strokeStyle=col
 g.beginPath();g.arc(0,1.7,12.2,0,2*PI);g.stroke()
 line(-3.9,-14,3.9,-14,col,2.5);line(0,-14,0,-11,col,2.3);line(8,-7.4,10.8,-10.6,col,2.1)
 line(0,1.7,7.4*Math.sin(sec*2*PI),1.7-7.4*Math.cos(sec*2*PI),col,2.3);dot(0,1.7,1.7,col)})
}
function foodImage(i,x,y,w,h){
 let a=im[4],th=a.height/2-5,tw=Math.min(a.width-3,th*w/h),sh=tw*h/w
 g.drawImage(a,(a.width-tw)*.5,(i+.5)*a.height/2-sh/2,tw,sh,x,y,w,h)
}
function bake(night,zoom){
 const paper=night?'#171719':'#fffefa',text=night?'#f7f6f4':'#211f1b',muted=night?'#b4b3b5':'#66625a',accent=night?'#ff987d':'#a7331c',rule=night?'#434346':'#d5d0c9'
 const start=7.41,active=t>=start
 box(0,0,1600,900,paper)
 layer(()=>{
  line(0,94,1600,94,rule,1.4)
  icon('menu',78,48,28,text)
  serif('Bread & Butter',136,61,43,accent,700,-.057)
  ;['Recipes','Baking','How-to','About'].forEach((s,i)=>ui(s,588+i*142,56,22,text,510,-.018))
  icon('search',1454,48,31,text);icon('bookmark',1514,48,28,text)
  ui('Recipes    /    Bread    /    Focaccia',86,154,19,muted,440,-.009)
  serif('Rosemary Focaccia',83,239,67,text,500,-.045)
  for(let i=0;i<5;i++)layer(()=>{g.translate(778+28*i,207);path(shapes.star,accent)})
  ui('4.9   (146 reviews)',935,226,21,muted,470)
  icon('bookmark',1296,213,25,text);ui('Save',1321,221,21,text,490)
  icon('share',1417,212,25,text);ui('Share',1441,221,21,text,490)
  line(86,276,1514,276,rule,1.2)
  layer(()=>{crop(86,319,357,204,4);foodImage(0,86,319,357,204)})
  ui('Ingredients',86,586,31,text,640,-.03)
  ui('1 loaf',442,584,20,muted,440,-.01,'right')
  ;['500 g bread flour','375 ml lukewarm water','2 tsp instant yeast','1½ tsp fine sea salt','3 tbsp olive oil','2 sprigs fresh rosemary'].forEach((s,i)=>{
   box(88,615+43*i,19,19,rule,4,1.9);serif(s,124,633+43*i,23.5,text,400,-.006)
  })
  line(502,319,502,867,rule)
  ui('Directions',567,343,34,text,630,-.031)
  const rows=[
   ['Mix the flour, yeast and salt in a large bowl. Stir in the water','and olive oil, then knead until smooth, about ',10,'.'],
   ['Transfer the dough to an oiled bowl. Cover with a damp towel','and let it rise in a warm place for ',60,', until doubled.'],
   ['Stretch the dough into an oiled pan. Dimple with your fingers,','then top with rosemary. Bake at 425°F for ',25,'.']]
  const targets=[]
  rows.forEach(([a,b,m,c],i)=>{
   let y=414+i*161
   if(i)line(567,y-59,1513,y-59,rule)
   ui(String(i+1)+'.',567,y,29,accent,620)
   serif(a,627,y,30,text,400,-.016)
   let xx=627+serif(b,627,y+54,30,text,400,-.016)
   let label=m+' minutes',on=i===2&&active,begin=4.78+i*.79,f=q(begin+.43,.24)
   let plain=g.measureText(label).width,w=lerp(plain,194,q(begin-.06,.22)),cy=y+43
   targets.push({x:xx,y:cy,begin})
   layer(()=>serif(label,xx+(w-plain)*.5,y+54,30,text,400,-.016),1-f)
   serif(c,xx+w+2,y+54,30,text,400,-.016)
   if(f){
    let fg2=on?paper:text
    layer(()=>{
     g.translate(xx+w/2,cy);let z=1-.065*Number(i===2)*press(start)+.055*Math.sin(PI*f);g.scale(z,z);g.translate(-97,0)
     box(0,-26,194,52,on?text:night?'#37373a':'#eee8de',28)
     watch(28,-1,26,fg2,on?(t-start)/60:.105)
     if(!on)ui(label,51,9,26,text,510,-.035)
     else{
      let time=1500-Math.floor(t-start)
      ui(Math.floor(time/60)+':'+String(time%60).padStart(2,'0'),51,11,31,fg2,560,-.029)
      box(153,-10,4,20,fg2,2);box(162,-10,4,20,fg2,2)
     }
    },f)
   }
  })
  if(t<4.09||t>8.08)return
  // The camera scales around the recipe. Transform the send button into
  // page coordinates once, then carry a single cursor through all three loops.
  let x=1502+(800+1.32*(timerButton/2-60)+6-1502)/zoom,y=837+(734-837)/zoom
  let bend=0
  for(const [i,o] of targets.entries()){
   const left=o.x+26,right=o.x+168,r=25,L=right-left,half=PI*r
   const capsule=u=>{
    let d=u*(L*2+2*half)
    if(d<L)return [right-d,o.y-r]
    d-=L
    if(d<half)return [left-r*Math.sin(d/r),o.y-r*Math.cos(d/r)]
    d-=half
    if(d<L)return [left+d,o.y+r]
    d-=L
    return [right+r*Math.sin(d/r),o.y+r*Math.cos(d/r)]
   }
   const go=i?o.begin-.245:4.09
   if(t<go)break
   let move=q(go,o.begin-go),f=q(o.begin,.545)
   let [u,v]=capsule(f)
   x=lerp(x,u,move)+(i?51:-36)*Math.sin(PI*move)
   y=lerp(y,v,move)-(i?11:19)*Math.sin(PI*move)
   bend=.24*Math.sin(2*PI*f)-.20*Math.sin(PI*move)
   layer(()=>stitch(capsule,0,f,2.05,text,7,6),1-q(o.begin+.575,.235))
  }
  let aim=q(6.935,.365),out=q(7.54,.45)
  x=lerp(x,targets[2].x+109,aim)+60*out
  y=lerp(y,targets[2].y+2,aim)+46*out
  layer(()=>{g.translate(x,y);g.rotate(bend);cur(0,0,1.21/zoom**.72-.15*press(start))},1-out)
 })
}
function recipe(night,zoom){
 const label='Make every time estimate a clickable timer.'
 g.font='400 32px Geist';g.letterSpacing='-.288px'
 timerButton=Math.max(920,Math.ceil(g.measureText(label).width)+246)
 bake(night,zoom)
 overlayPrompt(label,.35,4.09,2.03,timerButton)
}
let timerButton
function wiki(night){
 palette(night)
 box(0,0,1600,900,bg)
 icon('menu',71,65,30,fg);g.drawImage(im[6],109,26,73,73)
 serif('W',191,62,43,fg,400,-.055);serif('IKIPEDI',231,62,31,fg,400,.016);serif('A',350,62,39,fg)
 serif('The Free Encyclopedia',191,86,18,fg,400,-.024)
 box(441,39,585,45,hair,2,1.5);icon('search',465,61,22,sub)
 tx('Search Wikipedia',489,69,20,sub)
 box(925,39,101,45,grey,2);tx('Search',945,69,20,fg,600)
 const link=night?'#9fc3f3':'#3561b0'
 tx('Donate',1234,69,19,link);tx('Create account',1327,69,19,link);tx('Log in',1474,69,19,link)
 tx('Contents',66,206,23,fg,650);line(66,227,276,227,hair)
 ;['(Top)','Taxonomy','Description','Distribution','Behaviour','In culture'].forEach((s,i)=>tx(s,66,276+51*i,21,i?link:fg))
 serif('Kingfisher',326,217,72,fg,400,-.032);line(326,244,1535,244,hair,2)
 tx('Article',326,288,23,fg);tx('Talk',414,288,23,link)
 tx('Read',1157,288,23,fg);tx('Edit',1247,288,23,link);tx('View history',1326,288,23,link)
 line(326,307,1535,307,hair);line(326,307,393,307,fg,3)
 tx('From Wikipedia, the free encyclopedia',326,354,21,fg)
 ;['Kingfishers are a family of brightly coloured birds','found on every continent except Antarctica. Many','species hunt from a perch near water. They have','large heads, long, sharp bills and short legs.'].forEach((s,i)=>tx(s,326,424+i*48,32,fg))
 serif('Description',326,675,48,fg);line(326,699,1027,699,hair)
 tx('The plumage of most kingfishers is bright, with',326,756,32,fg)
 tx('green and blue among the most common colours.',326,804,32,fg)
 box(1099,363,437,485,grey,1);box(1099,363,437,485,hair,1,1)
 tx('Kingfisher',1317,410,29,fg,700,'Roboto',0,'center')
 let a=im[5],w=Math.min(a.width,a.height*399/349),h=w*349/399
 g.drawImage(a,(a.width-w)/2,(a.height-h)*.45,w,h,1118,434,399,349)
 tx('Azure kingfisher',1317,821,22,fg,400,'Roboto',0,'center')
}
// World coordinates are in 1600 x 900 page units. A single transform moves
// the glass, page, cursor and surrounding desktop together.
function desktopCamera(sec){
 const position=(z,cx,cy,radius=0)=>({z,tx:800-(800+cx)*z,ty:450-(450+cy)*z,radius})
 const around=(x,y,ax,ay,z)=>position(z,x+(ax-800)*(1-1/z),y+(ay-450)*(1-1/z))
 const focus=around(-863,0,1532,493,1+.18*ease((sec-16.66)/.92))
 if(sec<=21.29)return focus
 if(sec<23.15){
  // One arc through the wide view. The camera never targets fit-to-window.
  const u=(sec-21.29)/1.86,p=ease(u)
  const rise=Math.sin(PI*u)**2
  const z=Math.exp(Math.log(1.18)*(1-p)+Math.log(.536)*rise)
  const cx=lerp(-863+732*(1-1/1.18),0,p)
  const cy=lerp(43*(1-1/1.18),994,p)
  return position(z,cx,cy,27*ease(rise*4))
 }
 const close=around(0,994,1502,837,1+.52*ease((sec-27.32)/.77))
 if(sec<=32.09)return close
 const wide=position(.423,0,497,27)
 if(sec>=33.94)return wide
 // Share one easing factor for translation and scale so every visible
 // point follows a straight line from the timer close-up to the wide shot.
 const u=(sec-32.09)/1.85
 const travel=u*u*(3-2*u)
 const z=close.z*(wide.z/close.z)**travel
 const p=(close.z-z)/(close.z-wide.z)
 return {z,tx:lerp(close.tx,wide.tx,p),ty:lerp(close.ty,wide.ty,p),radius:27*ease(p*3)}
}
function screen(sec){
 g.setTransform(1.2,0,0,1.2,0,0);g.globalAlpha=1;g.imageSmoothingQuality='high'
 t=sec
 const {z,tx:worldX,ty:worldY,radius}=desktopCamera(sec),exit=q(38.76,.79)
 function desk(night){
  box(0,0,1600,900,night?'#27272a':'#e7e7e6')
  if(radius>0)layer(()=>{
   const r=51*z
   for(let x=(worldX+800*z)%r-r;x<1600;x+=r)if(x>0)
    for(let y=(worldY+450*z)%r-r;y<900;y+=r)if(y>0)dot(x,y,1.08,night?'#ffffff25':'#18181a27')
  })
  const panes=[[-863,0,'youtube.com',youtube,12.4],[0,994,'breadandbutter.com',recipe,23.15],[863,0,'wikipedia.org',wiki,0]]
  for(let [x,y,name,paint,base] of panes){
   const xx=worldX+x*z,yy=worldY+y*z
   if(xx>1600||xx+1600*z<0||yy-50*z>900||yy+900*z<0)continue
   layer(()=>{
    g.translate(xx,yy);g.scale(z,z);const r=radius
    let bar=night?'#343436':'#f6f6f7'
    if(radius>0){
     layer(()=>{shadow(41*z,15*z,.24);box(0,-52,1600,952,bar,r)})
     crop(0,-52,1600,952,r);box(0,-52,1600,52,bar)
     for(let i=0;i<3;i++)dot(30+i*27,-26,8,night?'#68686b':'#c1c1c2')
     ui(name,800,-17,25,night?'#eee':'#505054',480,-.015,'center')
    }
    crop(0,0,1600,900)
    t=sec-base;paint(night,z);t=sec
   })
  }
 }
 let shade=q(36.78,1.11)
 if(shade<1)desk(false)
 if(shade>0)layer(()=>{g.beginPath();g.arc(1189,735,1490*shade,0,2*PI);g.clip();desk(true)})
 reveal('Give every site dark mode.',33.83,36.7,1.31,704)
 if(exit>0)layer(()=>{
  let r=exit*1840
  g.beginPath();g.arc(1580,895,r,0,2*PI);g.clip();g.drawImage(window.paperScene,0,0,1600,900)
 })
}
return {screen,lockup,ui,layer,stitch,cur,windowAt}
})()
