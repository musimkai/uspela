const env = process.env;
const list = (s) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);

export const config = {
  port: Number(env.PORT || 3000),
  host: env.HOST || '0.0.0.0',
  databaseUrl: env.DATABASE_URL || 'postgres://uspela:uspela@localhost:5432/uspela',
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, ''),
  city: env.CITY || 'Москва',
  timezone: env.CITY_TIMEZONE || 'Europe/Moscow',
  trustProxy: env.TRUST_PROXY === '1',
  cloudflare: env.RENDER === 'true', // Render стоит за Cloudflare: настоящий адрес посетителя в cf-connecting-ip
  // Вход без мессенджера. Только для разработки: пускает под любым именем.
  devLogin: env.DEV_LOGIN === '1',
  admins: list(env.ADMINS), // telegram:123,max:456 или telegram:@имя, если администратора ещё нет
  webhookSecret: env.WEBHOOK_SECRET || '',
  telegram: {
    token: env.TELEGRAM_BOT_TOKEN || '',
    username: (env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, ''),
    apiUrl: env.TELEGRAM_API_URL || 'https://api.telegram.org',
  },
  max: {
    token: env.MAX_BOT_TOKEN || '',
    username: (env.MAX_BOT_USERNAME || '').replace(/^@/, ''),
    apiUrl: env.MAX_API_URL || 'https://platform-api2.max.ru',
  },
  sms: { apiId: env.SMSRU_API_ID || '' },
  s3: {
    endpoint: env.S3_ENDPOINT || '', // https://storage.yandexcloud.net/имя-бакета
    publicUrl: (env.S3_PUBLIC_URL || env.S3_ENDPOINT || '').replace(/\/$/, ''),
    region: env.S3_REGION || 'ru-central1',
    accessKeyId: env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: env.S3_SECRET_ACCESS_KEY || '',
  },
  photosInDb: env.PHOTOS_IN_DB === '1',
  // Тестовый стенд: придуманные мастера и предупреждение на каждой странице.
  demo: env.DEMO === '1',
  uploadsDir: env.UPLOADS_DIR || new URL('../uploads', import.meta.url).pathname,
};

if (env.NODE_ENV === 'production') {
  if (config.devLogin) throw new Error('DEV_LOGIN нельзя включать в production: он пускает кого угодно без проверки');
  if ((config.telegram.token || config.max.token) && config.webhookSecret.length < 16) {
    throw new Error('Задайте WEBHOOK_SECRET длиной от 16 символов');
  }
}
