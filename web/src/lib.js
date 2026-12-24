import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

// ---------- запросы ----------
let token = localStorage.getItem('uspela.token');
export const hasToken = () => Boolean(token);
export function setToken(t) {
  token = t;
  if (t) localStorage.setItem('uspela.token', t);
  else localStorage.removeItem('uspela.token');
}
export async function api(path, { method = 'GET', body, file } = {}) {
  let payload;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (file) { payload = new FormData(); payload.append('file', file); }
  else if (method !== 'GET' && method !== 'DELETE') { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body ?? {}); }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload });
  } catch {
    throw new Error('Нет связи. Проверьте интернет и попробуйте ещё раз');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Сервер не ответил. Попробуйте ещё раз'), { status: res.status });
  return data;
}

export function useLoad(path) {
  const [s, set] = useState({ data: null, error: null, loading: Boolean(path), from: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const n = ++latest.current;
    if (!path) return set({ data: null, error: null, loading: false, from: null });
    set((p) => ({ ...p, loading: true, error: null }));
    try {
      const data = await api(path);
      if (n === latest.current) set({ data, error: null, loading: false, from: path });
    } catch (error) {
      // Тихое обновление без связи не должно стирать то, что уже показано.
      if (n === latest.current) set((p) => (p.data && p.from === path ? { ...p, loading: false } : { data: null, error, loading: false, from: null }));
    }
  }, [path]);
  useEffect(() => { reload(); return () => { latest.current += 1; }; }, [reload]);
  // stale: на экране ещё ответ на прошлый вопрос, например время другого дня.
  return { ...s, stale: Boolean(s.data && path && s.from !== path), reload, set: (data) => set({ data, error: null, loading: false, from: path }) };
}

// ---------- адреса ----------
const listeners = new Set();
const emit = () => listeners.forEach((f) => f());
let returned = false;
/** Пришли сюда кнопкой «назад»: тогда возвращаем страницу такой, какой её оставили. */
export const wasBack = () => returned;
window.history.scrollRestoration = 'manual';
const keepScroll = () => window.history.replaceState({ ...window.history.state, y: window.scrollY }, '');
let settle = 0;
window.addEventListener('scroll', () => { clearTimeout(settle); settle = setTimeout(keepScroll, 150); }, { passive: true });
window.addEventListener('popstate', (e) => {
  clearTimeout(settle);
  returned = true;
  emit();
  // Список загружается не сразу, поэтому ждём, пока страница станет достаточно длинной.
  const y = e.state?.y || 0; const href = window.location.href; const until = Date.now() + 2000;
  let stop = false; const cancel = () => { stop = true; };
  for (const x of ['touchstart', 'wheel', 'keydown']) window.addEventListener(x, cancel, { once: true, passive: true });
  const step = () => {
    if (stop || window.location.href !== href) return;
    if (document.documentElement.scrollHeight >= y + window.innerHeight || Date.now() > until) window.scrollTo(0, y); else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});
export function go(to, { replace = false } = {}) {
  clearTimeout(settle);
  const n = window.history.state?.n || 0;
  if (!replace) keepScroll();
  window.history[replace ? 'replaceState' : 'pushState']({ n: replace ? n : n + 1 }, '', to);
  returned = false;
  window.scrollTo(0, 0);
  emit();
}
/** Назад туда, откуда пришли. Если страницу открыли по ссылке, идём в её раздел. */
export const back = (fallback = '/') => (window.history.state?.n ? window.history.back() : go(fallback));
export function useLocation() {
  const href = useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => window.location.pathname + window.location.search);
  const url = new URL(href, window.location.origin);
  return { path: url.pathname, query: url.searchParams };
}

