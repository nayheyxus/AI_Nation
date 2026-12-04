/* AI NATION LABS — War Room flags (R0). Drawn inline as SVG; no image assets, no network.
 * WEST seat = NATO, EAST seat = USSR (operator direction: Project Meridiana is USSR vs NATO, 1960s).
 * MERIDIANA keeps an original island flag; the GM seat flies a neutral umpire flag.
 */
(function (root) {
  'use strict';
  let seq = 0;
  const cloth = '<rect x="38" y="0" width="26" height="100" fill="#000" opacity=".07"/><rect x="96" y="0" width="22" height="100" fill="#fff" opacity=".045"/>';

  function nato() {
    const pt = (rot) => `<g transform="rotate(${rot} 75 50)"><polygon points="75,24 70.2,45 75,50" fill="#fff"/><polygon points="75,24 79.8,45 75,50" fill="#173a78" stroke="#fff" stroke-width=".9"/></g>`;
    return `<rect width="150" height="100" fill="#173a78"/>
      <g stroke="#fff" stroke-width="1.6"><line x1="75" y1="29" x2="75" y2="7"/><line x1="75" y1="71" x2="75" y2="93"/><line x1="54" y1="50" x2="18" y2="50"/><line x1="96" y1="50" x2="132" y2="50"/></g>
      <circle cx="75" cy="50" r="17" fill="none" stroke="#fff" stroke-width="1.6"/>${pt(0)}${pt(90)}${pt(180)}${pt(270)}`;
  }
  function ussr() {
    const id = 'hs' + (++seq);
    const g = '#f2c230';
    return `<rect width="150" height="100" fill="#c21d1d"/>
      <g transform="translate(8,5) scale(.4)">
        <polygon points="56,2 59,11.5 69,11.5 61,17.5 64,27 56,21 48,27 51,17.5 43,11.5 53,11.5" fill="none" stroke="${g}" stroke-width="2.6" stroke-linejoin="round"/>
        <mask id="${id}"><rect x="0" y="0" width="120" height="120" fill="#000"/><circle cx="56" cy="66" r="31" fill="#fff"/><circle cx="50" cy="60" r="26.5" fill="#000"/>
          <polygon points="56,66 60,0 0,0 0,84" fill="#000"/></mask>
        <rect x="0" y="0" width="120" height="120" fill="${g}" mask="url(#${id})"/>
        <path d="M31 80 L37 86 L23 101 Q19 104 17 100 Z" fill="${g}"/>
        <line x1="86" y1="99" x2="39" y2="49" stroke="${g}" stroke-width="7" stroke-linecap="round"/>
        <rect x="21" y="34" width="34" height="13" rx="1" fill="${g}" transform="rotate(-43 38 40.5)"/>
      </g>`;
  }
  function meridiana() {
    return `<rect width="150" height="100" fill="#1d6a72"/><rect y="62" width="150" height="38" fill="#173f63"/>
      <path d="M0 58 Q 18 50 37 58 T 75 58 T 112 58 T 150 58 V 66 Q 131 74 112 66 T 75 66 T 37 66 T 0 66 Z" fill="#f2ede0"/>
      <g transform="translate(30,30)" fill="#e8b84a"><circle r="9"/>${Array.from({ length: 8 }, (_, i) => `<rect x="-1.4" y="-17" width="2.8" height="6" transform="rotate(${i * 45})"/>`).join('')}</g>`;
  }
  function umpire() {
    return `<rect width="150" height="100" fill="#3d3e39"/><g fill="none" stroke="#efeadc" stroke-width="1.5">
      <circle cx="75" cy="50" r="22"/><ellipse cx="75" cy="50" rx="9" ry="22"/><line x1="53" y1="50" x2="97" y2="50"/>
      <path d="M57 39 H93 M57 61 H93" stroke-width="1.1"/></g><rect x="6" y="6" width="138" height="88" fill="none" stroke="#efeadc" stroke-opacity=".5"/>`;
  }
  const DRAW = { WEST: nato, EAST: ussr, MERIDIANA: meridiana, GM: umpire };
  const NAME = { WEST: 'Flag of NATO', EAST: 'Flag of the USSR', MERIDIANA: 'Flag of Meridiana (fictional island)', GM: 'Neutral umpire flag' };

  function flag(seat, cls) {
    const d = DRAW[seat];
    if (!d) return '';
    return `<svg class="flag ${cls || ''}" viewBox="0 0 150 100" role="img" aria-label="${NAME[seat]}" preserveAspectRatio="xMidYMid slice">${d()}${cloth}<rect width="150" height="100" fill="none" stroke="#000" stroke-opacity=".45"/></svg>`;
  }
  root.AINationWarFlags = Object.freeze({ flag, NAME });
})(typeof window !== 'undefined' ? window : globalThis);
