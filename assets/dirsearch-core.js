/* Here News local business search: the "understanding" part.
 * Shared by the browser (assets/directory.js) and tests (Node).
 *
 * What it handles:
 *  - Meaning, not just words: the Directory vocabulary (Site Settings >
 *    Directory) groups words into concepts, e.g. "Family-friendly" =
 *    family, kids, children, عائلة, أطفال ...
 *    A search for any of them finds businesses tagged with the concept or
 *    mentioning any of its words, in English or Arabic.
 *  - English <-> Arabic: concepts carry both languages, and names are also
 *    compared by sound ("shawarma" ~ "شاورما"), so a name
 *    typed in one script finds it written in the other.
 *  - Typos and word forms: "resturant", "coffe", "pizzas", Arabic "ال"
 *    and other attached prefixes.
 *  - Intent words: "open now", "open late", "cheap", "near me" (and Arabic)
 *    turn into filters or sorting instead of being searched as text.
 *
 * Every non-ASCII character in code is written as a \\u escape so the file
 * can't be misread under a different encoding.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HereDirSearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- text normalisation ----------
  var AR_RANGE = /[؀-ۿ]/;

  function normalize(value) {
    return String(value || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')                 // Latin accents
      .replace(/[ً-ٰٟـ]/g, '')     // Arabic diacritics, tatweel
      .replace(/[أإآٱ]/g, 'ا') // alef forms -> ا
      .replace(/ة/g, 'ه')                     // ة -> ه
      .replace(/ى/g, 'ي')                     // ى -> ي
      .replace(/[’']/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  // Arabic words often carry attached prefixes: ال (the), و (and), ب (with), ل (for), ف, ك.
  var AR_PREFIXES = ['وال', 'بال', 'لل', 'فال', 'كال', 'ال', 'و', 'ب', 'ل', 'ف', 'ك'];
  function arabicStem(token) {
    if (!AR_RANGE.test(token)) return token;
    for (var i = 0; i < AR_PREFIXES.length; i++) {
      var p = AR_PREFIXES[i];
      if (token.length - p.length >= 3 && token.indexOf(p) === 0) return token.slice(p.length);
    }
    return token;
  }

  // Simple English plural/verb endings, so "pizzas" ~ "pizza", "dining" ~ "dine".
  function englishStem(token) {
    if (AR_RANGE.test(token) || token.length < 5) return token;
    if (/ies$/.test(token)) return token.slice(0, -3) + 'y';
    if (/(ches|shes|sses|xes)$/.test(token)) return token.slice(0, -2);
    if (/[^s]s$/.test(token)) return token.slice(0, -1);
    if (/ing$/.test(token) && token.length > 6) return token.slice(0, -3);
    return token;
  }

  function stem(token) { return englishStem(arabicStem(token)); }

  function tokens(value) {
    var t = normalize(value);
    return t ? t.split(' ') : [];
  }

  // ---------- sound skeleton (English <-> Arabic names) ----------
  var AR_TO_LATIN = {
    'ا': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'dh',
    'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': '',
    'غ': 'gh', 'ف': 'f', 'ق': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'و': 'w',
    'ي': 'y', 'ء': '', 'ؤ': 'w', 'ئ': 'y', 'پ': 'p', 'چ': 'ch', 'ڤ': 'v', 'گ': 'g'
  };
  function skeleton(token) {
    var s = '';
    if (AR_RANGE.test(token)) {
      for (var i = 0; i < token.length; i++) s += (AR_TO_LATIN[token[i]] !== undefined ? AR_TO_LATIN[token[i]] : '');
      s = s.replace(/h$/, ''); // final ه is usually a vowel ending
    } else {
      s = token.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/[cq]/g, 'k').replace(/x/g, 'ks')
        .replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/g(?=[^h]|$)/g, 'j');
    }
    var first = s.charAt(0);
    var rest = s.slice(1).replace(/[aeiouwy]/g, '');
    s = (/[aeiou]/.test(first) ? '' : first) + rest;
    return s.replace(/(.)\1+/g, '$1');
  }

  // ---------- fuzzy comparison ----------
  function editDistance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      var rowMin = i;
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  // How well a query token matches a field token: 1 exact ... 0 none.
  function tokenMatch(q, f) {
    if (q === f) return 1;
    var qs = stem(q), fs = stem(f);
    if (qs === fs) return 0.95;
    if (qs.length >= 3 && fs.indexOf(qs) === 0) return 0.8;      // "pizz" -> "pizza"
    if (fs.length >= 5 && qs.length - fs.length <= 2 && qs.indexOf(fs) === 0) return 0.7; // "pizzas" -> "pizza"
    var arabicQ = AR_RANGE.test(q), arabicF = AR_RANGE.test(f);
    if (arabicQ === arabicF && qs.length >= 4) {
      var max = qs.length >= 8 ? 2 : 1;
      if (editDistance(qs, fs, max) <= max) return 0.65;          // typos
    }
    var kq = skeleton(qs), kf = skeleton(fs);
    if (kq.length >= 3 && kf.length >= 3) {
      if (kq === kf) return arabicQ === arabicF ? 0.6 : 0.75;    // same sound, other script
      if (arabicQ !== arabicF && kq.length >= 4 && editDistance(kq, kf, 1) <= 1) return 0.55;
    }
    return 0;
  }

  // Does a (multi-word) phrase occur in a token list? Returns 0..1.
  function phraseIn(phraseTokens, fieldTokens) {
    if (!phraseTokens.length || !fieldTokens.length) return 0;
    if (phraseTokens.length === 1) {
      var best = 0;
      for (var i = 0; i < fieldTokens.length; i++) {
        var m = tokenMatch(phraseTokens[0], fieldTokens[i]);
        if (m > best) best = m;
        if (best === 1) break;
      }
      return best;
    }
    // multi-word: require the words in order (exact or stemmed)
    for (var s = 0; s + phraseTokens.length <= fieldTokens.length; s++) {
      var ok = true;
      for (var k = 0; k < phraseTokens.length; k++) {
        if (stem(phraseTokens[k]) !== stem(fieldTokens[s + k])) { ok = false; break; }
      }
      if (ok) return 1;
    }
    return 0;
  }

  // ---------- query understanding ----------
  var STOPWORDS = {};
  ('a an the and or of for with to in on at near nearby by me my i we us some any place places spot spots somewhere ' +
   'something thing things good great best nice where can could find looking look want need get go is are there that this ' +
   'around area local here please show').split(' ').forEach(function (w) { STOPWORDS[w] = 1; });
  // Arabic: in, from, on, with, about, to, place, I want, search, best, good, near, here, please
  ['في', 'من', 'علي', 'مع', 'عن', 'الي', 'مكان', 'اريد', 'ابحث', 'افضل', 'احسن', 'جيد', 'قريب', 'هنا', 'لو', 'سمحت', 'بالقرب', 'عايز', 'بدي']
    .forEach(function (w) { STOPWORDS[normalize(w)] = 1; });

  // Phrases that set a filter or sort instead of being searched as text.
  var INTENTS = [
    { phrases: ['open now', 'opened now', 'open right now', 'currently open', 'open today', 'مفتوح الان', 'مفتوح', 'فاتح'], set: { open: 'now' } },
    { phrases: ['open late', 'late night', 'after midnight', 'late', 'متاخر', 'سهر', 'بالليل'], set: { open: 'late' } },
    { phrases: ['open early', 'early morning', 'early', 'بدري', 'صباح بدري'], set: { open: 'early' } },
    { phrases: ['open weekends', 'weekend', 'weekends', 'on the weekend', 'الويك اند', 'العطله'], set: { open: 'weekend' } },
    { phrases: ['cheap', 'affordable', 'budget', 'inexpensive', 'رخيص', 'اقتصادي'], set: { maxPrice: 2 } },
    { phrases: ['near me', 'nearby', 'close by', 'closest', 'nearest', 'قريب مني', 'بالقرب مني', 'الاقرب'], set: { sort: 'near' } },
    { phrases: ['deal', 'deals', 'offer', 'offers', 'discount', 'coupon', 'عرض', 'عروض', 'خصم'], set: { offers: true } }
  ];

  /* vocab: { types, vibes, activities, amenities, words } from Site Settings > Directory.
   * Returns concepts: [{ id, kind, name, terms: [[tokens], ...] }] */
  function buildConcepts(vocab) {
    var out = [];
    ['types', 'vibes', 'activities', 'amenities', 'words'].forEach(function (kind) {
      (vocab && vocab[kind] || []).forEach(function (item, i) {
        if (!item || !item.name) return;
        var terms = [item.name, item.name_ar].concat(item.words || [])
          .map(function (t) { return tokens(t).filter(function (w) { return !STOPWORDS[w]; }); })
          .filter(function (t) { return t.length; });
        out.push({ id: kind + ':' + i, kind: kind, name: item.name, name_ar: item.name_ar || '', terms: terms });
      });
    });
    return out;
  }

  /* Turns "family friendly halal shawarma open now" into:
   *   { groups: [ {label, concepts:[...], tokens:[...]}, ...], intents: {open:'now'} } */
  function parseQuery(query, concepts) {
    var words = tokens(query);
    var intents = {};
    var used = [];
    // 1. intent phrases (longest first)
    var intentList = [];
    INTENTS.forEach(function (it) { it.phrases.forEach(function (p) { intentList.push({ t: tokens(p), set: it.set }); }); });
    intentList.sort(function (a, b) { return b.t.length - a.t.length; });
    for (var i = 0; i < words.length; i++) {
      if (used[i]) continue;
      for (var k = 0; k < intentList.length; k++) {
        var t = intentList[k].t, ok = t.length && i + t.length <= words.length;
        for (var j = 0; ok && j < t.length; j++) if (used[i + j] || stem(words[i + j]) !== stem(t[j])) ok = false;
        if (ok) {
          Object.keys(intentList[k].set).forEach(function (key) { intents[key] = intentList[k].set[key]; });
          for (j = 0; j < t.length; j++) used[i + j] = true;
          break;
        }
      }
    }
    // 2. concept phrases (multi-word first, then single words, fuzzy)
    var groups = [];
    var maxLen = 3;
    for (var len = maxLen; len >= 1; len--) {
      for (i = 0; i + len <= words.length; i++) {
        var free = true;
        for (j = 0; j < len; j++) if (used[i + j]) free = false;
        if (!free) continue;
        var chunk = words.slice(i, i + len);
        if (len === 1 && STOPWORDS[chunk[0]]) continue;
        var hits = [];
        concepts.forEach(function (c) {
          var best = 0;
          c.terms.forEach(function (term) {
            if (term.length !== len) return;
            var score;
            if (len === 1) score = tokenMatch(chunk[0], term[0]);
            else score = phraseIn(chunk, term) ? 1 : 0;
            if (score > best) best = score;
          });
          if (best >= (len === 1 ? 0.65 : 1)) hits.push({ concept: c, strength: best });
        });
        if (hits.length) {
          var top = Math.max.apply(null, hits.map(function (h) { return h.strength; }));
          hits = hits.filter(function (h) { return h.strength >= top - 0.05; });
          groups.push({ label: chunk.join(' '), concepts: hits.map(function (h) { return h.concept; }), tokens: chunk });
          for (j = 0; j < len; j++) used[i + j] = true;
        }
      }
    }
    // 3. remaining words are searched as text
    for (i = 0; i < words.length; i++) {
      if (used[i] || STOPWORDS[words[i]]) continue;
      if (words[i].length < 2 && !AR_RANGE.test(words[i]) && !/\d/.test(words[i])) continue;
      groups.push({ label: words[i], concepts: [], tokens: [words[i]] });
    }
    return { groups: groups, intents: intents };
  }

  // ---------- business index ----------
  var WEIGHTS = { name: 6, tags: 4, labels: 4, description: 2.5, menu: 2.5, location: 2, offer: 1.5, body: 1 };

  /* b: one business from /data/directory.json */
  function indexBusiness(b, concepts) {
    var labels = [b.type].concat(b.vibes || [], b.activities || [], b.amenities || [], b.languages || []);
    var fields = {
      name: tokens([b.name, b.name_ar].join(' ')),
      tags: tokens((b.tags || []).join(' ')),
      labels: tokens(labels.join(' ')),
      description: tokens([b.description, b.description_ar].join(' ')),
      location: tokens([b.location, b.address].join(' ')),
      offer: tokens(b.offer && b.offer.title),
      menu: tokens([b.menu, b.menu_ar].join(' ')),
      body: tokens(b.text)
    };
    // Which concepts this business has: tagged with it, or any of its words appear.
    var labelSet = {};
    labels.forEach(function (l) { if (l) labelSet[normalize(l)] = 1; });
    var has = {};
    concepts.forEach(function (c) {
      if (labelSet[normalize(c.name)]) { has[c.id] = { weight: WEIGHTS.labels, how: 'tag' }; return; }
      var best = 0;
      // Types, vibes, activities and amenities only count when the business
      // is tagged with them or lists the word in its keywords/name; extra
      // search words (cuisines, dishes) may match any of its text.
      var strict = c.kind !== 'words';
      Object.keys(fields).forEach(function (f) {
        if (f === 'labels') return;
        if (strict && f !== 'tags' && f !== 'name') return;
        c.terms.forEach(function (term) {
          // concept words must appear exactly (stemmed) in the business text: no fuzz here
          var hit = term.length === 1
            ? fields[f].some(function (w) { return stem(w) === stem(term[0]); })
            : phraseIn(term, fields[f]) === 1;
          if (hit && WEIGHTS[f] > best) best = WEIGHTS[f];
        });
      });
      if (best) has[c.id] = { weight: c.kind === 'words' ? best * 0.5 : best, how: 'text' };
    });
    return { b: b, fields: fields, has: has };
  }

  /* Score one business for a parsed query. Returns { score, matched, reasons } */
  function scoreBusiness(entry, parsed) {
    var total = 0, matched = 0, reasons = [];
    parsed.groups.forEach(function (g) {
      var best = 0, why = '';
      g.concepts.forEach(function (c) {
        var h = entry.has[c.id];
        if (h && h.weight > best) { best = h.weight; why = c.name; }
      });
      Object.keys(entry.fields).forEach(function (f) {
        var m = phraseIn(g.tokens, entry.fields[f]);
        if (m > 0 && m * WEIGHTS[f] > best) { best = m * WEIGHTS[f]; why = f === 'name' ? '' : g.label; }
      });
      if (best > 0) {
        matched++;
        total += best;
        if (why && reasons.indexOf(why) === -1) reasons.push(why);
      }
    });
    return { score: total, matched: matched, reasons: reasons };
  }

  /* Rank indexed businesses for a parsed query.
   * Businesses matching every part of the query come first; only if none
   * do, the search relaxes to those matching at least half of it. */
  function rank(entries, parsed) {
    var scored = entries.map(function (e) { var r = scoreBusiness(e, parsed); r.entry = e; return r; });
    var n = parsed.groups.length;
    if (!n) return scored;
    var all = scored.filter(function (r) { return r.matched === n; });
    var list = all.length ? all : scored.filter(function (r) { return r.matched >= Math.max(1, Math.ceil(n / 2)); });
    list.sort(function (a, b) { return b.matched - a.matched || b.score - a.score; });
    // Drop the long tail of weak matches (a word in passing in a long
    // description) once there are clearly better ones.
    var top = list.length ? list[0].score : 0;
    if (top > 0) list = list.filter(function (r) { return r.matched < list[0].matched || r.score >= top * 0.4; });
    return list;
  }

  // ---------- opening hours (America/New_York) ----------
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function minutes(hhmm) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }
  function localNow(date, timeZone) {
    var parts = {};
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date || new Date()).forEach(function (p) { parts[p.type] = p.value; });
    return { day: DAYS.indexOf(parts.weekday), min: Number(parts.hour) * 60 + Number(parts.minute) };
  }
  // Is it open at (day 0-6, minute of day)? Handles closing after midnight.
  function openAt(hours, day, min) {
    return (hours || []).some(function (row) {
      var o = minutes(row.open), c = minutes(row.close);
      if (o === null || c === null) return false;
      var days = row.days || [];
      var today = days.indexOf(DAYS[day]) !== -1;
      var yesterday = days.indexOf(DAYS[(day + 6) % 7]) !== -1;
      if (c > o) return today && min >= o && min < c;
      return (today && min >= o) || (yesterday && min < c);   // overnight, e.g. 18:00-02:00
    });
  }
  function closesLate(hours) {   // open at or after 21:00 on some day
    return (hours || []).some(function (r) { var c = minutes(r.close), o = minutes(r.open); return c !== null && (c <= o || c >= 21 * 60 + 30); });
  }
  function opensEarly(hours) {   // open at or before 8:00 on some day
    return (hours || []).some(function (r) { var o = minutes(r.open); return o !== null && o <= 8 * 60; });
  }
  function openWeekend(hours) {
    return (hours || []).some(function (r) { return (r.days || []).some(function (d) { return d === 'Sat' || d === 'Sun'; }); });
  }

  return {
    normalize: normalize, tokens: tokens, stem: stem, skeleton: skeleton, tokenMatch: tokenMatch,
    buildConcepts: buildConcepts, parseQuery: parseQuery, indexBusiness: indexBusiness, scoreBusiness: scoreBusiness, rank: rank,
    localNow: localNow, openAt: openAt, closesLate: closesLate, opensEarly: opensEarly, openWeekend: openWeekend
  };
});
