/* AI NATION AGENTS — AERO R0 · VISUAL IDENTITY MAP (presentation only, no data)
 *
 * Reuses Quick Start R0 assets byte-for-byte (see assets/qs/PROVENANCE.md).
 * Machine portraits follow the established production mapping recorded in
 * Quick Start's equipment-bay/brand/BRAND.md (MACHINE_ART):
 *   X1 → orchestrator · DESKTOP → deer1 · MSI → deer2 · MAC → deer3 · fallback → deer4
 * R4 (2026-11-27, operator-approved identities): MSI GP66 = Forge → forge-96 · ASUS TUF F15 = Scout → scout-96,
 *   both cropped from the operator's own SOURCE Art/worker2.png (see assets/qs/PROVENANCE.md)
 * Foil themes follow Quick Start qs-model.js:
 *   X1 frost · DESKTOP gold · MSI copper · MAC amethyst   (+ new: DELL steel · ASUS jade)
 */
window.AINA = window.AINA || {};
(function () {
  'use strict';
  const BASE = 'assets/qs/';
  const MACHINE = {
    X1:      { img: 'art/orchestrator-96.png', theme: 'frost',    kind: 'Coordinator' },
    DESKTOP: { img: 'art/deer1-96.png',        theme: 'gold',     kind: 'Quality worker' },
    MSI:     { img: 'art/forge-96.png',        theme: 'copper',   kind: 'Forge · rapid development, building and execution' },   // operator art worker2.png (MSI helmet)
    MAC:     { img: 'art/deer3-96.png',        theme: 'amethyst', kind: 'Lab brain' },
    DELL:    { img: 'art/deer4-96.png',        theme: 'steel',    kind: 'Big-iron candidate' },
    ASUS:    { img: 'art/scout-96.png',        theme: 'jade',     kind: 'Scout · exploration, investigation and testing' }   // operator art worker2.png (ASUS helmet)
  };
  const FALLBACK = { img: 'art/deer4-96.png', theme: 'steel', kind: 'Machine' };
  const AGENT = {
    operator:  'art/mode-auto-96.png',
    builder:   'art/mode-coding-96.png',
    inspector: 'art/mode-research-96.png'
  };
  /* Quick Start's inline antler sigil (qs.js SIGIL) — takes currentColor. */
  const SIGIL = '<svg viewBox="0 0 32 32" aria-hidden="true"><polygon points="6,3 6,10 9,13 9,7 12,3 12,13 9,17 12,20 14,25 10,23 4,17 3,14 3,6" fill="currentColor"/><polygon points="26,3 26,10 23,13 23,7 20,3 20,13 23,17 20,20 18,25 22,23 28,17 29,14 29,6" fill="currentColor"/></svg>';

  AINA.art = {
    sigil: SIGIL,
    crest: BASE + 'brand/app-128.png',
    media: BASE + 'art/mode-quality-96.png',
    machine(hostId) { const m = MACHINE[hostId] || FALLBACK; return { src: BASE + m.img, theme: m.theme, kind: m.kind }; },
    agent(agent) {
      if (!agent) return BASE + 'art/mode-quality-96.png';
      if (AGENT[agent.id]) return BASE + AGENT[agent.id];
      const tools = agent.tools || [];
      if (tools.some((t) => t === 'shell.run' || t === 'python.run' || t === 'fs.write')) return BASE + AGENT.builder;
      if (tools.length) return BASE + AGENT.inspector;
      return BASE + AGENT.operator;
    }
  };
})();
