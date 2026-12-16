const pages=(()=>{
const PI=Math.PI, im=images
const clamp=t=>Math.max(0,Math.min(1,t)),ease=x=>(x=clamp(x),x*x*x*(10+x*(-15+6*x))),lerp=(a,b,x)=>a+(b-a)*x
let t=0,version=0,dark=false,bg,fg,grey,sub,hair
const q=(s,d=.6)=>ease((t-s)/d),span=(s,e,a=.45)=>q(s,a)*(1-q(e-a,a))
function layer(fn,o=1){if(o<.001)return;g.save();g.globalAlpha*=clamp(o);fn();g.restore()}
function box(x,y,w,h,c,r=0,b=0){if(w<=0||h<=0)return;g.beginPath();g.roundRect(x,y,w,h,r);if(b){g.lineWidth=b;g.strokeStyle=c;g.stroke()}else{g.fillStyle=c;g.fill()}}
function crop(x,y,w,h,r=0){g.beginPath();g.roundRect(x,y,w,h,r);g.clip()}
function dot(x,y,r,c){g.beginPath();g.arc(x,y,r,0,PI*2);g.fillStyle=c;g.fill()}
function path(d,c,w=0){let p=new Path2D(d);if(w){g.lineWidth=w;g.strokeStyle=c;g.lineJoin='round';g.lineCap='round';g.stroke(p)}else{g.fillStyle=c;g.fill(p)}}
function line(x,y,u,v,c,w=1){path('M'+x+' '+y+'L'+u+' '+v,c,w)}
function tx(s,x,y,n,c=fg,w=400,f='Roboto',ls=0,align='left'){g.font=w+' '+n+'px "'+f+'",Arial';g.fillStyle=c;g.letterSpacing=n*ls+'px';g.textAlign=align;g.fillText(s,x,y);return g.measureText(s).width}
const ui=(s,x,y,n,c=fg,w=460,ls=-.023,align)=>tx(s,x,y,n,c,w,'Geist',ls,align)
const logo=(x,y,w,invert=false)=>g.drawImage(im[invert?3:2],x,y,w,w)
function lockup(x,y,size,invert=true){layer(()=>{g.font='700 '+size+'px Oxanium';g.letterSpacing=-size*.02+'px';let w=g.measureText('eyepatch').width,h=g.measureText('E').actualBoundingBoxAscent*1.5,s=x-(w+h+size*.28)/2;logo(s,y-h/2,h,invert);tx('eyepatch',s+h+size*.28,y+.255*size,size,invert?'white':'#151516',700,'Oxanium',-.02)})}
function shadow(b,y,a=.23){g.shadowColor='rgba(0,0,0,'+a+')';g.shadowBlur=b*renderScale;g.shadowOffsetY=y*renderScale}
function cur(x,y,z=1){layer(()=>{g.translate(x,y);g.scale(z,z);let d='M0 0L2 38L12 29L20 46L28 42L19 26L33 25Z';shadow(4,2);path(d,'white',4.5);path(d,'#101011')})}
const shapes={menu:'M3 5h18M3 12h18M3 19h18',arrow:'M4 12h16M11 5l-7 7 7 7',reload:'M19 8a8 8 0 1 0 .7 7M20 3v6h-6',search:'M17 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15.4 15.4L21 21',mic:'M9 5a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4',bell:'M3 18h18l-2.5-4V9A6.5 6.5 0 0 0 12 2.5 6.5 6.5 0 0 0 5.5 9v5zM10 21q2 2 4 0',close:'M5 5l14 14M19 5L5 19',plus:'M4 12h16M12 4v16',like:'M7 21H3V10H7L13 2q3 0 1 7H20Q23 9 21 14L19 20Q19 21 16 21H7V10',share:'M3 19Q3 9 14 8V3L22 11 14 18V13Q7 13 3 19Z',volume:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14',screen:'M3 9V4h6M15 4h6v5M21 15v5h-6M9 20H3v-5',gear:'M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',star:'M12 2 15 9 22 9 16.5 14 18 21 12 17 6 21 7.5 14 2 9 9 9Z',up:'M12 20V4M5 11l7-7 7 7',down:'M6 9l6 6 6-6',tune:'M4 8h6m4 0h6M4 16h2m4 0h10M10 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 16a2 2 0 1 0 4 0 2 2 0 1 0-4 0',globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2Q4 12 12 22Q20 12 12 2',bookmark:'M5 3h14v18l-7-5-7 5Z'}
function icon(k,x,y,n=23,c=fg,w=1.65,a=0){layer(()=>{g.translate(x,y);g.rotate(a);g.scale(n/24,n/24);g.translate(-12,-12);path(shapes[k],c,w)})}
function dots(x,y,c,hor=false){for(let i=-1;i<2;i++)dot(x+(hor?6*i:0),y+(hor?0:6*i),1.65,c)}
function ytMark(x,y,w){box(x,y,w,w*.69,'#ff0033',w*.2);layer(()=>{g.translate(x,y);g.scale(w,w);path('M.405 .177L.699 .345L.405 .515Z','#fff')})}
function avatar(x,y,r,c,s){dot(x,y,r,c);tx(s,x,y+r*.355,r*1.03,'white',500,'Roboto',0,'center')}
function topbar(){
icon('menu',43,136,25);ytMark(85,122,40);tx('YouTube',130,148,32,fg,700,'Roboto Condensed',-.067)
box(460,113,651,46,hair,26,1.3);layer(()=>{crop(460,113,651,46,26);box(1039,113,72,46,grey)});line(1039,114,1039,157,hair)
tx('Search',480,143,19,sub);icon('search',1074,135,25);dot(1156,136,23,grey);icon('mic',1156,136,24);box(1339,115,122,42,grey,22);icon('plus',1363,136,25);tx('Create',1384,142,17,fg,500);icon('bell',1496,136,26);avatar(1555,136,19,'#465a6b','J')
}
let recs=[['Inside a Designer’s Tiny','Tokyo Apartment','Open House','1.4M views • 2 months ago','14:32'],['The Best Records I Bought','This Year','Side B','352K views • 3 weeks ago','22:16'],['I Took One Camera to Japan','for 30 Days','Tom Asher','599K views • 5 days ago','12:41'],['Why Tokyo Still Has','Listening Bars','In Good Company','82K views • 2 days ago','18:07'],['The Rise and Fall of the','Boombox','Signal Path','2.1M views • 1 year ago','9:54'],['A Rainy Night in Shinjuku','Tokyo in 4K','Night Walks','763K views • 4 months ago','42:28']]
function thumb(i,x,y,w,h){let a=im[1];layer(()=>{crop(x,y,w,h,11);g.drawImage(a,(i%2)*a.width/2+2,Math.floor(i/2)*a.height/3+2,a.width/2-4,a.height/3-4,x,y,w,h)})}
function recommendations(){
const filters=[['All',52],['From Still Life',133],['Interiors',95],['Music',77],['Mixes',75]]
let left=0
layer(()=>{crop(0,0,470,700);for(let [f,w] of filters){box(left,0,w,38,!left?fg:grey,10);tx(f,left+w/2,25,16,!left?bg:fg,500,'Roboto',0,'center');left+=w+11}})
recs.forEach(([s,s2,c,m,d],i)=>{let y=57+i*134
layer(()=>{g.translate(0,y)
layer(()=>{thumb(i,0,0,213,119);box(154,91,53,23,'#000b',5);tx(d,180,108,14,'white',500,'Roboto',0,'center')
tx(s,226,20,17.5,fg,500);tx(s2,226,42,17.5,fg,500);tx(c,226,71,15.5,sub);tx(m,226,94,15.5,sub);dots(463,15,fg)})
})})
}
function player(w,wire){
let h=w*9/16
layer(()=>{crop(0,0,w,h,15);photo(jumped()?3:1,0,0,w,h)
let grad=g.createLinearGradient(0,h-145,0,h);grad.addColorStop(0,'#0000');grad.addColorStop(1,'#000b');box(0,h-145,w,145,grad)
let Y=h-34, pos=jumped()?454:258
for(let j=0;j<chap.length;j++){let a=19+(w-38)*chap[j][0]/832,b=19+(w-38)*(chap[j+1]?.[0]||832)/832-4,mid=19+(w-38)*pos/832
box(a,Y-37,b-a,5,'#ffffff59',2);if(mid>a)box(a,Y-37,Math.min(mid,b)-a,5,'#ff0033',2)}
dot(19+(w-38)*pos/832,Y-35,7,'#ff0033')
box(18,Y-23,45,45,'#151515aa',24);path('M35 '+(Y-10)+'v19l16-9.5z','white')
box(72,Y-23,152,45,'#191919ab',25);icon('volume',96,Y,24,'#fff');tx(jumped()?'7:34 / 13:52':'4:18 / 13:52',121,Y+6,16,'white',500)
box(w-212,Y-23,196,45,'#191919aa',25);box(w-192,Y-10,27,20,'white',4,2);tx('CC',w-189,Y+5,14,'white',700);icon('gear',w-134,Y,24,'white',2.2);box(w-102,Y-9,25,17,'white',2,2);icon('screen',w-43,Y,25,'white',2.3)})
tx('My listening room in Tokyo',0,h+44,29,fg,700,'Roboto',-.025)
let y=h+91;dot(23,y,23,'#383c37');tx('sl',22,y+8,23,'white',600,'Georgia',-.06,'center');tx('Still Life',60,y-1,19,fg,700);tx('184K subscribers',60,y+20,15,sub)
box(213,y-21,121,43,fg,24);tx('Subscribe',273,y+6,17,bg,500,'Roboto',0,'center')
let x=w-454;box(x,y-21,168,43,grey,24);icon('like',x+28,y,22);tx('12K',x+51,y+6,17,fg,500);line(x+103,y-12,x+103,y+12,hair);icon('like',x+135,y,22,fg,1.6,PI)
box(x+180,y-21,118,43,grey,22);icon('share',x+205,y,23);tx('Share',x+229,y+6,17,fg,500)
box(x+310,y-21,107,43,grey,22);icon('bookmark',x+334,y,22);tx('Save',x+357,y+6,17,fg,500)
dot(w-22,y,22,grey);dots(w-22,y,fg,true)
if(t>5.22){tx('246 Comments',0,y+83,24,fg,700);ui('Sort by',252,y+83,18,fg,500);icon('tune',224,y+76,19,fg);return}
box(0,y+42,w,149,grey,14);tx('428K views   3 weeks ago',18,y+72,17,fg,500);tx('A tour of my listening room, from the speakers to the records I keep coming back to.',18,y+99,17,fg);tx('…more',18,y+126,17,fg,500)
}
const chap=[[0,'Welcome',[0,196,994]],[167,'The listening room',[0,0,1672]],[331,'Speaker placement',[35,264,702]],[454,'The turntable',[302,264,893]],[599,'Lighting the room',[771,201,798]],[728,'My record collection',[274,546,698]]]
const ink='#19191b'
const jumped=()=>t>=8.34
function photo(j,x,y,w,h){const [u,v,l]=chap[j][2];g.drawImage(im[0],u,v,l,l*9/16,x,y,w,h)}
function chapters(){
 const active=jumped()?3:1
 box(0,0,470,738,bg,16);box(0,0,470,738,hair,16,1.7)
 tx('Description',24,46,27,fg,700,'Roboto',-.02)
 tx('428K views  •  3 weeks ago',24,82,18,sub,500)
 tx('A tour of my listening room, from the',24,122,22,fg)
 tx('speakers to the records I keep coming',24,153,22,fg)
 tx('back to.',24,184,22,fg)
 line(1,211,469,211,hair,1.4)
 tx('Chapters',24,255,27,fg,700,'Roboto',-.02)
 chap.forEach(([time,title],i)=>{
  let y=275+75*i
  let hot=active===i
  if(hot||i===3&&t>8.08)box(8,y,454,74,hot?grey:bg,11)
  if(hot)path('M16 '+(y+31)+'l9 6 -9 6z',fg)
  layer(()=>{crop(34,y+8,104,59,7);photo(i,34,y+8,104,59)})
  tx(title,157,y+31,21,fg,500,'Roboto',-.008)
  tx(Math.floor(time/60)+':'+String(time%60).padStart(2,'0'),157,y+56,17,dark?'#91bcff':'#065fd4',500)
 })
}
