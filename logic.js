// Rules for matching books and choosing the best way to read one. No page code here, so it can be tested alone.

export const DEFAULTS = { credit: 16, max: 30, months: 6, printGap: 5 };

export const OPTIONS = [
  { id: 'libby-ebook', store: 'Libby', format: 'Ebook', digital: true, libby: 'ebook' },
  { id: 'libby-audio', store: 'Libby', format: 'Audiobook', digital: true, libby: 'audiobook' },
  { id: 'audible', store: 'Audible', format: 'Audiobook', digital: true },
  { id: 'kindle', store: 'Kindle', format: 'Ebook', digital: true },
  { id: 'apple-ebook', store: 'Apple Books', format: 'Ebook', digital: true, apple: 'ebook' },
  { id: 'apple-audio', store: 'Apple Books', format: 'Audiobook', digital: true, apple: 'audiobook' },
  { id: 'bn-ebook', store: 'Barnes & Noble', format: 'Ebook', digital: true },
  { id: 'bn-print', store: 'Barnes & Noble', format: 'Print', digital: false },
  { id: 'amazon-paper', store: 'Amazon', format: 'Paperback', digital: false },
  { id: 'amazon-hard', store: 'Amazon', format: 'Hardcover', digital: false },
];

export const money = n => '$' + n.toFixed(2).replace(/\.00$/, '');

export function span(days) {
  if (days <= 0) return 'now';
  if (days < 14) return days + (days === 1 ? ' day' : ' days');
  if (days < 60) return Math.round(days / 7) + ' weeks';
  if (days < 730) return Math.round(days / 30.4) + ' months';
  return Math.round(days / 365) + ' years';
}

// Returns a 13-digit ISBN, or why the code can't be one.
export function readIsbn(raw) {
  const s = String(raw).replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((t, c, i) => t + (c === 'X' ? 10 : +c) * (10 - i), 0);
    if (sum % 11) return { error: 'typo' };
    const body = '978' + s.slice(0, 9);
    return { isbn: body + check13(body) };
  }
  if (/^\d{13}$/.test(s)) {
    if (check13(s.slice(0, 12)) !== +s[12]) return { error: 'typo' };
    return /^97[89]/.test(s) ? { isbn: s } : { error: 'notbook' };
  }
  if (/^97[89]\d{8,9}$/.test(s) || /^97[89]\d{11,}$/.test(s)) return { error: 'typo' }; // a digit missing or extra
  if (/^\d{12}$/.test(s)) return { error: 'notbook' };
  return { error: 'notisbn' };
}
const check13 = b => (10 - [...b].reduce((t, c, i) => t + c * (i % 2 ? 3 : 1), 0) % 10) % 10;

