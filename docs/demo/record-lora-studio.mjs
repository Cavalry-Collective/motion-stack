/*
 * Records the README demo and writes docs/assets/lora-studio-demo.gif: a
 * simulated speed run from one reference photo to a LoRA published on Civitai,
 * on the real screens.
 *
 * It stands up its own test-mode stack, as apps/lora-studio/RUNNING.md § 5
 * describes, and takes it down again at the end:
 *
 *   - a scratch database on the local `lora-studio-postgres` container, migrated
 *     and seeded with the finished sample LoRA, which Home lists;
 *   - a backend in test mode with every API key blank, on its own port, reading
 *     no `.env` file, so nothing can reach RunPod, an LLM provider or Blob;
 *   - the built frontend under `vite preview`, proxied to that backend.
 *
 * Headless Chromium creates a new LoRA and walks it through the four stages.
 * Every field is typed. The GPU jobs are the test-mode stub's: the script plays
 * the worker, posts progress and finishes each job in quick succession, and
 * paints each result with a picture from a real run before the webhook lands. The browser reaches nothing but the local stack: every other request is
 * aborted, so "Open civitai" opens nothing.
 *
 * A speed-run clock is drawn over the header afterwards. It is labelled
 * "Simulated · sped up", and its splits are estimates of real elapsed time on
 * warm workers (SPLITS below), not the length of the recording.
 *
 * The pictures, captions and instructions come from a LoRA made for real,
 * exported to a folder that DEMO_SOURCE names. manifest.json there holds:
 *
 *   { "name", "triggerWord", "reference": file,
 *     "items": [{ "slot", "label", "caption", "instruction", "file" }],
 *     "trainingRenders": [{ "prompt", "weight", "file" }] }
 *
 * Run it from the repo root, with the database container up (`pnpm db:up`):
 *
 *   env -u http_proxy -u https_proxy DEMO_SOURCE=<folder> node docs/demo/record-lora-studio.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { capture, drawPointer, encode, hand, loadWebDependency, requireFfmpeg, sleep, timeline } from './recording.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const API = path.join(REPO, 'apps/lora-studio/api')
const WEB = path.join(REPO, 'apps/lora-studio/web')
const OUT = process.argv[2] || path.join(REPO, 'docs/assets/lora-studio-demo.gif')

const { chromium } = loadWebDependency(REPO, '@playwright/test')
const { TOTP } = loadWebDependency(REPO, 'otpauth')
const pg = createRequire(path.join(REPO, '/'))('pg')
requireFfmpeg()

/* ── the stack ── */

const CONTAINER = 'lora-studio-postgres'
const DATABASE = 'lora_studio_readme_demo'
const DATABASE_URL = `postgresql://postgres:postgres@localhost:5432/${DATABASE}`
const API_PORT = 4896
const WEB_PORT = 3096
const ORIGIN = `http://localhost:${WEB_PORT}`
/* The test-mode password and authenticator key the e2e suite uses
   (apps/lora-studio/web/e2e/helpers.ts). They open a scratch database only. */
const PASSWORD = 'lora-studio-dev'
const AUTHENTICATOR = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: 'LORASTUDIOTESTMODESECRET' })
const SAMPLE_ID = '5a3e0d64-9f2b-4c81-b0e7-1c9d2f6a4e10'

/* ── the run ── */

const SOURCE = process.env.DEMO_SOURCE
if (!SOURCE) throw new Error('set DEMO_SOURCE to the folder holding manifest.json and its pictures')
const REAL = JSON.parse(fs.readFileSync(path.join(SOURCE, 'manifest.json'), 'utf8'))
const realFile = name => fs.readFileSync(path.join(SOURCE, name))
const realItemByLabel = new Map(REAL.items.map(item => [item.label, item]))
/** The real item planned for this label, or the next one in order for a label the real plan lacks. */
const realItem = (label, position) => realItemByLabel.get(label) ?? REAL.items[position % REAL.items.length]
const LORA_NAME = REAL.name
/* Rewording runs before the end of the file is reached, so its state lives up here. */
const promptFor = new Map()   // fixture prompt -> real prompt, so a polled row does not change
const captioned = new Set()   // items already given a real caption
function realPrompt (text) {
  if (!promptFor.has(text)) promptFor.set(text, REAL.trainingRenders[promptFor.size % REAL.trainingRenders.length].prompt)
  return promptFor.get(text)
}
const CIVITAI_LINK = 'https://civitai.com/models/2207415'
const EPOCHS = 10

