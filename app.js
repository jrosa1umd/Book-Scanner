import { DEFAULTS, OPTIONS, money, span, readIsbn, shortTitle, matchLibby, matchApple, authorFrom, sameTitle, bookKey, plain, rankHits, audibleDeal, recommend } from './logic.js';

const LIBRARY = 'maryland'; // Maryland's Digital Library, which Anne Arundel County Public Library belongs to
const ZXING = 'https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.9/dist/';
const ZXING_HASH = 'sha384-4bgR7L4gLLFj4JAqkIitb1UdvY6YljSWi2e40joYsNNWINRFTKQuWvMBMVIeFOgh';

const main = document.getElementById('main');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('bookscan:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bookscan:' + k, JSON.stringify(v)); } catch { /* private browsing: the app still works, it just won't remember */ } },
};
const settings = { ...DEFAULTS, ...store.get('settings', {}) };
const day = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

const SAMPLES = [
  { key: 'sample-1', sample: true, title: 'The Housemaid', authors: ['Freida McFadden'], cover: 14653835, kind: 'Thriller',
    data: { 'libby-ebook': { cost: 0, wait: 14 }, 'libby-audio': { cost: 0, wait: 270 }, audible: { price: 4, regular: 20, credit: true }, kindle: { cost: 9.99, wait: 0 }, 'amazon-paper': { cost: 11, wait: 2 } } },
  { key: 'sample-2', sample: true, title: 'Beach Read', authors: ['Emily Henry'], cover: 9426296, kind: 'Romance',
    data: { 'libby-ebook': { cost: 0, wait: 0 }, 'libby-audio': { cost: 0, wait: 21 }, audible: { price: 13, credit: true }, kindle: { cost: 11.99, wait: 0 }, 'bn-print': { cost: 19, wait: 0 } } },
  { key: 'sample-3', sample: true, title: 'The Silent Patient', authors: ['Alex Michaelides'], cover: 14656934, kind: 'Thriller',
    data: { 'libby-ebook': { cost: 0, wait: 400 }, 'libby-audio': { cost: 0, wait: 240 }, audible: { price: 18.5, credit: true }, kindle: { cost: 14.99, wait: 0 }, 'amazon-paper': { cost: 8.5, wait: 2 }, 'bn-print': { cost: 18.99, wait: 0 } } },
];

