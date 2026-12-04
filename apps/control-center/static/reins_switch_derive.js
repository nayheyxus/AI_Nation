/* Fleet Model Manual Switching R0 - pure UI/derive helpers.
   Loaded before app.js; also exercised by control-center/tests/manual_switching_r0_derive.mjs
*/
var ReinsSwitchDerive = (function () {
  "use strict";

  function truthySwitchable(m) {
    if (!m || typeof m !== "object") return false;
    if (typeof m.switchable === "boolean") return m.switchable;
    // Pre-catalog REINS: fall back to enabled + available aliases
    var installed = m.installed != null ? !!m.installed : !!m.available;
    var enabled = m.enabled !== false;
    return installed && enabled;
  }

  function optionMeta(m) {
    var reason = m && (m.reason || null);
    var switchable = truthySwitchable(m);
    var current = !!(m && (m.current || m.loaded));
    var label = (m && (m.display_name || m.id)) || "";
    var suffix = "";
    if (current) suffix = " - serving";
    else if (!switchable && reason) suffix = " - " + reason;
    return {
      id: m && m.id,
      label: label,
      optionText: label + suffix,
      switchable: switchable,
      current: current,
      reason: reason,
      alias: (m && (m.alias || m.id)) || null,
      disabled: !switchable,
    };
  }

  function switchEnabled(opts) {
    opts = opts || {};
    var selectedId = opts.selectedId;
    var currentId = opts.currentId;
    var selected = opts.selectedEntry || null;
    var busy = !!opts.busy;
    var inflight = !!opts.inflight;
    var backendControl = opts.backendControl !== false;
    if (!backendControl || inflight || busy) return false;
    if (!selectedId || selectedId === currentId) return false;
    if (selected && selected.switchable === false) return false;
    if (selected && typeof selected.switchable === "boolean") return selected.switchable;
    return truthySwitchable(selected || { id: selectedId, switchable: true });
  }

  function threeFactSuccess(eng, requestedId, alias) {
    if (!eng || typeof eng !== "object") return false;
    if (eng.state !== "READY") return false;
    if (eng.loaded_model !== requestedId) return false;
    var detected = eng.detected_model_ids || [];
    if (!Array.isArray(detected)) return false;
    var want = alias || requestedId;
    return detected.indexOf(want) !== -1 || detected.indexOf(requestedId) !== -1;
  }

  return {
    truthySwitchable: truthySwitchable,
    optionMeta: optionMeta,
    switchEnabled: switchEnabled,
    threeFactSuccess: threeFactSuccess,
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = ReinsSwitchDerive;
}
