import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { S3Client, HeadBucketCommand, HeadObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'

export async function openPilotObjects(config) {
  if (config.mediaDirectory) return openDiskObjects(config.mediaDirectory)
  const s3 = new S3Client({ endpoint: config.endpoint, region: config.region, forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  })
  const send = (Command, input = {}, signal) => s3.send(new Command({ Bucket: config.bucket, ...input }), { abortSignal: signal })
  try {
    await send(HeadBucketCommand, {}, AbortSignal.timeout(10_000))
  } catch (error) {
    s3.destroy()
    throw error
  }
  return {
    async size(key) {
      return (await send(HeadObjectCommand, { Key: key })).ContentLength
    },
    async read(key, range, signal) {
      return (await send(GetObjectCommand, { Key: key, Range: range }, signal)).Body
    },
    async json(key) {
      return JSON.parse(await (await send(GetObjectCommand, { Key: key })).Body.transformToString())
    },
    async download(key, path, signal) {
      try {
        const { Body } = await send(GetObjectCommand, { Key: key }, signal)
        await pipeline(Body, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
    },
    async put(key, path, type) {
      const { size } = await stat(path)
      // Streams are single-use. Reopen the file for each retry.
      for (let attempt = 0; ; attempt++) {
        const body = createReadStream(path)
        try {
          await send(PutObjectCommand, { Key: key, Body: body, ContentLength: size, ContentType: type })
          return
        } catch (error) {
          if (attempt >= 1 || !(error.$retryable || error.$metadata?.httpStatusCode >= 500)) throw error
        } finally {
          body.destroy()
        }
      }
    },
    close: () => s3.destroy(),
  }
}

async function openDiskObjects(root) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  function file(key) {
    if (!/^[\w-]+(?:\/[\w-]+)*\/[\w-]+\.[\w]+$/u.test(key)) throw Error('Invalid media key.')
    return join(root, key)
  }
  return {
    async size(key) { return (await stat(file(key))).size },
    async json(key) { return JSON.parse(await readFile(file(key), 'utf8')) },
    async read(key, range, signal) {
      const [start, end] = range ? range.slice(6).split('-').map(Number) : []
      return createReadStream(file(key), { start, end, signal })
    },
    async download(key, path, signal) {
      try {
        await pipeline(createReadStream(file(key), { signal }), createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
    },
    async put(key, path) {
      const target = file(key)
      const pending = target + '.' + randomUUID() + '.tmp'
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      try {
        await copyFile(path, pending)
        await rename(pending, target)
      } finally {
        await rm(pending, { force: true })
      }
    },
    close() {},
  }
}
