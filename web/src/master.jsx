import { useEffect, useState } from 'react';
import { PART, addDays, api, dayOf, dayText, duration, go, plural, relativeDay, rub, time, useLoad, weekday } from './lib.js';
import { Button, Calendar, Choice, Field, Link, Sheet, State, Title, useApp } from './ui.jsx';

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
      <Field label="Телеграм-канал, если есть"><input value={f.channel} onChange={on('channel')} placeholder="@vash_kanal" autoCapitalize="none" /></Field>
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
      <Field label="Название"><input value={f.name} onChange={on('name')} placeholder="Маникюр с покрытием" maxLength="80" /></Field>
      <Field label="Цена, ₽"><input inputMode="numeric" value={f.price} onChange={(e) => set({ ...f, price: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Сколько длится" hint="Вместе с перерывом после клиентки"><select value={f.minutes} onChange={on('minutes')}>{options.map((n) => <option key={n} value={n}>{duration(n)}</option>)}</select></Field>
      <Button disabled={!f.name.trim() || f.price === ''} onClick={save}>Сохранить услугу</Button>
      {service.id && <Button kind="danger" onClick={async () => onSaved(await api(`/master/services/${service.id}`, { method: 'DELETE' }))}>Убрать из прайса</Button>}
    </Sheet>
  );
}

function ServicesEditor({ m, onSaved }) {
  const { config, toast } = useApp();
  const [edit, setEdit] = useState(null);
  const [uploading, setUploading] = useState(false);
  const upload = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    setUploading(true);
    try { for (const f of files) onSaved(await api('/master/photos', { method: 'POST', file: f })); } catch (err) { toast(err.message, 'bad'); }
    setUploading(false);
  };
  return (
    <>
      <h2>Прайс</h2>
      {m.services.length ? (
        <ul className="price">{m.services.map((s) => <li key={s.id}><button type="button" onClick={() => setEdit(s)}><span><b>{s.name}</b><small>{config.categories.find((c) => c.id === s.categoryId)?.name}, {duration(s.minutes)}</small></span><span>{rub(s.price)}</span></button></li>)}</ul>
      ) : <p className="muted">Добавьте всё, что вы делаете. Одна клиентка сможет выбрать несколько услуг за визит.</p>}
      <Button kind={m.services.length ? 'quiet' : 'primary'} onClick={() => setEdit({})}>Добавить услугу</Button>
      <h2>Фото работ</h2>
      {!m.photos.length && <p className="muted">Нужно хотя бы одно фото. Первое станет обложкой.</p>}
      <div className="gallery edit">{m.photos.map((p, i) => <figure key={p.id}><img src={p.small} alt={`Работа ${i + 1}`} /><Button kind="quiet" onClick={async () => onSaved(await api(`/master/photos/${p.id}`, { method: 'DELETE' }))}>Убрать</Button></figure>)}</div>
      <label className={`btn btn-quiet upload ${uploading ? 'busy' : ''}`}>{uploading ? 'Загружаем…' : 'Загрузить фото'}<input type="file" accept="image/*" multiple disabled={uploading} onChange={upload} /></label>
      {edit && <ServiceSheet service={edit} onClose={() => setEdit(null)} onSaved={(d) => { onSaved(d); setEdit(null); }} />}
    </>
  );
}

