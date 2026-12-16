import Foundation
import AVFoundation
import CoreGraphics
import ImageIO
let out = URL(fileURLWithPath: CommandLine.arguments[1])
let fps=Int(CommandLine.arguments[2])!,scale=Int(CommandLine.arguments[3])!
precondition(scale == 1 || scale == 2)
let w=1920*scale,h=1080*scale
let bitRate = scale == 2 ? 60000000 : (fps == 30 ? 8000000 : 13200000)
precondition(fps == 30 || fps == 60)
let av=try AVAssetWriter(outputURL:out,fileType:.mp4)
av.shouldOptimizeForNetworkUse=true
let inp=AVAssetWriterInput(mediaType:.video,outputSettings:[AVVideoCodecKey:AVVideoCodecType.h264,AVVideoWidthKey:w,AVVideoHeightKey:h,AVVideoCompressionPropertiesKey:[AVVideoAverageBitRateKey:bitRate,AVVideoMaxKeyFrameIntervalKey:30,AVVideoAllowFrameReorderingKey:false]])
let adapter=AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:inp,sourcePixelBufferAttributes:[kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,kCVPixelBufferWidthKey as String:w,kCVPixelBufferHeightKey as String:h])
av.add(inp)
guard av.startWriting() else{fatalError("\(String(describing:av.error))")}
av.startSession(atSourceTime:.zero)
let std=FileHandle.standardInput
func read(_ n:Int)->Data{var d=Data();while d.count<n{let part=std.readData(ofLength:n-d.count);if part.count==0{exit(3)};d.append(part)};return d}
let space=CGColorSpaceCreateDeviceRGB()
for f in 0..<(fps*103/2){
autoreleasepool{
let n=read(4).reduce(0){$0*256+Int($1)}
let bytes=read(n)
let im=CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithData(bytes as CFData,nil)!,0,nil)!
precondition(im.width == w && im.height == h, "Expected a native-resolution frame")
while !inp.isReadyForMoreMediaData{if av.status == .failed{fatalError("\(String(describing:av.error))")};Thread.sleep(forTimeInterval:0.004)}
var pix:CVPixelBuffer?
CVPixelBufferPoolCreatePixelBuffer(nil,adapter.pixelBufferPool!,&pix)
let b=pix!
CVPixelBufferLockBaseAddress(b,[])
let g=CGContext(data:CVPixelBufferGetBaseAddress(b),width:w,height:h,bitsPerComponent:8,bytesPerRow:CVPixelBufferGetBytesPerRow(b),space:space,bitmapInfo:CGBitmapInfo.byteOrder32Little.rawValue|CGImageAlphaInfo.premultipliedFirst.rawValue)!
g.draw(im,in:CGRect(x:0,y:0,width:w,height:h))
CVPixelBufferUnlockBaseAddress(b,[])
guard adapter.append(b,withPresentationTime:CMTime(value:Int64(f),timescale:Int32(fps))) else{fatalError("\(String(describing:av.error))")}
}}
inp.markAsFinished()
let done=DispatchSemaphore(value:0);av.finishWriting{done.signal()};done.wait()
guard av.status == .completed else{fatalError("\(String(describing:av.error))")}
print("Video finished")
