/** Запасной канал для срочных сообщений через SMS.RU. */
export const createSms = ({ apiId }) => ({
  async send(phone, text) {
    const res = await fetch('https://sms.ru/sms/send', {
      method: 'POST',
      body: new URLSearchParams({ api_id: apiId, to: phone, msg: text, json: '1' }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json();
    const one = Object.values(data.sms || {})[0];
    if (data.status !== 'OK' || one?.status !== 'OK') throw new Error(one?.status_text || data.status_text || 'SMS.RU не принял сообщение');
  },
});