// ---------- мессенджер ----------
/** Данные входа приходят в адресе после #. Разбираем сами, чтобы не зависеть от доступности telegram.org. */
export function messengerLogin() {
  const p = new URLSearchParams(window.location.hash.slice(1));
  if (p.get('tgWebAppData')) {
    const post = (event, data = {}) => {
      if (window.TelegramWebviewProxy) window.TelegramWebviewProxy.postEvent(event, JSON.stringify(data));
      else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: event, eventData: data }), '*');
    };
    post('web_app_ready');
    post('web_app_expand');
    // Рама Telegram в цвет шапки.
    for (const e of ['web_app_set_header_color', 'web_app_set_background_color', 'web_app_set_bottom_bar_color']) post(e, { color: '#ffffff' });
    return { messenger: 'telegram', initData: p.get('tgWebAppData') };
  }
  if (p.get('WebAppData')) {
    const s = document.createElement('script');
    s.src = 'https://st.max.ru/js/max-web-app.js';
    s.onload = () => window.WebApp?.ready?.();
    document.head.append(s);
    const initData = p.get('WebAppData');
    return { messenger: 'max', initData, path: decodePath(new URLSearchParams(initData).get('start_param')) };
  }
  return null;
}
function decodePath(param) {
  if (!param?.startsWith('p_')) return null;
  try {
    const path = atob(param.slice(2).replace(/-/g, '+').replace(/_/g, '/'));
    return /^\/(?!\/)/.test(path) ? path : null;
  } catch { return null; }
}

/** Уменьшаем фото до отправки: быстрее грузится, и снимки в любом формате, который открывает телефон, становятся JPG. */
export async function smaller(file) {
  try {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 2000 / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // у прозрачных картинок фон белый, а не чёрный
    g.drawImage(img, 0, 0, c.width, c.height);
    img.close();
    const blob = await new Promise((done) => c.toBlob(done, 'image/jpeg', 0.9));
    return blob && (blob.size < file.size || !/jpeg|png|webp/.test(file.type)) ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; } // сервер сам скажет, если это не фото
}

// ---------- текст ----------
export const rub = (n) => `${Number(n).toLocaleString('ru-RU')}\u00a0₽`;
/** Время и цена не отрываются от своих слов при переносе строки. */
export const glue = (s) => s.replace(/ в (?=\d\d:)/g, ' в\u00a0').replace(/(\d) (?=₽|мин|ч\b)/g, '$1\u00a0');
export const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many;
};
export const duration = (m) => [Math.floor(m / 60) && `${Math.floor(m / 60)}\u00a0ч`, m % 60 && `${m % 60}\u00a0мин`].filter(Boolean).join(' ');
const fmt = (d, tz, o) => new Intl.DateTimeFormat('ru-RU', { timeZone: tz, ...o }).format(new Date(d));
export const time = (d, tz) => fmt(d, tz, { hour: '2-digit', minute: '2-digit' });
export const dayOf = (d, tz) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(d));
export const dayText = (iso, o = { weekday: 'short', day: 'numeric', month: 'long' }) => fmt(`${iso}T12:00:00Z`, 'UTC', o);
export const moment = (d, tz) => `${dayText(dayOf(d, tz)).replace(/(\d) /, '$1\u00a0')} в\u00a0${time(d, tz)}`;
export const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
export const localDay = (d) => dayOf(d);
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const weekday = (iso) => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 — понедельник
export const PLACE = { salon: 'В салоне', home: 'Дома у мастера', visit: 'С выездом' };
/** Копирование: в приложениях мессенджеров новый способ бывает запрещён, поэтому есть запасной. */
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* пробуем по-старому */ }
  const el = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  el.style.cssText = 'position:fixed;opacity:0';
  (document.querySelector('dialog[open]') || document.body).append(el);
  el.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { el.remove(); }
}
export const WAIT_DAYS = 5;
export const clockText = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
/** Время начала из заявки в очередь. 839 — это «до 14:00», не включая 14:00. */
export const waitText = ({ time_from: from, time_to: to }) => {
  if (!from && to === 1440) return 'любое время';
  const end = clockText(to % 30 === 29 ? to + 1 : to);
  return `начало ${[from > 0 && `с ${clockText(from)}`, to < 1440 && `до ${end}`].filter(Boolean).join(' ')}`;
};
/** Время по частям дня, пустые части пропускаем. */
export const dayParts = (starts, tz) => [['Утро', 0, 12], ['День', 12, 17], ['Вечер', 17, 24]]
  .map(([name, a, b]) => [name, starts.filter((s) => { const h = Number(time(s, tz).slice(0, 2)); return h >= a && h < b; })]).filter(([, list]) => list.length);
export const relativeDay = (iso, today) => (iso === today ? 'Сегодня' : iso === addDays(today, 1) ? 'Завтра' : null);