let book = null, live = {}, entries = {}, speed = 'norush', editing = null, draft = null, run = 0, opened = null, more = false;
const WEEK = 6048e5, sleep = ms => new Promise(r => setTimeout(r, ms));
const fullDay = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// ---------- Network ----------
// The free book catalog sometimes stalls or drops a request, so ask again after a pause and take the first good answer.
// Gives null only when the source says it has no such thing. Being turned away is a failure, not an answer.
async function getJson(url, tries = [0, 3500, 8000]) {
  const stop = new AbortController();
  const ask = async pause => {
    await sleep(pause);
    const r = await fetch(url, { signal: stop.signal });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  const timer = setTimeout(() => stop.abort(), 20000);
  try { return await Promise.any(tries.map(ask)); } finally { clearTimeout(timer); stop.abort(); }
}
const OL = 'https://openlibrary.org/search.json?';
const FIELDS = 'key,title,author_name,cover_i,first_publish_year,editions,editions.title,editions.cover_i';
const fromOL = (d, isbn) => {
  const e = isbn && d.editions?.docs?.[0];
  return { key: d.key, title: shortTitle(e?.title || d.title), workTitle: d.title, authors: d.author_name || [], cover: e?.cover_i || d.cover_i, year: d.first_publish_year, isbn };
};
// Barnes & Noble's public listing for one ISBN: title, cover, blurb and online price.
const listings = {};
const listing = isbn => listings[isbn] ||= getJson(`https://shop.barnesandnoble.com/products/${isbn}.oembed`).catch(e => { delete listings[isbn]; throw e; });
const shopBook = (v, isbn, author) => ({ key: 'isbn:' + isbn, title: shortTitle(v.title), authors: author ? [author] : [], isbn, coverUrl: v.thumbnail_url?.replace(/^\/\//, 'https://') });
async function byIsbn(isbn) {
  const known = store.get('isbns', {})[isbn];
  const shop = listing(isbn), open = getJson(`${OL}q=isbn:${isbn}&fields=${FIELDS}&limit=1`).then(r => r?.docs[0] ? fromOL(r.docs[0], isbn) : null);
  if (known) { shop.catch(() => {}); open.catch(() => {}); return known; }
  // Quick route, usually under a second: the store's title, plus an author the library lists for that title and the store's blurb names.
  const libbyNames = shop.then(async v => v?.title ? (await libbySearch(shortTitle(v.title))).filter(i => sameTitle(i.title, v.title)).map(i => i.firstCreatorName).filter(Boolean) : []);
  const quick = Promise.all([shop, libbyNames]).then(([v, names]) => {
    const author = v?.title && authorFrom(v.description, names, false);
    if (!author) throw new Error('not sure of the author');
    return shopBook(v, isbn, author);
  });
  // Slower route: Open Library, which knows more editions and always names the author.
  const slow = open.then(b => { if (!b) throw new Error('not listed'); return b; });
  // Looked up early in case Open Library doesn't have this edition.
  const openNames = shop.then(async v => v?.title ? ((await getJson(`${OL}title=${encodeURIComponent(shortTitle(v.title))}&fields=title,author_name&limit=20`))?.docs || []).filter(d => sameTitle(d.title, v.title)).flatMap(d => d.author_name || []) : []);
  openNames.catch(() => {});
  // If the store knows the title, don't hold you up for a stalled catalog.
  const enough = shop.then(v => v?.title ? sleep(7000).then(() => { throw new Error('slow'); }) : new Promise(() => {}), () => new Promise(() => {}));
  try { return await Promise.race([Promise.any([quick, slow]), enough]); } catch { /* neither was sure, so piece it together below */ }

  const soon = p => Promise.race([p, sleep(1500).then(() => { throw new Error('slow'); })]);
  const titled = (await shop.catch(() => null))?.title, wait = titled ? soon : p => p;
  const [v, o, a, b] = await Promise.allSettled([shop, wait(open), wait(openNames), wait(libbyNames)]);
  if (v.value?.title) return shopBook(v.value, isbn, authorFrom(v.value.description, [...(a.value || []), ...(b.value || [])]));
  try {
    const g = (await getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&country=US`, [0]))?.items?.[0]?.volumeInfo;
    if (g?.title) return { key: 'isbn:' + isbn, title: shortTitle(g.title), authors: g.authors || [], isbn, coverUrl: g.imageLinks?.thumbnail?.replace('http:', 'https:') };
  } catch { /* a backup source that is often over its free limit */ }
  if (v.reason || o.reason) throw v.reason || o.reason;
  return null;
}
// Remember which book an ISBN belongs to once you've told the app.
function forget(isbn) { const all = store.get('isbns', {}); delete all[isbn]; store.set('isbns', all); }
function learn(b) { if (b.isbn) store.set('isbns', { ...store.get('isbns', {}), [b.isbn]: b }); }
// The library knows popular books and pen names; Open Library knows nearly everything else.
async function byWords(q) {
  const words = plain(q).split(' ').filter(w => w.length > 2);
  const [lib, open] = await Promise.allSettled([libbySearch(q), getJson(`${OL}q=${encodeURIComponent(q)}&fields=key,title,author_name,cover_i,first_publish_year&limit=15`)]);
  if (lib.reason && open.reason) throw open.reason;
  const mine = (lib.value || []).filter(i => i.firstCreatorName && (i.languages || []).some(l => l.id === 'en') && words.every(w => plain(`${i.title} ${i.firstCreatorName}`).includes(w)))
    .slice(0, 12).map(i => ({ key: 'libby:' + i.id, title: shortTitle(i.title), authors: [i.firstCreatorName], coverUrl: i.covers?.cover150Wide?.href }));
  const list = rankHits([...mine.slice(0, 5), ...(open.value?.docs || []).map(d => fromOL(d)), ...mine.slice(5)], q).slice(0, 8);
  if (!list.length && (lib.reason || open.reason)) throw lib.reason || open.reason;
  return list;
}
const libbySearch = async q => (await getJson(`https://thunder.api.overdrive.com/v2/libraries/${LIBRARY}/media?query=${encodeURIComponent(q)}&mediaTypes=ebook,audiobook&perPage=50`))?.items || [];
const update = (id, k, v) => { if (id !== run) return; live[k] = v; if (view === 'book') renderBook(); };
async function storePrice(isbn) {
  const v = await listing(isbn), o = v?.offers?.[0];
  return o?.price > 0 && o.currency_code === 'USD' && o.in_stock ? { title: v.title, price: o.price } : null;
}
async function checkPrint(id, release) {
  if (!book.isbn) return;
  let next = { state: 'todo' };
  try {
    const p = await storePrice(book.isbn), at = Date.now();
    if (p) next = release ? { state: 'none', release, why: `The ebook isn’t out yet, so this is probably a preorder at ${money(p.price)}`, src: 'live', at }
      : { state: 'ok', cost: p.price, wait: null, src: 'live', at, note: 'Online price for the edition you scanned. A store’s price may differ' };
  } catch { /* the row still offers a link and a place to add the price */ }
  update(id, 'bn-print', next);
}
// Barnes & Noble's ebook has its own ISBN, which the library's listing for the same ebook gives us.
async function checkNook(id, item, release) {
  const isbn = item?.formats?.flatMap(f => f.identifiers || []).find(x => x.type === 'ISBN')?.value, title = book.title;
  let next = { state: 'todo' };
  try {
    const p = isbn && await storePrice(isbn), url = `https://shop.barnesandnoble.com/products/${isbn}`, at = Date.now();
    if (p && sameTitle(p.title, title)) next = release ? { state: 'none', release, why: `It isn’t out yet. The preorder price is ${money(p.price)}`, src: 'live', at, url } : { state: 'ok', cost: p.price, wait: 0, src: 'live', at, url };
  } catch { /* the row still offers a link */ }
  update(id, 'bn-ebook', next);
}
async function checkApple(id, o) {
  const b = book, url = `https://itunes.apple.com/search?country=US&limit=25&media=${o.apple}&term=${encodeURIComponent(`${shortTitle(b.title)} ${b.aka || b.authors[0] || ''}`.trim())}`;
  live[o.id] = { state: 'loading' };
  let next = { state: 'todo', why: 'Apple Books didn’t answer just now' };
  for (const pause of [0, 1500, 3000]) { // Apple turns away some requests when it's busy
    await sleep(pause);
    if (id !== run) return;
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 6000);
    try {
      const r = await fetch(url, { signal: stop.signal });
      if (!r.ok) continue;
      const hit = matchApple((await r.json()).results, b);
      next = hit ? { state: 'ok', ...hit, wait: 0, src: 'live', at: Date.now() } : { state: 'none', why: 'I didn’t find this book on Apple Books', src: 'live', at: Date.now() };
      break;
    } catch { /* try again */ } finally { clearTimeout(timer); }
  }
  update(id, o.id, next);
}
// Some authors use a pen name: Nora Roberts is J. D. Robb. If the library has this title by one of the author's other names, that's the book.
async function penName(b, items) {
  const same = items.filter(i => sameTitle(i.title, b.title));
  if (!same.length || !b.authors.length) return null;
  try {
    const d = (await getJson(`${OL}title=${encodeURIComponent(shortTitle(b.title))}&author=${encodeURIComponent(b.authors[0])}&fields=author_alternative_name&limit=1`, [0, 2500]))?.docs?.[0];
    const names = (d?.author_alternative_name || []).map(plain);
    return same.map(i => i.firstCreatorName).find(n => n && names.includes(plain(n))) || null;
  } catch { return null; }
}
async function checkLibby(id) {
  const b = book;
  let next, items = [];
  try {
    const title = shortTitle(b.title);
    items = await libbySearch(`${title} ${b.aka || b.authors[0] || ''}`);
    const find = t => matchLibby(items, b, t);
    if (!find('ebook') && !find('audiobook')) {
      items = items.concat(await libbySearch(title));
      if (!find('ebook') && !find('audiobook') && (b.aka = await penName(b, items)) && id === run) { saveSpot(); for (const o of OPTIONS) if (o.apple) checkApple(id, o); }
    }
    const at = Date.now();
    next = Object.fromEntries(OPTIONS.filter(o => o.libby).map(o =>
      [o.id, { ...(find(o.libby) || { state: 'none', why: 'Not in the library’s public catalog. Your Libby app may show more' }), src: 'live', at }]));
  } catch {
    const e = { state: 'error', why: 'I couldn’t reach Libby just now' };
    next = { 'libby-ebook': e, 'libby-audio': e };
  }
  if (id !== run) return;
  Object.assign(live, next);
  const ebook = next['libby-ebook'];
  checkNook(id, items.find(i => i.id === ebook.itemId), ebook.release);
  checkPrint(id, ebook.release);
  if (view === 'book') renderBook();
}

// ---------- Moving between screens ----------
let view = 'home';
const screens = { home: renderHome, scan: renderScan, confirm: renderConfirm, results: renderHits, book: renderBook };
const here = () => ({ v: view, book: ['book', 'confirm'].includes(view) ? book : null, hits: view === 'results' ? hits : null, speed });
function go(v, replace) {
  show(v);
  history[replace ? 'replaceState' : 'pushState'](here(), '');
}
function show(v) {
  stopCamera(); look++; finding = false;
  if ((v === 'confirm' || v === 'book') && !book || v === 'results' && !hits.length) v = 'home';
  view = v; editing = null; draft = null; opened = null; more = false;
  screens[v]();
  scrollTo(0, 0); main.focus({ preventScroll: true });
  saveSpot();
}
addEventListener('popstate', e => {
  const s = e.state || {};
  pending = null; note = '';
  if (s.hits) hits = s.hits;
  if (s.book && (!book || s.book.isbn !== book.isbn || bookKey(s.book) !== bookKey(book) || s.book.sample !== book.sample)) { book = s.book; speed = s.speed || 'norush'; loadBook(); }
  show(s.v || 'home');
});
function saveSpot() { try { sessionStorage.setItem('bookscan:spot', JSON.stringify({ view, book, speed })); } catch { /* fine */ } }
function openBook(b, v) {
  book = b; speed = 'norush';
  loadBook(); go(v, view === 'scan');
}
// The print price belongs to the exact edition you scanned; everything else belongs to the book.
const printKey = () => book.isbn ? 'isbn:' + book.isbn : bookKey(book);
function loadBook() {
  const id = ++run, all = store.get('entries', {}); live = {};
  entries = book.sample ? {} : { ...(all[bookKey(book)] || all[book.key]) };
  if (book.isbn) { delete entries['bn-print']; const p = all[printKey()]?.['bn-print']; if (p) entries['bn-print'] = p; }
  if (book.sample) { for (const [k, d] of Object.entries(book.data)) live[k] = { state: 'ok', ...d, src: 'sample' }; return; }
  for (const k of ['libby-ebook', 'libby-audio', 'bn-ebook', ...(book.isbn ? ['bn-print'] : [])]) live[k] = { state: 'loading' };
  checkLibby(id); for (const o of OPTIONS) if (o.apple) checkApple(id, o);
}

// ---------- Home ----------
let hits = [], note = '';
const cover = b => {
  const src = b.coverUrl || (b.cover && `https://covers.openlibrary.org/b/id/${b.cover}-M.jpg`);
  return src ? `<img class="cover" src="${esc(src)}" alt="Cover of ${esc(b.title)}" data-title="${esc(b.title)}">` : `<span class="cover nocover" data-letter="${esc(b.title[0])}">${esc(b.title)}</span>`;
};
main.addEventListener('error', e => { // a missing cover becomes a plain titled one
  if (!e.target.matches?.('img.cover')) return;
  const s = document.createElement('span'); s.className = 'cover nocover'; s.textContent = e.target.dataset.title; s.dataset.letter = s.textContent[0]; e.target.replaceWith(s);
}, true);
const searchBox = () => `<form id="search" class="search" novalidate><label for="q">Type the ISBN, title, or author</label>
  <input id="q" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="off"><button class="btn">Find</button></form>`;
const message = () => `<div role="status" id="note">${note ? `<p class="msg">${esc(note)}</p>` : ''}</div>`;
function say(t) { note = t; const n = document.getElementById('note'); if (n) n.innerHTML = t ? `<p class="msg">${esc(t)}</p>` : ''; }

function renderHome() {
  main.innerHTML = `<div class="stack"><h1>What’s the best way to read it?</h1><p>Scan a book. I’ll check the library first, then compare stores.</p></div>
    <button class="btn go big" id="scan" type="button">Scan a barcode</button>${message()}${searchBox()}
    <section class="stack"><div><h2>No book nearby?</h2><p class="soft">Try a sample. Its prices and waits are made up.</p></div>
    <div><div class="shelf">${SAMPLES.map((b, i) => `<button type="button" data-sample="${i}" aria-label="Try sample: ${esc(b.title)}">${cover(b)}</button>`).join('')}</div>
    <div class="names">${SAMPLES.map(b => `<span><b>Sample</b><br>${b.kind}</span>`).join('')}</div></div></section>
    <p class="small soft">The library is Maryland’s Digital Library, shared by Anne Arundel County. Borrow somewhere else? The store prices still work.</p>`;
}
async function lookup(q) {
  q = q.trim();
  const mine = ++look, from = view; // only the newest search may change the screen
  finding = false;
  if (!q) return say('Type an ISBN, a title, or an author first.');
  const r = readIsbn(q);
  if (r.isbn) return findIsbn(r.isbn);
  if (r.error === 'typo') return say('That ISBN looks a digit off. Check it against the back cover and try again.');
  if (r.error === 'notbook') return say(NOT_BOOK);
  say('Looking…');
  try {
    const list = await byWords(q);
    if (mine !== look) return;
    if (!list.length) return say('I couldn’t find that one. Check the spelling, or try just the title.');
    note = ''; hits = list; go('results', from !== 'home');
  } catch { if (mine === look) say('I couldn’t reach the book catalog. Check your signal and try again.'); }
}
const NOT_BOOK = 'That barcode isn’t a book’s ISBN. Look for one starting with 978. On small paperbacks it’s often inside the front cover.';
let finding = false, look = 0, pending = null; // pending: an ISBN no catalog knew, waiting for you to pick its book
async function findIsbn(isbn) {
  const mine = ++look;
  finding = true; pending = null; say('Found the barcode. Looking up the book…');
  try {
    const b = await byIsbn(isbn);
    if (mine !== look) return;
    if (b) { note = ''; openBook(b, 'confirm'); return; }
    pending = isbn;
    note = `The barcode scanned fine (${isbn}), but none of the catalogs list it yet. Search the title once and I’ll remember it next time.`;
  } catch {
    if (mine !== look) return;
    note = 'I read the barcode, but couldn’t reach the book catalog. Check your signal and try again.';
  }
  finding = false;
  view === 'scan' ? go('home', true) : say(note); // never drop back to another book's page, which would look like a match
}
function renderHits() {
  main.innerHTML = `<h1>${pending ? 'Which one did you scan?' : 'Which one is it?'}</h1><ul class="stack">${hits.map((b, i) => `<li><button class="hit" type="button" data-hit="${i}">${cover(b)}
    <span><b>${esc(b.title)}</b><span class="soft">${esc(b.authors.slice(0, 2).join(', ') || 'Author not listed')}${b.year ? ' · ' + b.year : ''}</span></span></button></li>`).join('')}</ul>
    <p class="soft">Not here? Add the author’s last name and search again.</p>${message()}${searchBox()}`;
}
function renderConfirm() {
  main.innerHTML = `<div class="confirm">${cover(book)}<h1>${esc(book.title)}</h1>${book.authors.length ? `<p>by ${esc(book.authors.join(', '))}</p>` : ''}</div>
    <form class="stack" id="confirm" novalidate>${book.authors.length ? '' : '<label for="author">Who’s the author? It’s on the cover.<input id="author" autocomplete="off"></label><p class="err" role="alert"></p>'}<button class="btn go big" id="yes">Yes, that’s it</button><button class="btn" id="no" type="button">No, try again</button></form>`;
}

function confirmBook(f) {
  const a = f.querySelector('#author');
  if (a) {
    if (!a.value.trim()) { f.querySelector('.err').textContent = 'Add the author so I find the right ebook and audiobook.'; return; }
    book = { ...book, authors: [a.value.trim()] }; learn(book); loadBook();
  }
  go('book', true);
}

// ---------- Scanner ----------
let stream = null, camRun = 0, zxing = null;
function loadScanner() {
  return zxing ||= new Promise((ok, bad) => {
    const s = document.createElement('script');
    Object.assign(s, { src: ZXING + 'iife/reader/index.js', integrity: ZXING_HASH, crossOrigin: 'anonymous', onload: ok, onerror: bad });
    document.head.append(s);
  }).then(async () => {
    await ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => ZXING + 'reader/' + f }, fireImmediately: true });
  }).catch(e => { zxing = null; throw e; });
}
const read = async image => {
  const found = (await ZXingWASM.readBarcodes(image, { formats: ['EAN13', 'UPCA'], tryHarder: true, tryInvert: false, maxNumberOfSymbols: 4 })).filter(r => r.isValid).map(r => r.text);
  return found.map(readIsbn).find(r => r.isbn) || (found.length ? { error: 'notbook' } : null);
};
function stopCamera() { camRun++; stream?.getTracks().forEach(t => t.stop()); stream = null; }
function renderScan() {
  note = '';
  main.innerHTML = `<h1>Scan the barcode</h1><div class="cam"><video playsinline muted autoplay aria-label="Camera view"></video></div>
    <p id="hint">Point at the barcode. No need to get close.</p>${message()}
    <label class="btn file">Take a photo instead<input id="photo" type="file" accept="image/*" capture="environment"></label>${searchBox()}`;
  startCamera();
}
async function startCamera() {
  const id = ++camRun, video = main.querySelector('video');
  const noCam = t => { if (id !== camRun) return; main.querySelector('.cam')?.remove(); document.getElementById('hint')?.remove(); say(t); };
  if (!navigator.mediaDevices?.getUserMedia) return noCam('This browser can’t open the camera here. Take a photo of the barcode, or type the ISBN.');
  const ready = loadScanner(); ready.catch(() => {});
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 2560 }, height: { ideal: 1440 } } });
    if (id !== camRun) return s.getTracks().forEach(t => t.stop());
    stream = s; video.srcObject = s; await video.play().catch(() => {});
  } catch (e) {
    return noCam(e.name === 'NotAllowedError' ? 'The camera is turned off for this site. On iPhone, tap the page menu in Safari’s address bar, open Website Settings, and allow Camera. You can also type the ISBN.'
      : 'I couldn’t open the camera. Take a photo of the barcode, or type the ISBN.');
  }
  try { await ready; } catch { stopCamera(); camRun = id; return noCam('The scanner didn’t load. Check your signal, or type the ISBN.'); }
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true }), began = Date.now();
  let warned = false, others = 0;
  for (let turn = 0; id === camRun; turn++) {
    const W = video.videoWidth, H = video.videoHeight;
    if (W && !finding) {
      // Take turns: the whole view, then the middle in full detail for a small or far-off barcode.
      const part = turn % 2 ? .6 : 1, w = W * part, h = H * part, k = Math.min(1, 1920 / Math.max(w, h));
      canvas.width = w * k; canvas.height = h * k;
      ctx.drawImage(video, (W - w) / 2, (H - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
      const r = await read(ctx.getImageData(0, 0, canvas.width, canvas.height)).catch(() => null);
      if (id !== camRun) return;
      if (r?.isbn) {
        navigator.vibrate?.(60); video.pause();
        main.querySelector('.cam').insertAdjacentHTML('beforeend', '<p style="position:absolute;inset:0;display:grid;place-content:center;text-align:center;background:#17453be0;color:#ffd98a;font:30px/1.3 Young Serif,Georgia,serif">Got it!<br>Finding your book…</p>');
        findIsbn(r.isbn);
      } else if (r) { if (++others === 4) say(NOT_BOOK); } // the ISBN may be the next thing it sees, so don't complain at once
      else if (!warned && Date.now() - began > 10000) { warned = true; say('Still looking. Try more light, or tilt the book to lose the glare.'); }
    }
    await sleep(20);
  }
}
async function readPhoto(file) {
  if (!file) return;
  say('Reading your photo…');
  const from = view;
  try {
    await loadScanner();
    const url = URL.createObjectURL(file), img = new Image(); img.src = url; await img.decode();
    let r = null;
    for (const size of [1600, 2600]) {
      const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = img.naturalWidth * k; c.height = img.naturalHeight * k;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      r = await read(x.getImageData(0, 0, c.width, c.height)); if (r?.isbn) break;
    }
    URL.revokeObjectURL(url);
    if (view !== from) return;
    r?.isbn ? findIsbn(r.isbn) : say(r ? NOT_BOOK : 'I couldn’t see a barcode in that photo. Get closer, or type the ISBN printed under it.');
  } catch { if (view === from) say('I couldn’t read that photo. Try another, or type the ISBN.'); }
}

// ---------- The book ----------
function link(o, r) {
  const q = encodeURIComponent(`${shortTitle(book.title)} ${book.aka || book.authors[0] || ''}`.trim());
  if (o.libby) return r?.itemId ? `https://${LIBRARY}.overdrive.com/media/${r.itemId}` : `https://${LIBRARY}.overdrive.com/search?query=${q}`;
  if (live[o.id]?.url) return live[o.id].url;
  if (o.apple) return `https://books.apple.com/us/search?term=${q}`;
  if (o.id === 'audible') return 'https://www.audible.com/search?keywords=' + q;
  if (o.id === 'kindle') return `https://www.amazon.com/s?k=${q}&i=digital-text`;
  if (o.store === 'Amazon') return `https://www.amazon.com/s?k=${q}%20${o.format.toLowerCase()}&i=stripbooks`;
  if (o.id === 'bn-print' && live[o.id]) return `https://shop.barnesandnoble.com/products/${book.isbn}`;
  return 'https://www.barnesandnoble.com/search?q=' + (o.id === 'bn-print' && book.isbn ? book.isbn : q);
}
function rows() {
  return OPTIONS.map(o => {
    // What you typed wins for a week. After that, a fresh live answer takes over.
    const l = live[o.id], old = entries[o.id] && Date.now() - entries[o.id].at > WEEK;
    const mine = old && l && (l.state === 'loading' || l.src === 'live') ? null : entries[o.id];
    let r = mine ? (mine.none ? { state: 'none', why: 'You marked this as not available' } : { state: 'ok', ...mine }) : l || { state: 'todo' };
    if (o.id === 'audible' && r.state === 'ok') r = { ...r, wait: 0, ...audibleDeal(r, settings) };
    return { ...r, ...o, itemId: l?.itemId, src: mine ? 'mine' : r.src, at: mine ? mine.at : r.at, old: !!mine && old };
  });
}
const tag = r => r.src === 'sample' ? 'sample' : r.src === 'live' ? `live, ${day(r.at)}` : r.src === 'mine' ? `entered by you, ${day(r.at)}` : '';
const waitText = r => r.wait == null ? 'arrival time not listed' : r.wait ? `${r.libby ? 'wait ' : ''}about ${span(r.wait)}` : r.lucky ? 'ready now (Lucky Day copy)' : r.libby ? 'ready now' : r.digital ? 'instant' : 'today';
function costBlock(r) {
  if (r.state === 'ok') return `${r.cost === 0 ? 'Free' : r.how === 'credit' ? '1 credit' : money(r.cost)}<small>${waitText(r)}</small>`;
  return `<small>${r.state === 'loading' ? 'Checking…' : r.release ? 'Not out yet' : r.state === 'none' ? 'Not available' : r.state === 'todo' ? 'See their site' : 'Wait unknown'}</small>`;
}
function form(r) {
  const e = entries[r.id] || {};
  const v = x => x == null ? '' : esc(x);
  if (!entries[r.id] && !r.digital && r.state === 'ok') e.cost = r.cost;
  const f = draft || { price: v(e.price ?? e.cost), regular: v(e.regular), credit: e.credit ?? true, wait: v(e.wait) };
  const num = (id, label, val) => `<label for="${id}">${label}<input id="${id}" name="${id}" inputmode="decimal" autocomplete="off" placeholder="$" value="${esc(val)}"></label>`;
  const waits = r.libby ? [[0, 'Ready now'], [7, '1 week'], [14, '2 weeks'], [28, '4 weeks'], [56, '8 weeks'], [91, '3 months'], [183, '6 months'], [365, 'A year or more']]
    : [[0, 'Today, in the store'], [1, 'Tomorrow'], [2, '2 days'], [4, '4 days'], [7, '1 week'], [14, '2 weeks']];
  const pick = `<label for="wait">${r.libby ? 'Wait shown in Libby' : 'When would you have it?'}<select id="wait" name="wait"><option value="">Choose one</option>${waits.map(([d, t]) => `<option value="${d}"${String(f.wait) === String(d) ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
  const body = r.libby ? pick : r.id === 'audible'
    ? `<div class="row">${num('price', 'Member price', f.price)}${num('regular', 'Regular, if shown', f.regular)}</div><p class="small soft">Enter 0 if it’s included with your membership.</p>
       <label class="check"><input type="checkbox" id="credit" name="credit"${f.credit ? ' checked' : ''}>I can get it with 1 credit</label>`
    : num('price', 'Price you see', f.price) + (r.digital ? '' : pick);
  return `<form data-form="${r.id}" novalidate>${body}<p class="err" id="form-err" role="alert"></p><button class="btn go">Use this</button>
    <div class="row"><button class="link" type="button" data-none="${r.id}">Not available here</button>${entries[r.id] ? `<button class="link" type="button" data-clear="${r.id}">Clear my entry</button>` : ''}<button class="link" type="button" data-cancel>Cancel</button></div></form>`;
}
const openStore = o => o.libby ? 'Open library' : 'Open ' + o.store;
const pickLabel = o => o.libby ? (o.wait ? 'Place a hold' : 'Borrow it') : openStore(o);
function optionRow(r) {
  const open = opened === r.id, mine = entries[r.id], what = r.libby ? 'wait' : 'price';
  const label = mine ? 'Change my entry' : r.state === 'ok' ? `Seeing a different ${what}?` : `Add the ${what} I see`;
  const say = r.state === 'ok' ? r.note : r.release ? `${r.why}. It comes out ${fullDay(r.release)}` : r.why || (r.id === 'audible' && r.state === 'todo' ? `For comparison, a credit costs you about ${money(settings.credit)}` : '');
  return `<div class="opt" id="opt-${r.id}"><button class="line" type="button" id="row-${r.id}" data-row="${r.id}" aria-expanded="${open}"><span><b>${r.format}</b><small>${[r.store, tag(r)].filter(Boolean).map((x, i) => `<i>${i ? '· ' : ''}${x}</i>`).join(' ')}</small></span><span class="cost">${costBlock(r)}</span></button>
    ${open ? `<div class="more">${say ? `<p>${esc(say)}.</p>` : ''}${r.old ? '<p>You added this over a week ago, so check it again.</p>' : ''}${editing === r.id ? form(r) : ''}
      <div class="row"><a class="btn" href="${esc(link(r, r))}" target="_blank" rel="noopener">${openStore(r)}</a>${editing === r.id || book.sample ? '' : `<button class="link" type="button" data-edit="${r.id}">${label}</button>`}</div>
      ${r.state === 'ok' && r.wait == null && editing !== r.id ? `<button class="btn" type="button" data-today="${r.id}">I can get it today</button>` : ''}</div>` : ''}</div>`;
}
function answerCard(all) {
  const waiting = all.filter(r => r.state === 'loading'), rec = recommend(all, speed, settings);
  if (waiting.some(r => r.libby)) return '<h1>Checking your library…</h1><p>It could be free there, so I’m waiting for Libby before I answer.</p>';
  if (waiting.length && !rec.picks.length && !rec.release) return '<h1>Checking stores…</h1><p>This takes a few seconds.</p>';
  const src = { sample: '', live: ', live', mine: ', entered by you' }, old = rec.picks.find(p => p.o.old);
  const text = rec.release ? `It comes out ${fullDay(rec.release)}. If the library is taking holds, you can place one now for free.` : rec.text;
  const libby = all.find(r => r.libby && r.release);
  return `<h1>${esc(rec.headline)}</h1><p>${esc(text)}${old ? ` You added that ${old.o.libby ? 'wait' : 'price'} on ${day(old.o.at)}, so check it again.` : ''}</p>
    ${rec.picks.length ? `<div class="picks">${rec.picks.map(p => `<div class="pick"><span>${p.label}</span><b>${p.o.cost === 0 ? 'Free' : p.o.how === 'credit' ? '1 credit' : money(p.o.cost)}</b><span>${p.o.store} ${p.o.format.toLowerCase()}, ${waitText(p.o)}${src[p.o.src]}</span></div>`).join('')}</div>
    <div class="acts">${rec.picks.map((p, i) => `<a class="btn${i ? ' two' : ''}" href="${esc(link(p.o, p.o))}" target="_blank" rel="noopener">${pickLabel(p.o)}</a>`).join('')}</div>` : ''}
    ${rec.release && libby ? `<a class="btn" href="${esc(link(libby, libby))}" target="_blank" rel="noopener">Open library</a>` : ''}
    ${waiting.length ? '<p class="small">Still checking a few stores…</p>' : rec.gap ? `<p class="small">${esc(rec.gap)} ${rec.ask.map(k => `<button class="link" type="button" data-jump="${k}">${k === 'audible' ? 'Audible' : 'Kindle'}</button>`).join(' or ')}</p>` : ''}
    ${!rec.picks.length && rec.ask.length ? `<div class="acts">${rec.ask.map(k => `<button class="btn two" type="button" data-jump="${k}">Check ${k === 'audible' ? 'Audible' : 'Kindle'}</button>`).join('')}</div>` : ''}
    ${rec.shelf ? `<p class="small">Barnes & Noble lists print at ${money(rec.shelf.cost)} online. Is it in front of you?</p><button class="btn two" type="button" data-today="${rec.shelf.id}">I can get it today</button>` : ''}`;
}
function renderBook() {
  if (editing && main.querySelector('form[data-form]')) keepDraft();
  const focus = document.activeElement?.id, all = rows();
  const known = all.filter(r => r.state !== 'todo'), rest = all.filter(r => r.state === 'todo');
  const who = book.aka ? `${book.aka} (${book.authors[0]})` : book.authors.join(', ');
  main.innerHTML = `${book.sample ? '<div class="msg slim"><span><b>Sample.</b> Prices are made up.</span><button class="link" id="real" type="button">See real prices</button></div>' : ''}
    <div class="bookhead">${cover(book)}<div><h2>${esc(book.title)}</h2><p class="soft">${esc(who)}</p></div></div>
    <fieldset class="speed"><legend>How soon do you want it?</legend><div>${[['now', 'Right now'], ['weeks', '2 weeks'], ['norush', 'No rush']].map(([k, t]) => `<button type="button" id="sp-${k}" data-speed="${k}" aria-pressed="${k === speed}">${t}</button>`).join('')}</div></fieldset>
    <section class="answer" aria-live="polite">${answerCard(all)}</section>
    <button class="btn" id="scan" type="button">Scan another book</button>
    <section class="stack"><div><h2>Prices and waits</h2><p class="soft small">Tap one to open it or change it.</p></div><div class="list">${known.map(optionRow).join('')}</div>
    ${rest.length ? `<button class="btn" type="button" id="more" aria-expanded="${more}">${more ? 'Hide' : 'Show'} ${rest.length} without a live price</button>${more ? `<div class="list">${rest.map(optionRow).join('')}</div>` : ''}` : ''}
    <p class="small soft">Libby waits are for Maryland’s Digital Library, which Anne Arundel shares. If your Libby app shows a different wait, add that one.</p></section>`;
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
}
function keepDraft() {
  const d = new FormData(main.querySelector('form[data-form]'));
  draft = { price: d.get('price') || '', regular: d.get('regular') || '', credit: d.has('credit'), wait: d.get('wait') || '' };
}
function edit(id, jump) {
  editing = id; draft = null; main.querySelector('form[data-form]')?.remove();
  if (id) { opened = id; more ||= rows().find(r => r.id === id).state === 'todo'; }
  const was = opened; renderBook();
  if (jump) document.getElementById('opt-' + id).scrollIntoView({ block: 'start' });
  (id ? main.querySelector('form[data-form] input, form[data-form] select') : document.getElementById('row-' + was))?.focus({ preventScroll: !!jump });
}
function saveEntry(id, e) {
  if (e) entries[id] = { ...e, at: Date.now() }; else delete entries[id];
  const all = store.get('entries', {}), { 'bn-print': print, ...rest } = entries;
  all[bookKey(book)] = book.isbn ? rest : entries;
  if (book.isbn) { if (print) all[printKey()] = { 'bn-print': print }; else delete all[printKey()]; }
  store.set('entries', all);
  editing = null; draft = null; main.querySelector('form[data-form]')?.remove(); renderBook();
  main.querySelector('.answer').scrollIntoView({ block: 'center' });
}
// Points at the box that needs fixing and says why.
function flag(form, field, text) {
  form.querySelectorAll('[aria-invalid]').forEach(x => { x.removeAttribute('aria-invalid'); x.removeAttribute('aria-describedby'); });
  const err = form.querySelector('.err'), x = form.querySelector(`[name="${field}"]`);
  err.textContent = text;
  x.setAttribute('aria-invalid', 'true'); x.setAttribute('aria-describedby', err.id); x.focus();
}
const price = t => { const s = String(t || '').replace(/[$\s]/g, '').replace(/^(\d+),(\d\d)$/, '$1.$2'); return s === '' ? null : /^\d{1,3}(\.\d{1,2})?$|^\.\d{1,2}$/.test(s) ? +s : NaN; };
function submitEntry(f) {
  const id = f.dataset.form, o = OPTIONS.find(x => x.id === id), d = new FormData(f);
  const bad = (field, t) => flag(f, field, t);
  const p = price(d.get('price')), reg = price(d.get('regular')), w = d.get('wait');
  if (Number.isNaN(p) || Number.isNaN(reg)) return bad(Number.isNaN(p) ? 'price' : 'regular', 'Enter the price as a number, like 9.99.');
  if (id === 'audible') {
    if (p == null && !d.has('credit')) return bad('price', 'Enter the member price, or tick the credit box.');
    return saveEntry(id, { price: p, regular: reg, credit: d.has('credit') });
  }
  if (!o.libby && p == null) return bad('price', 'Enter the price you see.');
  if (!o.digital || o.libby) { if (!w) return bad('wait', o.libby ? 'Choose the wait you see.' : 'Choose when you’d have it.'); }
  saveEntry(id, { cost: o.libby ? 0 : p, wait: o.libby || !o.digital ? +w : 0 });
}

// ---------- Settings ----------
const dlg = document.getElementById('settings'), sf = document.getElementById('set-form');
document.getElementById('open-settings').onclick = () => {
  const n = (k, t) => `<label for="s-${k}" data-name="${t}">${t}<input id="s-${k}" name="${k}" inputmode="decimal" autocomplete="off" value="${settings[k]}"></label>`;
  sf.innerHTML = `<div class="stack"><h2 id="set-title">Settings</h2>${n('credit', 'What an Audible credit costs me ($)')}${n('max', 'Most I like to spend on a book ($)')}${n('months', 'Longest “No rush” wait (months)')}${n('printGap', 'Suggest print if it’s cheaper by ($)')}
    <p class="err" id="set-err" role="alert"></p><div class="row foot"><button class="btn" type="button" id="set-cancel">Cancel</button><button class="btn go" value="save">Save</button></div></div>`;
  document.getElementById('set-cancel').onclick = () => dlg.close();
  dlg.showModal();
};
sf.onsubmit = e => {
  e.preventDefault();
  const v = Object.fromEntries([...new FormData(sf)].map(([k, x]) => [k, price(x)]));
  const bad = Object.keys(v).find(k => v[k] == null || Number.isNaN(v[k]));
  if (bad) return flag(sf, bad, `“${sf.querySelector(`[for=s-${bad}]`).dataset.name}” needs a number, like ${DEFAULTS[bad]}.`);
  Object.assign(settings, v); store.set('settings', settings); dlg.close();
  if (view === 'book') renderBook();
};

// ---------- Taps ----------
document.getElementById('home').onclick = () => { note = ''; pending = null; go('home'); };
main.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'search') { document.activeElement?.blur(); lookup(e.target.querySelector('#q').value); } else if (e.target.id === 'confirm') confirmBook(e.target); else if (e.target.dataset.form) submitEntry(e.target);
});
main.addEventListener('change', e => { if (e.target.id === 'photo') readPhoto(e.target.files[0]); });
main.addEventListener('click', e => {
  const t = e.target.closest('button,a'); if (!t) return;
  const d = t.dataset;
  if (t.id === 'scan') { pending = null; go('scan', view === 'scan'); }
  else if (t.id === 'more') { more = !more; renderBook(); }
  else if (d.row) { opened = opened === d.row ? null : d.row; if (editing) { editing = null; draft = null; main.querySelector('form[data-form]')?.remove(); } renderBook(); }
  else if (t.id === 'no') { if (book.isbn) forget(book.isbn); note = ''; go('home', true); }
  else if (t.id === 'real') { speed = 'norush'; const s = book; note = ''; go('home', true); lookup(`${s.title} ${s.authors[0]}`); }
  else if (d.sample) { pending = null; openBook(SAMPLES[d.sample], 'book'); }
  else if (d.hit) { const b = pending ? { ...hits[d.hit], isbn: pending } : hits[d.hit]; if (pending) learn(b); pending = null; openBook(b, 'book'); }
  else if (d.speed) { speed = d.speed; renderBook(); saveSpot(); history.replaceState(here(), ''); }
  else if (d.edit) edit(d.edit);
  else if (d.jump) edit(d.jump, true);
  else if (d.today) saveEntry(d.today, { cost: live[d.today].cost, wait: 0 });
  else if (d.none) saveEntry(d.none, { none: true });
  else if (d.clear) saveEntry(d.clear, null);
  else if ('cancel' in d) edit(null);
});
document.addEventListener('visibilitychange', () => {
  if (view !== 'scan') return;
  if (document.hidden) stopCamera(); else if (!stream && main.querySelector('.cam')) startCamera();
});

// Phones may reload the page while you're in a store's app, so pick up where you left off.
let spot = null; try { spot = JSON.parse(sessionStorage.getItem('bookscan:spot')); } catch { /* fine */ }
if (spot?.book && ['book', 'confirm'].includes(spot.view)) { book = spot.book; loadBook(); speed = spot.speed || 'norush'; go(spot.view, true); } else go('home', true);
setTimeout(() => loadScanner().catch(() => {}), 200); // have the barcode reader ready before you tap Scan
