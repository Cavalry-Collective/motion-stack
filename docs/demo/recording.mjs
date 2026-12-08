/*
 * What a README recording needs: Playwright and ffmpeg, a drawn pointer, a
 * hand-like mouse, frame capture and GIF assembly. Adapted from Visual Stack's
 * docs/demo/recording.mjs. The script that uses this decides what is shown.
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

/* Playwright is the web app's e2e dependency. A recording tool is not a reason
   to add one to the repo root. */
export function loadWebDependency (repo, name) {
  try {
    return createRequire(path.join(repo, 'apps/lora-studio/web/'))(name)
  } catch {
    console.error(`${name} is missing. Run \`pnpm install\` and \`pnpm --filter lora-studio-web test:e2e:install\` first.`)
    process.exit(1)
  }
}

export function requireFfmpeg () {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) {
    console.error('ffmpeg is missing. Install it with `brew install ffmpeg`.')
    process.exit(1)
  }
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/* A screenshot has no pointer in it, so the recording draws its own and lets it
   follow the real mouse. It is added before every navigation, and it remembers
   where it was, so a page change does not lose it. */
export async function drawPointer (page) {
  await page.addInitScript(() => {
    const install = () => {
      const cursor = document.createElement('div')
      cursor.id = 'demo-cursor'
      cursor.innerHTML = `<style>
        #demo-cursor{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;
          transform:translate(-200px,-200px)}
        #demo-cursor .ptr{display:block;transform-origin:0 0;transition:transform .08s ease}
        #demo-cursor.down .ptr{transform:scale(.86)}
        #demo-cursor .ring{position:absolute;left:0;top:0;width:30px;height:30px;
          margin:-15px 0 0 -15px;border-radius:50%;border:2.5px solid rgba(229,57,53,.85);
          opacity:0;transform:scale(.25)}
        #demo-cursor.tap .ring{animation:demo-tap .5s ease-out}
        @keyframes demo-tap{from{opacity:.95;transform:scale(.25)}to{opacity:0;transform:scale(1.6)}}
      </style>
      <svg class="ptr" width="22" height="24" viewBox="0 0 22 24">
        <path d="M0 0 L0 17.2 L4.4 13.2 L7.3 19.8 L10.5 18.4 L7.6 11.9 L13.6 11.7 Z"
          fill="#14161c" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>
      </svg>
      <span class="ring"></span>`
      document.body.appendChild(cursor)
      let last = null
      try { last = JSON.parse(sessionStorage.getItem('demo-cursor-at')) } catch {}
      if (last) cursor.style.transform = `translate(${last.x}px,${last.y}px)`
      addEventListener('mousemove', event => {
        try { sessionStorage.setItem('demo-cursor-at', JSON.stringify({ x: event.clientX, y: event.clientY })) } catch {}
        cursor.style.transform = `translate(${event.clientX}px,${event.clientY}px)`
      }, true)
      addEventListener('mousedown', () => {
        cursor.classList.add('down')
        cursor.classList.remove('tap')
        void cursor.offsetWidth      // restart the ripple on a second click in the same place
        cursor.classList.add('tap')
      }, true)
      addEventListener('mouseup', () => cursor.classList.remove('down'), true)
    }
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', install)
    else install()
  })
}

