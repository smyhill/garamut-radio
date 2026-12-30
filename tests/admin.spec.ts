import { test, expect } from '@playwright/test'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { findEncoder, run } from '../radio/audio.mjs'

function startAdminServer(directory: string) {
  const server = spawn(process.execPath, ['apps/api/server.mjs'], {
    env: { ...process.env, GARAMUT_DATA_DIR: directory, GARAMUT_LAN: '0', PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const finished = once(server, 'exit')
  const ready = new Promise<string>((resolve, reject) => {
    let output = ''
    const deadline = setTimeout(() => reject(Error('Admin test server did not start')), 15_000)
    server.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      const found = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (found) { clearTimeout(deadline); resolve(found) }
    })
    server.once('exit', code => { clearTimeout(deadline); reject(Error('Admin server exited with code ' + code)) })
  })
  return { server, finished, ready }
}

test('admin fills the collection and applies rotation while a listener stays tuned', async ({ browser, page }, testInfo) => {
  test.setTimeout(55_000)
  const directory = await mkdtemp(join(tmpdir(), 'garamut-admin-browser-'))
  const { server, finished, ready } = startAdminServer(directory)
  const listener = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    const origin = await ready
    await page.setViewportSize({ width: 405, height: 830 })
    await page.goto(origin)
    await page.getByRole('link', { name: 'Admin' }).click()
    await expect(page.getByRole('heading', { name: 'Add music' })).toBeVisible()
    await expect(page.getByRole('switch', { name: 'Radio rotation for Copper Sky' })).toBeChecked()
    await page.getByLabel('Audio files').setInputFiles(fileURLToPath(new URL('../fixtures/river-light.mp3', import.meta.url)))
    await expect(page.getByText('1 track added.')).toBeVisible()
    const row = page.locator('.admin-track-list li').filter({ hasText: 'Collection only' })
    await expect(row).toContainText('River Light')
    await expect(row.getByRole('switch')).not.toBeChecked()
    await row.getByRole('button', { name: 'Edit River Light' }).click()
    const editor = page.getByRole('dialog', { name: 'Edit track' })
    await expect(editor.getByLabel('Artist', { exact: true })).toHaveValue('The House Band')
    await editor.getByLabel('Title', { exact: true }).fill('River Light · Admin demo')
    await editor.getByLabel('Artist', { exact: true }).fill('Local Sessions')
    await editor.getByLabel('Album artist', { exact: true }).fill('Local Sessions')
    await editor.getByLabel('Album', { exact: true }).fill('Radio Lab')
    await editor.getByLabel('Genre', { exact: true }).fill('Jazz')
    await editor.getByLabel('Year', { exact: true }).fill('2024')
    await editor.locator('input[type=file]').setInputFiles(fileURLToPath(new URL('../fixtures/copper-sky.jpg', import.meta.url)))
    await expect(editor.getByAltText('New album cover preview')).toBeVisible()
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await expect(editor).toHaveCount(0)
    await expect(page.getByText('Track details saved.')).toBeVisible()
    await expect(row).toContainText('Local Sessions · Radio Lab')
    await expect(row.getByRole('img')).toHaveAttribute('src', /\?v=/)

    await listener.goto(origin)
    await listener.getByRole('button', { name: 'Tune in', exact: true }).click()
    await expect.poll(() => listener.locator('audio').evaluate((audio: HTMLAudioElement) =>
      !audio.paused && audio.currentTime > 0 && audio.readyState >= 2), { timeout: 18_000 }).toBe(true)
    const added = page.getByRole('switch', { name: 'Radio rotation for River Light · Admin demo' })
    const controls = page.getByRole('heading', { name: 'Manage tracks' })
    const pageTop = () => controls.evaluate(node => node.getBoundingClientRect().top + window.scrollY)
    const heading = await pageTop()
    await added.click()
    await expect(added).toBeChecked()
    expect(await pageTop()).toBeCloseTo(heading, 1)
    await expect(page.getByRole('button', { name: 'Edit Copper Sky' })).toBeEnabled()
    for (const title of ['River Light', 'Copper Sky']) {
      const toggle = page.getByRole('switch', { name: 'Radio rotation for ' + title, exact: true })
      await toggle.click()
      await expect(toggle).not.toBeChecked()
    }
    await expect(page.getByText('1 track in rotation', { exact: true })).toBeVisible({ timeout: 18_000 })
    await expect(listener.getByRole('heading', { name: 'River Light · Admin demo' })).toBeVisible({ timeout: 14_000 })
    await expect(listener.locator('.sleeve-cover img')).toHaveAttribute('src', /\?v=/)
    await expect.poll(() => listener.locator('audio').evaluate((audio: HTMLAudioElement) =>
      !audio.paused && audio.currentTime > 0 && audio.readyState >= 2)).toBe(true)

    await page.getByRole('link', { name: 'Collection', exact: true }).click()
    const uploaded = page.getByRole('button', { name: 'Play from River Light · Admin demo' })
    await expect(uploaded).toBeVisible()
    await uploaded.click()
    await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) =>
      !audio.paused && audio.currentTime > 0 && audio.readyState >= 2)).toBe(true)
    expect(errors).toEqual([])
    await page.getByRole('link', { name: 'Admin' }).click()
    await expect(page.getByRole('heading', { name: 'Manage tracks' })).toBeVisible()
    await testInfo.attach('local-admin', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
  } finally {
    await listener.close()
    server.kill('SIGTERM')
    await finished
    await rm(directory, { recursive: true, force: true })
  }
})

