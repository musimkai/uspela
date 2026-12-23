import { createApp } from './app.js';
import { createDialog } from './bots/dialog.js';
import { createMax } from './bots/max.js';
import { createSms } from './bots/sms.js';
import { createTelegram } from './bots/telegram.js';
import { config } from './config.js';
import { createCore } from './core.js';
import { createPool, migrate } from './db.js';
import { refreshDemoArt, seedDemo } from './demo.js';
import { createJobs } from './jobs.js';

const pool = createPool(config.databaseUrl);
pool.on('error', (e) => console.error(e));
await migrate(pool);

const channels = {};
const { publicUrl, webhookSecret: secret } = config;
if (config.telegram.token) channels.telegram = createTelegram({ ...config.telegram, publicUrl, secret });
if (config.max.token) channels.max = createMax({ ...config.max, publicUrl, secret, pool });

const jobs = createJobs(config.databaseUrl);
const core = createCore({ pool, jobs, channels, sms: config.sms.apiId ? createSms(config.sms) : null, publicUrl });
const app = await createApp({ core, config, logger: true });
core.dialog = createDialog({ core, auth: app.auth, log: app.log });

// Мессенджер может быть недоступен. Сайт и второй мессенджер при этом должны работать.
const connect = (name, attempt = 0) => channels[name].start(core.dialog, routes[name], app.log).then(
  (username) => {
    if (username) config[name].username = username;
    app.log.info(`Бот ${name} подключён`);
  },
  (e) => {
    app.log.error(e, `Бот ${name} не отвечает, попробуем ещё раз`);
    setTimeout(connect, Math.min(60_000 * 2 ** attempt, 900_000), name, attempt + 1).unref();
  },
);
// Маршруты нужно зарегистрировать до запуска сервера, а подключение к API может случиться позже.
const routes = {};
for (const name of Object.keys(channels)) {
  let handler = null;
  app.post(`/webhook/${name}`, (req, reply) => (handler ? handler(req, reply) : reply.code(503).send()));
  routes[name] = { post: (_, h) => { handler = h; } };
}

if (config.demo && !(await seedDemo({ pool, config }))) await refreshDemoArt({ pool, config });
await jobs.start(core.handlers);
await app.listen({ port: config.port, host: config.host });
for (const name of Object.keys(channels)) connect(name);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await app.close();
  await Promise.all(Object.values(channels).map((c) => c.stop()));
  await jobs.stop();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
