// Keep enough detail for a scrolling view of a few seconds of music, while
// serving only a small amplitude envelope instead of downloading audio twice.
const peaksPerSecond = 60
const channels = 2
const bytesPerSample = 2
const bytesPerFrame = channels * bytesPerSample

export function measureWaveform(pcm, sampleRate) {
  const frames = pcm.length / bytesPerFrame
  const peaks = []
  for (let bucket = 0, start = 0; start < frames; bucket++) {
    const end = Math.min(frames, Math.floor((bucket + 1) * sampleRate / peaksPerSecond))
    let peak = 0
    for (let byte = start * bytesPerFrame; byte < end * bytesPerFrame; byte += bytesPerSample) {
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(byte)))
    }
    peaks.push(Math.round(peak / 32768 * 255))
    start = end
  }
  return { peaksPerSecond, duration: frames / sampleRate, peaks }
}
