'use strict';

/**
 * Startup recovery.
 *
 * A turn is recorded on its conversation while it runs (`meta.turn`). If the process dies or is
 * restarted mid-turn, nothing is left that could finish it: the HTTP request to the inference node
 * is gone, and the node has already cancelled its task. So on startup every such marker is turned
 * into an explicit record:
 *
 *   - ONE `link` message in that room saying the turn was interrupted and that nothing was replayed;
 *   - `interrupted[]` on the conversation (agent, when, why, the message id, `replayed: false`);
 *   - an activity entry `turn-interrupted`;
 *   - any open automatic-run authorization is closed with status `interrupted`.
 *
 * Nothing is re-sent: no inference request, no tool call, no message the agent had not posted. The
 * counters are not touched, so an interrupted turn stays spent — the operator retries explicitly
 * with `POST /conversations/:id/turns`, or starts a new automatic run.
 */

const { nowIso, shortId } = require('./state');

function recoverInterruptedTurns({ config, store, link, log = () => {} }) {
  const recovered = [];
  for (const conv of store.listConversations()) {
    const markers = Object.values(conv.turns || {});
    const openRun = conv.autoCollab && !conv.autoCollab.closedAt ? conv.autoCollab : null;
    if (!markers.length && !openRun) continue;

    const at = nowIso();
    const interrupted = Array.isArray(conv.interrupted) ? conv.interrupted.slice(-20) : [];
    let budget = (Number((config.limits || {}).maxMessagesPerConversation) || 80) - store.countersOf(conv).messages;

    /* A crash in the middle of a previous pass must not post the same notice twice. */
    const announced = new Map();
    for (const m of store.readMessages(conv.id).messages) {
      if (m.interrupted && m.interruptedTurn) announced.set(m.interruptedTurn, m.id);
    }

    for (const turn of markers) {
      const reason =
        `The backend restarted at ${at} while this turn was in flight. The request to ${turn.model || turn.agent}'s ` +
        `endpoint was lost and the node cancelled it, so nothing was produced. Nothing was replayed: no inference ` +
        `request and no tool call was re-sent.`;
      let message = announced.has(turn.id) ? { id: announced.get(turn.id) } : null;
      if (!message && budget > 0) {
        try {
          message = link.send({
            conversation: conv.id,
            sender: link.SYSTEM,
            recipient: turn.agent,
            type: 'RESULT',
            content: `Turn INTERRUPTED — ${turn.agent} (started ${turn.startedAt}). ${reason} Retry explicitly with POST /api/link/conversations/${conv.id}/turns {"agent":"${turn.agent}"}.`,
            via: 'startup-recovery',
            interrupted: true,
            interruptedTurn: turn.id
          });
          budget -= 1;
        } catch (err) {
          /* the meta record below is authoritative even when the notice cannot be posted */
        }
      }
      interrupted.push({
        turnId: turn.id,
        agent: turn.agent,
        startedAt: turn.startedAt || null,
        at,
        reason: 'backend restart',
        messageId: message ? message.id : null,
        replayed: false
      });
      store.appendActivity({
        at,
        kind: 'turn-interrupted',
        conversation: conv.id,
        agent: turn.agent,
        messageId: message ? message.id : null,
        replayed: false
      });
      recovered.push({ conversation: conv.id, agent: turn.agent, messageId: message ? message.id : null, closedRun: Boolean(openRun) });
      log(`recovered ${conv.id}: interrupted turn by ${turn.agent}`);
    }

    /* The markers are cleared in one write: a recovered turn is spent, never replayed. */
    store.patchConversation(conv.id, { turns: {}, interrupted });

    if (openRun) {
      store.patchConversation(conv.id, {
        autoCollab: { ...openRun, closedAt: at, status: 'interrupted' }
      });
      store.appendActivity({ at, kind: 'collab-interrupted', conversation: conv.id, coordinator: openRun.coordinator || null });
      log(`recovered ${conv.id}: stale run authorization closed`);
    }
  }
  return recovered;
}

/** The marker a caller writes while it holds a turn on a conversation. */
function turnMarker(agent, extra = {}) {
  return {
    id: shortId('trn'),
    agent: agent.id,
    model: agent.model || null,
    machine: agent.machine || null,
    startedAt: nowIso(),
    ...extra
  };
}

module.exports = { recoverInterruptedTurns, turnMarker };
