import Foundation
import AVFoundation
func url(_ path:String) -> URL { URL(fileURLWithPath:path) }
let video=AVURLAsset(url:url("Eyepatch-silent.mp4"))
let audio=AVURLAsset(url:url("Mix-Backbeat.wav"))
let v=video.tracks(withMediaType:.video)[0]
let a=audio.tracks(withMediaType:.audio)[0]
let videoReader=try AVAssetReader(asset:video)
let audioReader=try AVAssetReader(asset:audio)
let frames=AVAssetReaderTrackOutput(track:v,outputSettings:nil)
let samples=AVAssetReaderTrackOutput(track:a,outputSettings:[AVFormatIDKey:kAudioFormatLinearPCM, AVLinearPCMBitDepthKey:16,AVLinearPCMIsFloatKey:false,AVLinearPCMIsBigEndianKey:false,AVLinearPCMIsNonInterleaved:false])
videoReader.add(frames);audioReader.add(samples)
let writer = try AVAssetWriter(outputURL:url("Eyepatch.mp4"),fileType:.mp4)
writer.shouldOptimizeForNetworkUse=true
let vid=AVAssetWriterInput(mediaType:.video,outputSettings:nil,sourceFormatHint:(v.formatDescriptions.first as! CMFormatDescription))
let snd=AVAssetWriterInput(mediaType:.audio,outputSettings:[AVFormatIDKey:kAudioFormatMPEG4AAC,AVSampleRateKey:48000, AVNumberOfChannelsKey:2, AVEncoderBitRateKey:256000])
writer.add(vid);writer.add(snd)
guard writer.startWriting() && videoReader.startReading() && audioReader.startReading() else { fatalError("Could not start") }
writer.startSession(atSourceTime:.zero)
let done=DispatchGroup()
func transfer(_ output:AVAssetReaderOutput,_ input:AVAssetWriterInput, _ id:String) {
 done.enter()
 input.requestMediaDataWhenReady(on:DispatchQueue(label:id)){
  while input.isReadyForMoreMediaData {
   guard let sample=output.copyNextSampleBuffer() else {input.markAsFinished();done.leave();return}
   if !input.append(sample){fatalError(String(describing:writer.error))}
  }
 }
}
transfer(frames,vid,"v")
transfer(samples,snd,"a")
guard done.wait(timeout:.now()+100) == .success else {fatalError("Encode timed out")}
writer.endSession(atSourceTime:video.duration)
let fin=DispatchSemaphore(value:0)
writer.finishWriting{fin.signal()};fin.wait()
guard writer.status == .completed else {fatalError(String(describing:writer.error))}
print(video.duration.seconds,audio.duration.seconds,writer.status.rawValue)