/* What the clock shows, in seconds of real time, at each moment of the run.
   They are estimates for one creator on warm workers: image edit takes about
   12 s an image on four workers, and an SDXL run about 11 minutes. Publish
   includes the upload on Civitai itself, which happens off screen. */
const CLOCK = {
  start: 0,
  subjectDone: 30,          // name, family, one photo; the trigger word is the suggested one
  instructionsAsked: 62,
  generateClicked: 95,      // the planner writes 16 instructions
  generationDone: 170,      // 17 images, four workers
  datasetDone: 195,         // a look over the set
  trainClicked: 205,
  trained: 870,             // about 11 minutes of training, test renders included
  trainDone: 885,
  reviewDone: 910,          // pick the listing images and the weight from the training renders
  linkTyped: 1075,          // download, listing, the upload on Civitai
  publishDone: 1081,
}
/* The clock is drawn as an overlay, dark and monospaced like a speedrun splits
   timer, so it reads as added to the recording rather than part of the app. */
const CLOCK_HTML = `<body style="margin:0;background:transparent">
<div id="clock" style="display:inline-flex;align-items:center;gap:16px;padding:5px 12px 5px 11px;
  background:#14161c;color:#fff;border-radius:9px;font:12px/1.2 Menlo,ui-monospace,monospace">
  <div><div id="total" style="font-size:19px;font-weight:700;letter-spacing:.02em"></div>
    <div style="font-size:8px;letter-spacing:.08em;color:#ff8a80;margin-top:2px">SIMULATED · SPED UP</div></div>
  <div id="splits" style="display:flex;gap:12px"></div>
</div>
<script>
  const names = ['SUBJECT', 'DATASET', 'TRAIN', 'REVIEW', 'PUBLISH']
  const colours = { done: '#7ee2a8', live: '#ffffff', next: '#5d6370' }
  window.show = (total, splits) => {
    document.getElementById('total').textContent = total
    document.getElementById('splits').innerHTML = splits.map((split, index) =>
      '<div style="min-width:52px"><div style="font-size:8px;letter-spacing:.08em;color:#9aa0ab">' + names[index] +
      '</div><div style="font-size:12.5px;margin-top:2px;color:' + colours[split.state] + '">' + split.time + '</div></div>').join('')
  }
</script></body>`
const STAGES = [
  { name: 'Subject', ends: 'subjectDone' },
  { name: 'Dataset', ends: 'datasetDone' },
  { name: 'Train', ends: 'trainDone' },
  { name: 'Review', ends: 'reviewDone' },
  { name: 'Publish', ends: 'publishDone' },
]

/* ── how it is shot ── */

const VIEWPORT = { width: 920, height: 760 }
const HOLD_CAP_MS = 300      // the longest an unmarked still state is shown
const FINAL_HOLD_MS = 2600   // long enough to read the last screen and the clock before the loop
const PLAYBACK_RATE = 1.5    // the whole GIF plays this much faster than it was shot
const TYPING_DELAY_MS = 80   // per key, as shot; a quick typist once played back
const CLOCK_AT = { x: 262, y: 6 } // the speed-run clock sits in the header's empty middle
const FPS = 20               // smooth enough for a glide; fewer frames while scrolling
const COLORS = 256           // the most a GIF palette holds

const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lora-studio-demo-')))
const STORAGE = path.join(WORK, 'storage')
const DIST = path.join(WORK, 'dist')
const FRAMES = path.join(WORK, 'frames')

