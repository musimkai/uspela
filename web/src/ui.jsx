import { createPortal } from 'react-dom';
import { Component, createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { addDays, back, dayText, go, wasBack, weekday } from './lib.js';

export const App = createContext(null);
export const useApp = () => useContext(App);

const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm5 11.5L20 20',
  window: 'M5 4h14v16H5zM12 4v16M5 12h14',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  star: 'm12 4 2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8L7 19l1.1-5.5L4 9.7 9.6 9z',
  chat: 'M4 5h16v11H11l-4 4v-4H4z',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20h4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c.8-3.6 3.800-5.500 7.500-5.500s6.700 1.900 7.500 5.500',
  tag: 'M4 4h8l8 8-8 8-8-8zM8.500 8.500h.01',
  queue: 'M4 6h16M4 12h11M4 18h7M18 14v3l2 1',
  back: 'M15 5l-7 7 7 7',
  pin: 'M12 21s7-6.200 7-11a7 7 0 1 0-14 0c0 4.800 7 11 7 11ZM12 12.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'm5 12.5 4.500 4.500L19 7.500',
};
export const Icon = ({ name }) => (
  <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

export function Link({ to, children, ...rest }) {
  return (
    <a href={to} {...rest} onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); go(to); } }}>{children}</a>
  );
}

/** Если на странице что-то сломалось, показываем выход, а не белый экран. */
export class Safe extends Component {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() {
    if (!this.state.broken) return this.props.children;
    return <div className="note" role="alert"><p>Эта страница не открылась. Попробуйте обновить её или вернуться на главную.</p><p className="row"><a className="btn btn-primary" href="/?all=1">На главную</a></p></div>;
  }
}

/** Кнопка, которая сама показывает ожидание и сообщает об ошибке. */
export function Button({ onClick, children, kind = 'primary', disabled, ...rest }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (e) => {
    if (!onClick) return;
    setBusy(true);
    try { await onClick(e); } catch (err) { toast(err.message, 'bad'); } finally { if (alive.current) setBusy(false); }
  };
  return <button type="button" className={`btn btn-${kind}`} disabled={disabled || busy} aria-busy={busy} onClick={run} {...rest}>{children}</button>;
}

export function State({ load, empty, children }) {
  if (load.error) return <div className="note"><p>{load.error.message}</p><Button kind="quiet" onClick={load.reload}>Загрузить ещё раз</Button></div>;
  if (!load.data) return <div className="loading" role="status" aria-label="Загружаем"><i /><i /><i /></div>;
  if (empty && Array.isArray(load.data) && !load.data.length) return <Empty>{empty}</Empty>;
  return children(load.data);
}

const opened = new Set(); // какие строки были раскрыты, чтобы вернуть их по кнопке «назад»
/** Строка мастера, которая раскрывается нажатием и закрывается вторым. Содержимое загружается при открытии. */
export function Fold({ name, about, side, children }) {
  const key = `${window.location.pathname} ${name}`;
  const [open, setOpen] = useState(() => wasBack() && opened.has(key));
  const toggle = () => { opened[open ? 'delete' : 'add'](key); setOpen(!open); };
  const id = useId();
  return (
    <li className="fold">
      <h2><button type="button" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <span><b>{name}</b><small>{about}</small></span><span className="side">{side}</span><Icon name="back" />
      </button></h2>
      <div id={id} className="fold-body" hidden={!open}>{open && children}</div>
    </li>
  );
}

/** Переспрашиваем перед тем, что нельзя вернуть одним нажатием. */
export function Confirm({ title, text, yes, no = 'Оставить', onYes, onClose }) {
  return <Sheet title={title} onClose={onClose}><p>{text}</p><Button kind="danger" onClick={async () => { await onYes(); onClose(); }}>{yes}</Button><Button kind="quiet" onClick={onClose}>{no}</Button></Sheet>;
}

/** Пришло новое сообщение бота, значит, записи могли измениться: обновляем открытую страницу сами. */
export function useFresh(reload) {
  const { me } = useApp();
  const seen = useRef(me?.unread || 0);
  useEffect(() => { const n = me?.unread || 0; if (n > seen.current) reload(); seen.current = n; }, [me?.unread]);
}
const useTitle = (t) => useEffect(() => { document.title = `${[].concat(t).join('').replace(/\?$/, '')} | Успела`; return () => { document.title = 'Успела'; }; }, [[].concat(t).join('')]);

export const Empty = ({ children }) => <div className="note empty">{children}</div>;

