import '@fontsource-variable/onest';
import '@fontsource/tenor-sans/400.css';
import './styles.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, dayText, go, hasToken, localDay, messengerLogin, setToken, useLoad, useLocation } from './lib.js';
import { App, Button, Empty, Field, Icon, Link, Safe, Sheet, State, Title, useApp } from './ui.jsx';
import { AllReviews, Feedback, Inbox, MasterPage, Move, MyBookings, OpenWindows, Review, Search } from './client.jsx';
import { MasterBookings, MasterProfile, MasterServices, MasterWaitlist, MasterWindows, Setup } from './master.jsx';

const Consent = ({ value, onChange }) => (
  <label className="consent"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /><span>Даю согласие на обработку данных. <a href="/policy" target="_blank">Что мы храним и зачем</a></span></label>
);

/** Вход и согласие в одном окне. Показываем, только когда они действительно нужны. */
function LoginSheet({ role, onDone, onClose }) {
  const { config, me, refresh } = useApp();
  const [request, setRequest] = useState(null);
  const [failed, setFailed] = useState('');
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const finish = async (body) => { if (body) await api('/me', { method: 'PATCH', body }); await refresh(); onDone(); };
  const signedIn = async (token) => { setToken(token); const u = await refresh(); if (u?.consent && (!role || u.role === role)) onDone(); };

  useEffect(() => {
    if (!request) return undefined;
    let stop = false;
    const t = setInterval(async () => {
      try {
        const r = await api('/auth/poll', { method: 'POST', body: { poll: request.poll } });
        if (stop || r.state === 'waiting') return;
        stop = true;
        clearInterval(t);
        if (r.state === 'confirmed') await signedIn(r.token);
        else { setRequest(null); setFailed(r.state === 'rejected' ? 'Вход отклонён в боте.' : 'Код устарел. Запросите новый.'); }
      } catch { /* связь пропала, попробуем через 2 секунды */ }
    }, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [request]);

  if (me) {
    return (
      <Sheet title={me.consent ? 'Сменить роль' : 'Последний шаг'} onClose={onClose}>
        {me.consent ? <p>Дальше вы будете работать как {role === 'master' ? 'мастер' : 'клиентка'}. Вернуться можно в профиле.</p> : <Consent value={consent} onChange={setConsent} />}
        <Button disabled={!me.consent && !consent} onClick={() => finish({ role: role || me.role || 'client', consent: me.consent || consent })}>Продолжить</Button>
      </Sheet>
    );
  }
  const names = { telegram: 'Telegram', max: 'MAX' };
  return (
    <Sheet title="Войдите, чтобы продолжить" onClose={onClose}>
      {request ? (
        <>
          <p>Откройте бота, нажмите «Старт» и сверьте код:</p>
          <p className="code">{request.code}</p>
          <a className="btn btn-primary" href={request.url} target="_blank" rel="noreferrer">Открыть {names[request.messenger]}</a>
          <p className="muted" role="status">Ждём подтверждения…</p>
        </>
      ) : (
        <>
          <p>Пароль не нужен. Туда же будут приходить подтверждения и свободные окошки.</p>
          {failed && <p className="error" role="alert">{failed}</p>}
          {['max', 'telegram'].filter((m) => config[m]).map((messenger) => <Button key={messenger} onClick={async () => { setFailed(''); setRequest({ messenger, ...(await api('/auth/request', { method: 'POST', body: { messenger } })) }); }}>Войти через {names[messenger]}</Button>)}
          {config.devLogin && (
            <form onSubmit={(e) => e.preventDefault()}>
              <Field label="Вход для разработки: любое имя"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Button kind="quiet" type="submit" disabled={!name.trim()} onClick={async () => signedIn((await api('/auth/dev', { method: 'POST', body: { name } })).token)}>Войти</Button>
            </form>
          )}
          {!config.max && !config.telegram && !config.devLogin && <p className="note">Вход пока не настроен: администратору нужно подключить бота.</p>}
        </>
      )}
    </Sheet>
  );
}

function Welcome() {
  const { setGuest, ensure } = useApp();
  return (
    <main className="welcome">
      <p className="logo">Успела</p>
      <div className="window" aria-hidden="true"><i /><i /><i /><p><b>12:30</b>освободилось</p></div>
      <div className="promise">
        <h1>Окошко найдётся</h1>
        <p>Запись к мастерам красоты. Если время занято, бот сам напишет, когда оно освободится.</p>
      </div>
      <button type="button" className="role main" onClick={() => { setGuest(); go('/', { replace: true }); }}><b>Я клиентка</b><span>Найти мастера, посмотреть прайс и записаться</span></button>
      <button type="button" className="role" onClick={async () => { if (await ensure('master')) go('/master'); }}><b>Я мастер</b><span>Выложить окошки, прайс и работы</span></button>
    </main>
  );
}

function StartRole({ role }) {
  const { ensure, setGuest } = useApp();
  useEffect(() => {
    if (role === 'master') ensure('master').then((ok) => go(ok ? '/master' : '/', { replace: true }));
    else { setGuest(); go('/', { replace: true }); }
  }, []);
  return null;
}

function Profile() {
  const { me, config, refresh, toast, ensure, signOut } = useApp();
  const [name, setName] = useState(me.name);
  const [phone, setPhone] = useState(me.phone ? `+${me.phone}` : '');
  const [link, setLink] = useState(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!link) return undefined;
    const t = setInterval(async () => {
      const r = await api('/auth/poll', { method: 'POST', body: { poll: link.poll } }).catch(() => null);
      if (!r || r.state === 'waiting') return;
      setLink(null); refresh();
      toast(r.state === 'confirmed' ? 'Мессенджер подключён' : 'Подключить не получилось. Причина в чате с ботом', r.state === 'confirmed' ? 'ok' : 'bad');
    }, 2000);
    return () => clearInterval(t);
  }, [link]);
  const other = me.role === 'master' ? 'client' : 'master';
  return (
    <>
      <Title>Профиль</Title>
      <Field label="Имя"><input value={name} onChange={(e) => setName(e.target.value)} maxLength="80" autoComplete="name" /></Field>
      <Field label="Телефон" hint="Нужен для срочных СМС, если мессенджеры не работают. Его видит мастер, к которому вы записаны"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Например, +7 900 000-00-00" autoComplete="tel" /></Field>
      <Button onClick={async () => { await api('/me', { method: 'PATCH', body: { name, phone } }); await refresh(); toast('Сохранено'); }}>Сохранить</Button>
      <h2>Куда присылать сообщения</h2>
      {[['max', 'MAX'], ['telegram', 'Telegram']].filter(([k]) => config[k]).map(([k, t]) => {
        const on = me.accounts.some((a) => a.messenger === k && a.enabled);
        return <p key={k} className="row between"><span><b>{t}</b><br /><span className="muted">{on ? 'Подключён' : 'Не подключён'}</span></span>{!on && <Button kind="quiet" onClick={async () => setLink({ messenger: k, ...(await api('/link', { method: 'POST', body: { messenger: k } })) })}>Подключить</Button>}</p>;
      })}
      {!config.max && !config.telegram && <p className="muted">Боты пока не подключены. Сообщения приходят в раздел с колокольчиком.</p>}
      {link && <Sheet title="Подключение" onClose={() => setLink(null)}><p>Откройте бота и сверьте код:</p><p className="code">{link.code}</p><a className="btn btn-primary" href={link.url} target="_blank" rel="noreferrer">Открыть бота</a></Sheet>}
      <h2>Роль</h2>
      <p className="row between"><span>Сейчас вы {me.role === 'master' ? 'мастер' : 'клиентка'}</span><Button kind="quiet" onClick={async () => { if (await ensure(other)) go(other === 'master' ? '/master' : '/'); }}>{other === 'master' ? 'Стать мастером' : 'Стать клиенткой'}</Button></p>
      {me.isAdmin && <p><Link to="/admin">Обращения и мастера</Link></p>}
      <p><Link to="/policy">Что мы храним и зачем</Link></p>
      <div className="row"><Button kind="quiet" onClick={signOut}>Выйти</Button><Button kind="text" onClick={() => setLeaving(true)}>Удалить профиль</Button></div>
      {leaving && (
        <Sheet title="Удалить профиль?" onClose={() => setLeaving(false)}>
          <p>Вернуть его будет нельзя.</p>
          <ul className="plain">
            <li>Все будущие записи отменятся, второй стороне придёт сообщение.</li>
            <li>Имя, телефон, адреса, переписка с нами и заявки в очередь сотрутся.</li>
            {me.role === 'master' && <li>Ваша страница, прайс и фото исчезнут из каталога.</li>}
            <li>Отзывы останутся без имени. Сообщения, которые бот уже отправил другим, остаются в их чатах.</li>
          </ul>
          <Button kind="danger" onClick={async () => { await api('/me', { method: 'DELETE' }); setToken(null); await refresh(); toast('Профиль удалён'); go('/', { replace: true }); }}>Удалить навсегда</Button>
          <Button kind="quiet" onClick={() => setLeaving(false)}>Оставить</Button>
        </Sheet>
      )}
    </>
  );
}

