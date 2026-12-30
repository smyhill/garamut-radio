import { test, expect, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const player = (page: Page) => page.getByRole('region', { name: 'Playback controls' })
const settings = (page: Page) => page.getByRole('dialog', { name: 'Listening settings' })
const audioPosition = (page: Page) => page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime)

test('favorites, playlists and the paused catalog position follow linked browsers', async ({ browser, page }) => {
  const temporary = await mkdtemp(join(tmpdir(), 'garamut-shared-listening-'))
  const server = spawn(process.execPath, ['apps/api/server.mjs'], {
    env: { ...process.env, GARAMUT_DATA_DIR: temporary, GARAMUT_LAN: '0', PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exit = once(server, 'exit')
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      let data = ''
      const timeout = setTimeout(() => reject(Error('Local sync server did not start')), 12_000)
      server.stdout.on('data', chunk => {
        data += chunk.toString()
        const url = data.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (url) { clearTimeout(timeout); resolve(url) }
      })
      server.once('exit', code => { clearTimeout(timeout); reject(Error('Local sync server exited with code ' + code)) })
    })

    await page.goto(origin + '/collection')
    await page.getByRole('button', { name: 'Favorite Copper Sky' }).click()
    await page.getByRole('button', { name: 'More options for Copper Sky' }).click()
    await page.getByRole('button', { name: 'Add to playlist' }).click()
    const picker = page.getByRole('dialog', { name: 'Save to playlist' })
    await picker.getByLabel('Playlist name').fill('Evening favorites')
    await picker.getByRole('button', { name: 'Create playlist' }).click()
    await expect(picker).toBeHidden()

    await page.getByRole('button', { name: 'Play from Copper Sky' }).click()
    await expect.poll(() => audioPosition(page)).toBeGreaterThan(0)
    await player(page).getByRole('slider', { name: 'Seek track' }).fill('22.5')
    await expect.poll(() => audioPosition(page)).toBeGreaterThanOrEqual(22.5)
    await page.reload()
    await expect(player(page)).toContainText('Copper Sky')
    await expect(player(page).getByRole('button', { name: 'Play track' })).toBeVisible()
    await expect.poll(async () => Number(await player(page).getByRole('slider', { name: 'Seek track' }).inputValue())).toBeGreaterThanOrEqual(22)

    await page.getByRole('button', { name: 'Listening settings' }).click()
    await settings(page).getByRole('button', { name: 'Set up sync' }).click()
    const display = settings(page).getByLabel('Device link code')
    await expect(display).toBeVisible()
    const code = await display.innerText()
    await settings(page).getByRole('button', { name: 'Close listening settings' }).click()

    await phone.goto(origin + '/collection')
    await phone.getByRole('button', { name: 'Listening settings' }).click()
    await settings(phone).getByLabel('Link code').fill(code)
    await settings(phone).getByRole('button', { name: 'Link this device' }).click()
    await expect(settings(phone)).toContainText('This device is linked.')
    await settings(phone).getByRole('button', { name: 'Close listening settings' }).click()
    await expect(phone.getByRole('button', { name: 'Remove Copper Sky from favorites' })).toBeVisible()
    await expect(player(phone)).toContainText('Copper Sky')
    await player(phone).getByRole('button', { name: 'Play track' }).click()
    await expect.poll(() => audioPosition(phone)).toBeGreaterThan(22)
    await player(phone).getByRole('slider', { name: 'Seek track' }).fill('35')
    await player(phone).getByRole('button', { name: 'Pause track' }).click()
    await expect.poll(async () => Number(await player(page).getByRole('slider', { name: 'Seek track' }).inputValue())).toBeGreaterThanOrEqual(35)

    await phone.getByRole('button', { name: 'Favorite River Light' }).click()
    await expect(page.getByRole('button', { name: 'Remove River Light from favorites' })).toBeVisible()
    await phone.getByRole('button', { name: 'Playlists', exact: true }).click()
    await phone.getByRole('button', { name: 'Open playlist Evening favorites' }).click()
    await phone.getByRole('button', { name: 'Add tracks' }).click()
    await phone.getByRole('searchbox', { name: 'Search tracks to add' }).fill('river')
    await phone.getByRole('button', { name: 'Add River Light' }).click()
    await phone.getByRole('button', { name: 'Close add tracks' }).click()
    await phone.getByRole('button', { name: 'Move River Light earlier' }).click()
    await page.getByRole('button', { name: 'Playlists', exact: true }).click()
    await page.getByRole('button', { name: 'Open playlist Evening favorites' }).click()
    await expect(page.locator('.playlist-tracks .track-name strong')).toHaveText(['River Light', 'Copper Sky'])

    await phone.getByRole('button', { name: 'Play playlist' }).click()
    await expect.poll(() => audioPosition(phone)).toBeGreaterThan(0)
    await phone.getByRole('button', { name: 'Listening settings' }).click()
    await settings(phone).getByRole('button', { name: 'End of album' }).click()
    await settings(phone).getByRole('button', { name: 'Close listening settings' }).click()
    await player(phone).getByRole('slider', { name: 'Seek track' }).fill('59.8')
    await expect(player(phone)).toBeHidden()
    await expect(player(page)).toBeVisible()

    await phone.getByRole('button', { name: 'Play playlist' }).click()
    await expect.poll(() => audioPosition(phone)).toBeGreaterThan(0)
    await phone.clock.install()
    await phone.getByRole('button', { name: 'Listening settings' }).click()
    await settings(phone).getByRole('button', { name: '15 min' }).click()
    await expect(settings(phone)).toContainText('15:00 remaining')
    await settings(phone).getByRole('button', { name: 'Close listening settings' }).click()
    await phone.clock.fastForward(900_100)
    await expect(player(phone)).toBeHidden()
  } finally {
    await phone.close()
    server.kill('SIGTERM')
    await exit
    await rm(temporary, { recursive: true, force: true })
  }
})

test('mini-player shuffles the collection queue and keeps the scrubber fixed as digits change', async ({ page }) => {
  await page.setViewportSize({ width: 526, height: 985 })
  await page.goto('/collection')
  await page.getByRole('button', { name: 'Play from River Light' }).click()
  await expect.poll(() => audioPosition(page)).toBeGreaterThan(0)
  const seek = player(page).getByRole('slider', { name: 'Seek track' })
  await seek.fill('9.6')
  await expect(player(page).locator('.seek > span').first()).toHaveText('0:09')
  const before = await seek.boundingBox()
  await expect(player(page).locator('.seek > span').first()).toHaveText('0:10')
  expect(await seek.boundingBox()).toEqual(before)
  await expect(player(page).getByRole('button', { name: 'Next track' })).toBeDisabled()
  await player(page).getByRole('button', { name: 'Shuffle queue' }).click()
  await expect(player(page)).toContainText('River Light')
  await expect.poll(() => audioPosition(page)).toBeGreaterThan(9)
  await player(page).getByRole('button', { name: 'Next track' }).click()
  await expect(player(page)).toContainText('Copper Sky')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(526)
})
