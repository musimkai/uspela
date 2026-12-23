import { PgBoss } from 'pg-boss';

const QUEUES = ['offer-expire', 'freed-wake', 'deliver', 'sweep'];

/** Отложенные задачи в PostgreSQL. send() участвует в транзакции события: нет события — нет и таймера. */
export function createJobs(connectionString, log = console) {
  const boss = new PgBoss({ connectionString, max: 4 });
  boss.on('error', (e) => log.error(e));
  return {
    async send(c, queue, data, startAfter) {
      await boss.send(queue, data, {
        ...(startAfter && { startAfter }),
        retryLimit: 5,
        retryBackoff: true,
        db: { executeSql: (text, values) => c.query(text, values) },
      });
    },
    async start(handlers) {
      await boss.start();
      for (const q of QUEUES) {
        await boss.createQueue(q);
        await boss.work(q, { pollingIntervalSeconds: 1 }, async (batch) => {
          for (const job of batch) await handlers[q](job.data);
        });
      }
      await boss.schedule('sweep', '* * * * *');
    },
    stop: () => boss.stop({ graceful: true, timeout: 5000 }),
  };
}