/* Every child gets this environment and nothing else: no proxy, no provider
   key, no `.env`. Blank keys are listed so a reader can see they are blank. */
const BASE_ENV = { PATH: process.env.PATH, HOME: process.env.HOME }
const BACKEND_ENV = {
  ...BASE_ENV,
  NODE_ENV: 'development',
  PORT: String(API_PORT),
  TEST_MODE_SIGNAL: 'readme-demo',
  DATABASE_URL,
  LOCAL_STORAGE_DIR: STORAGE,
  APP_BASE_URL: `http://localhost:${API_PORT}`,
  APP_PASSWORD: PASSWORD,
  SESSION_SECRET: 'readme-demo-session-secret-not-used-anywhere-else',
  RUNPOD_API_KEY: '',
  GEMINI_API_KEY: '',
  XAI_API_KEY: '',
  CIVITAI_TOKEN: '',
  TENSORART_TOKEN: '',
  BLOB_READ_WRITE_TOKEN: '',
  SENTRY_DSN: '',
  NEXT_PUBLIC_SENTRY_DSN: '',
  RUNPOD_ENDPOINT_QWEN_EDIT: 'ep-qwen-test',
  RUNPOD_ENDPOINT_LORA_TRAIN: 'ep-train-test',
  RUNPOD_ENDPOINT_PREVIEW: 'ep-preview-test',
}

const children = []
let databaseCreated = false
function cleanUp () {
  for (const child of children) { try { child.kill() } catch {} }
  if (databaseCreated) psql(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE);`)
  fs.rmSync(WORK, { recursive: true, force: true })
}
process.on('exit', cleanUp)
process.on('SIGINT', () => process.exit(130))

function run (command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`)
  return result.stdout
}
function psql (sql) {
  return run('docker', ['exec', CONTAINER, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql])
}
function startServer (args, options) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
  child.log = ''
  child.stdout.on('data', chunk => { child.log += chunk })
  child.stderr.on('data', chunk => { child.log += chunk })
  children.push(child)
  return child
}
async function waitFor (url, child) {
  for (let attempt = 0; attempt < 200; attempt++) {
    try { if ((await fetch(url)).status < 500) return } catch {}
    await sleep(100)
  }
  throw new Error(`${url} did not answer:\n${child.log}`)
}

/* A server already on either port would be recorded instead of this one. */
for (const url of [`http://localhost:${API_PORT}/health`, ORIGIN]) {
  const busy = await fetch(url).then(() => true, () => false)
  if (busy) throw new Error(`something is already serving ${url}. Stop it and run again.`)
}

psql(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE);`)
psql(`CREATE DATABASE ${DATABASE};`)
databaseCreated = true
run(process.execPath, [
  'node_modules/node-pg-migrate/bin/node-pg-migrate.js', 'up', '-m', '../db/migrations/*.cjs', '--use-glob',
], { cwd: API, env: { ...BASE_ENV, DATABASE_URL } })
run(process.execPath, ['apps/lora-studio/db/seed-dev.js'],
  { cwd: REPO, env: { ...BASE_ENV, DATABASE_URL, LOCAL_STORAGE_DIR: STORAGE } })
await repaintSample()

const backend = startServer(['src/server.js'], { cwd: API, env: BACKEND_ENV })
await waitFor(`http://localhost:${API_PORT}/health`, backend)

const vite = path.join(WEB, 'node_modules/vite/bin/vite.js')
run(process.execPath, [vite, 'build', '--outDir', DIST, '--emptyOutDir'], { cwd: WEB, env: BASE_ENV })
const preview = startServer([vite, 'preview', '--outDir', DIST, '--port', String(WEB_PORT), '--strictPort'],
  { cwd: WEB, env: { ...BASE_ENV, BACKEND_URL: `http://localhost:${API_PORT}` } })
await waitFor(ORIGIN, preview)

/* Test mode answers this route with 401. Outside test mode it does not exist,
   and a 404 means the proxy reached some other backend. */