const Intervals = ({ list, onChange }) => (
  <div className="intervals">
    {list.map(([a, b], i) => (
      <div key={i} className="row">
        <input type="time" step="900" value={a} aria-label="Начало" onChange={(e) => onChange(list.map((x, j) => (j === i ? [e.target.value, b] : x)))} />
        <span>до</span>
        <input type="time" step="900" value={b === '24:00' ? '00:00' : b} aria-label="Конец" onChange={(e) => onChange(list.map((x, j) => (j === i ? [a, e.target.value === '00:00' ? '24:00' : e.target.value] : x)))} />
        {list.length > 1 && <button type="button" className="link" onClick={() => onChange(list.filter((_, j) => j !== i))}>Убрать</button>}
      </div>
    ))}
    <button type="button" className="link" onClick={() => onChange([...list, list.length ? ['14:00', '18:00'] : ['10:00', '18:00']])}>{list.length ? 'Добавить время после перерыва' : 'Добавить рабочее время'}</button>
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
  const save = async (days, text) => { await api('/master/windows', { method: 'PUT', body: { days } }); toast(text); load.reload(); onSaved(); };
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
      <Field label="До какого дня"><input type="date" min={m.today} max={max} value={until} onChange={(e) => e.target.value && setUntil(e.target.value)} /></Field>
      <Button disabled={!week.length || !hours.length} onClick={fill}>Выложить окошки</Button>
      <p className="muted">Все дни до этой даты заполнятся заново. Записи клиенток сохранятся.</p>
      <h2>Поправить один день</h2>
      <State load={load}>
        {(days) => (
          <>
            <Calendar today={m.today} max={max} value={day} mark={(d) => (days[d] ? { className: 'free', note: days[d].map((x) => x.join('–')).join(', ') } : { className: 'off open', note: 'выходной' })} onPick={(d) => { setDay(d); setDraft(days[d] || []); }} />
            <p className="legend"><i className="free" />рабочий день<i className="off" />выходной</p>
          </>
        )}
      </State>
      {day && (
        <Sheet title={dayText(day, { weekday: 'long', day: 'numeric', month: 'long' })} onClose={() => setDay(null)}>
          {!draft.length && <p>Сейчас это выходной.</p>}
          <Intervals list={draft} onChange={setDraft} />
          <Button onClick={async () => { await save({ [day]: draft }, 'День сохранён'); setDay(null); }}>Сохранить день</Button>
          {draft.length > 0 && <Button kind="quiet" onClick={async () => { await save({ [day]: [] }, 'Сделали выходным'); setDay(null); }}>Сделать выходным</Button>}
          <p className="muted">Если на этот день уже кто-то записан, запись останется. Отменить её можно в разделе «Записи».</p>
        </Sheet>
      )}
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
            {step === 3 && <><WindowsEditor m={m} onSaved={load.reload} /><div className="push"><Button disabled={!done} onClick={async () => { await api('/master/submit', { method: 'POST' }); go('/master'); }}>Отправить на проверку</Button><p className="muted">Мы посмотрим профиль и работы. После этого страница появится в каталоге.</p></div></>}
          </>
        );
      }}
    </State>
  );
}

function StatusNote({ m }) {
  if (m.status === 'published') return null;
  const unfinished = Object.values(m.missing).some(Boolean);
  return (
    <div className="note">
      {m.status === 'review' && <p>Страница на проверке. Напишем, когда она появится в каталоге.</p>}
      {m.status === 'rejected' && <><p><b>Нужно исправить:</b> {m.statusReason}</p><Button onClick={() => go('/master/setup')}>Исправить анкету</Button></>}
      {m.status === 'draft' && <><p>{unfinished ? 'Анкета не закончена, поэтому клиентки вас пока не видят.' : 'Анкета заполнена. Осталось отправить её на проверку.'}</p><Button onClick={() => go('/master/setup')}>{unfinished ? 'Продолжить анкету' : 'Отправить на проверку'}</Button></>}
    </div>
  );
}

