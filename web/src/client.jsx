import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PLACE, WAIT_DAYS, addDays, api, clockText, dayOf, dayParts, dayText, duration, glue, go, isDay, localDay, moment, plural, relativeDay, rub, time, useLoad, useLocation, waitText,
} from './lib.js';
import { CategoryArt, Works } from './art.jsx';
import { Button, Calendar, Choice, Confirm, Empty, Field, Fold, Hero, Icon, Link, Rating, Sheet, State, TimeField, Title, useApp, useFresh } from './ui.jsx';

/** Город пишем, когда он не тот, где работает сервис: иначе легко записаться к мастеру из другого города. */
export const placeText = (m, home) => [PLACE[m.placeType], m.salon && `«${m.salon}»`, (m.city !== home || !m.address) && m.city, m.address].filter(Boolean).join(', ').replace(/, (?=\d\S*$)/, ',\u00a0');
/** Вид услуги, если он не повторяет её название. */
export const kindText = (config, s) => [config.categories.find((c) => c.id === s.categoryId)?.name, duration(s.minutes)].filter((x) => x && x.toLowerCase() !== s.name.trim().toLowerCase()).join(', ');

/** Вид услуги выбирают рисунком; повторное нажатие снимает выбор. */
function Kinds({ value, onChange }) {
  const { config } = useApp();
  return (
    <div className="kinds" role="group" aria-label="Вид услуги">
      {config.categories.map((c) => { const on = String(c.id) === value; return <button key={c.id} type="button" aria-pressed={on} onClick={() => onChange(on ? '' : String(c.id))}><CategoryArt id={c.id} />{c.name}</button>; })}
    </div>
  );
}

// ---------- Записаться ----------
/** Ближайшая запись и мастера, у которых уже была: чтобы не искать их заново. */
function Yours() {
  const { data } = useLoad('/bookings');
  if (!data) return null;
  const next = data.filter((b) => ['booked', 'pending'].includes(b.status)).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))[0];
  // Записи идут от новых к старым, поэтому первая прошедшая и есть последний визит.
  const again = data.find((b) => b.status === 'done' && b.can_repeat && b.master_id !== next?.master_id);
  if (!next && !again) return null;
  return (
    <section className="yours" aria-label="Ваши мастера">
      {next && <Link to="/bookings" className="next"><small>{next.status === 'pending' ? 'Ждёт ответа мастера' : 'Вы записаны'}</small><b>{moment(next.starts_at, next.timezone)}</b><span>{next.master}, {next.services}</span></Link>}
      {again && <Link to={`/m/${again.master_id}?services=${again.service_ids.join('-')}`} className="again"><span><b>{again.master}</b><small>{again.services}</small></span><span>Записаться снова</span></Link>}
    </section>
  );
}

