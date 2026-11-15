/*
 * LyrSearch: Lyrshop's product search, run in the shopper's browser over the catalog cards.
 *
 * A query is read the way a shopper means it:
 * - words are matched whole after light stemming ("backpacks" = "backpack", "women's" = "women"), with typos
 *   corrected from the catalog's own words ("sneekers" -> "sneakers"), partial words completed ("headph" ->
 *   "headphones") and common synonyms added ("tee" = "t-shirt", "tv" = "television");
 * - "14x2.125", "14 inch", 14" and "usb-c" are understood; split and joined spellings meet ("power bank" =
 *   "powerbank", "e-bike" = "ebike");
 * - price words become a filter ("under $50", "$20-40", "over 100"), and "-word" leaves out listings with it.
 *
 * Listings are ranked by where the words are found (name, then brand, then category, then description), with the
 * last thing named ("iphone CASE", "perfume for WOMEN" -> perfume) weighing most, and bonuses when the name holds
 * the whole phrase. When nothing has every word, the closest matches are shown and the result says so.
 */
(function (root) {
  "use strict";

  // Words around what the shopper wants ("show me cheap red shoes"); left out when matching.
  const FILLER = new Set(["a", "an", "the", "some", "any", "me", "my", "i", "im", "want", "need", "looking", "look",
    "find", "search", "show", "get", "buy", "please", "to", "of", "can", "you", "and", "or", "in", "on", "at", "by",
    "is", "are", "that", "this", "it", "cheap", "cheapest", "best", "good", "great", "quality", "online",
    "sale", "shop", "store", "item", "product", "lyrshop", "new", "latest", "nice"]);
  // Words after which the shopper says who or what the item is for ("case for iphone", "shoes for men").
  const LINKS = new Set(["for", "with", "without", "compatible", "fits", "fit"]);

  // Stems that mean the same thing (the stem after stem()).
  const SAME = {
    men: ["man", "male", "gent", "gentleman", "mens"],
    women: ["woman", "female", "lady", "womens"],
    kid: ["child", "children", "toddler", "youth", "junior"],
    baby: ["infant", "newborn"],
    tshirt: ["tee"],
    ebike: ["electric bike", "electric bicycle"],
    sneaker: ["trainer"],
    hoodie: ["hoody", "hooded"],
    sweater: ["jumper", "pullover"],
    pant: ["trouser"],
    phone: ["smartphone", "cellphone", "mobile"],
    tv: ["television"],
    sofa: ["couch"],
    bicycle: ["bike"],
    earbud: ["earphone"],
    headphone: ["headset"],
    purse: ["handbag"],
    fridge: ["refrigerator"],
    cologne: ["fragrance"],
    perfume: ["fragrance", "parfum"],
    vitamin: ["supplement"],
    couch: ["sofa"],
    usbc: ["typec"],
    charger: ["charging"],
    lipstick: ["lip"],
    cap: ["hat"],
    pram: ["stroller"],
    nappy: ["diaper"],
    mobile: ["phone"],
  };
  // Looser kin: a match on one of these counts, but less ("sneakers" also finds "running shoes").
  const NEAR = {
    sneaker: ["shoe"], trainer: ["shoe"], boot: ["shoe"], earbud: ["headphone", "airpod"], airpod: ["earbud"],
    laptop: ["notebook", "chromebook", "macbook"], hoodie: ["sweatshirt"], sweatshirt: ["hoodie"],
    jacket: ["coat"], coat: ["jacket"], watch: ["smartwatch"], tablet: ["ipad"], ipad: ["tablet"], cologne: ["perfume"],
    perfume: ["cologne"], dress: ["gown"], purse: ["bag"], handbag: ["bag"], couch: ["sectional"],
    smartwatch: ["watch"], computer: ["pc", "laptop", "desktop"], pc: ["computer", "desktop"],
  };
  const UNITS = { inch: "inch", ft: "foot", feet: "foot", foot: "foot",
    cm: "cm", mm: "mm", ml: "ml", oz: "oz", lb: "lb", lbs: "lb", kg: "kg", gb: "gb", tb: "tb", mah: "mah", w: "w",
    v: "v", mp: "mp", hz: "hz" };

  const FIELDS = [["name", 10], ["brand", 9], ["cat", 6], ["desc", 2]];
  // Words that make a listing an accessory or part of the thing searched for ("laptop STAND", "watch STRAP"); such
  // listings rank under the thing itself unless the shopper asks for the accessory.
  const ACCESSORIES = new Set(["stand", "holder", "case", "cover", "strap", "band", "charger", "cable", "adapter",
    "mount", "bag", "sleeve", "protector", "skin", "replacement", "part", "battery", "clip", "hook", "bracket", "pump",
    "antenna", "remote", "light", "headlight", "seat", "basket", "brake", "motor", "lock", "inflator", "dock",
    "stylus", "film", "screen", "keyboard", "mouse", "pad", "box", "organizer", "rack", "hanger", "refill", "tire",
    "lever", "pedal", "grip", "bowl", "toy", "feeder", "pouch", "wallet"]);

  // ── Text ──────────────────────────────────────────────────────────────────
  function fold(value) {
    return String(value == null ? "" : value).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
      .replace(/(\d)\s*(?:"|''|″|”)/g, "$1 inch ")   // 14" -> 14 inch
      .replace(/(\d)\s*in(?:ch(?:es)?)?\b\.?/g, "$1 inch ")     // 14in, 14 in, 14 inches -> 14 inch
      .replace(/['’`]/g, "")                                // women's -> womens
      .replace(/&/g, " and ");
  }

  function stem(word) {
    if (/^\d/.test(word)) return word;
    if (UNITS[word] && word.length > 1) return UNITS[word];
    let w = word;
    if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
    else if (w.length > 4 && /(sses|shes|ches|xes|zes)$/.test(w)) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith("s") && !/(ss|us|is|os)$/.test(w)) w = w.slice(0, -1);
    return w;
  }

  // The words in a text, stemmed, with hyphenated and letter-number words also joined ("e-bike" -> e, bike, ebike;
  // "iphone15" -> iphone, 15, iphone15). 14x2.125 -> 14, x, 2.125, 14x2.125.
  function words(text) {
    const out = [];
    const raw = fold(text).match(/[a-z0-9]+(?:[.\-/][a-z0-9]+)*/g) || [];
    raw.forEach((chunk) => {
      const parts = chunk.split(/[-/]|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)|(?<=\d)x(?=\d)/).filter(Boolean)
        .flatMap((part) => (/^\d+(\.\d+)?$/.test(part) ? [part] : part.split(".")).filter(Boolean))
        .filter((part, i, list) => !(part === "x" && /^\d/.test(list[i - 1] || "") && /^\d/.test(list[i + 1] || "")));
      parts.forEach((part) => out.push(stem(part)));
      const joined = chunk.replace(/[-/.]/g, "");
      if (parts.length > 1 && !/^\d+$/.test(joined)) out.push(stem(chunk.includes(".") && /\d\.\d/.test(chunk) ? chunk : joined));
    });
    return out;
  }

  // ── Index ─────────────────────────────────────────────────────────────────
  const indexes = new WeakMap();

  function indexOf(product) {
    let entry = indexes.get(product);
    if (entry) return entry;
    const name = words(product.name);
    // Neighbouring name words joined, so "power bank" and "powerbank" meet.
    const joined = [];
    for (let i = 0; i + 1 < name.length; i += 1) {
      if (!/^\d/.test(name[i]) && !/^\d/.test(name[i + 1])) joined.push(name[i] + name[i + 1]);
    }
    entry = {
      name: new Set([...name, ...joined]),
      nameText: ` ${name.join(" ")} `,
      nameWords: name,
      brand: new Set(words(product.brand)),
      cat: new Set(words(`${product.category || ""} ${product.subcategory || ""}`)),
      desc: new Set(words(product.description).slice(0, 120)),
      accessories: name.filter((w) => ACCESSORIES.has(w)),
    };
    indexes.set(product, entry);
    return entry;
  }

  let vocabCache = { products: null, size: -1, words: null };

  // Every word in the catalog with how many listings use it (for typo fixes and completions).
  function vocabulary(products) {
    if (vocabCache.products === products && vocabCache.size === products.length) return vocabCache.words;
    const counts = new Map();
    products.forEach((product) => {
      const entry = indexOf(product);
      const seen = new Set([...entry.name, ...entry.brand, ...entry.cat, ...entry.desc]);
      seen.forEach((word) => counts.set(word, (counts.get(word) || 0) + 1));
    });
    vocabCache = { products, size: products.length, words: counts };
    return counts;
  }

  // Edit distance with swapped letters counting as one, giving up past limit.
  function distance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    let prev2 = null;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i += 1) {
      const row = [i];
      let best = i;
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
        if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, prev2[j - 2] + 1);
        row.push(value);
        best = Math.min(best, value);
      }
      if (best > limit) return limit + 1;
      prev2 = prev;
      prev = row;
    }
    return prev[b.length];
  }

  // ── Query ─────────────────────────────────────────────────────────────────
  // Takes the price out of a query: "under $50", "below 50", "$20-$40", "between 20 and 40", "over 100".
  function takePrice(text) {
    let min = null;
    let max = null;
    const money = "\\$?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:\\$|usd|dollars?|bucks)?";
    const rules = [
      [new RegExp(`\\bbetween\\s+${money}\\s+(?:and|to|-)\\s+${money}`, "g"), (m) => { min = +m[1]; max = +m[2]; }],
      [new RegExp(`\\$\\s*(\\d+(?:\\.\\d+)?)\\s*(?:-|to)\\s*\\$?\\s*(\\d+(?:\\.\\d+)?)`, "g"), (m) => { min = +m[1]; max = +m[2]; }],
      [new RegExp(`(?:\\bunder|\\bbelow|\\bless than|\\bcheaper than|\\bup to|\\bmax(?:imum)?|\\bat most|<=?)\\s*${money}`, "g"), (m) => { max = +m[1]; }],
      [new RegExp(`(?:\\bover|\\babove|\\bmore than|\\bat least|\\bmin(?:imum)?|\\bfrom|>=?)\\s*${money}(?=\\s|$)`, "g"), (m) => { min = +m[1]; }],
    ];
    let rest = ` ${text} `;
    rules.forEach(([pattern, take]) => {
      rest = rest.replace(pattern, (...m) => { take(m); return " "; });
    });
    if (min != null && max != null && min > max) [min, max] = [max, min];
    return { rest, min, max };
  }

  // A synonym's words ("electric bike" -> electric, bike; "e-bike" -> ebike).
  function phraseWords(text) {
    return text.split(" ").map((part) => { const w = words(part); return w[w.length - 1]; }).filter(Boolean);
  }

  function alternatives(word) {
    const alts = [{ words: [word], weight: 1 }];
    const same = new Set(SAME[word] || []);
    Object.entries(SAME).forEach(([key, list]) => { if (list.includes(word)) { same.add(key); list.forEach((w) => same.add(w)); } });
    same.delete(word);
    same.forEach((w) => alts.push({ words: phraseWords(w), weight: 0.9 }));
    (NEAR[word] || []).forEach((w) => alts.push({ words: phraseWords(w), weight: 0.55 }));
    return alts;
  }

  /**
   * Reads a query. Returns { terms, exclude, min, max, corrected } where each term is
   * { text, number, head, alts: [{ words: [stems], weight }] } and corrected is the query with typos fixed, or "".
   */
  function parse(query, products, options = {}) {
    const vocab = products && products.length ? vocabulary(products) : new Map();
    const price = takePrice(fold(query));
    const exclude = [];
    const rest = price.rest.replace(/(^|\s)-([a-z0-9]+)/g, (_, space, word) => { exclude.push(stem(word)); return space; });
    let tokens;
    // Words a joined form also covers (e, bike next to ebike) come out; the joined form keeps both spellings.
    const rawParts = fold(rest).match(/[a-z0-9]+(?:[.\-/][a-z0-9]+)*/g) || [];
    const linkAt = rawParts.findIndex((w) => LINKS.has(w));
    tokens = [];
    rawParts.forEach((chunk, position) => {
      const pieces = words(chunk);
      const joined = pieces.length > 1 ? pieces[pieces.length - 1] : null;
      if (joined) tokens.push({ word: joined, parts: pieces.slice(0, -1), position });
      else if (pieces[0]) tokens.push({ word: pieces[0], parts: null, position });
    });
    const meaningful = tokens.filter((t) => !FILLER.has(t.word) && !LINKS.has(t.word) && t.word.length > 0);
    const kept = meaningful.length ? meaningful : tokens.filter((t) => t.word);

    // Neighbouring words the catalog writes as one ("power bank" -> powerbank, "t shirt" -> tshirt).
    const merged = [];
    for (let i = 0; i < kept.length; i += 1) {
      const next = kept[i + 1];
      const pair = next && !kept[i].parts && !next.parts ? kept[i].word + next.word : "";
      if (pair && (vocab.get(pair) || 0) >= 2 && !/^\d/.test(kept[i].word)) {
        merged.push({ word: pair, parts: [kept[i].word, next.word], position: kept[i].position });
        i += 1;
      } else {
        merged.push(kept[i]);
      }
    }

    // The thing the shopper names last before "for"/"with" is what they are looking for.
    const beforeLink = merged.filter((t) => linkAt < 0 || t.position < linkAt);
    const nouns = (beforeLink.length ? beforeLink : merged).filter((t) => !/^\d/.test(t.word) && !UNITS[t.word]
      && !Object.values(UNITS).includes(t.word));
    const head = nouns.length && merged.length > 1 ? nouns[nouns.length - 1] : null;

    const corrections = [];
    const terms = merged.filter((t) => t.word.length > 1 || /\d/.test(t.word)).map((t, index, list) => {
      const number = /^\d/.test(t.word);
      const alts = alternatives(t.word);
      if (t.parts) alts.push({ words: t.parts, weight: 0.95 });
      const known = vocab.size === 0 || vocab.has(t.word) || alts.some((a) => a.words.every((w) => vocab.has(w)));
      const last = index === list.length - 1;
      if (!number && vocab.size) {
        // Unfinished words while typing ("headph"), and longer forms of short ones ("bik" -> bike, biker).
        let added = 0;
        if ((t.word.length >= 3 && !known) || (last && options.typing && t.word.length >= 2)) {
          for (const [word, count] of vocab) {
            if (added >= 40) break;
            if (word !== t.word && word.startsWith(t.word) && count > 0) {
              alts.push({ words: [word], weight: last && options.typing ? 0.85 : 0.6 });
              added += 1;
            }
          }
        }
        // Typos: the catalog's closest words, most used first (not for a word that is just unfinished).
        if (!known && t.word.length >= 4 && !added) {
          const limit = t.word.length >= 8 ? 2 : 1;
          const near = [];
          for (const [word, count] of vocab) {
            if (word[0] !== t.word[0] && word[1] !== t.word[1]) continue;
            const d = distance(t.word, word, limit);
            if (d <= limit) near.push({ word, d, count });
          }
          near.sort((a, b) => a.d - b.d || b.count - a.count);
          near.slice(0, 4).forEach(({ word, d }) => alts.push({ words: [word], weight: d === 1 ? 0.75 : 0.6, fixed: true }));
          if (near.length) corrections.push([t.word, near[0].word]);
        }
      }
      return { text: t.word, number, head: head === t, alts };
    });

    let corrected = "";
    if (corrections.length) {
      corrected = rawParts.filter((w) => !FILLER.has(w)).map((w) => {
        const root = stem(w);
        const fix = corrections.find(([from]) => from === root);
        // Keep the shopper's ending: "sneekers" -> "sneakers", not "sneaker".
        return fix ? fix[1] + (w.startsWith(root) ? w.slice(root.length) : "") : w;
      }).join(" ");
    }
    // Each term's one-word alternatives as word -> weight, for quick lookups per listing.
    terms.forEach((term) => {
      term.single = new Map();
      term.multi = [];
      term.alts.forEach((alt) => {
        if (alt.words.length === 1) term.single.set(alt.words[0], Math.max(alt.weight, term.single.get(alt.words[0]) || 0));
        else term.multi.push(alt);
      });
      term.importance = term.head ? 1.6 : term.number ? 0.8 : 1;
    });
    return {
      terms, exclude, min: price.min, max: price.max, corrected,
      phrase: ` ${terms.map((t) => t.alts[0].words.join(" ")).join(" ")} `,
      asked: new Set(terms.flatMap((t) => t.alts.flatMap((a) => a.words))),
    };
  }

  // ── Scoring ───────────────────────────────────────────────────────────────
  // The best weight among a term's alternatives found in one field's words (0 when none is there).
  function fieldWeight(term, set) {
    let best = 0;
    if (term.single.size < set.size) {
      for (const [word, weight] of term.single) if (weight > best && set.has(word)) best = weight;
    } else {
      for (const word of set) { const weight = term.single.get(word); if (weight > best) best = weight; }
    }
    for (const alt of term.multi) if (alt.weight > best && alt.words.every((w) => set.has(w))) best = alt.weight;
    return best;
  }

  // How well one term matches a listing: the best alternative in the best field (score 0 when absent).
  function termScore(term, entry) {
    let best = 0;
    let where = "";
    for (const [field, weight] of FIELDS) {
      if (weight * 1 <= best) break;
      const value = weight * fieldWeight(term, entry[field]);
      if (value > best) { best = value; where = field; }
    }
    return { score: best, where };
  }

  function scoreProduct(parsed, product) {
    const entry = indexOf(product);
    if (parsed.exclude.length && parsed.exclude.some((w) => entry.name.has(w) || entry.brand.has(w))) return null;
    if (!parsed.terms.length) return { score: 0, coverage: 1 };
    let score = 0;
    let found = 0;
    let weightSum = 0;
    let headMissing = false;
    let brandOnly = true;
    for (const term of parsed.terms) {
      weightSum += term.importance;
      const { score: s, where } = termScore(term, entry);
      if (s > 0) {
        found += term.importance;
        // The item named only in the description is probably an accessory of it, not the item.
        score += s * term.importance * (term.head && where === "desc" ? 0.4 : 1);
      } else if (term.head) {
        headMissing = true;
      }
      if (brandOnly && !fieldWeight(term, entry.brand)) brandOnly = false;
    }
    const coverage = found / weightSum;
    if (!coverage) return null;
    // Bonuses: the whole phrase in the name, in order, or its words close together there.
    if (parsed.terms.length > 1) {
      if (entry.nameText.includes(parsed.phrase)) score += 12;
      else {
        const positions = parsed.terms.map((t) => entry.nameWords.indexOf(t.alts[0].words[0])).filter((at) => at >= 0);
        if (positions.length === parsed.terms.length && Math.max(...positions) - Math.min(...positions) < parsed.terms.length + 1) score += 5;
      }
    }
    // An accessory the shopper didn't ask for ranks under the thing itself.
    if (entry.accessories.some((w) => !parsed.asked.has(w))) score *= 0.7;
    // A brand search: listings of that brand come first.
    if (brandOnly) score += 4;
    // Shorter names that hold the words are usually the item itself, not a bundle that mentions it.
    score -= Math.min(entry.nameWords.length, 30) * 0.08;
    return { score: score * (headMissing ? 0.6 : 1), coverage, headMissing };
  }

  /**
   * Searches products. Returns { results: [{ product, score }], parsed, relaxed } best first: every word must
   * match; when nothing does, listings matching most of the words come back with relaxed = true.
   * options.filter(product) narrows the listings searched (category etc.); options.typing lets the last word be
   * unfinished.
   */
  function search(products, query, options = {}) {
    // Typo fixes and completions come from the whole catalog (options.all), even when searching part of it.
    const parsed = parse(query, options.all || products, options);
    const priceOf = options.priceOf || ((p) => Number(p.price));
    const pool = products.filter((p) => (!options.filter || options.filter(p))
      && (parsed.min == null || priceOf(p) >= parsed.min) && (parsed.max == null || priceOf(p) <= parsed.max));
    const scored = [];
    pool.forEach((product) => {
      const result = scoreProduct(parsed, product);
      if (result) scored.push({ product, score: result.score, coverage: result.coverage, headMissing: result.headMissing });
    });
    let results = scored.filter((r) => r.coverage >= 0.999);
    let relaxed = false;
    if (!results.length && parsed.terms.length > 1) {
      const best = Math.max(0, ...scored.map((r) => r.coverage));
      // Close matches must still be the kind of thing asked for (the last thing named), when the query names one.
      const hasHead = parsed.terms.some((t) => t.head);
      results = scored.filter((r) => r.coverage >= Math.max(0.5, best - 0.25) && !(hasHead && r.headMissing))
        .map((r) => ({ ...r, score: r.score * (0.5 + r.coverage / 2) }));
      relaxed = results.length > 0;
    }
    results.sort((a, b) => b.score - a.score);
    return { results, parsed, relaxed };
  }

  // Whether a short label (a brand, a category) holds every word of a parsed query, with the same forgiveness.
  function matchLabel(parsed, label) {
    if (!parsed.terms.length) return false;
    const set = new Set(words(label));
    return parsed.terms.every((term) => fieldWeight(term, set) > 0);
  }

  // The words of a query to highlight in a label, as a RegExp over the label's text (or null).
  function highlighter(query) {
    const parts = (fold(query).match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1 && !FILLER.has(w) && !LINKS.has(w));
    if (!parts.length) return null;
    const escaped = parts.map((w) => stem(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
    return new RegExp(`\\b(${escaped.join("|")})[a-z0-9]*`, "gi");
  }

  const api = { search, parse, words, stem, matchLabel, highlighter, fold, distance };
  root.LyrSearch = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
