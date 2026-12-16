import Foundation
import AVFoundation
let asset=AVURLAsset(url:URL(fileURLWithPath:CommandLine.arguments[1]))
let reader=try AVAssetReader(asset:asset)
let stream=AVAssetReaderTrackOutput(track:asset.tracks(withMediaType:.audio)[0],outputSettings:[AVFormatIDKey:kAudioFormatLinearPCM, AVLinearPCMBitDepthKey:32, AVLinearPCMIsFloatKey:true, AVLinearPCMIsNonInterleaved:false])
reader.add(stream);reader.startReading()
var bytes=Data()
while let sb=stream.copyNextSampleBuffer(){
 let block=CMSampleBufferGetDataBuffer(sb)!
 let n=CMBlockBufferGetDataLength(block)
 var d=Data(count:n)
 d.withUnsafeMutableBytes{ raw in _=CMBlockBufferCopyDataBytes(block,atOffset:0,dataLength:n,destination:raw.baseAddress!) }
 bytes.append(d)
}
precondition(reader.status == .completed)
try bytes.write(to:URL(fileURLWithPath:CommandLine.arguments[2]))
print(bytes.count)
