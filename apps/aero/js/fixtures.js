/* AI NATION Aero — placeholder fixtures.
 *
 * These are NOT data. They exist only so the interface has a defined shape for the
 * moment before the loopback harness answers, and so no laboratory fleet, model or
 * session is ever drawn on screen as if it were the operator's own.
 *
 * The live harness replaces every one of these with /api/registry, /api/agents and
 * the session store as soon as it responds.
 */
window.AINA = window.AINA || {};

AINA.fixtures = {
  meta: {
    label: 'NO DATA YET',
    observed: '',
    source: 'Placeholder until your Aero harness answers on this computer.'
  },
  hosts: [],
  models: [],
  demoStates: {},
  tools: {},
  agents: [],
  sessions: []
};
