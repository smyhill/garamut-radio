import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Player } from './player'
import type { Play } from './types'

type WaveformData = {
  duration: number
  peaksPerSecond: number
  peaks: number[]
}

function useWaveform(id: string | undefined) {
  const [result, setResult] = useState<{ id: string; data: WaveformData }>()
  useEffect(() => {
    if (!id) return
    const request = new AbortController()
    void fetch('/api/waveforms/' + encodeURIComponent(id), { signal: request.signal }).then(async response => {
      if (!response.ok) return
      const data: WaveformData = await response.json()
      if (!request.signal.aborted) setResult({ id, data })
    }).catch(() => {
      // Playback and seeking still work if the waveform request fails.
    })
    return () => request.abort()
  }, [id])
  return result?.id === id ? result?.data : undefined
}

type Paint = (context: CanvasRenderingContext2D, width: number, height: number, reduced: boolean) => void

function useWaveCanvas(paint: Paint, moving = false) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const render = useRef(paint)

  const redraw = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    render.current = paint
    redraw.current?.()
  }, [paint])

  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return
    const target = element
    const ctx = context
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let width = 0
    let height = 0

    function draw() {
      if (width <= 0 || height <= 0) return
      ctx.clearRect(0, 0, width, height)
      render.current(ctx, width, height, motion.matches)
    }

    function measure() {
      const scale = Math.min(2, window.devicePixelRatio || 1)
      width = target.clientWidth
      height = target.clientHeight
      if (!width || !height) return
      target.width = Math.round(width * scale)
      target.height = Math.round(height * scale)
      ctx.setTransform(target.width / width, 0, 0, target.height / height, 0, 0)
      draw()
    }

    function animate() {
      draw()
      frame = requestAnimationFrame(animate)
    }

    function updateMotion() {
      cancelAnimationFrame(frame)
      draw()
      if (moving && !motion.matches) frame = requestAnimationFrame(animate)
    }

    const observer = new ResizeObserver(measure)
    observer.observe(element)
    redraw.current = draw
    motion.addEventListener('change', updateMotion)
    measure()
    updateMotion()
    return () => {
      observer.disconnect()
      redraw.current = null
      motion.removeEventListener('change', updateMotion)
      cancelAnimationFrame(frame)
    }
  }, [moving])
  return canvas
}

function waveformBar(context: CanvasRenderingContext2D, x: number, barWidth: number, height: number, peak: number) {
  const length = 2 + (height - 5) * Math.sqrt(peak / 255)
  context.fillRect(x, (height - length) / 2, barWidth, length)
}

function sample(waveform: WaveformData | undefined, seconds: number) {
  if (!waveform || seconds < 0 || seconds >= waveform.duration) return 0
  return waveform.peaks[Math.floor(seconds * waveform.peaksPerSecond)] ?? 0
}

export function RadioWaveform({ player, previous }: { player: Player; previous?: Play }) {
  const current = useWaveform(player.currentPlay?.trackId)
  const previousWave = useWaveform(previous?.trackId)
  const start = player.currentPlay?.start
  const active = player.mode === 'radio' && player.status === 'playing'
  const displayClock = useRef<{ time: number; frame: number } | null>(null)

  const canvas = useWaveCanvas((context, width, height, reduced) => {
    const playhead = active && start !== undefined ? player.readProgramTime() : null
    const bars = Math.max(1, Math.floor(width / 5))
    const step = width / bars
    const barWidth = Math.min(2, step / 2)
    context.fillStyle = active ? '#f79a45' : '#ad623e'
    if (playhead === null || start === undefined || reduced) {
      displayClock.current = null
      for (let i = 0; i < bars; i++) {
        const peak = active && reduced && current ? sample(current, (i + 0.5) / bars * current.duration) : 0
        waveformBar(context, i * step, barWidth, height, peak)
      }
      return
    }

    // Ease small updates from the media clock without drifting away from the audio.
    const frame = performance.now()
    const last = displayClock.current
    const elapsed = last ? frame - last.frame : 0
    const predicted = last ? last.time + elapsed * (player.audio.current?.playbackRate ?? 1) : playhead
    const error = playhead - predicted
    const limit = elapsed * 0.2
    const center = last && elapsed < 350 && Math.abs(error) < 1000
      ? predicted + Math.max(-limit, Math.min(limit, error * 0.06))
      : playhead
    displayClock.current = { time: center, frame }

    // A bar represents one fixed audio time. It slides at fractional positions
    // across the canvas so new samples never replace bars midway through.
    const interval = 3400 / bars
    const index = center / interval
    const latest = Math.floor(index)
    const fade = Math.min(36, width / 8)
    for (let bar = latest - bars + 1; bar <= latest; bar++) {
      const x = width - (index - bar) * step - barWidth / 2
      const alpha = Math.min(1, x / fade, (width - x - barWidth) / fade)
      if (alpha <= 0) continue
      const offset = (bar * interval - start) / 1000
      let peak = sample(current, offset)
      if (offset < 0 && previous && previousWave && Math.abs(previous.end - start) < 50) {
        peak = sample(previousWave, previousWave.duration + offset)
      }
      context.globalAlpha = alpha
      waveformBar(context, x, barWidth, height, peak)
    }
    context.globalAlpha = 1
  }, active)

  return <div className="signal" aria-hidden="true"><canvas ref={canvas} /></div>
}
