/* Doctrine R1 measurements — DATA ONLY, transcribed from Freebuff's handoff (not computed by this GUI).
 * Source: HANDOFFS\DOCTRINE-R1-UI (Freebuff, Doctrine R1 accepted 2026-11-28): measurements/measure_compact.json (generatedAt 2026-11-28T05:36:16.842Z), measurements/tokens_compact.json, docs/MEASUREMENTS.md
 */
window.LINK = window.LINK || {};
window.LINK.doctrineMeasured = {
  "source": "HANDOFFS\\DOCTRINE-R1-UI (Freebuff, Doctrine R1 accepted 2026-11-28): measurements/measure_compact.json (generatedAt 2026-11-28T05:36:16.842Z), measurements/tokens_compact.json, docs/MEASUREMENTS.md",
  "compact": {
    "atlas": {
      "identity": "atlas",
      "minTokens": 263,
      "maxTokens": 282,
      "maxChars": 844,
      "netTokens": 19,
      "realTokens": 270
    },
    "forge": {
      "identity": "forge",
      "minTokens": 256,
      "maxTokens": 275,
      "maxChars": 823,
      "netTokens": 18,
      "realTokens": 247
    },
    "scholar": {
      "identity": "scholar",
      "minTokens": 259,
      "maxTokens": 278,
      "maxChars": 832,
      "netTokens": -98,
      "realTokens": 234
    },
    "scout": {
      "identity": "scout",
      "minTokens": 257,
      "maxTokens": 276,
      "maxChars": 826,
      "netTokens": 7,
      "realTokens": 249
    },
    "vale": {
      "identity": "vale",
      "minTokens": 258,
      "maxTokens": 276,
      "maxChars": 828,
      "netTokens": 6,
      "realTokens": null
    },
    "wren": {
      "identity": "wren",
      "minTokens": 244,
      "maxTokens": 262,
      "maxChars": 785,
      "netTokens": 28,
      "realTokens": 222
    }
  },
  "full": {
    "realTokens": {
      "forge": 915,
      "scout": 933,
      "wren": 877
    },
    "worstTokensAt3": 1097,
    "worstChars": 3289,
    "range": "877–933 real tokens"
  },
  "window": {
    "4096": {
      "compactPct": 8.5,
      "fullPct": 32.9,
      "promptBudgetChars": 9984
    },
    "8192": {
      "compactPct": 3.8,
      "fullPct": 14.7,
      "promptBudgetChars": 22392
    }
  },
  "fullOverflow4k": "R0 Full overflowed two 4K runs (4,105 and 4,128 prompt tokens against n_ctx 4096)",
  "recommendation": {
    "4k": "Compact (R1). Full should not be used at 4096.",
    "8k": "No handbook on current evidence; Compact optional for one fleet-wide doctrine."
  }
};