export const plain = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const shortTitle = t => (t || '').split(/\s*[:(\[]/)[0].trim() || t || '';
const titleKey = t => plain(shortTitle(t)).replace(/^(the|a|an) /, '');
const surname = a => plain(a).split(' ').filter(w => !/^(jr|sr|ii|iii|phd|md)$/.test(w)).pop();

// Keeps library results only when both the title and an author agree.
export function matchLibby(items, book, type) {
  const titles = [book.title, book.workTitle].filter(Boolean).map(titleKey);
  const names = (book.authors || []).map(surname).filter(Boolean);
  const hits = items.filter(i => i.type?.id === type && titles.includes(titleKey(i.title)) &&
    (i.creators || [{ name: i.firstCreatorName }]).some(c => names.some(n => plain(c.name).split(' ').includes(n)) || plain(c.name) === plain(book.aka || '-')));
  const english = hits.filter(i => (i.languages || []).some(l => l.id === 'en'));
  return (english.length ? english : hits).map(libbyStatus).sort((a, b) => rank(a) - rank(b))[0] || null;
}
const rank = s => (s.abridged ? 1e6 : 0) + (s.state === 'ok' ? s.wait : s.state === 'unknown' ? 1e5 : 2e5);

function libbyStatus(i) {
  const base = { itemId: i.id, abridged: /^abridged/i.test(i.edition || '') };
  if (Date.parse(i.publishDate) > Date.now()) return { ...base, state: 'none', release: i.publishDate, why: 'It isn’t out yet, but the library lists it' };
  if (i.luckyDayAvailableCopies > 0) return { ...base, state: 'ok', cost: 0, wait: 0, lucky: true };
  if (i.isAvailable || i.availabilityType === 'always') return { ...base, state: 'ok', cost: 0, wait: 0 };
  if (!i.ownedCopies) return { ...base, state: 'none', why: 'The library lists it but has no copies right now' + (i.isHoldable ? '. You can still place a hold' : '') };
  if (i.estimatedWaitDays == null) return { ...base, state: 'unknown', why: 'The library has it but gave no wait time' };
  return { ...base, state: 'ok', cost: 0, wait: i.estimatedWaitDays };
}

// Apple lists bundles, summaries and look-alikes next to the real book, so the title and author must both match.
export function matchApple(items, book, today = Date.now()) {
  const titles = [book.title, book.workTitle].filter(Boolean).map(titleKey), names = [...(book.authors || []), book.aka].filter(surname);
  const hit = items.find(i => {
    const t = i.trackName || i.collectionName || '', cost = i.price ?? i.collectionPrice;
    return titles.includes(titleKey(t)) && !/bundle|box(ed)? set|collection|omnibus|\d ?(in|-) ?\d|books \d|summary|study guide|analysis|workbook|sampler|preview|excerpt|\babridged|\d+ of \d+|dramati[sz]|graphic novel|(spanish|french|german|italian|portuguese) edition|edici[oó]n/i.test(t) &&
      names.some(n => { const w = plain(i.artistName).split(' '); return w.includes(surname(n)) && w.some(x => x[0] === plain(n)[0]); }) && i.currency === 'USD' && cost >= 0 && !(Date.parse(i.releaseDate) > today);
  });
  return hit ? { cost: hit.price ?? hit.collectionPrice, url: hit.trackViewUrl || hit.collectionViewUrl } : null;
}

// A store listing gives a title and blurb but no author. Many books share a title, so only trust a name the blurb backs up.
export function authorFrom(blurb, names, guess = true) {
  const text = String(blurb || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const key = ` ${plain(text)} `, known = names.find(n => plain(n).includes(' ') && key.includes(` ${plain(n)} `));
  if (known || !guess) return known || null;
  const word = String.raw`\p{Lu}[\p{L}’'-]+`, first = String.raw`(?:${word}|(?:\p{Lu}\. ?)+)`;
  return text.match(new RegExp(String.raw`\bauthor (?:of [^.]{0,60} )?(${first} ?(?:${first} ?)?${word})`, 'u'))?.[1] || null;
}
// Puts the book you most likely meant first: the exact title, alone or followed by its author.
export function rankHits(list, q) {
  const key = titleKey(q), words = plain(q).split(' '), seen = new Set();
  const score = b => titleKey(b.title) === key ? 2 : titleKey(b.title) && ` ${key} `.includes(` ${titleKey(b.title)} `) && words.includes(surname(b.authors[0] || '')) ? 2 : 0;
  return list.map((b, i) => [b, score(b) - (/^(summary|study guide|analysis|workbook|sparknotes)\b/i.test(b.title) || !b.authors.length ? 3 : 0), i])
    .sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(x => x[0]).filter(b => !seen.has(bookKey(b)) && seen.add(bookKey(b)));
}
// The same book gets the same key whichever catalog answered first, so saved prices stay with it.
export const bookKey = b => `${titleKey(b.title)}|${surname(b.authors?.[0] || '') || ''}`;
export const sameTitle = (a, b) => titleKey(a) === titleKey(b);

// Audible: a credit against the member price.
export function audibleDeal(entry, s) {
  const cash = entry.price, credit = entry.credit ? s.credit : null;
  if (cash == null && credit == null) return null;
  if (cash == null) return { cost: credit, how: 'credit', note: `1 credit, which costs you about ${money(credit)}` };
  if (credit == null) return { cost: cash, how: 'cash', note: `Member price ${money(cash)}` };
  if (cash === credit) return { cost: cash, how: 'cash', note: `The member price and a credit both cost ${money(cash)}, so save the credit` };
  return cash < credit
    ? { cost: cash, how: 'cash', note: `Pay the member price. ${money(cash)} beats a ${money(credit)} credit` }
    : { cost: credit, how: 'credit', note: `Use a credit. ${money(credit)} beats the ${money(cash)} member price` };
}

export const waitLimit = (speed, s) => speed === 'now' ? 0 : speed === 'weeks' ? 14 : Math.round(s.months * 30.5);

function choose(list, s) {
  const best = l => [...l].sort((a, b) => a.cost - b.cost || (a.wait ?? 999) - (b.wait ?? 999))[0];
  const d = best(list.filter(o => o.digital)), p = best(list.filter(o => !o.digital));
  if (!d || !p) return d || p || null;
  return p.cost < d.cost && Math.round((d.cost - p.cost) * 100) >= s.printGap * 100 ? p : d;
}

const NAME = o => o.libby ? `the ${o.format.toLowerCase()} on Libby`
  : o.id === 'audible' ? 'the Audible audiobook' : o.id === 'kindle' ? 'the Kindle ebook'
  : o.format === 'Print' ? 'the print copy at Barnes & Noble' : `the ${o.format.toLowerCase()} from ${o.store}`;
const DO = o => o.libby ? (o.wait ? 'Place a hold on ' : 'Borrow ') + NAME(o) : 'Get ' + NAME(o);

// rows: every option with state 'ok' | 'none' | 'todo' | 'unknown' | 'loading' | 'error'
export function recommend(rows, speed, s) {
  const limit = waitLimit(speed, s);
  const ok = rows.filter(r => r.state === 'ok');
  // A live store price has no arrival time (wait: null), so it only counts when there's no rush.
  const inTime = ok.filter(r => r.wait == null ? speed === 'norush' : r.wait <= limit), late = ok.filter(r => r.wait > limit);
  const todo = rows.filter(r => r.state === 'todo');
  const best = choose(inTime, s), soon = choose(inTime.filter(r => r.wait === 0), s);
  const ask = todo.filter(r => ['audible', 'kindle'].includes(r.id)).map(r => r.id);
  const askNames = ask.map(id => id === 'audible' ? 'Audible' : 'Kindle').join(' and ');
  const lateLibby = late.filter(r => r.libby).sort((a, b) => a.wait - b.wait)[0];
  let lateText = '';
  if (lateLibby) {
    const w = lateLibby.wait, months = `${s.months} ${s.months === 1 ? 'month' : 'months'}`;
    lateText = `Libby’s free ${lateLibby.format.toLowerCase()} is ` + (speed === 'now' ? `about ${span(w)} away.`
      : speed === 'weeks' ? `about ${w < 60 ? w + ' days' : span(w)} away.`
      : `${Math.round(w / 30.4) <= s.months ? `just over ${months}` : `about ${span(w)}`} away, past your limit.`);
  }
  const unreachable = rows.some(r => r.libby && r.state === 'error');
  const shelf = ok.find(r => r.wait == null), offShelf = shelf && !inTime.includes(shelf) ? shelf : null;
  // Don't settle for a print price before an ebook or audiobook price has been checked.
  const early = best && !best.digital && best.src === 'live' && ask.length && !inTime.some(r => r.digital);

  if (!best || early) {
    const release = rows.find(r => r.release)?.release, gone = rows.filter(r => r.libby).every(r => r.state === 'none');
    if (release && !best) return { picks: [], ask: [], release, headline: 'It isn’t out yet', text: '', gap: '' };
    return {
      picks: [], ask, shelf: offShelf, gap: '',
      headline: ask.length ? 'Check a price first' : todo.length ? 'Nothing fits yet' : 'Nothing fits that timing',
      text: [lateText || (unreachable ? 'I couldn’t reach Libby just now.' : gone ? 'No library copy.' : ''),
        early ? `Print is ${money(best.cost)}. ${askNames} might beat it.` : ask.length ? `Tap one and add the price you see.`
          : todo.length ? 'Add a price, or choose a longer wait.' : 'Try a longer wait.'].filter(Boolean).join(' '),
    };
  }

  const two = soon && best.wait !== 0 && soon.cost > best.cost;
  // "Best value" is only a fair claim when it's free or the other ebook and audiobook prices are in.
  const name = best.cost > 0 && ask.length ? 'Cheapest so far' : 'Best value';
  const picks = two ? [{ label: name, o: best }, { label: 'Read it now', o: soon }]
    : [{ label: name, o: best }];
  // One short reason, plus a warning only when something needs your attention.
  const sale = best.how === 'cash' && best.regular > best.cost && Math.round((1 - best.cost / best.regular) * 100);
  const d = !best.digital && choose(inTime.filter(o => o.digital), s);
  const t = [two ? `Waiting saves you ${ask.length ? 'up to ' : ''}${money(soon.cost - best.cost)}.`
    : best.cost === 0 ? (best.wait ? 'Free if you can wait.' : 'Nothing beats free.')
    : d ? `Print is ${money(d.cost - best.cost)} cheaper than ${d.format === 'Ebook' ? 'the ebook' : 'the audiobook'}.`
    : lateText || (sale ? `That’s ${sale}% off.` : !best.digital ? 'It’s the only option so far.' : ask.length ? 'Lowest price I could check.' : 'Lowest price in time.')];
  if (best.cost > s.max) t.push(`It’s over your ${money(s.max)} limit.`);
  else if (two && soon.cost > s.max) t.push(`Reading it now is over your ${money(s.max)} limit.`);
  if (unreachable) t.push('I couldn’t reach Libby, so check there first.');
  const gap = ask.length && !(best.cost === 0 && best.wait === 0) ? 'Not checked:' : '';
  return { picks, headline: DO(best), text: t.join(' '), gap, ask: gap ? ask : [], shelf: best.cost > 0 ? offShelf : null };
}