test('folder import groups two discs, reviews a folder cover and replaces missing artwork', async ({ page }, testInfo) => {
  const temp = await mkdtemp(join(tmpdir(), 'garamut-folders-browser-'))
  const { server, finished, ready } = startAdminServer(join(temp, 'data'))
  try {
    const music = join(temp, 'Test library')
    const release = join(music, 'House Sessions', 'Evening Set')
    const missing = join(music, 'North Jetty', 'Room Tape')
    const disc1 = join(release, 'CD1')
    const disc2 = join(release, 'Disc 2')
    await Promise.all([disc1, disc2, missing].map(folder => mkdir(folder, { recursive: true })))
    const ffmpeg = await findEncoder()
    const clip = (source: string, target: string, seconds: string) => run(ffmpeg, [
      '-nostdin', '-v', 'error', '-i', source, '-map', '0:a:0', '-map_metadata', '-1', '-c:a', 'copy', '-t', seconds, target,
    ])
    await Promise.all([
      clip('fixtures/river-light.mp3', join(disc1, '01 Evening River.mp3'), '12'),
      clip('fixtures/copper-sky.mp3', join(disc2, '02 Copper Room.mp3'), '12'),
      clip('fixtures/copper-sky.mp3', join(missing, '01 First Take.mp3'), '10'),
      copyFile('fixtures/river-light.jpg', join(release, 'cover.jpg')),
    ])
    const origin = await ready
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/admin')
    await page.getByLabel('Music folder').setInputFiles(music)
    await expect(page.getByText('3 tracks added.')).toBeVisible()
    const row = page.getByRole('region', { name: 'Artwork review' }).getByRole('listitem').filter({ hasText: 'Evening Set' })
    await expect(row).toContainText('2 discs')
    await expect(row).toContainText('1 cover to review')
    await row.getByRole('button').click()
    const dialog = page.getByRole('dialog', { name: 'Review artwork' })
    await expect(dialog.getByRole('img', { name: 'From folder · cover.jpg' })).toBeVisible()
    await testInfo.attach('artwork-review-phone', { body: await page.screenshot(), contentType: 'image/png' })
    await dialog.getByRole('button', { name: 'Approve cover' }).click()
    await expect(row).toHaveCount(0)
    await page.getByRole('button', { name: 'Review artwork for Room Tape' }).click()
    await dialog.getByLabel('Upload a cover').setInputFiles('fixtures/copper-sky.jpg')
    await expect(dialog.getByAltText('Replacement cover preview')).toBeVisible()
    await dialog.getByRole('button', { name: 'Save cover' }).click()
    await expect(page.getByText('All albums have cover art.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('All albums have cover art.')).toBeVisible()
    await page.getByLabel('Music folder').setInputFiles(music)
    await expect(page.getByText('3 duplicates skipped.')).toBeVisible()

    await page.getByRole('button', { name: 'Manage album Evening Set' }).click()
    const albumEditor = page.getByRole('dialog', { name: 'Manage album' })
    await expect(albumEditor).toContainText('2 tracks across 2 discs')
    await albumEditor.getByLabel('Album title').fill('Evening Set Remastered')
    await albumEditor.getByLabel('Album artist').fill('House Sessions Ensemble')
    await albumEditor.getByLabel('Year').fill('1995')
    await albumEditor.getByLabel('Genre').fill('Folk')
    await albumEditor.getByRole('button', { name: 'Save album details' }).click()
    await expect(albumEditor).toContainText('Album details saved across all tracks.')
    await albumEditor.getByRole('button', { name: 'Add all to rotation' }).click()
    await expect(albumEditor).toContainText('2 of 2 tracks in rotation')
    const rows = await page.request.get(origin + '/api/admin/tracks').then(response => response.json())
    const editedTracks = rows.tracks.filter(track => track.album === 'Evening Set Remastered')
    expect(editedTracks).toHaveLength(2)
    expect(editedTracks.every(track => track.rotation && track.artist === 'House Sessions' && track.albumArtist === 'House Sessions Ensemble' && track.year === 1995 && track.genre === 'Folk')).toBe(true)
    await albumEditor.getByRole('button', { name: 'Remove all from rotation' }).click()
    await expect(albumEditor).toContainText('0 of 2 tracks in rotation')
    await albumEditor.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByRole('link', { name: 'Collection', exact: true }).click()
    await page.getByRole('button', { name: 'Albums', exact: true }).click()
    await page.getByRole('link', { name: /Evening Set/ }).click()
    await expect(page.locator('.disc-divider')).toHaveText(['Disc 1', 'Disc 2'])
    await expect(page.locator('.track-name strong')).toHaveText(['Evening River', 'Copper Room'])
    await expect(page.locator('.album-header img')).toHaveAttribute('src', /\?v=/)
    await page.getByRole('button', { name: 'Play album' }).click()
    await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => !audio.paused && audio.currentTime > 0)).toBe(true)
    await page.getByRole('button', { name: 'Listening settings' }).click()
    await page.getByRole('button', { name: 'End of album' }).click()
    await page.getByRole('button', { name: 'Close listening settings' }).click()
    await page.getByRole('slider', { name: 'Seek track' }).fill('11.8')
    await expect(page.getByRole('region', { name: 'Playback controls' })).toContainText('Copper Room')
    await expect.poll(() => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.readyState >= 2)).toBe(true)
    await page.getByRole('slider', { name: 'Seek track' }).fill('11.8')
    await expect(page.getByRole('region', { name: 'Playback controls' })).toBeHidden()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  } finally {
    server.kill('SIGTERM')
    await finished
    await rm(temp, { recursive: true, force: true })
  }
})