/** A mouse that moves the way a hand does: eased, and over enough frames to be seen moving. */
export function hand (page, start) {
  let at = start
  const glide = async (to, ms = 420) => {
    const from = at
    const steps = Math.max(6, Math.round(ms / 16))
    for (let step = 1; step <= steps; step++) {
      const t = step / steps
      const eased = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2
      await page.mouse.move(from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased)
      await sleep(16)
    }
    at = to
  }
  return {
    moveTo: async to => { at = to; await page.mouse.move(to.x, to.y) },
    glide,
    glideTo: async (locator, ms) => {
      const box = await locator.boundingBox()
      if (!box) throw new Error(`${locator} is not on screen`)
      await glide({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, ms)
    },
    click: async () => { await page.mouse.down(); await sleep(60); await page.mouse.up() },
    get at () { return at },
  }
}

/** Screenshot as fast as the page allows until `stop` is called. */
export function capture (page, dir) {
  fs.mkdirSync(dir, { recursive: true })
  const frames = []
  let capturing = true
  const done = (async () => {
    for (let i = 0; capturing; i++) {
      /* PNG, not JPEG: a lossy re-encode changes every block, so two frames that
         differ only by the pointer differ everywhere and the GIF grows. */
      const file = path.join(dir, `f${String(i).padStart(5, '0')}.png`)
      /* A screenshot taken during a navigation can hang. A short limit lets the
         next one take over. */
      try { await page.screenshot({ path: file, type: 'png', timeout: 1000 }) } catch { await sleep(30); continue }
      frames.push({ file, at: Date.now() })
    }
  })()
  return { frames, stop: async () => { capturing = false; await done } }
}

/**
 * Plan the GIF. One entry per state on screen: the first frame that showed it,
 * and how long it stays. A still page is dozens of identical captures, so each
 * state is capped, except inside a window marked as a reading moment. A
 * fast-forward window plays its stretch `rate` times faster, for waits whose
 * screen keeps moving, such as a progress bar's sweep. `playbackRate` then
 * speeds the whole GIF up.
 *
 * Returns the states and `toOutput`, which maps a capture time to the second of
 * the GIF that shows it.
 */
export function timeline (frames, { holdCapMs, finalHoldMs, holds = [], fastForwards = [], playbackRate = 1 }) {
  const states = []
  for (const [index, frame] of frames.entries()) {
    const hash = crypto.createHash('md5').update(fs.readFileSync(frame.file)).digest('hex')
    const next = frames[index + 1]
    const held = (next ? next.at : frame.at + 40) - frame.at
    const rate = fastForwards.find(window => frame.at >= window.from && frame.at < window.to)?.rate ?? 1
    const last = states.at(-1)
    if (last?.hash === hash) { last.ms += held / rate; last.capturedMs += held } else {
      states.push({ hash, file: frame.file, ms: held / rate, capturedMs: held, at: frame.at })
    }
  }
  /* A state that began just before a reading moment, such as the end of a
     scroll, is the one the reader reads, so overlapping the window is enough. */
  const capFor = state => {
    const hold = holds.find(window => state.at <= window.to && state.at + state.capturedMs >= window.from)
    return hold ? hold.capMs : holdCapMs
  }
  for (const state of states) state.ms = Math.min(state.ms, capFor(state)) / playbackRate
  states.at(-1).ms = finalHoldMs

  let clock = 0
  for (const state of states) { state.startMs = clock; clock += state.ms }
  const toOutput = at => {
    const state = states.findLast(candidate => candidate.at <= at) ?? states[0]
    const into = Math.min(Math.max(0, at - state.at) / (state.capturedMs || 1), 1) * state.ms
    return (state.startMs + into) / 1000
  }
  return { states, toOutput, seconds: clock / 1000 }
}

/**
 * Write the GIF from a timeline. `overlay`, when given, is a numbered PNG
 * sequence with one frame per output frame, drawn at (x, y) over the page.
 */
export function encode (states, out, work, { fps = 25, colors = 256, overlay = null }) {
  const listFile = path.join(work, 'frames.txt')
  const list = states
    .map(state => `file '${state.file}'\nduration ${(state.ms / 1000).toFixed(3)}`)
    .join('\n')
  // The concat demuxer ignores the last entry's duration unless the file repeats.
  fs.writeFileSync(listFile, `ffconcat version 1.0\n${list}\nfile '${states.at(-1).file}'\n`)

  const ffmpeg = (...args) => {
    const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { encoding: 'utf8' })
    if (run.status !== 0) throw new Error(run.stderr || 'ffmpeg failed')
  }
  const inputs = ['-f', 'concat', '-safe', '0', '-i', listFile]
  let video = `[0:v]fps=${fps}`
  if (overlay) {
    inputs.push('-framerate', String(fps), '-i', overlay.pattern)
    video = `[0:v]fps=${fps}[page];[page][1:v]overlay=${overlay.x}:${overlay.y}:eof_action=repeat`
  }
  const seconds = states.reduce((total, state) => total + state.ms, 0) / 1000
  // The repeated last entry would otherwise play on past the planned end.
  const length = ['-t', seconds.toFixed(3)]
  const palette = path.join(work, 'palette.png')
  ffmpeg(...inputs, ...length, '-lavfi', `${video},palettegen=max_colors=${colors}:stats_mode=full`, '-y', palette)
  // No dithering: the UI is flat colour, and dither noise defeats the encoder.
  ffmpeg(...inputs, '-i', palette, ...length, '-lavfi',
    `${video}[x];[x][${overlay ? 2 : 1}:v]paletteuse=dither=none:diff_mode=rectangle`, '-loop', '0', '-y', out)

  console.log(`${states.length} states, ${seconds.toFixed(1)}s, ` +
    `${(fs.statSync(out).size / 1024).toFixed(0)} KB -> ${out}`)
}
