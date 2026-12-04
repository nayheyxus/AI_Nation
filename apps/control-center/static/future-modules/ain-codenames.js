/* AI NATION Universal Codenames — browser/Node REFERENCE (design artifact, WORK only).
 * Pure offline derivation identical to codenames_ref.py. Uses a vendored SHA-256 because
 * crypto.subtle is unavailable on plain-http LAN origins (not a secure context).
 * A codename is a HUMAN LABEL ONLY: never send it to any API as an identifier. */
(function (root) {
  'use strict';
  var K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
  function utf8(s) { return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s) : Uint8Array.from(Buffer.from(s, 'utf8')); }
  function sha256(bytes) {
    var l = bytes.length, n = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(n); m.set(bytes); m[l] = 0x80;
    var bits = l * 8; for (var i = 0; i < 8; i++) m[n - 1 - i] = (bits / Math.pow(2, 8 * i)) & 255;
    var H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]), w = new Uint32Array(64);
    for (var o = 0; o < n; o += 64) {
      for (var t = 0; t < 16; t++) w[t] = (m[o+4*t] << 24) | (m[o+4*t+1] << 16) | (m[o+4*t+2] << 8) | m[o+4*t+3];
      for (t = 16; t < 64; t++) {
        var a0 = w[t-15], a1 = w[t-2];
        var s0 = ((a0 >>> 7) | (a0 << 25)) ^ ((a0 >>> 18) | (a0 << 14)) ^ (a0 >>> 3);
        var s1 = ((a1 >>> 17) | (a1 << 15)) ^ ((a1 >>> 19) | (a1 << 13)) ^ (a1 >>> 10);
        w[t] = (w[t-16] + s0 + w[t-7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    var out = new Uint8Array(32); for (i = 0; i < 8; i++) { out[4*i] = H[i] >>> 24; out[4*i+1] = (H[i] >>> 16) & 255; out[4*i+2] = (H[i] >>> 8) & 255; out[4*i+3] = H[i] & 255; }
    return out;
  }
  var KINDS = ['case', 'target', 'project', 'experiment', 'job', 'report', 'session'];
  function create(vocab) {
    function derive(kind, id, salt) {
      if (KINDS.indexOf(kind) < 0) throw Error('unknown kind');
      if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}(?![\s\S])/.test(id)) throw Error('bad ASCII id');
      if (salt === undefined) salt = 0;
      if (!Number.isInteger(salt) || salt < 0 || salt >= 64) throw Error('bad salt');
      var h = sha256(utf8([vocab.version, kind, id, String(salt || 0)].join('\x1f')));
      return [vocab.modifiers[h[0] & 127], vocab.creatures[h[1] & 127], vocab.motions[h[2] & 127]];
    }
    function alias(words) { return words.join(''); }
    function ref(a, id) { return a + ' (' + id + ')'; }
    /* Provisional = derived locally because the registry did not answer. Rendered muted with
     * the canonical ID leading; it may differ from the pinned name for a collided item. */
    function provisional(kind, id) { var w = derive(kind, id, 0); return { name: w.join(' '), alias: alias(w), canonical_id: id, provisional: true, ref: ref(alias(w), id) }; }
    return { derive: derive, alias: alias, ref: ref, provisional: provisional, sha256: sha256, KINDS: KINDS.slice() };
  }
  var vocabulary = {"version":"ain-codename/1","modifiers":["Red","Blue","Gold","Jade","Teal","Gray","Rust","Sand","Snow","Ash","Iron","Copper","Silver","Bronze","Cobalt","Coral","Crimson","Indigo","Ivory","Lemon","Lilac","Maple","Ochre","Olive","Onyx","Pearl","Plum","Ruby","Sable","Scarlet","Slate","Smoke","Steel","Tawny","Umber","Velvet","Violet","Misty","Rainy","Windy","Sunny","Frosty","Stormy","Quiet","Swift","Brave","Calm","Clever","Bright","Lucky","Merry","Noble","Proud","Rapid","Silent","Steady","Gentle","Humble","Jolly","Keen","Lively","Polite","Quick","Royal","Sharp","Sleek","Sturdy","Tidy","Witty","Zesty","Breezy","Dusty","Foggy","Hazy","Icy","Lunar","Solar","Arctic","Alpine","Coastal","Northern","Southern","Eastern","Western","Golden","Wooden","Woolly","Mellow","Placid","Rugged","Rustic","Sunlit","Starry","Cosmic","Mossy","Rocky","Stony","Grassy","Leafy","Sage","Cedar","Birch","Willow","Hollow","Distant","Early","Little","Grand","Tall","Wide","Deep","High","Low","Long","Brisk","Crisp","Fleet","Hardy","Jaunty","Spry","Agile","Daring","Eager","Fierce","Mighty","Patient","Radiant","Serene"],"creatures":["Bear","Wolf","Fox","Hawk","Owl","Lynx","Otter","Heron","Crane","Raven","Robin","Finch","Wren","Swan","Eagle","Falcon","Kite","Osprey","Puffin","Gull","Tern","Stork","Ibis","Egret","Plover","Lark","Bison","Moose","Elk","Deer","Stag","Hare","Rabbit","Mole","Shrew","Mink","Stoat","Ferret","Weasel","Marten","Beaver","Marmot","Lemur","Panda","Koala","Tiger","Lion","Leopard","Jaguar","Puma","Cougar","Cheetah","Ocelot","Serval","Zebra","Horse","Pony","Donkey","Camel","Llama","Alpaca","Yak","Goat","Ram","Hippo","Rhino","Tapir","Gecko","Iguana","Newt","Toad","Frog","Turtle","Cobra","Viper","Shark","Whale","Orca","Seal","Walrus","Dolphin","Squid","Octopus","Crab","Lobster","Shrimp","Oyster","Salmon","Trout","Pike","Perch","Carp","Tuna","Marlin","Eel","Moth","Beetle","Hornet","Wasp","Bee","Cricket","Mantis","Gopher","Hamster","Bat","Sloth","Okapi","Gazelle","Impala","Kudu","Oryx","Dingo","Coyote","Jackal","Hyena","Meerkat","Possum","Raccoon","Wombat","Quokka","Kiwi","Emu","Parrot","Macaw","Toucan","Pelican","Condor","Magpie"],"motions":["Run","Drift","Ridge","Dash","Path","Trail","Quest","Loop","Arc","Bend","Bolt","Climb","Crest","Dive","Echo","Flare","Flight","Glide","Grove","Harbor","Haven","Jump","Leap","March","Mesa","Orbit","Pass","Peak","Pulse","Range","Reach","Rise","Roam","Rush","Slope","Spark","Spire","Spring","Stride","Summit","Surge","Swell","Tide","Track","Turn","Vale","Wave","Way","Basin","Bluff","Brook","Canyon","Cape","Cove","Creek","Delta","Dune","Fjord","Gate","Glen","Gulch","Isle","Knoll","Lagoon","Ledge","Meadow","Notch","Oasis","Pine","Point","Pond","Prairie","Quarry","Rapids","Reef","River","Shoal","Shore","Sound","Strait","Stream","Tundra","Valley","Beacon","Lantern","Compass","Anchor","Comet","Nova","Star","Moon","Sky","Cloud","Storm","Rain","Thunder","Frost","Ember","Blaze","Glow","Gleam","Shadow","Shade","Song","Rhythm","Dance","Waltz","Tango","Hop","Skip","Swing","Trek","Voyage","Journey","Venture","Patrol","Rally","Canter","Gallop","Ramble","Wander","Hike","Paddle","Sail","Cruise","Kayak","Lookout","Outpost"]};
  var api = { create: create, sha256: sha256, vocabulary: vocabulary, engine: create(vocabulary) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AINationCodenames = api;
})(typeof window !== 'undefined' ? window : globalThis);
