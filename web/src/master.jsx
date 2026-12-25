import { useEffect, useState } from 'react';
import { addDays, api, copy, dayOf, dayText, duration, go, moment, plural, relativeDay, rub, smaller, time, useLoad, waitText, weekday } from './lib.js';
import { Sign } from './art.jsx';
import { kindText } from './client.jsx';
import { Button, Calendar, Choice, Confirm, Empty, Field, Link, Sheet, State, TimeField, Title, useApp, useFresh } from './ui.jsx';

const useCabinet = () => useLoad('/master');
const ZONES = [['Europe/Kaliningrad', 'Калининград (МСК−1)'], ['Europe/Moscow', 'Москва'], ['Europe/Samara', 'Самара (МСК+1)'], ['Asia/Yekaterinburg', 'Екатеринбург (МСК+2)'], ['Asia/Omsk', 'Омск (МСК+3)'], ['Asia/Novosibirsk', 'Новосибирск (МСК+4)'], ['Asia/Irkutsk', 'Иркутск (МСК+5)'], ['Asia/Yakutsk', 'Якутск (МСК+6)'], ['Asia/Vladivostok', 'Владивосток (МСК+7)'], ['Asia/Magadan', 'Магадан (МСК+8)'], ['Asia/Kamchatka', 'Камчатка (МСК+9)']];

function ProfileForm({ m, onSaved, button = 'Сохранить' }) {
  const [f, set] = useState({ firstName: m.firstName, lastName: m.lastName, about: m.about });
  const on = (k) => (e) => set({ ...f, [k]: e.target.value });
  return (
    <>
      <Field label="Имя"><input value={f.firstName} onChange={on('firstName')} maxLength="40" autoComplete="given-name" /></Field>
      <Field label="Фамилия"><input value={f.lastName} onChange={on('lastName')} maxLength="40" autoComplete="family-name" /></Field>
      <Field label="Пара слов о себе"><textarea rows="4" maxLength="600" value={f.about} onChange={on('about')} /></Field>
      <Button onClick={async () => onSaved(await api('/master/profile', { method: 'PUT', body: f }))}>{button}</Button>
    </>
  );
}

