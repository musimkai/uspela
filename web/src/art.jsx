import { CATEGORY, inner } from './shapes.js';

export const Sticker = ({ name, className = '', halo = true }) => (
  <svg className={`sticker ${className}`} viewBox="-8 -8 116 116" aria-hidden="true" dangerouslySetInnerHTML={{ __html: inner(name, halo) }} />
);
export const CategoryArt = ({ id }) => <Sticker name={CATEGORY[id] || 'heart'} halo={false} />;

/** Обложка мастера в кружеве. */
export const Cover = ({ src, name }) => (
  <span className="cover">{src ? <img src={src} alt="" loading="lazy" /> : <b aria-hidden="true">{name.slice(0, 1)}</b>}</span>
);

/** Вывеска в кабинете говорит, видят ли страницу клиентки. */
const SIGN = { published: 'Открыто', paused: 'Перерыв', hidden: 'Скрыто', draft: 'Скоро' };
export const Sign = ({ status }) => <span className="sign" role="img" aria-label={`Страница: ${SIGN[status].toLowerCase()}`}><b aria-hidden="true">{SIGN[status]}</b></span>;

export const Seal = ({ children }) => <span className="seal"><img src="/art/seal.webp" alt="" /><b>{children}</b></span>;
