import Foundation
import AVFoundation
import ImageIO
let asset=AVURLAsset(url:URL(fileURLWithPath:CommandLine.arguments[1]))
let track=asset.tracks(withMediaType:.video)[0]
print(asset.duration.seconds,track.naturalSize,track.nominalFrameRate)
let fps = Int(CommandLine.arguments[2])!
let scale=Int(CommandLine.arguments[3])!
precondition(scale == 1 || scale == 2)
precondition(fps == 60 || fps == 30)
precondition(track.nominalFrameRate == Float(fps))
precondition(track.naturalSize == CGSize(width:1920*scale,height:1080*scale))
precondition(abs(asset.duration.seconds - 51.5) < 0.00001)
precondition(asset.tracks(withMediaType:.audio).count == 1)
let reader=try AVAssetReader(asset:asset)
let o=AVAssetReaderTrackOutput(track:track,outputSettings:[kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA])
reader.add(o);reader.startReading()
var frame=0
var cameraEdge=[Int]()
var previousInk=0
var largestChange=0
var minInk=200000000
while let sample=o.copyNextSampleBuffer(){
 let t=CMSampleBufferGetPresentationTimeStamp(sample).seconds
 precondition(abs(t-Double(frame)/Double(fps))<0.00001)
 let tick=frame*(60/fps)
 if (981...1017).contains(tick), let pb=CMSampleBufferGetImageBuffer(sample){
  CVPixelBufferLockBaseAddress(pb,.readOnly)
  let bytes=CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to:UInt8.self)
  let strideY=CVPixelBufferGetBytesPerRow(pb)
  let edge=(10...128).first{bytes[($0*strideY+835*4)*scale+1]<170}!
  cameraEdge.append(edge)
  CVPixelBufferUnlockBaseAddress(pb,.readOnly)
 }
 if tick>=2808, let pb=CMSampleBufferGetImageBuffer(sample){
  CVPixelBufferLockBaseAddress(pb,.readOnly)
  let bytes=CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to:UInt8.self)
  let strideY=CVPixelBufferGetBytesPerRow(pb)
  if tick==3088 || tick==2930 || tick==2910 {
   var lo=1080,hi=0
   for y in 300..<750{
    for x in stride(from:360,to:1560,by:3) {
     if bytes[(y*strideY+x*4)*scale+1]<199 {lo=min(lo,y);hi=max(hi,y);break}
    }
   }
   print("Brand bounds",frame,lo,hi,"center",Double(lo+hi+1)/2)
  }
  var ink=0
  for y in stride(from:0,to:1080,by:4) {
   for x in stride(from:0,to:1920,by:4) {
    let px=bytes[(y*strideY+x*4)*scale+1]
    if x<44 && y<44 {precondition(px>220)}
    ink+=max(0,218-Int(px))
   }
  }
  CVPixelBufferUnlockBaseAddress(pb,.readOnly)
  if previousInk>0 {largestChange=max(largestChange,abs(previousInk-ink))}
  previousInk=ink
  minInk=min(minInk,ink)
 }
 frame+=1
}
precondition(reader.status == .completed && frame==fps*103/2)
print("Player top edge during windup",cameraEdge)
print("Decoded frames", frame,"End card minimum darkness sum",minInk,"max frame-to-frame change",largestChange)
if let audio=asset.tracks(withMediaType:.audio).first {
 let r=try AVAssetReader(asset:asset)
 let d=AVAssetReaderTrackOutput(track:audio,outputSettings:[AVFormatIDKey:kAudioFormatLinearPCM,AVLinearPCMBitDepthKey:16,AVLinearPCMIsFloatKey:false, AVLinearPCMIsNonInterleaved:false])
 r.add(d);r.startReading()
 var peak=0,n=0,energy=0.0
 while let sample=d.copyNextSampleBuffer(){
  let block=CMSampleBufferGetDataBuffer(sample)!
  let size=CMBlockBufferGetDataLength(block)
  var data=[Int16](repeating:0,count:size/2)
  data.withUnsafeMutableBytes{ raw in _=CMBlockBufferCopyDataBytes(block,atOffset:0,dataLength:size,destination:raw.baseAddress!) }
  for point in data {let value=abs(Int(point));peak=max(peak,value);energy+=Double(value*value);n+=1}
 }
 print("Audio",audio.timeRange.duration.seconds,"samples per channel",n/2,"peak",peak,"RMS",sqrt(energy/Double(n))/32768)
 precondition(r.status == .completed && peak > 0 && peak < 32767 && n == 2472000*2)
}
let gen=AVAssetImageGenerator(asset:asset)
gen.maximumSize=CGSize(width:800,height:450)
gen.requestedTimeToleranceAfter = .zero
gen.requestedTimeToleranceBefore = .zero
for i in [677,678,967,995,1029,1100,1214,1247,1256,1267,1284,1297,1310,1325,1339,1359,1428,1649,1716,1805,1895,1910,1927,1949,1957,1975,1994,2006,2030,2178,2300,2911,3089]{
 let im=try gen.copyCGImage(at:CMTime(value:Int64(i/(60/fps)),timescale:Int32(fps)),actualTime:nil)
 let dest=CGImageDestinationCreateWithURL(URL(fileURLWithPath:"frame-\(1080*scale)p\(fps)-\(i).jpg") as CFURL,"public.jpeg" as CFString,1,nil)!
 CGImageDestinationAddImage(dest,im,nil);CGImageDestinationFinalize(dest)
}