export function Search() {
  const { config, me } = useApp();
  const { query } = useLocation();
  const [q, setQ] = useState(query.get('q') || '');
  const category = query.get('category') || '';
  const place = query.get('place') || '';
  const update = (patch) => {
    const p = new URLSearchParams(window.location.search);
    Object.entries(patch).forEach(([k, v]) => (v ? p.set(k, v) : p.delete(k)));
    go(`/?${p}`, { replace: true });
  };
  useEffect(() => { const t = setTimeout(() => { if (q !== (query.get('q') || '')) update({ q }); }, 300); return () => clearTimeout(t); }, [q]);
  const load = useLoad(`/masters?${new URLSearchParams({ q: query.get('q') || '', category, place })}`);
  return (
    <>
      <Hero after={<label className="search"><Icon name="search" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} enterKeyHint="search" placeholder="Имя, фамилия или услуга" aria-label="Поиск мастера или услуги" /></label>}>К кому записаться?</Hero>
      {me && !category && !place && !query.get('q') && <Yours />}
      <Kinds value={category} onChange={(v) => update({ category: v })} />
      <Choice label="Где" value={place} onChange={(v) => update({ place: v })} options={[['', 'Где угодно'], ['salon', 'В салоне'], ['home', 'Дома'], ['visit', 'С выездом']]} />
      <State load={load} empty={<><p>Никого не нашли. Попробуйте другое слово или уберите фильтры.</p>{(q || category || place) && <Button kind="quiet" onClick={() => { setQ(''); go('/?all=1'); }}>Сбросить фильтры</Button>}</>}>
        {(list) => (
          <ul className="masters">
            {list.map((m) => (
              <li key={m.id}>
                <Link to={`/m/${m.id}`}>
                  <Works photos={m.photos} name={m.firstName} />
                  <div className="who">
                    <h2>{m.firstName} {m.lastName}</h2>
                    <b className="cost">от {rub(Math.min(...m.services.map((s) => s.price)))}</b>
                    <p>{craftText([...new Set(m.services.map((s) => config.categories.find((c) => c.id === s.categoryId)?.name))])}<small>{placeText(m, config.city)}</small></p>
                    {m.rating && <span className="rating">★ {m.rating.toLocaleString('ru')} <small>{m.reviewsCount} {plural(m.reviewsCount, 'отзыв', 'отзыва', 'отзывов')}</small></span>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </State>
    </>
  );
}

// ---------- Свободные окошки ----------
const craftText = (list) => list.map((c, i) => (i ? c.toLowerCase() : c)).join(', ');

export function OpenWindows() {
  const [category, setCategory] = useState('');
  const load = useLoad(`/open-windows?category=${category}`);
  return (
    <>
      <Hero sub="На две недели вперёд. Нажмите на мастера, чтобы увидеть время">Свободные окошки</Hero>
      <Kinds value={category} onChange={setCategory} />
      <State load={load} empty={<p>Свободных окошек пока нет. Откройте страницу мастера и встаньте в лист ожидания: напишем, когда время освободится.</p>}>
        {(list) => (
          <ul className="folds">{list.map((m) => {
            const prices = m.services.map((s) => s.price);
            const low = Math.min(...prices);
            return <Fold key={`${category}-${m.id}`} name={`${m.firstName} ${m.lastName}`} about={craftText(m.crafts)} side={<b className="cost">{low < Math.max(...prices) && <small>от </small>}{rub(low)}</b>}><MasterWindows m={m} /></Fold>;
          })}</ul>
        )}
      </State>
    </>
  );
}

/** Что значит цвет дня. Подпись стоит рядом с днями всегда, чтобы не угадывать. */
const Legend = () => <p className="legend"><span><i className="free" />свободно</span><span><i className="full" />занято</span><span><i className="off" />выходной</span><span><i className="on" />выбрано</span></p>;
const dayMark = (days, d) => {
  const s = days?.[d];
  if (!s) return { className: 'off', note: 'выходной' };
  return s.state === 'free' ? { className: 'free', note: `свободно вариантов: ${s.count}` } : { className: 'full', note: 'всё занято' };
};

function MasterWindows({ m }) {
  const [service, setService] = useState(m.services[0].id);
  const [picked, setPicked] = useState(null);
  const load = useLoad(`/masters/${m.id}/windows?service=${service}`);
  const states = useLoad(`/masters/${m.id}/days?services=${service}`);
  const s = m.services.find((x) => x.id === service);
  const page = `/m/${m.id}?services=${service}`;
  return (
    <>
      {m.services.length > 1 && <Choice label="Услуга" wrap value={service} onChange={(v) => { setService(v); setPicked(null); }} options={m.services.map((x) => [x.id, x.name])} />}
      <p>{m.services.length === 1 && `${s.name}, `}{duration(s.minutes)}, <b>{rub(s.price)}</b></p>
      <State load={load}>
        {({ days, today, timezone }) => {
          const date = picked || days[0]?.date || today;
          const starts = days.find((d) => d.date === date)?.starts;
          const mark = (d) => dayMark(states.data, d);
          return (
            <div className={`day-pick ${load.stale ? 'stale' : ''}`} inert={load.stale}>
              <Legend />
              <DayStrip today={today} date={date} days={states.data} mark={mark} onPick={setPicked} />
              <h3>{fullDay(date, today)}</h3>
              {starts ? (
                <div className="panes">
                  {starts.slice(0, 11).map((t) => <Link key={t} className="pane" to={`${page}&date=${date}&at=${encodeURIComponent(t)}`}>{time(t, timezone)}</Link>)}
                  {starts.length > 11 && <Link className="pane more" to={`${page}&date=${date}`} aria-label={`Ещё ${starts.length - 11}`}>+{starts.length - 11}</Link>}
                </div>
              ) : states.data && (mark(date).className === 'off' ? <p>В этот день мастер не работает.</p> : <p>В этот день всё занято. <Link to={`${page}&date=${date}`}>Открыть день и встать в лист ожидания</Link></p>)}
            </div>
          );
        }}
      </State>
      <Link to={`/m/${m.id}`}>Работы и прайс мастера</Link>
    </>
  );
}

// ---------- Выбор дня и времени: общий для записи и переноса ----------
const fullDay = (d, today) => (relativeDay(d, today) ? `${relativeDay(d, today)}, ${dayText(d, { day: 'numeric', month: 'long' })}` : dayText(d, { weekday: 'long', day: 'numeric', month: 'long' }));

/** Две недели в одну строку: на каждом дне написано, есть ли время. */
function DayStrip({ today, date, days, mark, onPick }) {
  const ref = useRef(null);
  useEffect(() => {
    const on = ref.current?.querySelector('[aria-pressed=true]');
    if (on) ref.current.scrollLeft = on.offsetLeft - ref.current.offsetLeft - 60;
  }, [Boolean(days), date]);
  return (
    <div className="strip" ref={ref} role="group" aria-label="День">
      {Array.from({ length: 14 }, (_, i) => addDays(today, i)).map((d) => {
        const m = days ? mark(d) : { className: '', note: '' };
        return (
          <button key={d} type="button" className={m.className} aria-pressed={d === date} aria-label={`${dayText(d)}${m.note ? `, ${m.note}` : ''}`} onClick={() => onPick(d)}>
            <span>{dayText(d, { weekday: 'short' })}</span><b>{Number(d.slice(8))}</b><small>{{ free: 'свободно', full: 'занято', off: 'выходной' }[m.className] || '\u00a0'}</small>
          </button>
        );
      })}
    </div>
  );
}

function TimePicker({ masterId, tz, today, services, booking, date, setDate, start, setStart }) {
  const key = services.join('-');
  const extra = booking ? `&booking=${booking}` : '';
  const max = addDays(today, 61);
  const days = useLoad(key && `/masters/${masterId}/days?services=${key}&to=${max}${extra}`);
  const slots = useLoad(key && date && `/masters/${masterId}/slots?services=${key}&date=${date}${extra}`);
  const [month, setMonth] = useState(Boolean(date && date > addDays(today, 13)));
  const pick = (d) => { setDate(d); setStart(null); };
  // Сразу открываем ближайший день со свободным временем: чаще всего нужен именно он.
  useEffect(() => {
    if (date || !days.data) return;
    const list = Object.keys(days.data).sort();
    const first = list.find((d) => days.data[d].state === 'free') || list[0];
    if (!first) return;
    setDate(first);
    if (first > addDays(today, 13)) setMonth(true);
  }, [days.data, date]);
  const mark = (d) => dayMark(days.data, d);
  return (
    <>
      <Legend />
      {month ? <Calendar today={today} max={max} value={date} mark={mark} onPick={pick} /> : <DayStrip today={today} date={date} days={days.data} mark={mark} onPick={pick} />}
      <button type="button" className="link" onClick={() => setMonth(!month)}>{month ? 'Ближайшие две недели' : 'Весь календарь'}</button>
      {days.data && !Object.values(days.data).some((s) => s.state === 'free') && <p className="note">{Object.keys(days.data).length ? 'Свободного времени пока нет. Выберите день и встаньте в лист ожидания.' : 'Мастер пока не выложил рабочие дни.'}</p>}
      {days.error && <p className="error">{days.error.message}</p>}
      {date && (
        <State load={slots}>
          {({ starts }) => (slots.stale && !starts.length ? <p className="muted" role="status">Смотрим время…</p> : starts.length ? (
            <div className={`parts ${slots.stale ? 'stale' : ''}`} inert={slots.stale}>
              <h3>{fullDay(slots.stale ? dayOf(starts[0], tz) : date, today)}</h3>
              {dayParts(starts, tz).map(([name, list]) => (
                <div key={name} className="part" role="group" aria-label={`${name}, ${dayText(date)}`}>
                  <span>{name}</span>
                  <div className="panes">{list.map((s) => <button type="button" key={s} className="pane" aria-pressed={s === start} onClick={() => setStart(s)}>{time(s, tz)}</button>)}</div>
                </div>
              ))}
            </div>
          ) : <p className="muted">{days.data?.[date] ? 'На этот день подходящего времени не осталось.' : 'В этот день мастер не работает.'}</p>)}
        </State>
      )}
    </>
  );
}

// ---------- Страница мастера ----------
export function MasterPage({ id }) {
  const { config, ensure, toast, refresh, me } = useApp();
  const { query } = useLocation();
  const load = useLoad(`/masters/${id}`);
  const [picked, setPicked] = useState(() => (query.get('services') || '').split('-').filter(Boolean).map(Number));
  const [date, setDate] = useState(isDay(query.get('date')) ? query.get('date') : null);
  const [start, setStart] = useState(Number.isNaN(Date.parse(query.get('at'))) ? null : query.get('at'));
  const [taken, setTaken] = useState(0); // растёт, когда время заняли: список времени загружается заново
  const [sheet, setSheet] = useState(null);
  const [zoom, setZoom] = useState(null);
  const m = load.data;
  const chosen = useMemo(() => m?.services.filter((s) => picked.includes(s.id)) || [], [m, picked]);
  const ids = chosen.map((s) => s.id);
  const total = chosen.reduce((a, s) => a + s.price, 0);
  const minutes = chosen.reduce((a, s) => a + s.minutes, 0);
  const toggle = (sid) => { setPicked((p) => (p.includes(sid) ? p.filter((x) => x !== sid) : [...p, sid])); setStart(null); };

  return (
    <State load={load}>
      {() => (
        <>
          <Title to="/">{m.firstName} {m.lastName}</Title>
          {m.status !== 'published' && <p className="note">Этой страницы сейчас нет в каталоге. Её видите только вы.</p>}
          {m.photos.length > 0 && <div className="gallery">{m.photos.map((p, i) => <button type="button" key={p.id} onClick={() => setZoom(p)} aria-label={`Работа ${i + 1}, открыть крупно`}><img src={p.small} alt="" loading="lazy" /></button>)}</div>}
          {m.about && <p className="about">{m.about}</p>}
          <p className="place"><Icon name="pin" /><span>{placeText(m, config.city)}{m.placeType !== 'visit' && <small>Квартиру и домофон пришлём после записи</small>}</span></p>
          <p className="row">
            {m.rating && <a href="#reviews">★ {m.rating.toLocaleString('ru')}, {m.reviewsCount} {plural(m.reviewsCount, 'отзыв', 'отзыва', 'отзывов')}</a>}
            {m.channel && <a href={`https://t.me/${m.channel}`} target="_blank" rel="noreferrer">Телеграм-канал</a>}
          </p>

          <h2>Прайс</h2>
          <ul className="price">
            {m.services.map((s) => (
              <li key={s.id}><label><input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} /><span><b>{s.name}</b><small>{kindText(config, s)}</small></span><span>{rub(s.price)}</span></label></li>
            ))}
          </ul>

          <h2 id="when">День и время</h2>
          {m.blocked ? <p className="note">Этот мастер не принимает от вас записи. <Link to="/">Выбрать другого</Link></p> : ids.length ? (
            <>
              <TimePicker key={taken} masterId={m.id} tz={m.timezone} today={m.today} services={ids} date={date} setDate={setDate} start={start} setStart={setStart} />
              {date && <p className="wait-offer">Нет удобного времени? <button type="button" className="link" onClick={() => setSheet('wait')}>Встать в лист ожидания</button></p>}
            </>
          ) : <p className="muted">Отметьте одну или несколько услуг в прайсе, и покажем время, в которое они поместятся.</p>}

          <h2 id="reviews">Отзывы</h2>
          {m.reviews.length ? <Reviews list={m.reviews} /> : <p className="muted">Отзывов пока нет.</p>}

          {chosen.length > 0 && !m.blocked && (
            <div className="bar">
              <span><b>{rub(total)}</b><small>{duration(minutes)}{start && date ? `, ${dayText(date, { day: 'numeric', month: 'short' })} в ${time(start, m.timezone)}` : ''}</small></span>
              {start ? <Button onClick={async () => { if (await ensure('client')) setSheet('book'); }}>Записаться</Button>
                : <Button onClick={() => document.getElementById('when').scrollIntoView({ block: 'start' })}>Выбрать время</Button>}
            </div>
          )}
          {sheet === 'book' && (
            <BookSheet m={m} chosen={chosen} total={total} start={start} onClose={() => setSheet(null)} onTaken={() => { setSheet(null); setStart(null); setTaken(taken + 1); load.reload(); }} onDone={async (r) => {
              setSheet(null);
              toast(r.status === 'pending' ? 'Заявка отправлена мастеру' : 'Вы записаны');
              await refresh();
              go('/bookings');
            }} />
          )}
          {sheet === 'wait' && <WaitSheet m={m} ids={ids} date={date} onClose={() => setSheet(null)} />}
          {zoom && <Sheet title="Работа мастера" onClose={() => setZoom(null)}><img className="zoom" src={zoom.large} alt={`Работа мастера ${m.firstName} ${m.lastName}`} /></Sheet>}
          {me?.id === m.id && <p className="muted">Так вашу страницу видят клиентки.</p>}
        </>
      )}
    </State>
  );
}

function BookSheet({ m, chosen, total, start, onClose, onTaken, onDone }) {
  const { config, toast } = useApp();
  const [clientAddress, setAddress] = useState(m.lastAddress);
  const [comment, setComment] = useState('');
  return (
    <Sheet title="Проверьте запись" onClose={onClose}>
      <p className="big">{moment(start, m.timezone)}</p>
      <p>{m.firstName} {m.lastName}<br />{chosen.map((s) => s.name).join(', ')}<br />{duration(chosen.reduce((a, s) => a + s.minutes, 0))}, <b>{rub(total)}</b>, оплата мастеру</p>
      {m.placeType === 'visit' ? <Field label="Куда приехать мастеру"><input value={clientAddress} onChange={(e) => setAddress(e.target.value)} placeholder="Улица, дом, квартира" autoComplete="street-address" /></Field> : <p className="muted">{placeText(m, config.city)}</p>}
      <Field label="Комментарий, если нужен"><textarea rows="2" maxLength="500" value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
      <Button disabled={m.placeType === 'visit' && !clientAddress.trim()} onClick={async () => {
        let r;
        try { r = await api('/bookings', { method: 'POST', body: { masterId: m.id, serviceIds: chosen.map((s) => s.id), startsAt: start, clientAddress, comment } }); } catch (e) {
          if (e.status !== 409) throw e;
          toast(e.message, 'bad');
          return onTaken();
        }
        return onDone(r);
      }}>Записаться</Button>
    </Sheet>
  );
}

const PARTS = [['any', 'Любое время', 0, 1440], ['morning', 'До 14:00', 0, 839], ['evening', 'После 14:00', 840, 1440], ['own', 'Своё время']];
function WaitSheet({ m, ids, date, onClose }) {
  const { ensure, toast } = useApp();
  const [dates, setDates] = useState([date]);
  const [part, setPart] = useState('any');
  const [own, setOwn] = useState([600, 1080]);
  const [clientAddress, setAddress] = useState(m.lastAddress);
  const [timeFrom, timeTo] = part === 'own' ? own : PARTS.find(([k]) => k === part).slice(2);
  const toggle = (d) => {
    if (dates.includes(d)) setDates(dates.filter((x) => x !== d));
    else if (dates.length < WAIT_DAYS) setDates([...dates, d].sort());
    else toast(`Можно выбрать до ${WAIT_DAYS} дней. Чтобы добавить этот, уберите другой`, 'bad');
  };
  const pick = (i, label) => (
    <Field label={label}><TimeField label={label} from={6} value={clockText(own[i])} onChange={(t) => setOwn(own.map((v, k) => (k === i ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : v)))} /></Field>
  );
  return (
    <Sheet title="Лист ожидания" onClose={onClose}>
      <p>Отметьте дни, которые вам подходят, не больше {WAIT_DAYS}. Когда время освободится, предложим его по очереди и придержим для вас.</p>
      <Calendar today={m.today} max={addDays(m.today, 61)} value={dates} onPick={toggle} mark={() => ({})} />
      <p aria-live="polite">{dates.length ? <>Ждёте: <b>{dates.map((d) => dayText(d, { day: 'numeric', month: 'long' }).replace(' ', '\u00a0')).join(', ')}</b></> : 'Выберите хотя бы один день'}</p>
      <Choice label="Когда удобно начать" wrap value={part} onChange={setPart} options={PARTS} />
      {part === 'own' && <><div className="pair">{pick(0, 'Начать не раньше')}{pick(1, 'Начать не позже')}</div>{own[0] > own[1] && <p className="error" role="alert">«Не раньше» должно быть меньше, чем «не позже»</p>}</>}
      {m.placeType === 'visit' && <Field label="Куда приехать мастеру"><input value={clientAddress} onChange={(e) => setAddress(e.target.value)} placeholder="Улица, дом, квартира" autoComplete="street-address" /></Field>}
      <Button disabled={!dates.length || timeFrom > timeTo || (m.placeType === 'visit' && !clientAddress.trim())} onClick={async () => {
        if (!(await ensure('client'))) return;
        await api('/waitlist', { method: 'POST', body: { masterId: m.id, serviceIds: ids, dates, timeFrom, timeTo, clientAddress } });
        toast('Вы в листе ожидания');
        go('/bookings');
      }}>Встать в очередь</Button>
    </Sheet>
  );
}

// ---------- Отзывы ----------
export const Reviews = ({ list: all }) => {
  const { me, toast } = useApp();
  const [gone, setGone] = useState([]);
  const [hide, setHide] = useState(null);
  const list = all.filter((r) => !gone.includes(r.id));
  return (
  <ul className="reviews">
    {hide && <Sheet title="Скрыть отзыв?" onClose={() => setHide(null)}><p>Его больше никто не увидит, и оценка мастера пересчитается. Вернуть отзыв отсюда нельзя.</p><Button kind="danger" onClick={async () => { await api(`/admin/reviews/${hide.id}`, { method: 'DELETE' }); setGone([...gone, hide.id]); setHide(null); toast('Отзыв скрыт'); }}>Скрыть отзыв</Button></Sheet>}
    {list.map((r) => (
      <li key={r.id}>
        <p className="row"><Rating value={r.rating} /><span className="muted">{r.author}, {dayText(localDay(r.created_at), { day: 'numeric', month: 'long' })}</span></p>
        {r.text && <p>{r.text}</p>}
        <p className="muted">{r.services}</p>
        {me?.isAdmin && <button type="button" className="link" onClick={() => setHide(r)}>Скрыть отзыв</button>}
      </li>
    ))}
  </ul>
  );
};
function MasterReviews({ id }) {
  const load = useLoad(`/masters/${id}/reviews`);
  return <State load={load}>{(list) => <><Reviews list={list} /><Link to={`/m/${id}`}>Прайс и запись к мастеру</Link></>}</State>;
}
export function AllReviews() {
  const load = useLoad('/reviews');
  return (
    <>
      <Hero sub="Нажмите на мастера, чтобы прочитать">Отзывы</Hero>
      <State load={load} empty={<p>Отзывов пока нет. Первый можно оставить после визита, в «Моих записях».</p>}>
        {(list) => (
          <ul className="folds">{list.map((m) => (
            <Fold key={m.id} name={`${m.firstName} ${m.lastName}`} about={craftText(m.crafts)} side={<><b>★ {m.rating.toLocaleString('ru')}</b><small>{m.reviewsCount} {plural(m.reviewsCount, 'отзыв', 'отзыва', 'отзывов')}</small></>}><MasterReviews id={m.id} /></Fold>
          ))}</ul>
        )}
      </State>
    </>
  );
}

// ---------- Мои записи ----------
export function Offer({ offer, onDone }) {
  const { toast } = useApp();
  const [left, setLeft] = useState(() => Date.parse(offer.expires_at) - Date.now());
  useEffect(() => { const t = setInterval(() => setLeft(Date.parse(offer.expires_at) - Date.now()), 1000); return () => clearInterval(t); }, [offer.expires_at]);
  const s = Math.max(0, Math.round(left / 1000));
  return (
    <section className="offer">
      <h2>Освободилось окошко</h2>
      <p className="offer-time">{moment(offer.starts_at, offer.timezone)}</p>
      <p>{offer.master}, {offer.services}, {rub(offer.total)}</p>
      <p role="timer" className="timer"><b>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</b> держим для вас</p>
      <div className="row">
        <Button onClick={async () => {
          const r = await api(`/offers/${offer.id}/accept`, { method: 'POST' });
          toast(r.ok ? (r.pending ? 'Заявка отправлена мастеру' : 'Окошко ваше, запись создана') : r.text, r.ok ? 'ok' : 'bad');
          onDone();
        }}>Беру</Button>
        <Button kind="quiet" onClick={async () => { toast((await api(`/offers/${offer.id}/decline`, { method: 'POST' })).text); onDone(); }}>Не подходит</Button>
      </div>
    </section>
  );
}

const STATUS = { pending: 'Ждёт ответа мастера', done: 'Визит прошёл', no_show: 'Неявка', cancelled: 'Отменена' };
export function MyBookings() {
  const { toast, offers, refresh, me, config } = useApp();
  const load = useLoad('/bookings');
  const wait = useLoad('/waitlist');
  const [cancel, setCancel] = useState(null);
  const [leave, setLeave] = useState(null);
  const again = () => { load.reload(); wait.reload(); refresh(); };
  useFresh(() => { load.reload(); wait.reload(); });
  return (
    <>
      <Title>Мои записи</Title>
      {offers.map((o) => <Offer key={o.id} offer={o} onDone={again} />)}
      <State load={load}>
        {(all) => {
          const next = all.filter((b) => ['booked', 'pending'].includes(b.status)).reverse();
          const past = all.filter((b) => !['booked', 'pending'].includes(b.status));
          return (
            <>
              {!next.length && <Empty><p>Предстоящих записей нет.</p><Button onClick={() => go('/')}>Выбрать мастера</Button></Empty>}
              {next.map((b) => (
                <article key={b.id} className="ticket">
                  <p className="big">{moment(b.starts_at, b.timezone)}</p>
                  {b.status === 'pending' && <p className="badge">{STATUS.pending}</p>}
                  <p><Link to={`/m/${b.master_id}`}>{b.master}</Link><br />{b.services}, {rub(b.total)}</p>
                  <p className="muted">{b.place_type === 'visit' ? `Мастер приедет: ${b.client_address}` : [b.salon && `«${b.salon}»`, b.city, b.address, b.address_private].filter(Boolean).join(', ')}{b.directions && <><br />Как найти: {b.directions}</>}</p>
                  {b.place_type !== 'visit' && b.address && <a className="link map" href={`https://yandex.ru/maps/?text=${encodeURIComponent([b.city, b.address].filter(Boolean).join(', '))}`} target="_blank" rel="noreferrer">Показать на карте</a>}
                  {Date.parse(b.starts_at) <= Date.now() && <p className="badge">Визит идёт</p>}
                  {b.client_confirmed_at && <p className="sure"><Icon name="check" />Вы подтвердили, что придёте</p>}
                  {Date.parse(b.starts_at) > Date.now() && <div className="row">
                    {b.status === 'booked' && !b.client_confirmed_at && <Button onClick={async () => { await api(`/bookings/${b.id}/confirm`, { method: 'POST' }); toast('Отлично, ждём вас'); again(); }}>Приду</Button>}
                    {b.status === 'booked' && <Button kind="text" onClick={() => go(`/bookings/${b.id}/move`)}>Перенести</Button>}
                    <Button kind="text" onClick={() => setCancel(b)}>Отменить</Button>
                  </div>}
                </article>
              ))}
              {wait.data?.length > 0 && <h2>Лист ожидания</h2>}
              {wait.data?.length > 0 && (config.telegram || config.max) && !me.accounts.some((a) => a.enabled) && (
                <div className="note"><p><b>Бот не может вам написать.</b> Пока он не подключён, освободившееся время получат другие. Ваше место в очереди сохранится.</p><Button onClick={() => go('/profile')}>Подключить бота</Button></div>
              )}
              {wait.data?.map((w) => (
                <article key={w.id} className="ticket dim">
                  {w.days.length === 1 && <p className="big">{dayText(w.days[0].date)}</p>}
                  <p><Link to={`/m/${w.master_id}`}>{w.master}</Link><br />{w.services}, {waitText(w)}</p>
                  {w.days.length > 1 && (
                    <ul className="wait-days">{w.days.map((d) => (
                      <li key={d.date}><span><b>{dayText(d.date)}</b>{w.status === 'active' && <small>вы {d.position}-я в очереди</small>}</span>
                        <button type="button" className="round" aria-label={`Не ждать ${dayText(d.date, { day: 'numeric', month: 'long' })}`} onClick={() => api(`/waitlist/${w.id}?date=${d.date}`, { method: 'DELETE' }).then(() => { toast('Убрали этот день'); again(); }, (e) => toast(e.message, 'bad'))}><Icon name="close" /></button></li>
                    ))}</ul>
                  )}
                  {w.status === 'asked' ? <p>Вы ещё ждёте это время?</p> : w.days.length === 1 && <p><b>Вы {w.days[0].position}-я в очереди</b></p>}
                  <div className="row">
                    {w.status === 'asked' && <Button onClick={async () => { await api('/waitlist/stay', { method: 'POST' }); again(); }}>Да, жду</Button>}
                    <Button kind="quiet" onClick={() => setLeave(w)}>Выйти из очереди</Button>
                  </div>
                </article>
              ))}
              {past.length > 0 && <h2>{past.some((b) => b.status === 'cancelled') ? 'Прошлые и отменённые' : 'Прошлые'}</h2>}
              <ul className="past-list">
                {past.map((b) => (
                  <li key={b.id}><span><b>{b.master}</b><small>{moment(b.starts_at, b.timezone)}, {b.services}</small>{b.can_repeat && b.status !== 'no_show' && <Link className="again" to={`/m/${b.master_id}?services=${b.service_ids.join('-')}`} aria-label={`Записаться ещё раз: ${b.master}, ${b.services}`}>Записаться ещё раз</Link>}</span>
                    {b.status === 'no_show' ? <span className="row"><span className="muted">Неявка</span><button type="button" className="link" onClick={async () => { await api(`/bookings/${b.id}/was-there`, { method: 'POST' }); toast('Отметку сняли'); again(); }}>Я была</button></span> : b.status === 'done' && !b.rating ? <Link to={`/bookings/${b.id}/review`}>Оставить отзыв</Link> : <span className="muted">{b.rating ? `★ ${b.rating}` : STATUS[b.status]}</span>}</li>
                ))}
              </ul>
            </>
          );
        }}
      </State>
      {leave && <Confirm title="Выйти из очереди?" text={`${leave.master}, ${leave.services}. Место не сохранится: если передумаете, встанете в конец.`} yes="Выйти из очереди" no="Остаться" onClose={() => setLeave(null)} onYes={async () => { await api(`/waitlist/${leave.id}`, { method: 'DELETE' }); toast('Вы вышли из очереди'); again(); }} />}
      {cancel && (
        <Sheet title="Отменить запись?" onClose={() => setCancel(null)}>
          <p className="cap">{moment(cancel.starts_at, cancel.timezone)}, {cancel.master}.</p>
          <p>{Date.parse(cancel.starts_at) - Date.now() < 864e5 && cancel.status === 'booked' ? 'До визита меньше суток, это поздняя отмена. После двух поздних отмен или переносов новые записи подтверждает мастер.' : 'Время сразу предложим тем, кто ждёт.'}</p>
          <Button kind="danger" onClick={async () => { await api(`/bookings/${cancel.id}/cancel`, { method: 'POST' }); setCancel(null); toast('Запись отменена'); again(); }}>Отменить запись</Button>
          <Button kind="quiet" onClick={() => go(`/bookings/${cancel.id}/move`)}>Лучше перенести</Button>
        </Sheet>
      )}
    </>
  );
}

const useBooking = (id) => { const l = useLoad('/bookings'); return { ...l, data: l.data && (l.data.find((b) => b.id === Number(id)) || { missing: true }) }; };
const Missing = () => <div className="note"><p>Такой записи нет.</p><Button onClick={() => go('/bookings')}>К моим записям</Button></div>;

export function Move({ id }) {
  const { toast } = useApp();
  const load = useBooking(id);
  const [date, setDate] = useState(null);
  const [start, setStart] = useState(null);
  const [taken, setTaken] = useState(0);
  return (
    <State load={load}>
      {(b) => (b.missing || b.status !== 'booked' || Date.parse(b.starts_at) <= Date.now() ? <Missing /> : (
        <>
          <Title to="/bookings" sub={`Сейчас: ${moment(b.starts_at, b.timezone)}, ${b.master}`}>Перенести запись</Title>
          <p>Прежнее время остаётся за вами, пока не подтвердите новое.</p>
          {Date.parse(b.starts_at) - Date.now() < 864e5 && <p className="note">До визита меньше суток, поэтому перенос считается поздним. После двух поздних отмен или переносов новые записи подтверждает мастер.</p>}
          <TimePicker key={taken} masterId={b.master_id} tz={b.timezone} today={dayOf(new Date(), b.timezone)} services={b.service_ids} booking={b.id} date={date} setDate={setDate} start={start} setStart={setStart} />
          <div className="bar"><span><b>{start ? moment(start, b.timezone) : 'Выберите время'}</b></span>
            <Button disabled={!start} onClick={async () => {
              let r;
              try { r = await api('/bookings', { method: 'POST', body: { replacesId: b.id, startsAt: start } }); } catch (e) {
                if (e.status === 409) { setStart(null); setTaken(taken + 1); }
                throw e;
              }
              toast(r.status === 'pending' ? 'Мастер подтвердит перенос' : 'Запись перенесена');
              go('/bookings');
            }}>Перенести</Button></div>
        </>
      ))}
    </State>
  );
}

export function Review({ id }) {
  const { toast } = useApp();
  const load = useBooking(id);
  const [rating, setRating] = useState(0);
  const [text, setText] = useState('');
  return (
    <State load={load}>
      {(b) => (b.missing || b.status !== 'done' || b.rating ? <Missing /> : (
        <>
          <Title to="/bookings" sub={`${b.master}, ${b.services}`}>Как прошёл визит?</Title>
          <div className="rate" role="radiogroup" aria-label="Оценка">{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={n === rating} aria-label={`${n} из 5`} className={n <= rating ? 'on' : ''} onClick={() => setRating(n)}><Icon name="star" /></button>)}</div>
          <Field label="Что понравилось или нет"><textarea rows="5" maxLength="1500" value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <Button disabled={!rating} onClick={async () => { await api('/reviews', { method: 'POST', body: { bookingId: b.id, rating, text } }); toast('Спасибо за отзыв'); go('/bookings'); }}>Отправить отзыв</Button>
        </>
      ))}
    </State>
  );
}

// ---------- Обратная связь ----------
const TOPICS = { question: 'Вопрос', complaint: 'Жалоба', bug: 'Ошибка', idea: 'Идея' };
export function Feedback() {
  const { toast, me, ensure } = useApp();
  const load = useLoad(me && '/feedback');
  const [topic, setTopic] = useState('question');
  const [text, setText] = useState('');
  return (
    <>
      <Title>Обратная связь</Title>
      <Choice label="Тема" wrap tight value={topic} onChange={setTopic} options={Object.entries(TOPICS)} />
      <Field label="Сообщение"><textarea rows="5" maxLength="3000" value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <Button disabled={!text.trim()} onClick={async () => {
        if (!(await ensure())) return;
        await api('/feedback', { method: 'POST', body: { topic, text } });
        setText(''); toast('Отправили. Ответ придёт в сообщения'); load.reload();
      }}>Отправить</Button>
      {load.data?.length > 0 && <h2>Ваши обращения</h2>}
      <ul className="reviews">{load.data?.map((f) => <li key={f.id}><p className="muted">{TOPICS[f.topic]}</p><p>{f.text}</p>{f.reply ? <p><b>Ответ:</b> {f.reply}</p> : <p className="muted">Ждёт ответа</p>}</li>)}</ul>
    </>
  );
}

// ---------- Сообщения бота ----------
export function Inbox() {
  const { toast, refresh, offers } = useApp();
  const load = useLoad('/messages');
  useEffect(() => { if (load.data) refresh(); }, [load.data]);
  return (
    <>
      <Title sub="То же самое бот присылает в мессенджер, если он подключён">Сообщения</Title>
      <State load={load} empty={<p>Здесь появятся подтверждения, напоминания и предложения окошек.</p>}>
        {(list) => (
          <ul className="inbox">
            {list.map((m) => {
              const offerId = m.kind === 'offer' && Number(m.buttons[0]?.action.split(':')[1]);
              // Кнопки предложения живы, только пока оно ждёт ответа.
              const stale = offerId ? !offers.some((o) => o.id === offerId) : m.expires_at && Date.parse(m.expires_at) < Date.now();
              return (
                <li key={m.id} className={m.kind === 'offer' && !stale ? 'hot' : ''}>
                  <p>{glue(m.text)}</p>
                  {m.buttons.length > 0 && !stale && (
                    <div className="row">{m.buttons.map((b) => (b.path
                      ? <Button key={b.text} kind="quiet" onClick={() => go(b.path)}>{b.text}</Button>
                      : <Button key={b.text} kind="quiet" onClick={async () => {
                        if (b.action.startsWith('booking.askcancel')) return go('/bookings');
                        toast((await api('/messages/act', { method: 'POST', body: { action: b.action } })).text);
                        load.reload();
                      }}>{b.text}</Button>))}</div>
                  )}
                  <small className="muted">{new Date(m.created_at).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}{stale && m.kind === 'offer' && ', предложение закрыто'}</small>
                </li>
              );
            })}
          </ul>
        )}
      </State>
    </>
  );
}