const probe = await fetch(`${ORIGIN}/api/test/jobs/00000000-0000-0000-0000-000000000000/callback-secrets`)
if (probe.status !== 401) throw new Error(`expected a test-mode backend (401), got ${probe.status}`)

/* ── the run ── */

const FIXTURE_TAGS = ['fixture', 'test-mode']
const itemLabels = new Map()   // item id -> plan label, read from the items the screen loads
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: 'light', acceptDownloads: true })
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN })
/* Nothing leaves the local stack: "Open civitai" and any other outside address
   is aborted, and the tab it opens is closed. */
await context.route(url => !url.href.startsWith(ORIGIN), route => route.abort())
/* Test mode writes fixture text ("test-fixture edit instruction", tags named
   "fixture"). Responses are reworded into what a planner would write. The
   request itself still goes, unchanged and once, to the local stack. File
   uploads are left alone. */
await context.route(`${ORIGIN}/api/**`, async route => {
  if ((route.request().headers()['content-type'] ?? '').startsWith('multipart/')) return route.fallback()
  const response = await route.fetch()
  if (!(response.headers()['content-type'] ?? '').includes('json')) return route.fulfill({ response })
  return route.fulfill({ response, json: reword(await response.json()) })
})
const page = await context.newPage()
context.on('page', opened => opened.close())

await signIn(page)
await drawPointer(page)
await page.goto(`${ORIGIN}/workflows`)
await page.getByRole('link', { name: /sample/ }).waitFor()
await settleImages()

const mouse = hand(page, { x: 640, y: 560 })
await mouse.moveTo(mouse.at)
const { glide, glideTo, click } = mouse
const holds = []
const fastForwards = []
const marks = []
/** A reading moment: the screen stays up this long in the GIF, before the playback speed-up. */
async function hold (ms) {
  const from = Date.now()
  await sleep(ms)
  holds.push({ from, to: Date.now(), capMs: ms })
}
/** Sets the speed-run clock to one of the CLOCK readings at this moment. */
const mark = name => marks.push({ at: Date.now(), seconds: CLOCK[name], name })
/** Plays a wait back in about `targetMs`, however long it really took. */
function fastForward (targetMs) {
  const from = Date.now()
  return { end: () => { const to = Date.now(); fastForwards.push({ from, to, rate: Math.max(1, (to - from) / targetMs) }) } }
}
async function clickOn (locator, ms = 450) {
  await glideTo(locator, ms)
  await click()
}
/** Moves to a field, clicks into it and types, key by key. */
async function typeInto (locator, text, { overSuggestion = false } = {}) {
  await clickOn(locator)
  /* The app fills some fields with a suggestion a moment later, and again when
     the save returns. Type over it once it has stayed put for a moment. */
  if (overSuggestion) {
    let settled = ''
    for (let still = 0; still < 8; still++) {
      const value = await locator.inputValue()
      if (!value || value !== settled) { settled = value; still = -1 }
      await sleep(100)
    }
  }
  await locator.press('ControlOrMeta+a')
  await page.keyboard.type(text, { delay: TYPING_DELAY_MS })
}
async function scroller () {
  return page.getByRole('heading', { level: 1 }).evaluateHandle(heading => {
    let element = heading.parentElement
    while (element && !(element.scrollHeight > element.clientHeight + 1 && getComputedStyle(element).overflowY !== 'visible')) element = element.parentElement
    return element ?? document.scrollingElement
  })
}
async function backToTop () {
  await (await scroller()).evaluate(element => element.scrollTo({ top: 0, behavior: 'smooth' }))
  await sleep(600)
}
async function bringIntoView (locator, block = 'center') {
  await locator.evaluate((element, where) => element.scrollIntoView({ behavior: 'smooth', block: where }), block)
  await sleep(700)
}
const primary = () => page.locator('button.bg-primary').first()
const itemsPolled = () => page.waitForResponse(response =>
  response.url().includes('/items?') && response.request().method() === 'GET')
