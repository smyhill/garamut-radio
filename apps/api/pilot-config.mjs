import { isAbsolute } from 'node:path'

export function pilotConfig(env = process.env) {
  function required(name) {
    if (!env[name]) throw Error('Set ' + name + ' to start the private pilot.')
    return env[name]
  }

  const site = new URL(required('GARAMUT_SITE_URL'))
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)
  if (site.href !== site.origin + '/' || (!loopback && site.protocol !== 'https:') || !['https:', 'http:'].includes(site.protocol)) {
    throw Error('GARAMUT_SITE_URL must be the exact HTTPS station origin or a local HTTP origin.')
  }
  const shared = { site, loopback, databaseUrl: required('GARAMUT_DATABASE_URL'),
    ownerEmail: env.GARAMUT_OWNER_EMAIL, ownerInviteDigest: env.GARAMUT_OWNER_INVITE_DIGEST }
  if (env.GARAMUT_MEDIA_DIR) {
    if (!isAbsolute(env.GARAMUT_MEDIA_DIR) || env.GARAMUT_S3_ENDPOINT) throw Error('Set one private media store and use an absolute media directory.')
    return { ...shared, mediaDirectory: env.GARAMUT_MEDIA_DIR }
  }
  const endpoint = new URL(required('GARAMUT_S3_ENDPOINT'))
  const localObjects = ['localhost', '127.0.0.1', '[::1]', 'objects'].includes(endpoint.hostname)
  if (endpoint.href !== endpoint.origin + '/' || (endpoint.protocol !== 'https:' && !(loopback && localObjects && endpoint.protocol === 'http:'))) {
    throw Error('Use HTTPS for the private object store, or a loopback-only pilot with a local S3 server.')
  }
  return {
    ...shared,
    bucket: required('GARAMUT_S3_BUCKET'), endpoint: endpoint.origin, region: env.GARAMUT_S3_REGION ?? 'auto',
    accessKeyId: required('GARAMUT_S3_ACCESS_KEY_ID'), secretAccessKey: required('GARAMUT_S3_SECRET_ACCESS_KEY'),
  }
}
