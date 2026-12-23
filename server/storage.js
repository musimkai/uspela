import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AwsClient } from 'aws4fetch';

/** Фото: объектное хранилище S3, если оно настроено, иначе папка на диске. */
export function createStorage({ s3, uploadsDir, photosInDb }, pool) {
  if (s3.endpoint) {
    const aws = new AwsClient({ accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey, region: s3.region, service: 's3' });
    const run = async (key, init) => {
      const res = await aws.fetch(`${s3.endpoint.replace(/\/$/, '')}/${key}`, init);
      if (!res.ok && init.method !== 'DELETE') throw new Error(`Хранилище ответило ${res.status}`);
    };
    return {
      put: (key, body) => run(key, { method: 'PUT', body, headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' } }),
      remove: (key) => run(key, { method: 'DELETE' }),
      url: (key) => `${s3.publicUrl}/${key}`,
    };
  }
  if (photosInDb) {
    return {
      put: (key, body) => pool.query('INSERT INTO files VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET body = excluded.body', [key, body]),
      remove: (key) => pool.query('DELETE FROM files WHERE key = $1', [key]),
      url: (key) => `/uploads/${key}`,
      read: async (key) => (await pool.query('SELECT body FROM files WHERE key = $1', [key])).rows[0]?.body,
    };
  }
  return {
    async put(key, body) {
      await mkdir(uploadsDir, { recursive: true });
      await writeFile(join(uploadsDir, key), body);
    },
    remove: (key) => rm(join(uploadsDir, key), { force: true }),
    url: (key) => `/uploads/${key}`,
  };
}
