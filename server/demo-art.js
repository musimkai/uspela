// Рисованные «фото работ» для выдуманных мастеров. Настоящих людей на них нет.
const wrap = (bg, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 900" width="900" height="900"><rect width="900" height="900" fill="${bg}"/>${body}</svg>`);
const each = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');

/** Ладонь с четырьмя пальцами и маникюром. */
function nails({ bg, cloth, skin, shade, colors, dots }) {
  const nail = 'M-52 60C-56-40-32-122 0-132 32-122 56-40 52 60 34 82-34 82-52 60Z';
  const top = [330, 230, 255, 380];
  return wrap(bg, `<path d="M0 640C220 560 330 700 520 640S800 560 900 620V900H0Z" fill="${cloth}"/>
    <g transform="rotate(-9 450 500)">${each(4, (i) => `<g transform="translate(${190 + i * 172} ${top[i]})">
      <path d="M-78 700V20Q-78-62 0-62T78 20V700Z" fill="${skin}"/><path d="M46 700V10Q46-34 22-54 78-44 78 20V700Z" fill="${shade}" opacity=".5"/>
      <path d="M-48 250q48 20 96 0M-44 276q44 16 88 0" fill="none" stroke="${shade}" stroke-width="6" stroke-linecap="round"/>
      <path d="${nail}" fill="${colors[i % colors.length]}"/><path d="M-30 34C-34-30-20-84-4-104" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="13" stroke-linecap="round"/>
      ${dots ? `<circle cx="12" cy="20" r="9" fill="${dots}"/><circle cx="26" cy="-10" r="6" fill="${dots}"/><circle cx="4" cy="-34" r="6" fill="${dots}"/>` : ''}</g>`)}
    <path d="M112 740H784V1100H112Z" fill="${skin}"/></g>`);
}

/** Волосы со спины: длинные волны или короткое каре. */
function hair({ bg, wear, skin, base, light, dark, long }) {
  const end = long ? 760 : 520;
  const wave = (x, k) => `M${450 + (x - 450) * 0.35} 170C${x - 60 * k} ${end * 0.4} ${x + 70 * k} ${end * 0.55} ${x - 20 * k} ${end * 0.76}S${x + 34 * k} ${end * 0.94} ${x + 8 * k} ${end}`;
  const shape = `M450 118C262 112 202 270 206 430c3 ${(end - 430) * 0.4}-34 ${(end - 430) * 0.7}-14 ${end - 430}Q320 ${end + 60} 450 ${end + 20}T708 ${end}C734 ${end - (end - 430) * 0.5} 691 540 694 430 698 270 638 112 450 118Z`;
  return wrap(bg, `<clipPath id="h"><path d="${shape}"/></clipPath><circle cx="450" cy="400" r="380" fill="#fff" opacity=".28"/>
    <path d="M385 480h130v150q190 34 250 270H135q60-236 250-270Z" fill="${skin}"/><path d="M135 900q44-170 170-226 145 90 290 0 126 56 170 226Z" fill="${wear}"/>
    <path d="${shape}" fill="${base}"/>
    <g clip-path="url(#h)">${each(9, (i) => `<path d="${wave(242 + i * 52, i % 2 ? 1 : -1)}" fill="none" stroke="${i % 3 === 1 ? light : i % 3 ? dark : base}" stroke-width="${i % 3 === 1 ? 26 : 15}" stroke-linecap="round" opacity=".85"/>`)}</g>
    <path d="M450 122c-6 30-6 56 0 82" stroke="${dark}" stroke-width="7" fill="none" stroke-linecap="round"/>`);
}

/** Закрытый глаз крупно: ресницы или брови. */
function eye({ skin, shade, lid, hair: h, brow, lashes }) {
  const lash = (i) => {
    const t = i / 16; const x = 190 + 520 * t; const y = 520 + 92 * Math.sin(Math.PI * t); const a = (t - 0.5) * 1.5; const l = lashes * (0.72 + 0.4 * t);
    return `<path d="M${x} ${y}q${Math.sin(a) * l * 0.35} ${l * 0.8} ${Math.sin(a) * l + 18} ${l * 0.86}" fill="none" stroke="${h}" stroke-width="9" stroke-linecap="round"/>`;
  };
  const hairs = each(34, (i) => { const t = i / 33; const x = 150 + 590 * t; const y = 330 - 130 * Math.sin(Math.PI * (0.18 + t * 0.72)); return `<path d="M${x} ${y + brow * (1 - t * 0.6)}q${14 + 20 * t} ${-brow * 0.8} ${34 + 26 * t} ${-brow * (1 - t * 0.55)}" fill="none" stroke="${h}" stroke-width="8" stroke-linecap="round"/>`; });
  return wrap(skin, `<path d="M0 0H900V210C640 60 260 90 0 330Z" fill="#fff" opacity=".16"/><path d="M900 300Q760 640 900 900Z" fill="${shade}" opacity=".45"/>
    <path d="M176 508C260 330 620 322 724 520 640 640 270 650 176 508Z" fill="${lid}"/><path d="M196 462C300 330 600 330 706 474" fill="none" stroke="${shade}" stroke-width="9" stroke-linecap="round"/>
    ${each(17, lash)}<path d="M176 508Q440 706 740 512" fill="none" stroke="${h}" stroke-width="15" stroke-linecap="round"/>${hairs}`);
}

/** По две работы на каждого мастера из demo.js. */
export const ART = [
  [nails({ bg: '#f7d3d6', cloth: '#fff1ea', skin: '#e9b598', shade: '#cf8f74', colors: ['#8c1328'] }),
    nails({ bg: '#6d1b26', cloth: '#f29bb0', skin: '#f0c3aa', shade: '#d79d83', colors: ['#fbe3e4', '#f29bb0'], dots: '#8c1328' })],
  [hair({ bg: '#f1b9bf', wear: '#fff3ea', skin: '#e9b598', base: '#7a3a22', light: '#bf7442', dark: '#4e2113', long: true }),
    hair({ bg: '#e8d3c2', wear: '#5a141b', skin: '#f0c3aa', base: '#c98d52', light: '#efc88d', dark: '#935b2c', long: false })],
  [eye({ skin: '#edbd9f', shade: '#cf8f74', lid: '#e59a9f', hair: '#2b1512', brow: 40, lashes: 150 }),
    eye({ skin: '#f3cbb3', shade: '#d79d83', lid: '#eab7a0', hair: '#5b3020', brow: 62, lashes: 84 })],
];
