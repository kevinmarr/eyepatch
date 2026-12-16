const {chromium}=require('playwright'),fs=require('fs'),{spawn}=require('child_process')
const read=p=>fs.readFileSync(p,'utf8'),link=(p,m='image/png')=>'data:'+m+';base64,'+fs.readFileSync('assets/'+p).toString('base64')
const font=link('Geist-Variable.woff2','font/woff2')
let i=0,css=read('assets/type.css').replace(/url\([^)]+\)/g,()=> 'url('+link('font'+(i++)+'.ttf','font/ttf')+')')
const images=[link('room.png'),link('thumbs.png'),link('eyepatch.svg','image/svg+xml'),'data:image/svg+xml;base64,'+Buffer.from(read('assets/eyepatch.svg').replace('#19191B','#ffffff')).toString('base64'),link('bake.png'),link('0.jpg','image/jpeg'),link('globe.png')]
const code=['flag.js','opening.js','pages.js','scenes.js','finish.js'].map(read).join('\n')
const scale = Number(process.argv[3] ?? 1)
if (![1, 2].includes(scale)) throw Error('Expected render scale 1 or 2')
const html='<!doctype html><meta charset=utf-8><title>Eyepatch · A tiny mutiny</title><style>@font-face{font-family:Geist;src:url('+font+');font-weight:100 900}'+css+'body{margin:0;background:#000;display:grid;place-items:center;height:100svh}canvas{display:block;width:min(100vw,177.77778vh)}</style><canvas width='+1920*scale+' height='+1080*scale+'></canvas><script>const renderScale='+scale+';const images='+JSON.stringify(images)+'.map(s=>{let i=new Image();i.src=s;return i});\n'+code+'<\/script>'
;(async()=>{
let browser=await chromium.launch({channel:'chromium',headless:true})
try{
let page=await browser.newPage({viewport:{width:1280,height:720}})
page.on('pageerror',e=>{throw e})
await page.setContent(html);await page.evaluate(()=>window.ready)
const poster = await page.evaluate(() => {
  film(8.8)
  return cv.toDataURL('image/jpeg', .94).split(',')[1]
})
const posterName = scale === 2 ? 'Eyepatch-Poster-4K.jpg' : 'Eyepatch-Poster-1080p.jpg'
fs.writeFileSync(posterName, Buffer.from(poster, 'base64'))
if (process.argv[2] === 'poster') return
if(!process.argv[2]){
const groups=[
 [20.58,20.8,20.95,21.08,21.21,21.36,21.5,21.64,21.78,21.96,22.13,22.32],
 [31.50,31.65,31.8,31.98,32.13,32.29,32.44,32.6,32.77,32.95,33.18,33.42],
 [12.8,16.10,16.24,16.81,17.11,18.36,19.73,22.6,26.99,27.47,28.83,37.55]]
for(const [idx,shots] of groups.entries()){
let check=await page.evaluate(shots=>{
 const review=document.createElement('canvas');review.width=1920;review.height=4*360
 let c=review.getContext('2d');c.imageSmoothingQuality='high'
 shots.forEach((s,i)=>{film(s);c.drawImage(cv,640*(i%3),360*Math.floor(i/3),640,360)})
 return review.toDataURL('image/jpeg',.95).split(',')[1]
},shots);fs.writeFileSync('review'+idx+'.jpg',Buffer.from(check,'base64'))
}
for(const sec of [20.88,21.09,21.44,21.79,22.25,31.97,32.26,32.53,33.38])fs.writeFileSync('check-'+sec+'.jpg',Buffer.from(await page.evaluate(s=>{film(s);return cv.toDataURL('image/jpeg',.97).split(',')[1]},sec),'base64'))
return
}
const fps = Number(process.argv[2])
if (![30, 60].includes(fps)) throw Error('Expected 30 or 60 fps')
const enc = spawn('./encode', ['Eyepatch-silent.mp4', String(fps), String(scale)], {
  stdio: ['pipe', 'inherit', 'inherit']
})
const end = new Promise((resolve, reject) => {
  enc.on('error', reject)
  enc.on('exit', resolve)
})
const frameCount = 51.5 * fps
try {
  for (let i = 0; i < frameCount; i += 10) {
    const count = Math.min(frameCount - i, 10)
    const frames = await page.evaluate(({i, count, fps, scale}) =>
      Array.from({length: count}, (_, j) => {
        film((i + j) / fps)
        return cv.toDataURL('image/jpeg', scale === 2 ? .99 : .968).split(',')[1]
      }), {i, count, fps, scale})
    for (const frame of frames) {
      const bytes = Buffer.from(frame, 'base64')
      const header = Buffer.alloc(4)
      header.writeUInt32BE(bytes.length)
      if (!enc.stdin.write(Buffer.concat([header, bytes]))) {
        await require('node:events').once(enc.stdin, 'drain')
      }
    }
    if (i % (4 * fps) === 0) console.log(i / fps)
  }
} finally {
  enc.stdin.end()
}
if (await end !== 0) throw Error('encode failed')
} finally { await browser.close() } })()
