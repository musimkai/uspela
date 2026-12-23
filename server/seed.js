import { config } from './config.js';
import { createPool, migrate } from './db.js';
import { seedDemo } from './demo.js';

if (process.env.NODE_ENV === 'production') throw new Error('Примеры нельзя загружать в рабочую базу');
const pool = createPool(config.databaseUrl);
await migrate(pool);
console.log(await seedDemo({ pool, config })
  ? 'Примеры добавлены. Войти можно под именами: Аня, Вика, Вера Соколова, Алина Мороз, Диана Левина'
  : 'В базе уже есть мастера, примеры не добавлены');
await pool.end();