function PlaceForm({ m, onSaved, button = 'Сохранить' }) {
  const [f, set] = useState({ placeType: m.placeType || 'salon', salon: m.salon, city: m.city, address: m.address, addressPrivate: m.addressPrivate, directions: m.directions, channel: m.channel, timezone: m.timezone });
  const on = (k) => (e) => set({ ...f, [k]: e.target.value });
  return (
    <>
      <Choice label="Где вы принимаете" wrap value={f.placeType} onChange={(placeType) => set({ ...f, placeType })} options={[['salon', 'В салоне'], ['home', 'Дома'], ['visit', 'Выезжаю']]} />
      <Field label="Город"><input value={f.city} onChange={on('city')} /></Field>
      {f.placeType === 'salon' && <Field label="Название салона"><input value={f.salon} onChange={on('salon')} /></Field>}
      {f.placeType !== 'visit' && (
        <>
          <Field label="Улица и дом" hint="Видны всем"><input value={f.address} onChange={on('address')} /></Field>
          <Field label="Квартира, домофон, этаж" hint="Увидит только клиентка с подтверждённой записью"><input value={f.addressPrivate} onChange={on('addressPrivate')} /></Field>
          <Field label="Как найти" hint="Тоже приходит только после записи"><textarea rows="2" value={f.directions} onChange={on('directions')} /></Field>
        </>
      )}
      <Field label="Телеграм-канал, если есть"><input value={f.channel} onChange={on('channel')} placeholder="Например, @vash_kanal" autoCapitalize="none" /></Field>
      <Field label="Часовой пояс"><select value={f.timezone} onChange={on('timezone')}>{ZONES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>
      <Button onClick={async () => onSaved(await api('/master/place', { method: 'PUT', body: f }))}>{button}</Button>
    </>
  );
}

function ServiceSheet({ service, onClose, onSaved }) {
  const { config } = useApp();
  const [f, set] = useState({ categoryId: config.categories[0].id, name: '', price: '', minutes: 60, ...service });
  const on = (k) => (e) => set({ ...f, [k]: e.target.value });
  const save = async () => onSaved(await api(`/master/services${service.id ? `/${service.id}` : ''}`, { method: service.id ? 'PUT' : 'POST', body: { ...f, price: f.price === '' ? null : Number(f.price), minutes: Number(f.minutes) } }));
  const options = [...new Set([15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, Number(f.minutes)])].sort((a, b) => a - b);
  return (
    <Sheet title={service.id ? 'Услуга' : 'Новая услуга'} onClose={onClose}>
      <Field label="Вид"><select value={f.categoryId} onChange={on('categoryId')}>{config.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Название"><input value={f.name} onChange={on('name')} placeholder="Например, маникюр с покрытием" maxLength="80" /></Field>
      <Field label="Цена, ₽"><input inputMode="numeric" value={f.price} onChange={(e) => set({ ...f, price: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Сколько длится" hint="Только сама работа. Перерыв между визитами задаётся в «Окошках»"><select value={f.minutes} onChange={on('minutes')}>{options.map((n) => <option key={n} value={n}>{duration(n)}</option>)}</select></Field>
      <Button disabled={!f.name.trim() || f.price === ''} onClick={save}>Сохранить услугу</Button>
      {service.id && <Button kind="danger" onClick={async () => onSaved(await api(`/master/services/${service.id}`, { method: 'DELETE' }))}>Убрать из прайса</Button>}
    </Sheet>
  );
}

function ServicesEditor({ m, onSaved }) {
  const { config, toast } = useApp();
  const [edit, setEdit] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [drop, setDrop] = useState(null);
  const upload = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    setUploading(true);
    try { for (const f of files) onSaved(await api('/master/photos', { method: 'POST', file: await smaller(f) })); } catch (err) { toast(err.message, 'bad'); }
    setUploading(false);
  };
  return (
    <>
      <h2>Прайс</h2>
      {m.services.length ? (
        <ul className="price">{m.services.map((s) => <li key={s.id}><button type="button" onClick={() => setEdit(s)}><span><b>{s.name}</b><small>{kindText(config, s)}</small></span><span>{rub(s.price)}</span></button></li>)}</ul>
      ) : <p className="muted">Добавьте всё, что вы делаете. Одна клиентка сможет выбрать несколько услуг за визит.</p>}
      <Button kind={m.services.length ? 'quiet' : 'primary'} onClick={() => setEdit({})}>Добавить услугу</Button>
      <h2>Фото работ</h2>
      {!m.photos.length && <p className="muted">Нужно хотя бы одно фото. Первое станет обложкой.</p>}
      <div className="gallery edit">{m.photos.map((p, i) => <figure key={p.id}><img src={p.small} alt={`Работа ${i + 1}`} /><Button kind="quiet" onClick={() => setDrop(p)}>Убрать</Button></figure>)}</div>
      <label className={`btn btn-quiet upload ${uploading ? 'busy' : ''}`}>{uploading ? 'Загружаем…' : 'Загрузить фото'}<input type="file" accept="image/*" multiple disabled={uploading} onChange={upload} /></label>
      {drop && <Confirm title="Убрать фото?" text={m.photos.length === 1 ? 'Это последнее фото. Без него страницу нельзя опубликовать.' : 'Вернуть его можно, только загрузив заново.'} yes="Убрать фото" onClose={() => setDrop(null)} onYes={async () => onSaved(await api(`/master/photos/${drop.id}`, { method: 'DELETE' }))} />}
      {edit && <ServiceSheet service={edit} onClose={() => setEdit(null)} onSaved={(d) => { onSaved(d); setEdit(null); }} />}
    </>
  );
}

/** Следующий отрезок начинается через час после прошлого, чтобы они не пересекались. */
const nextInterval = (list) => {
  if (!list.length) return ['10:00', '18:00'];
  const from = Math.max(...list.map(([, b]) => minutesOf(b))) + 60;
  return from <= 1380 ? [hhmmOf(from), hhmmOf(Math.min(from + 180, 1440))] : null;
};
const Intervals = ({ list, onChange }) => (
  <div className="intervals">
    {list.map(([a, b], i) => (
      <div key={i} className="row">
        <TimeField label="Начало" value={a} onChange={(v) => onChange(list.map((x, j) => (j === i ? [v, b] : x)))} />
        <span>до</span>
        <TimeField label="Конец" value={b === '24:00' ? '00:00' : b} onChange={(v) => onChange(list.map((x, j) => (j === i ? [a, v === '00:00' ? '24:00' : v] : x)))} />
        {list.length > 1 && <button type="button" className="link" onClick={() => onChange(list.filter((_, j) => j !== i))}>Убрать</button>}
      </div>
    ))}
    {nextInterval(list) && <button type="button" className="link" onClick={() => onChange([...list, nextInterval(list)])}>{list.length ? 'Добавить время после перерыва' : 'Добавить рабочее время'}</button>}
  </div>
);

const WEEK = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
function WindowsEditor({ m, onSaved }) {
  const { toast } = useApp();
  const max = addDays(m.today, 61);
  const load = useLoad(`/master/windows?from=${m.today}&to=${max}`);
  const [week, setWeek] = useState([0, 1, 2, 3, 4]);
  const [hours, setHours] = useState([['10:00', '18:00']]);
  const [until, setUntil] = useState(addDays(m.today, 30));
  const [day, setDay] = useState(null);
  const [draft, setDraft] = useState([]);
  const [clash, setClash] = useState(null);
  const save = async (days, text, decisions) => {
    const r = await api('/master/windows', { method: 'PUT', body: { days, decisions } });
    // Сервер ничего не меняет, пока мастер не решит, что делать с записями вне рабочего времени.
    if (!r.ok) { setClash({ days, text, list: r.conflicts, decisions: Object.fromEntries(r.conflicts.map((b) => [b.id, decisions?.[b.id] || 'keep'])) }); return; }
    setClash(null); toast(text); load.reload(); onSaved();
  };
  const fill = async () => {
    const days = {};
    for (let d = m.today; d <= until; d = addDays(d, 1)) days[d] = week.includes(weekday(d)) ? hours : [];
    await save(days, 'Окошки выложены');
  };
  return (
    <>
      <h2>Заполнить сразу</h2>
      <div className="week" role="group" aria-label="Рабочие дни">{WEEK.map((w, i) => <button type="button" key={w} aria-pressed={week.includes(i)} onClick={() => setWeek(week.includes(i) ? week.filter((x) => x !== i) : [...week, i])}>{w}</button>)}</div>
      <Intervals list={hours} onChange={setHours} />
      <Field label="До какого дня"><input type="date" min={m.today} max={max} value={until} onChange={(e) => e.target.value && setUntil(e.target.value > max ? max : e.target.value < m.today ? m.today : e.target.value)} /></Field>
      <Button disabled={!week.length || !hours.length} onClick={fill}>Выложить окошки</Button>
      <p className="muted">Все дни до этой даты заполнятся заново. Если какие-то записи окажутся вне рабочего времени, спросим, что с ними делать.</p>
      <h2>Поправить один день</h2>
      <State load={load}>
        {(days) => (
          <>
            <Calendar today={m.today} max={max} value={day} mark={(d) => (days[d] ? { className: 'free', note: days[d].map((x) => x.join('–')).join(', ') } : { className: 'off open', note: 'выходной' })} onPick={(d) => { setDay(d); setDraft(days[d] || []); }} />
            <p className="legend"><span><i className="free" />рабочий день</span><span><i className="off" />выходной</span></p>
          </>
        )}
      </State>
      {day && (
        <Sheet title={dayText(day, { weekday: 'long', day: 'numeric', month: 'long' })} onClose={() => setDay(null)}>
          {!draft.length && <p>Сейчас это выходной.</p>}
          <Intervals list={draft} onChange={setDraft} />
          <Button onClick={async () => { await save({ [day]: draft }, 'День сохранён'); setDay(null); }}>Сохранить день</Button>
          {draft.length > 0 && <Button kind="quiet" onClick={async () => { await save({ [day]: [] }, 'Сделали выходным'); setDay(null); }}>Сделать выходным</Button>}
        </Sheet>
      )}
      {clash && (
        <Sheet title="На это время уже есть записи" onClose={() => setClash(null)}>
          <p>Решите, что с ними делать. До этого расписание не изменится.</p>
          {clash.list.map((b) => (
            <div key={b.id} className="clash">
              <p><b>{moment(b.startsAt, m.timezone)}</b><br />{b.client}, {b.services}</p>
              <Choice label={`Запись: ${b.client}`} wrap value={clash.decisions[b.id]} onChange={(v) => setClash({ ...clash, decisions: { ...clash.decisions, [b.id]: v } })} options={[['keep', 'Приму'], ['cancel', 'Отменить']]} />
            </div>
          ))}
          {clash.list.some((b) => clash.decisions[b.id] === 'cancel' && !b.manual) && <p className="muted">Тем, кого отменяете, сразу придёт сообщение.</p>}
          <Button onClick={() => save(clash.days, clash.text, clash.decisions)}>Сохранить расписание</Button>
        </Sheet>
      )}
    </>
  );
}

const LEADS = [[0, 'Без ограничения'], [30, 'За 30 минут'], [60, 'За 1 час'], [120, 'За 2 часа'], [180, 'За 3 часа'], [360, 'За 6 часов'], [720, 'За 12 часов'], [1440, 'За сутки']];
const BREAKS = [[0, 'Без перерыва'], ...[10, 15, 20, 30, 45, 60, 90, 120].map((n) => [n, duration(n)])];
/** Срок записи и перерыв. Сохраняются сразу после выбора. */
function RulesEditor({ m, onSaved }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const save = async (patch) => {
    setBusy(true);
    try {
      onSaved(await api('/master/rules', { method: 'PUT', body: { leadMinutes: m.leadMinutes, breakMinutes: m.breakMinutes, ...patch } }));
      toast('Сохранено');
    } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  const pick = (k, list) => <select value={m[k]} disabled={busy} onChange={(e) => save({ [k]: Number(e.target.value) })}>{list.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>;
  return (
    <>
      <h2>Правила записи</h2>
      <Field label="Когда закрывать запись" hint="Если кто-то отменит визит позже, это время всё равно отдадим: вы на него рассчитывали">{pick('leadMinutes', LEADS)}</Field>
      <Field label="Перерыв между визитами" hint={m.placeType === 'visit' ? 'Заложите дорогу. Сделанные записи не сдвинутся' : 'На уборку и отдых. Сделанные записи не сдвинутся'}>{pick('breakMinutes', BREAKS)}</Field>
      <p className="muted">Записи, которые вы вносите сами, эти правила не ограничивают.</p>
    </>
  );
}

// ---------- анкета ----------
const STEPS = [['profile', 'Знакомство'], ['place', 'Место'], ['services', 'Прайс и работы'], ['windows', 'Окошки на месяц']];
export function Setup() {
  const load = useCabinet();
  const [step, setStep] = useState(null);
  useEffect(() => { if (load.data && step === null) { const i = STEPS.findIndex(([k]) => load.data.missing[k]); setStep(i < 0 ? 3 : i); } }, [load.data]);
  return (
    <State load={load}>
      {(m) => {
        const next = (d) => { if (d) load.set(d); setStep(step + 1); window.scrollTo(0, 0); };
        const done = Object.values(m.missing).every((x) => !x);
        return step === null ? null : (
          <>
            <Title sub={`Шаг ${step + 1} из 4`}>{STEPS[step][1]}</Title>
            <div className="steps">{STEPS.map(([k, t], i) => <button type="button" key={k} aria-label={`Шаг ${i + 1}: ${t}`} aria-current={i === step ? 'step' : undefined} className={m.missing[k] ? '' : 'done'} disabled={i > step && STEPS.slice(0, i).some(([x]) => m.missing[x])} onClick={() => setStep(i)} />)}</div>
            {step === 0 && <ProfileForm m={m} onSaved={next} button="Дальше" />}
            {step === 1 && <PlaceForm m={m} onSaved={next} button="Дальше" />}
            {step === 2 && <><ServicesEditor m={m} onSaved={load.set} /><div className="push"><Button disabled={m.missing.services} onClick={() => next()}>Дальше</Button></div></>}
            {step === 3 && <><WindowsEditor m={m} onSaved={load.reload} /><div className="push"><Button disabled={!done} onClick={async () => { await api('/master/publish', { method: 'POST' }); go('/master'); }}>Опубликовать страницу</Button><p className="muted">Она сразу появится в каталоге, и клиентки смогут записываться.</p></div></>}
          </>
        );
      }}
    </State>
  );
}

function StatusNote({ m, onChange }) {
  const { toast } = useApp();
  const publish = async () => { onChange(await api('/master/publish', { method: 'POST' })); toast('Страница в каталоге'); };
  if (m.status === 'published') return null;
  const unfinished = Object.values(m.missing).some(Boolean);
  return (
    <div className="note">
      {m.status === 'hidden' && <><p><b>Страница скрыта после жалобы:</b> {m.statusReason}</p><p>Сделанные записи остались. Если это ошибка, напишите нам.</p><Button onClick={() => go('/feedback')}>Написать</Button></>}
      {m.status === 'paused' && <><p>Страница на паузе: в каталоге вас нет, новых записей не будет. Сделанные записи остались.</p><Button onClick={publish}>Вернуть в каталог</Button></>}
      {m.status === 'draft' && <><p>{unfinished ? 'Анкета не закончена, поэтому клиентки вас пока не видят.' : 'Анкета заполнена. Опубликуйте страницу, и клиентки смогут записываться.'}</p>{unfinished ? <Button onClick={() => go('/master/setup')}>Продолжить анкету</Button> : <Button onClick={publish}>Опубликовать страницу</Button>}</>}
    </div>
  );
}

// ---------- записи ----------
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const hhmmOf = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
/** Час всегда одной высоты: двухчасовой визит вдвое выше часового. Пустое время длиннее двух часов сжимаем, чтобы не листать. */
const tall = (minutes) => Math.max(46, Math.min(minutes, 300) * 1.1);
/** Записи дня вместе со свободными промежутками между ними. */
function ribbon(visits, windows, tz, isToday, pause) {
  const now = isToday ? minutesOf(time(new Date(), tz)) : 0;
  const taken = visits.map((b) => { const from = minutesOf(time(b.starts_at, tz)); return [from, from + (Date.parse(b.ends_at) - Date.parse(b.starts_at)) / 6e4]; });
  const gaps = [];
  for (const [a, b] of windows || []) {
    let from = Math.max(minutesOf(a), now);
    // Перерыв свободным временем не считаем.
    for (const [x, y] of [...taken.map(([p, q]) => [p - pause, q + pause]), [minutesOf(b), minutesOf(b)]]) {
      if (y < from) continue;
      const to = Math.min(x, minutesOf(b));
      if (to - from >= 15) gaps.push({ gap: true, from, to });
      from = Math.max(from, y);
    }
  }
  return [...visits.map((b, i) => [taken[i][0], b]), ...gaps.map((g) => [g.from, g])].sort((x, y) => x[0] - y[0]).map((x) => x[1]);
}

const KIND = { waitlist: 'из листа ожидания', manual: 'внесли вы' };
export function MasterBookings() {
  const { toast } = useApp();
  const cab = useCabinet();
  const m = cab.data;
  const [past, setPast] = useState(false);
  const load = useLoad(m && (past ? `/master/bookings?from=${addDays(m.today, -30)}&to=${addDays(m.today, -1)}` : `/master/bookings?from=${m.today}&to=${addDays(m.today, 61)}`));
  const windows = useLoad(m && !past && `/master/windows?from=${m.today}&to=${addDays(m.today, 61)}`);
  const [manual, setManual] = useState(false);
  const [cancel, setCancel] = useState(null);
  const [client, setClient] = useState(null);
  const [absent, setAbsent] = useState(null);
  useFresh(() => load.reload());
  useEffect(() => { if (m && m.status === 'draft' && m.missing.profile) go('/master/setup', { replace: true }); }, [m]);
  const act = async (b, what, body) => { await api(`/master/bookings/${b.id}/${what}`, { method: 'POST', body }); load.reload(); };
  return (
    <State load={cab}>
      {() => (
        <>
          <div className="cabinet-head"><Title>Записи</Title><Sign status={m.status} /></div>
          <StatusNote m={m} onChange={cab.set} />
          <div className="row between"><Choice label="Период" value={past} onChange={setPast} options={[[false, 'Предстоящие'], [true, 'Прошлые']]} />{m.services.length > 0 && <Button kind="quiet" onClick={() => setManual(true)}>Внести запись</Button>}</div>
          <State load={load} empty={<p>{past ? 'За последний месяц визитов не было.' : 'Записей пока нет. Клиентку, которая позвонила или написала вам лично, можно внести самой.'}</p>}>
            {(list) => {
              const days = [...new Set(list.map((b) => dayOf(b.starts_at, m.timezone)))];
              if (past) days.reverse();
              return days.map((d) => (
                <section key={d} className="day-block">
                  <h2>{relativeDay(d, m.today) ? `${relativeDay(d, m.today)}, ${dayText(d, { day: 'numeric', month: 'long' })}` : dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
                  <div className="ribbon">
                  {ribbon(list.filter((b) => dayOf(b.starts_at, m.timezone) === d), windows.data?.[d], m.timezone, d === m.today, m.breakMinutes).map((b) => {
                    if (b.gap) return <article key={`gap${b.from}`} className="visit gap"><div className="visit-time"><b>{hhmmOf(b.from)}</b></div><div className="visit-body" style={{ minHeight: tall(Math.min(b.to - b.from, 120)) }}>Свободно {duration(b.to - b.from)}</div></article>;
                    const started = Date.parse(b.starts_at) <= Date.now();
                    return (
                      <article key={b.id} className={`visit ${Date.parse(b.ends_at) <= Date.now() ? 'ended' : ''}`}>
                        <div className="visit-time"><b>{time(b.starts_at, m.timezone)}</b><span>{time(b.ends_at, m.timezone)}</span></div>
                        <div className="visit-body" style={{ minHeight: tall((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / 6e4) }}>
                          <p>{b.client_id ? <button type="button" className="link who-name" onClick={() => setClient(b.client_id)}>{b.client}</button> : <b className="who-name">{b.client}</b>}{b.phone && <>, <a href={`tel:+${b.phone.replace(/\D/g, '')}`}>{b.phone.length === 11 ? `+${b.phone}` : b.phone}</a></>}</p>
                          <p>{b.services}, {rub(b.total)}</p>
                          {b.client_address && <p className="muted">{b.client_address}</p>}
                          {b.comment && <p className="muted">«{b.comment}»</p>}
                          <p className="muted cap">{[KIND[b.source], b.client_confirmed_at && 'подтвердила визит', b.blocked && 'новые записи закрыты', b.status === 'no_show' && 'не пришла', b.no_show_disputed_at && 'пишет, что была на визите'].filter(Boolean).join(', ')}</p>
                          {b.status === 'booked' && !started && b.client_id && b.reminded_at && !b.client_confirmed_at && <p className="badge">Не подтвердила визит</p>}
                          <div className="row">
                            {b.status === 'pending' && !started && <><Button onClick={() => act(b, 'approve')}>Подтвердить</Button><Button kind="quiet" onClick={() => act(b, 'cancel', { closeTime: false, pendingOnly: true })}>Отказать</Button></>}
                            {b.status === 'booked' && !started && <Button kind="text" onClick={() => setCancel(b)}>Отменить</Button>}
                            {started && ['booked', 'done'].includes(b.status) && !b.no_show_disputed_at && Date.now() - Date.parse(b.ends_at) < 864e5 && <Button kind="quiet" onClick={() => setAbsent(b)}>Не пришла</Button>}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                  </div>
                </section>
              ));
            }}
          </State>
          {client && <ClientSheet id={client} onClose={() => setClient(null)} onChange={load.reload} />}
          {absent && <Confirm title="Клиентка не пришла?" text={`${absent.client}, ${moment(absent.starts_at, m.timezone)}. ${absent.client_id ? 'Она получит сообщение и сможет ответить, что была. ' : ''}Из кабинета эту отметку не снять.`} yes="Отметить неявку" no="Не отмечать" onClose={() => setAbsent(null)} onYes={async () => { await act(absent, 'no-show'); toast('Отметили неявку'); }} />}
          {manual && <ManualSheet m={m} onClose={() => setManual(false)} onDone={() => { setManual(false); toast('Запись внесена'); load.reload(); }} />}
          {cancel && (
            <Sheet title="Отменить запись?" onClose={() => setCancel(null)}>
              <p>{cancel.client}, {moment(cancel.starts_at, m.timezone)}, {cancel.services}. {cancel.source !== 'manual' && 'Клиентке сразу придёт сообщение.'}</p>
              <Button kind="danger" onClick={async () => { await act(cancel, 'cancel', { closeTime: true }); setCancel(null); toast('Запись отменена, время закрыто'); }}>Отменить и закрыть время</Button>
              <Button kind="quiet" onClick={async () => { await act(cancel, 'cancel', { closeTime: false }); setCancel(null); toast('Запись отменена, время предложим очереди'); }}>Отменить и отдать время другим</Button>
            </Sheet>
          )}
        </>
      )}
    </State>
  );
}

/** Карточка клиентки: сколько раз была и можно ли ей записываться. */
function ClientSheet({ id, onClose, onChange }) {
  const { toast } = useApp();
  const load = useLoad(`/master/clients/${id}`);
  const c = load.data;
  const set = async (blocked) => {
    await api(`/master/clients/${id}/block`, { method: 'POST', body: { blocked } });
    toast(blocked ? 'Больше не сможет записаться к вам' : 'Снова может записываться');
    load.reload(); onChange();
  };
  return (
    <Sheet title={c?.name || 'Клиентка'} onClose={onClose}>
      <State load={load}>
        {() => (
          <>
            {c.phone && <p><a href={`tel:+${c.phone}`}>+{c.phone}</a></p>}
            <p>{c.visits ? `Была у вас ${c.visits} ${plural(c.visits, 'раз', 'раза', 'раз')}.` : 'Ещё не была у вас.'}{c.no_shows > 0 && ` Не пришла ${c.no_shows} ${plural(c.no_shows, 'раз', 'раза', 'раз')}.`}</p>
            {c.deleted ? <p className="muted">Профиль удалён.</p> : c.blocked ? (
              <><p>Записаться к вам и встать в очередь она не может.</p><Button onClick={() => set(false)}>Снова принимать записи</Button></>
            ) : (
              <>
                <p className="muted">Если не хотите её принимать, закройте ей запись. Она увидит, что мастер не принимает от неё записи. Из вашей очереди она выйдет.{c.upcoming > 0 && ' Сделанная запись останется, её можно отменить отдельно.'}</p>
                <Button kind="danger" onClick={() => set(true)}>Не принимать записи</Button>
              </>
            )}
          </>
        )}
      </State>
    </Sheet>
  );
}

function ManualSheet({ m, onClose, onDone }) {
  const [f, set] = useState({ name: '', phone: '', comment: '' });
  const [ids, setIds] = useState([]);
  const [date, setDate] = useState(m.today);
  const [hhmm, setTime] = useState('12:00');
  const on = (k) => (e) => set({ ...f, [k]: e.target.value });
  const save = async () => {
    // Время вводится по часовому поясу мастера, а не телефона.
    const guess = new Date(`${date}T${hhmm}:00Z`);
    const shown = new Date(`${new Intl.DateTimeFormat('sv-SE', { timeZone: m.timezone, dateStyle: 'short', timeStyle: 'medium' }).format(guess).replace(' ', 'T')}Z`);
    await api('/master/bookings', { method: 'POST', body: { ...f, serviceIds: ids, startsAt: new Date(guess - (shown - guess)).toISOString() } });
    onDone();
  };
  return (
    <Sheet title="Внести запись" onClose={onClose}>
      <Field label="Имя клиентки"><input value={f.name} onChange={on('name')} maxLength="80" /></Field>
      <Field label="Телефон, если нужен"><input type="tel" value={f.phone} onChange={on('phone')} maxLength="30" /></Field>
      <ul className="price">{m.services.map((s) => <li key={s.id}><label><input type="checkbox" checked={ids.includes(s.id)} onChange={() => setIds(ids.includes(s.id) ? ids.filter((x) => x !== s.id) : [...ids, s.id])} /><span><b>{s.name}</b><small>{duration(s.minutes)}</small></span><span>{rub(s.price)}</span></label></li>)}</ul>
      <div className="pair"><Field label="День"><input type="date" min={m.today} value={date} onChange={(e) => setDate(e.target.value)} /></Field><Field label="Время"><TimeField label="Время" value={hhmm} onChange={setTime} /></Field></div>
      <Field label="Комментарий"><input value={f.comment} onChange={on('comment')} maxLength="500" /></Field>
      <Button disabled={!f.name.trim() || !ids.length || !date || !hhmm} onClick={save}>Внести запись</Button>
    </Sheet>
  );
}

// ---------- остальные разделы ----------
export const MasterWindows = () => { const l = useCabinet(); return <><Title sub={l.data?.windowsUntil && `Выложены до ${dayText(l.data.windowsUntil, { day: 'numeric', month: 'long' })}`}>Окошки</Title><State load={l}>{(m) => <><WindowsEditor m={m} onSaved={l.reload} /><RulesEditor m={m} onSaved={l.set} /></>}</State></>; };
export const MasterServices = () => { const l = useCabinet(); return <><Title>Прайс и работы</Title><State load={l}>{(m) => <ServicesEditor m={m} onSaved={l.set} />}</State></>; };
/** Ссылка на свою страницу. Через бота клиентка сразу сможет получать сообщения. */
function Share({ share }) {
  const { toast } = useApp();
  const list = [['telegram', 'Для Telegram'], ['max', 'Для MAX'], ['site', 'Для браузера']].filter(([k]) => share[k]);
  const take = async (url) => toast((await copy(url)) ? 'Ссылка скопирована' : 'Не получилось скопировать. Выделите ссылку и скопируйте сами', 'ok');
  return (
    <>
      <h2>Ваша ссылка</h2>
      <p>Поставьте её в канал, сторис или шапку профиля. По ней сразу открывается ваша страница.</p>
      {list.map(([k, t], i) => (
        <div key={k} className="share"><p><b>{t}</b><span>{share[k].replace('https://', '')}</span></p><Button kind={i ? 'quiet' : 'primary'} aria-label={`Скопировать ссылку: ${t}`} onClick={() => take(share[k])}>Скопировать</Button></div>
      ))}
    </>
  );
}

/** Кому закрыта запись. Пустой список не показываем. */
function Blocked() {
  const load = useLoad('/master/clients');
  const [open, setOpen] = useState(null);
  return (
    <>
      {load.data?.length > 0 && <><h2>Кому закрыта запись</h2><ul className="past-list">{load.data.map((c) => <li key={c.id}><b>{c.name}</b><button type="button" className="link" onClick={() => setOpen(c.id)}>Открыть карточку</button></li>)}</ul></>}
      {open && <ClientSheet id={open} onClose={() => setOpen(null)} onChange={load.reload} />}
    </>
  );
}

export function MasterProfile() {
  const { toast } = useApp();
  const l = useCabinet();
  const saved = (d) => { l.set(d); toast('Сохранено'); };
  return <><Title>Профиль</Title><State load={l}>{(m) => <><StatusNote m={m} onChange={l.set} />{m.status === 'published' && <p><Link to={`/m/${m.id}`}>Посмотреть, как видят клиентки</Link></p>}{m.status === 'published' && <Share share={m.share} />}<h2>О вас</h2><ProfileForm m={m} onSaved={saved} /><h2>Где вы принимаете</h2><PlaceForm m={m} onSaved={saved} />{m.status === 'published' && <><h2>Пауза</h2><p>На время отпуска можно убрать страницу из каталога. Сделанные записи останутся, а тем, кому сейчас предложено окошко, мы напишем, что время закрыто.</p><Button kind="quiet" onClick={async () => { l.set(await api('/master/pause', { method: 'POST' })); toast('Страница на паузе'); window.scrollTo(0, 0); }}>Поставить на паузу</Button></>}<Blocked /><p><Link to="/profile">Имя, телефон, сообщения и удаление профиля</Link></p></>}</State></>;
}
export function MasterWaitlist() {
  const load = useLoad('/master/waitlist');
  const [client, setClient] = useState(null);
  return (
    <>
      <Title sub="Освободившееся время бот предлагает сам, по порядку">Лист ожидания</Title>
      <State load={load} empty={<p>Сейчас никто не ждёт. Когда день занят, клиентки могут встать в очередь на вашей странице.</p>}>
        {(list) => [...new Set(list.map((w) => w.date))].map((d) => {
          const day = list.filter((w) => w.date === d);
          return (
            <section key={d} className="day-block"><h2>{dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h2><p className="count">{day.length} {plural(day.length, 'клиентка', 'клиентки', 'клиенток')}</p>
              <ol className="queue">{day.map((w) => <li key={w.id}><button type="button" className="link" onClick={() => setClient(w.client_id)}>{w.client}</button><small>{w.services}, {duration(w.minutes)}, {waitText(w)}</small>{w.offered && <span className="badge">Предложили окошко</span>}</li>)}</ol>
            </section>
          );
        })}
      </State>
      {client && <ClientSheet id={client} onClose={() => setClient(null)} onChange={load.reload} />}
    </>
  );
}