function Policy() {
  return (
    <article className="policy">
      <Title to="/">Что мы храним и зачем</Title>
      <p className="note">Черновик. Перед запуском его должен заменить текст, проверенный юристом.</p>
      <p>Храним имя и номер аккаунта в мессенджере, телефон, если вы его указали, записи, заявки в лист ожидания, отзывы и обращения. Для мастеров также адрес, прайс и фото работ.</p>
      <p>Это нужно, чтобы записать вас, напомнить о визите и предложить освободившееся время. Мастер видит ваше имя, телефон и комментарий к записи. Квартиру и домофон мастера видит только клиентка с подтверждённой записью.</p>
      <p>Удалить данные и отозвать согласие можно в <Link to="/profile">профиле</Link>, кнопка «Удалить профиль». Будущие записи при этом отменятся. Вопросы присылайте в <Link to="/feedback">обратную связь</Link>.</p>
    </article>
  );
}

const PAGE = { published: 'В каталоге', paused: 'На паузе', hidden: 'Скрыт' };
function Admin() {
  const { toast } = useApp();
  const load = useLoad('/admin');
  const [reject, setReject] = useState(null);
  const [answer, setAnswer] = useState(null);
  const [text, setText] = useState('');
  const send = async (path, body) => { await api(path, { method: 'POST', body }); setReject(null); setAnswer(null); setText(''); toast('Готово'); load.reload(); };
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : 'нет данных');
  return (
    <>
      <Title>Управление</Title>
      <State load={load}>
        {({ masters, feedback, stats: s }) => (
          <>
            <dl className="stats">
              <div><dt>Окошек заполнила очередь</dt><dd>{pct(s.filled, s.freed)}</dd><dd className="muted">{s.filled} из {s.freed} отменённых</dd></div>
              <div><dt>От отмены до новой записи</dt><dd>{s.median_minutes == null ? 'нет данных' : `${s.median_minutes} мин`}</dd><dd className="muted">медиана</dd></div>
              <div><dt>Неявки</dt><dd>{pct(s.no_shows, s.visits)}</dd><dd className="muted">{s.no_shows} из {s.visits} визитов</dd></div>
              <div><dt>Окошки на второй месяц</dt><dd>{s.masters_second_month}</dd><dd className="muted">всего мастеров: {s.masters}</dd></div>
            </dl>
            <h2>Мастера</h2>
            <ul className="past-list">{masters.map((m) => <li key={m.id}><span><Link to={`/m/${m.id}`}>{m.firstName} {m.lastName}</Link><small>{PAGE[m.status]}{m.reason && `: ${m.reason}`}</small></span><span className="row">{m.status === 'hidden' ? <Button onClick={() => send(`/admin/masters/${m.id}`, { status: 'published' })}>Вернуть</Button> : <Button kind="quiet" onClick={() => setReject(m)}>Скрыть</Button>}</span></li>)}</ul>
            {!masters.length && <p className="muted">Мастеров пока нет.</p>}
            <h2>Обращения</h2>
            <ul className="reviews">{feedback.map((f) => <li key={f.id}><p className="muted">{{ question: 'Вопрос', complaint: 'Жалоба', bug: 'Ошибка', idea: 'Идея' }[f.topic]}, {f.name}, {dayText(localDay(f.created_at))}</p><p>{f.text}</p>{f.reply ? <p><b>Ответ:</b> {f.reply}</p> : <Button kind="quiet" onClick={() => setAnswer(f)}>Ответить</Button>}</li>)}</ul>
            {!feedback.length && <p className="muted">Обращений пока нет.</p>}
          </>
        )}
      </State>
      {reject && <Sheet title={`${reject.firstName} ${reject.lastName}`} onClose={() => { setReject(null); setText(''); }}><Field label="Почему скрываем. Мастер увидит этот текст"><textarea rows="3" value={text} onChange={(e) => setText(e.target.value)} /></Field><Button disabled={!text.trim()} onClick={() => send(`/admin/masters/${reject.id}`, { status: 'hidden', reason: text })}>Скрыть страницу</Button></Sheet>}
      {answer && <Sheet title="Ответ" onClose={() => { setAnswer(null); setText(''); }}><p>{answer.text}</p><Field label="Ответ"><textarea rows="4" value={text} onChange={(e) => setText(e.target.value)} /></Field><Button disabled={!text.trim()} onClick={() => send(`/admin/feedback/${answer.id}`, { reply: text })}>Отправить ответ</Button></Sheet>}
    </>
  );
}

