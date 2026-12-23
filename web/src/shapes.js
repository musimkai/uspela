// Наклейки рисуем сами, в одном стиле с материалами из web/public/art. Поле 100×100.
const P = '#f29bb0'; const D = '#5a141b'; const C = '#fff3ea';
export const SHAPES = {
  polish: `<rect x="38" y="7" width="24" height="40" rx="6" fill="${D}"/><path d="M42 47h16v9H42z" fill="${C}"/><path d="M27 66q0-11 14-11h18q14 0 14 11v18q0 10-11 10H38q-11 0-11-10z" fill="${P}"/><path d="M37 67v15" stroke="${C}" stroke-width="5"/>`,
  foot: `<path d="M35 44c13-10 31-3 31 14 0 12-7 14-5 24 3 14-19 17-23 2-3-13-12-31-3-40z" fill="${P}"/><g fill="${D}"><circle cx="29" cy="31" r="8"/><circle cx="44" cy="22" r="6"/><circle cx="56" cy="22" r="5"/><circle cx="66" cy="27" r="4.500"/><circle cx="73" cy="36" r="4"/></g>`,
  lash: `<path d="M9 47q41-41 82 0-41 33-82 0z" fill="${P}"/><path d="M9 47q41 33 82 0" fill="none"/><path d="M17 55 9 67M30 62l-5 14M45 66l-2 16M60 65l4 15M73 61l8 12M84 54l9 9" fill="none" stroke-width="4"/>`,
  brow: `<path d="M8 47Q42 10 92 36 48 34 19 57q-9 3-11-10z" fill="${D}"/><path d="M23 68q30-22 58-3-29 20-58 3z" fill="${P}"/><circle cx="52" cy="66" r="6" fill="${D}"/>`,
  scissors: `<path d="M33 8c5 17 13 37 25 55l-9 6C38 51 31 29 33 8zM67 8c-5 17-13 37-25 55l9 6C62 51 69 29 67 8z" fill="${C}"/><circle cx="33" cy="77" r="13" fill="${P}"/><circle cx="67" cy="77" r="13" fill="${P}"/><circle cx="33" cy="77" r="5" fill="${C}"/><circle cx="67" cy="77" r="5" fill="${C}"/>`,
  lipstick: `<path d="M40 44V25L60 9v35z" fill="${P}"/><path d="M37 42h26v15H37z" fill="${C}"/><rect x="32" y="56" width="36" height="37" rx="5" fill="${D}"/><path d="M32 66h36" stroke="${P}"/>`,
  stones: `<ellipse cx="50" cy="80" rx="36" ry="13" fill="${D}"/><ellipse cx="50" cy="59" rx="27" ry="11" fill="${P}"/><ellipse cx="50" cy="42" rx="18" ry="8" fill="${C}"/><path d="M50 34c-9-5-10-15-4-23 8 5 10 15 4 23zM50 34c3-9 11-12 19-9-2 9-10 13-19 9z" fill="${P}"/>`,
  wax: `<path d="m64 10 9 5-24 44-9-5z" fill="${C}"/><path d="M22 47h56l-5 39q-1 8-9 8H36q-8 0-9-8z" fill="${P}"/><path d="M18 40h64v12q-5 8-10 0-4 16-11 2-5 9-10 0-6 20-12 0-6 9-11-2-6 5-10-1z" fill="${D}"/>`,
  cream: `<path d="M33 31c-1-13 15-9 13-20 14 4 25 9 21 20z" fill="${C}"/><rect x="20" y="30" width="60" height="16" rx="6" fill="${D}"/><path d="M25 46h50v33q0 11-12 11H37q-12 0-12-11z" fill="${P}"/><path d="M36 62h28M41 71h18" stroke="${C}" stroke-width="4"/>`,
  mirror: `<rect x="43" y="59" width="14" height="36" rx="7" fill="${D}"/><ellipse cx="50" cy="36" rx="29" ry="31" fill="${P}"/><ellipse cx="50" cy="36" rx="20" ry="22" fill="${C}"/><path d="M41 38q2-13 13-15" fill="none"/>`,
  bow: `<path d="M45 52 24 92l14-4 8 8 7-40zM55 52l21 40-14-4-8 8-7-40z" fill="${P}"/><path d="M47 45C33 17 5 13 7 38c1 25 24 23 40 13zM53 45c14-28 42-32 40-7-1 25-24 23-40 13z" fill="${P}"/><path d="M42 43Q29 32 19 35M58 43q13-11 23-8" fill="none"/><rect x="42" y="37" width="16" height="20" rx="7" fill="${D}"/>`,
  heart: `<path d="M50 90C8 60 5 38 14 25c10-14 28-10 36 5 8-15 26-19 36-5 9 13 6 35-36 65z" fill="${P}"/><path d="M24 40q0-10 9-11" fill="none" stroke="${C}" stroke-width="5"/>`,
};
export const CATEGORY = { 1: 'polish', 2: 'foot', 3: 'lash', 4: 'brow', 5: 'scissors', 6: 'lipstick', 7: 'stones', 8: 'wax', 9: 'cream' };
const LINE = `stroke="${D}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"`;
export const inner = (name, halo = true) => `${halo ? `<g class="halo">${SHAPES[name]}</g>` : ''}<g ${LINE}>${SHAPES[name]}</g>`;