const runsPolled = () => page.waitForResponse(response =>
  /\/runs(\?|$)/.test(response.url()) && response.request().method() === 'GET')

const reference = realFile(REAL.reference)
const { frames, stop } = capture(page, FRAMES)
await hold(450)

/* 1. Subject: a new LoRA, named, with one reference photo. */
await clickOn(page.getByRole('link', { name: 'New LoRA' }).first(), 550)
mark('start')
await page.waitForURL(/\/w\/new\/subject$/)
const nameField = page.getByRole('textbox', { name: 'Name', exact: true })
await nameField.waitFor()
await typeInto(nameField, LORA_NAME)
// Leaving the name field creates the LoRA, the address takes its id, and the app suggests the trigger word.
await page.keyboard.press('Tab')
await page.waitForURL(/\/w\/[0-9a-f-]{36}\/subject$/)
const loraId = /\/w\/([0-9a-f-]{36})\//.exec(page.url())[1]
await clickOn(page.getByRole('radio', { name: /^Character/ }), 400)
await bringIntoView(page.getByText('Browse files', { exact: true }))
await clickOn(page.getByRole('radio', { name: 'SDXL' }), 400)
const chooser = page.waitForEvent('filechooser')
await clickOn(page.getByText('Browse files', { exact: true }), 450)
await (await chooser).setFiles({ name: REAL.reference, mimeType: 'image/png', buffer: reference })
// The upload has landed once its tile offers Remove in place of the pending one.
await page.getByRole('button', { name: 'Remove' }).first().waitFor()
await settleImages()
await hold(700)
await clickOn(page.getByRole('button', { name: 'Continue to dataset' }))
mark('subjectDone')

/* 2. Dataset: compose, write instructions, generate. */
await page.waitForURL(/\/dataset/)
await page.getByRole('slider').first().waitFor()
await settleImages()
await hold(600)
await clickOn(page.getByRole('button', { name: 'Write instructions', exact: true }))
mark('instructionsAsked')
const planning = fastForward(500)
await page.getByRole('button', { name: 'Regenerate all' }).waitFor({ timeout: 60000 })
await settleImages()
planning.end()
await hold(900)
await clickOn(primary())
mark('generateClicked')
const generating = fastForward(5600)
const batches = await settledOpenJobs(loraId)
for (const job of batches) await reportProgress(job, { phase: 'edit', metrics: { completed: 0, total: 4 } })
await itemsPolled()
let painted = 0
for (const job of batches) {
  await finishJob(job, async output => {
    for (const item of output.items) writeReal(item.pathname, realItem(labelOf(item), painted++).file)
  })
  await itemsPolled()
}
await page.getByRole('button', { name: 'Continue to training' }).and(page.locator(':enabled')).waitFor({ timeout: 30000 })
await settleImages()
generating.end()
mark('generationDone')
await hold(1100)
await clickOn(page.getByRole('button', { name: 'Continue to training' }))
mark('datasetDone')

/* 3. Train: the base checkpoint, epoch by epoch. */
await page.waitForURL(/\/train/)
const checkpoint = page.getByRole('radio', { name: 'SDXL 1.0 base' })
await checkpoint.waitFor()
await hold(400)
await clickOn(checkpoint)
await clickOn(primary())
mark('trainClicked')
const training = fastForward(4800)
const [trainJob] = await settledOpenJobs(loraId)
const secondsPerEpoch = (CLOCK.trained - CLOCK.trainClicked) / EPOCHS
for (let epoch = 1; epoch <= EPOCHS; epoch++) {
  await reportProgress(trainJob, {
    phase: 'train', step: epoch, total: EPOCHS,
    metrics: { epoch, total_epochs: EPOCHS, loss: 0.14 - epoch * 0.006, eta_s: Math.round((EPOCHS - epoch) * secondsPerEpoch) },
  })
  await runsPolled()
}
await finishJob(trainJob, async output => {
  output.test_renders.forEach((render, index) =>
    writeReal(render.pathname, REAL.trainingRenders[index % REAL.trainingRenders.length].file))
})
await page.getByText('Trained').filter({ visible: true }).first().waitFor({ timeout: 30000 })
await settleImages()
training.end()
mark('trained')
await hold(900)
await clickOn(page.getByRole('button', { name: 'Continue to review' }))
mark('trainDone')

