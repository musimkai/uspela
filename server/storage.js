import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AwsClient } from 'aws4fetch';

/** Фото: объектное хранилище S3, если оно настроено, иначе папка на диске. */
export function createStorage({ s3, uploadsDir }) {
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
  return {
    async put(key, body) {
      await mkdir(uploadsDir, { recursive: true });
      await writeFile(join(uploadsDir, key), body);
    },
    remove: (key) => rm(join(uploadsDir, key), { force: true }),
    url: (key) => `/uploads/${key}`,
  };
}