export function Sheet({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onCancel={(e) => { if (e.target !== ref.current) return; e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="sheet-body">
        <header><h2>{title}</h2><button type="button" className="round" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button></header>
        {children}
      </div>
    </dialog>
  );
}

const two = (n) => String(n).padStart(2, '0');
const ROW = 46; // высота строки колеса, та же в styles.css
/** Одно колесо. Крутится пальцем, мышью и стрелками; на строку можно нажать. */
function Wheel({ label, list, start, onChange }) {
  const ref = useRef(null);
  const [at, setAt] = useState(Math.max(0, list.indexOf(start)));
  // Окно открывается сразу после нас, до этого прокрутить нечего.
  useEffect(() => { const f = requestAnimationFrame(() => { ref.current.scrollTop = at * ROW; }); return () => cancelAnimationFrame(f); }, []);
  const to = (i) => ref.current.scrollTo({ top: Math.max(0, Math.min(list.length - 1, i)) * ROW, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  const scroll = () => {
    const i = Math.max(0, Math.min(list.length - 1, Math.round(ref.current.scrollTop / ROW)));
    if (i !== at) { setAt(i); onChange(list[i]); }
  };
  const key = (e) => {
    const i = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (i !== undefined) { e.preventDefault(); to(i); }
  };
  return (
    <div ref={ref} className="wheel" role="spinbutton" tabIndex={0} aria-label={label} aria-valuemin={list[0]} aria-valuemax={list.at(-1)} aria-valuenow={list[at]} aria-valuetext={two(list[at])} onScroll={scroll} onKeyDown={key}>
      {list.map((n, i) => <span key={n} className={i === at ? 'on' : ''} aria-hidden="true" onClick={() => to(i)}>{two(n)}</span>)}
    </div>
  );
}

/** Время «ЧЧ:ММ»: на экране кнопка, по нажатию открываются колёса часов и минут. */
export function TimeField({ label, value, onChange, from = 0 }) {
  const [open, setOpen] = useState(false);
  const [h, m] = value.split(':').map(Number);
  const draft = useRef([h, m]);
  const hours = Array.from({ length: 24 - from }, (_, i) => i + from);
  const minutes = Array.from({ length: 60 }, (_, i) => i);
  return (
    <>
      <button type="button" className="time" aria-label={`${label}: ${value}`} aria-haspopup="dialog" onClick={() => { draft.current = [h, m]; setOpen(true); }}>{value}</button>
      {open && createPortal(
        <Sheet title={label} onClose={() => setOpen(false)}>
          <div className="wheels">
            <Wheel label="Часы" list={hours} start={h} onChange={(v) => { draft.current[0] = v; }} />
            <b aria-hidden="true">:</b>
            <Wheel label="Минуты" list={minutes} start={m} onChange={(v) => { draft.current[1] = v; }} />
          </div>
          <Button onClick={() => { onChange(draft.current.map(two).join(':')); setOpen(false); }}>Готово</Button>
        </Sheet>, document.body)}
    </>
  );
}

export function Field({ label, hint, children }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function Choice({ options, value, onChange, label, wrap, tight }) {
  return (
    <div className={`choice ${wrap ? 'wrap' : ''} ${tight ? 'tight' : ''}`} role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={String(v)} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}

export const Rating = ({ value }) => <span className="stars" role="img" aria-label={`Оценка ${value} из 5`}>{[1, 2, 3, 4, 5].map((n) => <b key={n} className={n <= Math.round(value) ? 'on' : ''}>★</b>)}</span>;

export function Title({ children, to, sub }) {
  useTitle(children);
  return (
    <div className="title">
      {to && <button type="button" className="round" aria-label="Назад" onClick={() => back(to)}><Icon name="back" /></button>}
      <div><h1>{children}</h1>{sub && <p>{sub}</p>}</div>
    </div>
  );
}

/** Начало раздела: крупный заголовок, пояснение и поле под ним. */
export function Hero({ children, sub, after }) {
  useTitle(children);
  return <div className="hero"><h1>{children}</h1>{sub && <p>{sub}</p>}{after}</div>;
}

/** Месяц. value — день или список дней. mark(iso) возвращает { className, note, disabled }. */
export function Calendar({ today, value, onPick, mark, max }) {
  const [month, setMonth] = useState(([].concat(value || [])[0] || today).slice(0, 7));
  const first = `${month}-01`;
  const next = addDays(first, 32).slice(0, 7);
  const prev = addDays(first, -1).slice(0, 7);
  const days = [];
  for (let d = first; d.slice(0, 7) === month; d = addDays(d, 1)) days.push(d);
  return (
    <div className="calendar">
      <div className="cal-head">
        <button type="button" className="round" disabled={month <= today.slice(0, 7)} onClick={() => setMonth(prev)} aria-label="Предыдущий месяц"><Icon name="back" /></button>
        <strong aria-live="polite">{dayText(first, { month: 'long', year: 'numeric' }).replace(' г.', '')}</strong>
        <button type="button" className="round flip" disabled={next > max.slice(0, 7)} onClick={() => setMonth(next)} aria-label="Следующий месяц"><Icon name="back" /></button>
      </div>
      <div className="cal-grid">
        {['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'].map((w) => <span key={w} className="cal-w" aria-hidden="true">{w}</span>)}
        {days.map((d, i) => {
          const m = d < today || d > max ? { className: 'past', disabled: true, note: '' } : mark(d);
          return (
            <button key={d} type="button" className={`day ${m.className || ''}`} disabled={m.disabled} aria-pressed={[].concat(value).includes(d)}
              style={i ? undefined : { gridColumnStart: weekday(d) + 1 }} aria-label={`${dayText(d)}${m.note ? `, ${m.note}` : ''}`} onClick={() => onPick(d)}>
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