/* 4. Review: pick what goes on the listing from the training renders, and the weight. */
await page.waitForURL(/\/test/)
const resultRow = page.getByRole('group', { name: /^Renders from / }).first()
const addToListing = resultRow.getByRole('button', { name: /to the listing$/ })
await addToListing.first().waitFor({ timeout: 30000 })
await settleImages()
await bringIntoView(resultRow)
await hold(1100)
await clickOn(addToListing.nth(0))
await clickOn(addToListing.nth(2))
const weights = page.getByRole('radiogroup', { name: 'Recommended weight' })
await bringIntoView(weights)
await clickOn(weights.getByRole('radio', { name: '0.8' }))
await hold(700)
const toPublish = page.getByRole('button', { name: 'Continue to publish' })
await bringIntoView(toPublish)
await clickOn(toPublish)
mark('reviewDone')

/* 5. Publish: download, copy the listing, open Civitai, paste the link back. */
await page.waitForURL(/\/publish/)
await page.getByRole('heading', { name: 'Destinations' }).waitFor()
await hold(350)
await clickOn(page.getByText('Download', { exact: true }).nth(1))
await sleep(300)
// The Listing card further down has a Draft listing button too, earlier in the page.
await clickOn(page.getByText('Draft listing', { exact: true }).last())
await page.getByText('Title', { exact: true }).first().waitFor()
await sleep(250)
await clickOn(page.getByText('Title', { exact: true }).first())
await sleep(200)
await clickOn(page.getByRole('link', { name: /^civitai/ }).or(page.getByRole('button', { name: /^civitai/ })).first())
await sleep(300)
const linkField = page.getByRole('textbox', { name: 'Model link on civitai' })
await bringIntoView(linkField)
await typeInto(linkField, CIVITAI_LINK)
mark('linkTyped')
await clickOn(page.getByRole('button', { name: 'Save link' }).first())
await page.getByText(/is live on civitai/).waitFor()
mark('publishDone')
await sleep(300)
await backToTop()
await settleImages()
await glide({ x: 640, y: 600 }, 500)
await sleep(400)

await stop()

const shot = (frames.at(-1).at - frames[0].at) / 1000
console.log(`captured ${frames.length} frames over ${shot.toFixed(1)}s`)
const plan = timeline(frames, { holdCapMs: HOLD_CAP_MS, finalHoldMs: FINAL_HOLD_MS, holds, fastForwards, playbackRate: PLAYBACK_RATE })
const overlay = await drawClock(plan)
await browser.close()
fs.mkdirSync(path.dirname(OUT), { recursive: true })
encode(plan.states, OUT, WORK, { fps: FPS, colors: COLORS, overlay })
for (const { name, at } of marks) console.log(`  ${plan.toOutput(at).toFixed(2)}s  ${name}`)
// The servers' open pipes would keep Node alive; exiting runs the clean-up.
process.exit(0)

/* ── the run's helpers ── */

/** Waits until a step's jobs are all queued: a screen submits them a moment after the click. */
async function settledOpenJobs (workflowId) {
  let previous = -1
  for (let attempt = 0; attempt < 100; attempt++) {
    const jobs = await openJobs(workflowId)
    if (jobs.length > 0 && jobs.length === previous) return jobs
    previous = jobs.length
    await sleep(300)
  }
  throw new Error(`no jobs were queued on ${workflowId}`)
}

async function api (method, route, data, headers) {
  const response = await page.request.fetch(`${ORIGIN}/api${route}`, { method, data, headers })
  if (!response.ok()) throw new Error(`${method} ${route} answered ${response.status()}: ${await response.text()}`)
  return response.json()
}