// ---------- записи ----------
const KIND = { waitlist: 'из листа ожидания', manual: 'внесли вы' };
export function MasterBookings() {
  const { toast } = useApp();
  const cab = useCabinet();
  const m = cab.data;
  const [past, setPast] = useState(false);
  const load = useLoad(m && (past ? `/master/bookings?from=${addDays(m.today, -30)}&to=${addDays(m.today, -1)}` : `/master/bookings?from=${m.today}&to=${addDays(m.today, 61)}`));
  const [manual, setManual] = useState(false);
  const [cancel, setCancel] = useState(null);
  useEffect(() => { if (m && m.status === 'draft' && m.missing.profile) go('/master/setup', { replace: true }); }, [m]);
  const act = async (b, what, body) => { await api(`/master/bookings/${b.id}/${what}`, { method: 'POST', body }); load.reload(); };
  return (
    <State load={cab}>
      {() => (
        <>
          <Title>Записи</Title>
          <StatusNote m={m} />
          <div className="row between"><Choice label="Период" value={past} onChange={setPast} options={[[false, 'Предстоящие'], [true, 'Прошлые']]} />{m.services.length > 0 && <Button kind="quiet" onClick={() => setManual(true)}>Внести запись</Button>}</div>
          <State load={load} empty={<p>{past ? 'За последний месяц визитов не было.' : 'Записей пока нет. Клиентку, которая позвонила или написала вам лично, можно внести самой.'}</p>}>
            {(list) => {
              const days = [...new Set(list.map((b) => dayOf(b.starts_at, m.timezone)))];
              if (past) days.reverse();
              return days.map((d) => (
                <section key={d} className="day-block">
                  <h2>{relativeDay(d, m.today) ? `${relativeDay(d, m.today)}, ` : ''}{dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
                  {list.filter((b) => dayOf(b.starts_at, m.timezone) === d).map((b) => {
                    const started = Date.parse(b.starts_at) <= Date.now();
                    return (
                      <article key={b.id} className="visit">
                        <div className="visit-time"><b>{time(b.starts_at, m.timezone)}</b><span>{time(b.ends_at, m.timezone)}</span></div>
                        <div>
                          <p><b>{b.client}</b>{b.phone && <>, <a href={`tel:+${b.phone.replace(/\D/g, '')}`}>{b.phone.length === 11 ? `+${b.phone}` : b.phone}</a></>}</p>
                          <p>{b.services}, {rub(b.total)}</p>
                          {b.client_address && <p className="muted">{b.client_address}</p>}
                          {b.comment && <p className="muted">«{b.comment}»</p>}
                          <p className="muted">{[KIND[b.source], b.client_confirmed_at && 'подтвердила визит', b.status === 'no_show' && 'не пришла'].filter(Boolean).join(', ')}</p>
                          <div className="row">
                            {b.status === 'pending' && !started && <><Button onClick={() => act(b, 'approve')}>Подтвердить</Button><Button kind="quiet" onClick={() => act(b, 'cancel', { closeTime: false })}>Отказать</Button></>}
                            {b.status === 'booked' && !started && <Button kind="danger" onClick={() => setCancel(b)}>Отменить</Button>}
                            {started && ['booked', 'done'].includes(b.status) && b.source !== 'manual' && <Button kind="quiet" onClick={async () => { await act(b, 'no-show'); toast('Отметили неявку'); }}>Не пришла</Button>}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </section>
              ));
            }}
          </State>
          {manual && <ManualSheet m={m} onClose={() => setManual(false)} onDone={() => { setManual(false); toast('Запись внесена'); load.reload(); }} />}
          {cancel && (
            <Sheet title="Отменить запись?" onClose={() => setCancel(null)}>
              <p>{cancel.client}, {time(cancel.starts_at, m.timezone)}, {cancel.services}. {cancel.source !== 'manual' && 'Клиентке сразу придёт сообщение.'}</p>
              <Button kind="danger" onClick={async () => { await act(cancel, 'cancel', { closeTime: true }); setCancel(null); toast('Запись отменена, время закрыто'); }}>Отменить и закрыть время</Button>
              <Button kind="quiet" onClick={async () => { await act(cancel, 'cancel', { closeTime: false }); setCancel(null); toast('Запись отменена, время предложим очереди'); }}>Отменить и отдать время другим</Button>
            </Sheet>
          )}
        </>
      )}
    </State>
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
      <div className="row"><Field label="День"><input type="date" min={m.today} value={date} onChange={(e) => setDate(e.target.value)} /></Field><Field label="Время"><input type="time" value={hhmm} onChange={(e) => setTime(e.target.value)} /></Field></div>
      <Field label="Комментарий"><input value={f.comment} onChange={on('comment')} maxLength="500" /></Field>
      <Button disabled={!f.name.trim() || !ids.length || !date || !hhmm} onClick={save}>Внести запись</Button>
    </Sheet>
  );
}

// ---------- остальные разделы ----------
export const MasterWindows = () => { const l = useCabinet(); return <><Title sub={l.data?.windowsUntil && `Выложены до ${dayText(l.data.windowsUntil, { day: 'numeric', month: 'long' })}`}>Окошки</Title><State load={l}>{(m) => <WindowsEditor m={m} onSaved={l.reload} />}</State></>; };
export const MasterServices = () => { const l = useCabinet(); return <><Title>Прайс и работы</Title><State load={l}>{(m) => <ServicesEditor m={m} onSaved={l.set} />}</State></>; };
export function MasterProfile() {
  const { toast } = useApp();
  const l = useCabinet();
  const saved = (d) => { l.set(d); toast('Сохранено'); };
  return <><Title>Профиль</Title><State load={l}>{(m) => <><StatusNote m={m} />{m.status === 'published' && <p><Link to={`/m/${m.id}`}>Посмотреть, как видят клиентки</Link></p>}<h2>О вас</h2><ProfileForm m={m} onSaved={saved} /><h2>Где вы принимаете</h2><PlaceForm m={m} onSaved={saved} /></>}</State></>;
}
export function MasterWaitlist() {
  const load = useLoad('/master/waitlist');
  return (
    <>
      <Title sub="Освободившееся время бот предлагает сам, по порядку">Лист ожидания</Title>
      <State load={load} empty={<p>Сейчас никто не ждёт. Когда день занят, клиентки могут встать в очередь на вашей странице.</p>}>
        {(list) => [...new Set(list.map((w) => w.date))].map((d) => {
          const day = list.filter((w) => w.date === d);
          return (
            <section key={d} className="day-block"><h2>{dayText(d, { weekday: 'long', day: 'numeric', month: 'long' })} <span className="muted">{day.length} {plural(day.length, 'клиентка', 'клиентки', 'клиенток')}</span></h2>
              <ol className="queue">{day.map((w) => <li key={w.id}><b>{w.client}</b><small>{w.services}, {duration(w.minutes)}, {PART[w.part].toLowerCase()}</small>{w.offered && <span className="badge">Предложили окошко</span>}</li>)}</ol>
            </section>
          );
        })}
      </State>
    </>
  );
}