const CLIENT_TABS = [['/', 'search', 'Записаться'], ['/windows', 'window', 'Окошки'], ['/bookings', 'calendar', 'Мои записи'], ['/reviews', 'star', 'Отзывы'], ['/feedback', 'chat', 'Связь']];
const MASTER_TABS = [['/master', 'calendar', 'Записи'], ['/master/windows', 'window', 'Окошки'], ['/master/services', 'tag', 'Прайс'], ['/master/waitlist', 'queue', 'Очередь'], ['/master/profile', 'user', 'Профиль']];

const ROUTES = [
  [/^\/$/, () => <Search />], [/^\/m\/(\d+)$/, (id) => <MasterPage key={id} id={id} />], [/^\/windows$/, () => <OpenWindows />], [/^\/reviews$/, () => <AllReviews />],
  [/^\/feedback$/, () => <Feedback />], [/^\/policy$/, () => <Policy />], [/^\/start\/(client|master)$/, (r) => <StartRole role={r} />],
];
const PRIVATE = [
  [/^\/bookings$/, () => <MyBookings />], [/^\/bookings\/(\d+)\/move$/, (id) => <Move id={id} />], [/^\/bookings\/(\d+)\/review$/, (id) => <Review id={id} />],
  [/^\/inbox$/, () => <Inbox />], [/^\/profile$/, () => <Profile />], [/^\/admin$/, () => <Admin />],
];
const MASTER = [
  [/^\/master$/, () => <MasterBookings />], [/^\/master\/setup$/, () => <Setup />], [/^\/master\/windows$/, () => <MasterWindows />],
  [/^\/master\/services$/, () => <MasterServices />], [/^\/master\/waitlist$/, () => <MasterWaitlist />], [/^\/master\/profile$/, () => <MasterProfile />],
];
const match = (routes, path) => { for (const [re, view] of routes) { const m = re.exec(path); if (m) return view(m[1]); } return null; };