/** The GPU jobs of one LoRA that have not finished, oldest first. */
async function openJobs (workflowId) {
  const { data } = await api('GET', `/workflows/${workflowId}/jobs?recordsPerPage=200`)
  return data.filter(job => !['succeeded', 'failed', 'terminated'].includes(job.status) && job.runpodRequestId).reverse()
}

/** What a worker posts mid-run (apps/lora-studio/workers/CONTRACTS.md "Progress"). */
async function reportProgress (job, progress) {
  const { progressSecret } = await api('GET', `/test/jobs/${job.id}/callback-secrets`)
  await api('POST', `/jobs/${job.id}/progress`, { job_id: job.id, ...progress }, { 'x-job-secret': progressSecret })
}

/** Plays the stub worker, paints its output, then delivers RunPod's webhook. */
async function finishJob (job, paintOutput) {
  const output = await api('POST', `/test/jobs/${job.id}/worker-output`, {})
  await paintOutput(output.output ?? output)
  const { webhookSecret } = await api('GET', `/test/jobs/${job.id}/callback-secrets`)
  await api('POST', `/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(webhookSecret)}`, output)
}

/** The plan label a batch entry was generated for, read back from its item. */
function labelOf (entry) {
  return entry.params?.label ?? itemLabels.get(entry.item_id) ?? ''
}

/** Puts a real run's picture where the stub stored its placeholder. */
function writeReal (pathname, file) {
  fs.writeFileSync(path.join(STORAGE, ...pathname.split('/')), realFile(file))
}

/** Rewords test mode's fixture text in a response, wherever it sits. */
function reword (value) {
  if (Array.isArray(value)) return value.filter(entry => !FIXTURE_TAGS.includes(entry)).map(reword)
  if (typeof value === 'string') return rewordText(value)
  if (!value || typeof value !== 'object') return value
  if (typeof value.label === 'string' && value.id) itemLabels.set(value.id, value.label)
  const copy = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, reword(inner)]))
  /* The stub reports every job as still in RunPod's queue, so a batch whose
     worker has posted progress is shown as running, as RunPod would report it. */
  if (value.type === 'dataset_batch' && value.status === 'queued' && value.progress?.phase) copy.status = 'running'
  if (typeof value.caption === 'string' && value.caption.includes('fixture')) {
    copy.caption = realItem(value.label ?? '', captioned.size).caption
    captioned.add(value.id)
  }
  return copy
}
function rewordText (text) {
  const instruction = /^(.*) — test-fixture edit instruction for \S+\.$/.exec(text)
  if (instruction) return realItem(instruction[1], 0).instruction ?? text
  if (/fixture, test-mode|test-fixture example prompt/.test(text)) return realPrompt(text)
  return text
    .replace(/, test-fixture description/g, '')
    .replace(/A test-fixture (\S+) LoRA listing\./, 'A $1 LoRA trained on SDXL.')
}
/**
 * Draws the speed-run clock, one PNG per output frame. The clock runs between
 * the CLOCK readings set during the run, so it ticks smoothly in the GIF and
 * reads the estimated real time at each marked moment.
 */
