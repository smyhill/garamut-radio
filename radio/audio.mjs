import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { measureWaveform } from './peaks.mjs'

export const run = promisify(execFile)
export const sampleRate = 44100
const bytesPerSecond = sampleRate * 4
export const maxSeconds = 1800

export async function findEncoder() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  try {
    return (await run('which', ['ffmpeg'])).stdout.trim()
  } catch {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return 'ffmpeg'
    const bundled = new URL('../../work/audio-pkgs/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v9.0', import.meta.url)
    return (await stat(bundled).catch(() => null)) ? fileURLToPath(bundled) : 'ffmpeg'
  }
}

export async function decodeAudio(ffmpeg, input, output, format = 'mp3', signal) {
  await run(ffmpeg, [
    '-nostdin', '-v', 'error', '-xerror', '-n', '-protocol_whitelist', 'file,pipe', '-f', format,
    '-i', input, '-map', '0:a:0', '-t', String(maxSeconds + 1),
    '-ar', String(sampleRate), '-ac', '2', '-f', 's16le', output,
  ], { timeout: 90_000, signal })
}

export async function readWaveform(file) {
  let last = Buffer.alloc(0)
  let duration = 0
  const peaks = []
  for await (const part of createReadStream(file, { highWaterMark: bytesPerSecond })) {
    const buffer = last.length ? Buffer.concat([last, part]) : part
    if (buffer.length < bytesPerSecond) {
      last = buffer
      continue
    }
    peaks.push(...measureWaveform(buffer.subarray(0, bytesPerSecond), sampleRate).peaks)
    duration++
    last = buffer.subarray(bytesPerSecond)
  }
  if (last.length) {
    const tail = measureWaveform(last, sampleRate)
    peaks.push(...tail.peaks)
    duration += tail.duration
  }
  return { peaksPerSecond: 60, duration, peaks }
}

export async function encodePersonalAudio(ffmpeg, input, output, originalMp3) {
  const source = originalMp3
    ? ['-protocol_whitelist', 'file,pipe', '-f', 'mp3', '-i', originalMp3, '-c:a', 'copy']
    : ['-f', 's16le', '-ar', String(sampleRate), '-ac', '2', '-i', input, '-c:a', 'libmp3lame', '-q:a', '2']
  await run(ffmpeg, [
    '-nostdin', '-v', 'error', '-n', ...source, '-map', '0:a:0', '-map_metadata', '-1', output,
  ], { timeout: 120_000 })
}