/** Открытое окно лежит поверх страницы, поэтому сообщения каждый раз поднимаем ещё выше. */
function Toasts({ list }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el.showPopover) return; // старый браузер: сообщения видно вне окон
    if (el.matches(':popover-open')) el.hidePopover();
    if (list.length) el.showPopover();
  }, [list]);
  return <div ref={ref} popover="manual" className="toasts" role="status">{list.map((t) => <p key={t.id} className={t.kind}>{t.text}</p>)}</div>;
}

function Gate({ role, title, text }) {
  const { ensure } = useApp();
  return <Empty><Title>{title}</Title><p>{text}</p><Button onClick={() => ensure(role)}>{role ? 'Стать мастером' : 'Войти'}</Button></Empty>;
}

function Root() {
  const [config, setConfig] = useState(null);
  const [broken, setBroken] = useState(null);
  const [me, setMe] = useState(null);
  const [offers, setOffers] = useState([]);
  const [guest, setGuestState] = useState(localStorage.getItem('uspela.guest') === '1');
  const [login, setLogin] = useState(null);
  const [toasts, setToasts] = useState([]);
  const meRef = useRef(null);
  const { path } = useLocation();

  const toast = useCallback((text, kind = 'ok') => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), Math.max(3500, text.length * 60));
  }, []);
  const refresh = useCallback(async () => {
    if (!hasToken()) { meRef.current = null; setMe(null); setOffers([]); return null; }
    try {
      const [u, o] = await Promise.all([api('/me'), api('/offers')]);
      meRef.current = u; setMe(u); setOffers(o);
      return u;
    } catch (e) {
      if (e.status === 401) { setToken(null); meRef.current = null; setMe(null); setOffers([]); }
      return meRef.current;
    }
  }, []);
  const ensure = useCallback((role) => {
    const u = meRef.current;
    // Запись доступна и мастеру, поэтому роль «клиентка» ради неё не переключаем.
    if (u?.consent && (!role || u.role === role || (role === 'client' && !window.location.pathname.startsWith('/profile')))) return Promise.resolve(true);
    return new Promise((resolve) => setLogin({ role, resolve }));
  }, []);

  const boot = useCallback(async () => {
    setBroken(null);
    try {
      const inside = messengerLogin();
      if (inside) {
        const target = inside.path || window.location.pathname + window.location.search;
        try { setToken((await api(`/auth/${inside.messenger}`, { method: 'POST', body: { initData: inside.initData } })).token); } catch (e) { toast(e.message, 'bad'); }
        go(target, { replace: true }); // убираем данные входа из адреса
      }
      const c = await api('/config');
      const u = await refresh();
      // Мастер открывает приложение ради своих записей. В каталог можно перейти сверху, а бот ведёт туда с ?all.
      if (u?.role === 'master' && window.location.pathname === '/' && !window.location.search) go('/master', { replace: true });
      setConfig(c);
    } catch (e) { setBroken(e); }
  }, []);
  useEffect(() => { boot(); }, []);
  // Предложение живёт 15 минут, поэтому открытая страница сама проверяет новые.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 20_000);
    const seen = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', seen);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', seen); };
  }, []);

  const ctx = useMemo(() => ({
    config, me, offers, toast, refresh, ensure,
    setGuest: () => { localStorage.setItem('uspela.guest', '1'); setGuestState(true); },
    signOut: async () => { await api('/logout', { method: 'POST' }); setToken(null); await refresh(); go('/'); },
  }), [config, me, offers]);

  const close = (ok) => { login.resolve(ok); setLogin(null); };
  let body;
  const isMaster = me?.role === 'master';
  const inMaster = path.startsWith('/master');
  if (broken) body = <main className="page"><div className="note"><p>{broken.message}</p><Button onClick={boot}>Попробовать ещё раз</Button></div></main>;
  else if (!config) body = <main className="page"><div className="loading" role="status" aria-label="Загружаем"><i /><i /><i /></div></main>;
  else if (path === '/' && !me?.role && !guest) body = <Welcome />;
  else {
    const tabs = isMaster && (inMaster || ['/profile', '/inbox', '/admin'].includes(path)) ? MASTER_TABS : CLIENT_TABS;
    const cabinet = tabs === MASTER_TABS;
    const view = match(ROUTES, path)
      || (match(PRIVATE, path) && (me ? match(PRIVATE, path) : <Gate title="Нужен вход" text="Войдите, чтобы увидеть этот раздел." />))
      || (match(MASTER, path) && (isMaster ? match(MASTER, path) : <Gate role="master" title="Кабинет мастера" text="Он откроется, когда вы станете мастером." />))
      || <Empty><Title>Такой страницы нет</Title><Button onClick={() => go('/')}>На главную</Button></Empty>;
    body = (
      <>
        <header className="top">
          <Link to={cabinet ? '/master' : '/'} className="logo">Успела</Link>
          {isMaster && <Link to={cabinet ? '/' : '/master'} className="switch">{cabinet ? 'Каталог' : 'Кабинет'}</Link>}
          <Link to="/inbox" className="round" aria-label={`Сообщения${me?.unread ? `, новых: ${me.unread}` : ''}`}><Icon name="bell" />{me?.unread > 0 && <i>{me.unread > 9 ? '9+' : me.unread}</i>}</Link>
          <Link to="/profile" className="round" aria-label="Профиль"><Icon name="user" /></Link>
          {config.demo && <p className="demo">Тестовая версия, мастера придуманы</p>}
        </header>
        <main className="page" key={path}>
          {offers.length > 0 && path !== '/bookings' && <Link to="/bookings" className="offer-strip"><Icon name="window" /><span>Держим для вас окошко. Ответьте, пока оно ваше</span></Link>}
          <Safe key={path}>{view}</Safe>
        </main>
        <nav className="tabs" aria-label="Разделы">{tabs.map(([to, icon, text]) => <Link key={to} to={to} aria-current={path === to ? 'page' : undefined}><Icon name={icon} /><span>{text}</span></Link>)}</nav>
      </>
    );
  }
  return (
    <App value={ctx}>
      {body}
      {login && <LoginSheet role={login.role} onDone={() => close(true)} onClose={() => close(false)} />}
      <Toasts list={toasts} />
    </App>
  );
}

createRoot(document.getElementById('root')).render(<Root />);