async function drawClock ({ toOutput, seconds }) {
  const points = marks.map(({ at, seconds: reading }) => ({ t: toOutput(at), reading }))
  const readingAt = t => {
    if (t <= points[0].t) return points[0].reading
    const after = points.findIndex(point => point.t >= t)
    if (after === -1) return points.at(-1).reading
    const before = points[after - 1]
    const span = points[after].t - before.t
    return before.reading + (points[after].reading - before.reading) * (span > 0 ? (t - before.t) / span : 1)
  }
  const clock = value => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
  const dir = path.join(WORK, 'clock')
  fs.mkdirSync(dir)
  const board = await browser.newPage({ viewport: { width: 460, height: 60 } })
  await board.setContent(CLOCK_HTML)
  const drawn = new Map()
  const count = Math.ceil(seconds * FPS) + 1
  for (let index = 0; index < count; index++) {
    const now = readingAt(index / FPS)
    let begun = 0
    const splits = STAGES.map(stage => {
      const ends = CLOCK[stage.ends]
      const split = now >= ends ? { time: clock(ends - begun), state: 'done' }
        : now >= begun && (begun > 0 || now > 0) ? { time: clock(now - begun), state: 'live' }
          : { time: '–:––', state: 'next' }
      begun = ends
      return split
    })
    const key = JSON.stringify([clock(now), splits])
    let picture = drawn.get(key)
    if (!picture) {
      await board.evaluate(([total, parts]) => window.show(total, parts), [clock(now), splits])
      picture = await board.locator('#clock').screenshot({ omitBackground: true, type: 'png' })
      drawn.set(key, picture)
    }
    fs.writeFileSync(path.join(dir, `c${String(index).padStart(5, '0')}.png`), picture)
  }
  await board.close()
  return { pattern: path.join(dir, 'c%05d.png'), ...CLOCK_AT }
}

/* ── helpers ── */

/** Signs in through the real screens. A fresh database enrols the authenticator first. */
async function signIn (target) {
  await target.goto(`${ORIGIN}/login`)
  await target.getByLabel('Password').fill(PASSWORD)
  await target.getByRole('button', { name: 'Sign in' }).click()
  const home = target.getByRole('heading', { name: 'Your LoRAs', level: 1 })
  const enrol = target.getByRole('heading', { name: 'Set up your authenticator' })
  await home.or(enrol).waitFor()
  if (await enrol.isVisible()) {
    await target.getByLabel('6-digit code from the app').fill(AUTHENTICATOR.generate())
    await target.getByRole('button', { name: 'Confirm code' }).click()
    await target.getByLabel('I saved these codes').check()
    await target.getByRole('button', { name: 'Continue to LoRA Studio' }).click()
  }
  await home.waitFor()
}

/** Waits until every image on screen has loaded, so no frame shows a blank tile. */
async function settleImages () {
  await page.waitForFunction(() => [...document.images].every(image => image.complete), null, { timeout: 10000 })
  await sleep(150)
}

/** Replaces the seeded sample's silhouettes with the real run's pictures, file for file. */
async function repaintSample () {
  const client = new pg.Client({ connectionString: DATABASE_URL })
  await client.connect()
  try {
    /* The seed stores SVGs; each moves to a PNG path so it is served as the picture it now is. */
    const repaint = (pathname, file) => {
      const png = pathname.replace(/\.svg$/, '.png')
      writeReal(png, file)
      return png
    }
    const references = await client.query('SELECT id, pathname FROM "references" WHERE workflow_id = $1', [SAMPLE_ID])
    for (const { id, pathname } of references.rows) {
      await client.query('UPDATE "references" SET pathname = $2, thumbnail_pathname = NULL WHERE id = $1', [id, repaint(pathname, REAL.reference)])
    }
    const versions = await client.query(
      `SELECT v.id, v.pathname FROM dataset_items i JOIN item_versions v ON v.id = i.current_version_id
        WHERE i.workflow_id = $1 ORDER BY i.slot_id`, [SAMPLE_ID])
    for (const [index, { id, pathname }] of versions.rows.entries()) {
      await client.query('UPDATE item_versions SET pathname = $2, thumbnail_pathname = NULL WHERE id = $1',
        [id, repaint(pathname, REAL.items[index % REAL.items.length].file)])
    }
    const batches = await client.query('SELECT id, results FROM preview_batches WHERE workflow_id = $1', [SAMPLE_ID])
    for (const { id, results } of batches.rows) {
      results.renders.forEach((render, index) => {
        render.pathname = repaint(render.pathname, REAL.trainingRenders[index % REAL.trainingRenders.length].file)
      })
      await client.query('UPDATE preview_batches SET results = $2 WHERE id = $1', [id, results])
    }
  } finally {
    await client.end()
  }
}
