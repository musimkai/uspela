import { CATEGORY, inner } from './shapes.js';

export const CategoryArt = ({ id }) => <svg className="kind-art" viewBox="0 0 100 100" aria-hidden="true" dangerouslySetInnerHTML={{ __html: inner(CATEGORY[id] || 'cream') }} />;

/** До трёх работ мастера рядом, как стёкла в окне. */
export const Works = ({ photos, name }) => (
  <span className="works">{photos.length ? photos.slice(0, 3).map((p) => <img key={p.id} src={p.small} alt="" loading="lazy" />) : <b aria-hidden="true">{name.slice(0, 1)}</b>}</span>
);

/** Видят ли страницу мастера клиентки. */
const SIGN = { published: 'Открыта', paused: 'На паузе', hidden: 'Скрыта', draft: 'Не готова' };
export const Sign = ({ status }) => <span className={`sign ${status}`}>Страница<b>{SIGN[status]}</b></span>;
