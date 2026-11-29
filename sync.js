'use strict';

/*
 * 端末のあいだで注釈を揃える。Google Drive を通す。書き出しと復元もここ。
 *
 * 分割前の app.js の次の節を、順を変えずに集めたものである。
 *
 *   同期：Google の認可 / 同期：Drive の通信先 / 同期：手順 / 同期：入口
 *   書き出しと復元 / ほかの端末にある法令
 *
 * 「同期：運ぶ形と検証」「同期：版」「同期：マージの核」はここに無い。
 * 墓石・版番形・検証・マージは同期だけのものではなく、注釈の保存と改正の
 * 引き継ぎからも呼ばれるので core.js に置いてある。見出しの字面で寄せると、
 * 同期でない機能が同期に依存することになる。
 *
 * トップレベルで組み立てているものは無い。
 *
 * 'use strict' はファイルごとに書く。前のファイルからは引き継がれない。
 */
/* ------------------------------------------------- 同期：Google の認可 */

/*
 * トークンを取る。画面ごと Google へ移り、戻ってくる。
 *
 * なぜポップアップを使わないか。iPhone でホーム画面から起動していると、
 * ポップアップが表示されずに待ち続けることがある。画面遷移なら、その形でも
 * 元の保存領域に戻れることを実機で確かめた。
 *
 * なぜ Google のスクリプトを読まないか。実行時の依存を増やさないため。
 * 読むのは同期のときだけ、とすることもできるが、遷移で足りるなら要らない。
 *
 * トークンはメモリにだけ置く。localStorage には書かない。1時間で切れるので、
 * 切れたら取り直す。往復の途中であることは sessionStorage に印で残す。
 */
const G_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const G_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
/*
 * このアプリの識別子。秘密ではない（ブラウザに出る前提の値）。
 * Google Cloud で作ったもので、drive.appdata のスコープだけを求める。
 */
const G_CLIENT_ID = '866936668538-nclss2rol3u90rs0ujk2rg6a97u7kddc.apps.googleusercontent.com';
const G_STATE = 'roppo.g.state';
const G_RESUME = 'roppo.g.resume';
const G_ACCOUNT = 'roppo.g.account';

let gToken = null;         // { value, expiresAt }

const gRedirect = () => location.origin + location.pathname;

function gAlive() {
  return !!(gToken && gToken.value && gToken.expiresAt > Date.now() + 30000);
}

/** どのアカウントを使うか。複数ログインしていると、指定しないと決まらない。 */
function gAccount() {
  try { return localStorage.getItem(G_ACCOUNT) || ''; } catch (e) { return ''; }
}
function setGAccount(v) {
  try { localStorage.setItem(G_ACCOUNT, String(v || '').trim()); } catch (e) { /* 任意 */ }
}

/** 画面ごと Google へ移る。戻ってきたら resumeAfterAuth が受ける。 */
function gGo(resume, pick) {
  const st = newDeviceId();
  try {
    sessionStorage.setItem(G_STATE, st);
    sessionStorage.setItem(G_RESUME, resume || '');
  } catch (e) { /* 戻ってから state を確かめられないだけ */ }
  /*
   * pick を渡すと、必ずアカウントの選択画面を出す。
   * 端末ごとに違うアカウントに繋がっていると、置き場所（appDataFolder）が
   * 別になり、互いのファイルが見えない。実際にそうなった。選び直せる道が要る。
   */
  location.href = G_AUTH
    + '?client_id=' + encodeURIComponent(G_CLIENT_ID)
    + '&redirect_uri=' + encodeURIComponent(gRedirect())
    + '&response_type=token'
    + '&scope=' + encodeURIComponent(G_SCOPE)
    + '&state=' + encodeURIComponent(st)
    + '&include_granted_scopes=true'
    + (pick ? '&prompt=select_account' : '')
    + (!pick && gAccount() ? '&login_hint=' + encodeURIComponent(gAccount()) : '');
}

/*
 * 戻ってきたところ。起動のいちばん早いところで呼ぶ。
 * フラグメントは読んだらすぐ消す。履歴やログにトークンを残さない。
 */
function takeAuthFragment() {
  const frag = location.hash || '';
  if (!/[#&](access_token|error)=/.test(frag)) return null;
  const q = new URLSearchParams(frag.replace(/^#/, ''));
  try { history.replaceState(null, '', location.pathname + location.search); }
  catch (e) { /* 消せなくても読み込みは進む */ }

  let want = '';
  try { want = sessionStorage.getItem(G_STATE) || ''; } catch (e) { /* 下で弾く */ }
  try { sessionStorage.removeItem(G_STATE); } catch (e) { /* 任意 */ }

  const err = q.get('error');
  if (err) return { ok: false, why: err };
  // 送った印と一致しない返事は受け取らない（すり替え対策）
  if (!want || q.get('state') !== want) return { ok: false, why: 'state が合わない' };

  const tok = q.get('access_token');
  const sec = Number(q.get('expires_in') || 0);
  if (!tok) return { ok: false, why: 'トークンが来なかった' };
  gToken = { value: tok, expiresAt: Date.now() + Math.max(60, sec) * 1000 };
  return { ok: true, why: '' };
}

/** 同期の途中で飛んだのか。戻ってきたときに見る。 */
function takeResume() {
  let v = '';
  try { v = sessionStorage.getItem(G_RESUME) || ''; } catch (e) { /* 無ければ空 */ }
  try { sessionStorage.removeItem(G_RESUME); } catch (e) { /* 任意 */ }
  return v;
}


/* ------------------------------------------------- 同期：Drive の通信先 */

/*
 * Drive の appDataFolder に置く。アプリ専用の隠し場所で、Drive の画面には
 * 出ない。ほかのファイルには一切触らない（スコープが drive.appdata だけ）。
 *
 * ファイル名に発行元と世代を入れる。一覧だけで「どの端末の何世代目か」が
 * 分かるので、中身を読まずに済む。
 *
 *   roppo-<writerId>-<generation>.json
 *
 * 名前は一意ではない（同じ名前のものが作れてしまう）ので、名前だけを頼りに
 * しない。中身にも writerId と generation を入れてあり、読んだ方を正とする。
 */
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const SNAP_RE = /^roppo-([A-Za-z0-9_-]+)-(\d+)\.json$/;

function driveRemote() {
  const auth = () => {
    if (!gAlive()) throw new Error('認可が切れています');
    return { Authorization: 'Bearer ' + gToken.value };
  };
  const check = async r => {
    if (r.ok) return r;
    let msg = 'HTTP ' + r.status;
    try {
      const d = await r.json();
      if (d && d.error && d.error.message) msg = d.error.message;
    } catch (e) { /* 本文が読めないときは番号だけ */ }
    if (r.status === 401 || r.status === 403) gToken = null;   // 取り直させる
    throw new Error(msg);
  };

  return {
    /*
     * 置いてあるものの一覧。
     * ページが短いことを終わりの合図にしない。nextPageToken を最後まで辿る。
     */
    async listSnapshots() {
      const out = [];
      let page = '';
      for (let i = 0; i < 50; i++) {        // 念のための上限
        const u = DRIVE_API + '?spaces=appDataFolder&pageSize=100'
          + '&fields=nextPageToken,files(id,name,modifiedTime)'
          + (page ? '&pageToken=' + encodeURIComponent(page) : '');
        const r = await check(await fetch(u, { headers: auth() }));
        const d = await r.json();
        for (const f of (d.files || [])) {
          const m = SNAP_RE.exec(f.name || '');
          if (!m) continue;
          out.push({ id: f.id, name: f.name, writerId: m[1],
            generation: Number(m[2]), modifiedTime: f.modifiedTime });
        }
        page = d.nextPageToken || '';
        if (!page) break;
      }
      return out;
    },

    async readSnapshot(id) {
      const r = await check(await fetch(
        DRIVE_API + '/' + encodeURIComponent(id) + '?alt=media', { headers: auth() }));
      const text = await r.text();
      try { return JSON.parse(text); }
      catch (e) { throw new Error('JSON として読めません'); }
    },

    /*
     * 新しいファイルとして置く。既にあるものは書き換えない。
     * 途中で失敗しても、前の世代がそのまま残る。
     */
    async createSnapshot(snap) {
      const name = 'roppo-' + snap.writerId + '-' + snap.generation + '.json';
      const bound = 'b' + newDeviceId();
      const meta = { name, parents: ['appDataFolder'], mimeType: 'application/json' };
      const body = '--' + bound + '\r\n'
        + 'Content-Type: application/json; charset=UTF-8\r\n\r\n'
        + JSON.stringify(meta) + '\r\n'
        + '--' + bound + '\r\n'
        + 'Content-Type: application/json; charset=UTF-8\r\n\r\n'
        + JSON.stringify(snap) + '\r\n'
        + '--' + bound + '--';
      const r = await check(await fetch(
        DRIVE_UPLOAD + '?uploadType=multipart&fields=id,name',
        { method: 'POST',
          headers: { ...auth(), 'Content-Type': 'multipart/related; boundary=' + bound },
          body }));
      return await r.json();
    },

    /*
     * 古い世代を片付ける。自分の最新2つだけ残す。他の端末のものは触らない。
     *
     * 発行元の名前が空のもの（roppo--3.json）も片付ける。端末IDを読む前に
     * 同期が走っていた頃の置き土産で、誰のものとも読めず、残しても使えない。
     * 中身は手元のDBにあるものと同じなので、消して失うものはない。
     */
    async sweep(writerId, keep) {
      const list = await this.listSnapshots();
      const mine = list.filter(f => f.writerId === writerId)
        .sort((a, b) => b.generation - a.generation);
      const drop = mine.slice(Math.max(1, keep || 2));

      try {
        const r = await fetch(DRIVE_API
          + '?spaces=appDataFolder&pageSize=100&fields=files(id,name)',
          { headers: auth() });
        if (r.ok) {
          const d = await r.json();
          for (const f of (d.files || [])) {
            if (/^roppo--\d+\.json$/.test(f.name || '')) drop.push({ id: f.id, name: f.name });
          }
        }
      } catch (e) { /* 片付けられなくても害はない */ }
      for (const f of drop) {
        try {
          await fetch(DRIVE_API + '/' + encodeURIComponent(f.id),
            { method: 'DELETE', headers: auth() });
        } catch (e) { /* 消せなくても害はない。次に片付く */ }
      }
      return drop.length;
    },
  };
}

/* ----------------------------------------------------- 同期：手順 */

/*
 * 同期の段取り。通信先（remote）は外から渡す。
 *
 * remote は3つだけ持つ。Drive でも、試験の偽物でも、同じ形にする。
 *   listSnapshots()        置いてあるものの一覧（{id, writerId, generation}）
 *   readSnapshot(id)       中身を1つ読む
 *   createSnapshot(snap)   新しく1つ置く（既にあるものは書き換えない）
 *
 * 段取り
 *   1. 書きかけを確定する。保存できていないなら進まない
 *   2. 一覧を取り、他の端末のものを最後まで読んで検める
 *   3. その時点のDBを読み直してマージし、一度のトランザクションで反映する
 *   4. 自分の塊を作り、世代番号を1つ進めて置く
 *   5. 置けたら、その世代を確認済みにする
 *
 * 通信をトランザクションの中で待たない。取得と検証は先に済ませる。
 * DBに入れてから置くのに失敗しても、同じ状態からやり直せる。
 */
async function syncOnce(remote, opts) {
  const o = opts || {};
  const say = o.onStep || (() => {});
  const out = { ok: false, why: '', read: 0, skipped: [], conflicts: 0,
    published: false, otherDatasets: [] };

  /*
   * 端末の名前が無いまま進まない。名前は版の項目名にもファイル名にもなるので、
   * 空だと誰の編集か分からなくなり、置いたものも読めなくなる。
   */
  if (!deviceId) { out.why = '端末の準備ができていません'; return out; }

  // 1. 書きかけを確定する
  await flushSave();
  if (!savesAreClean()) {
    out.why = '保存できていないものが ' + unsavedCount() + '件あります';
    return out;
  }
  say('置いてあるものを調べる');

  // 2. 一覧を取り、他の端末のものを読む
  let list;
  try { list = await remote.listSnapshots(); }
  catch (e) { out.why = '一覧を取れません: ' + (e && e.message ? e.message : e); return out; }
  if (!Array.isArray(list)) { out.why = '一覧の形が違います'; return out; }

  // 端末ごとに、いちばん新しい世代だけ読む
  const newest = new Map();
  for (const f of list) {
    if (!f || typeof f.writerId !== 'string') continue;
    if (f.writerId === deviceId) continue;          // 自分のものは読まない
    const cur = newest.get(f.writerId);
    if (!cur || Number(f.generation || 0) > Number(cur.generation || 0)) newest.set(f.writerId, f);
  }

  /*
   * まず全部読んで検める。かたまりの印を決めるのは、読んでからである。
   * 先に自分で印を作ってしまうと、置いてあるものと食い違って合流できない。
   */
  const all = [];
  for (const f of newest.values()) {
    let raw;
    try { raw = await remote.readSnapshot(f.id); }
    catch (e) {
      // 読めないものがあったら止める。空として扱うと、こちらの墓石が相手を消す
      out.why = '読めないものがあります（' + f.writerId + '）: '
        + (e && e.message ? e.message : e);
      return out;
    }
    const v = validateSnapshot(raw);
    if (!v.ok) { out.why = '中身が読めません（' + f.writerId + '）: ' + v.why; return out; }
    /*
     * 置かれた時刻を持ち回す。
     *
     * 下の目録（LAW_INV_KEY）に Date.now() を入れていたので、覚えた時刻が
     * 並ぶだけで、どの書き手が古いのか見分けられなかった。実際に、引退した
     * 端末が「自分はこれを持っている」と言い続けているのを見分けるのに、
     * 世代の数字しか手がかりが無かった。
     *
     * ファイルの時刻はここまで来ている（listSnapshots が返している）のに、
     * 捨てていた。中身には入れず、こちらで添える（相手が名乗る値ではなく、
     * Drive が記録した値を使う）。
     */
    all.push(Object.assign(v.snapshot, { placedAt: f.modifiedTime || '' }));
  }

  const ds = await adoptDatasetId(all);
  if (!ds.id) { out.why = ds.why || 'かたまりの印を決められません'; return out; }
  const datasetId = ds.id;

  const incoming = [];
  for (const s of all) {
    /*
     * かたまりの印が無いものは混ぜない。
     *
     * 印が空だと「別のかたまり」の判定をすり抜けて、そのまま取り込まれる。
     * どこの誰のものか分からないものを、黙って自分の注釈に混ぜてはいけない。
     */
    if (!s.datasetId) { out.skipped.push(s.writerId + '（かたまりの印が無い）'); continue; }
    if (s.datasetId !== datasetId) {
      out.skipped.push(s.writerId);                  // 別のかたまり。混ぜない
      // どのかたまりを飛ばしたかは持ち帰る。合流するかどうかは利用者が決める
      if (!out.otherDatasets.includes(s.datasetId)) out.otherDatasets.push(s.datasetId);
      continue;
    }
    incoming.push(s);
    out.read++;
  }
  say(out.read + '件を読んだ');

  /*
   * 3. いまのDBを読み直してマージする
   *
   * 読んでから書き戻すまでに保存が挟まると、その編集を古い値で潰す。通信は
   * もう終わっているので、ここは一息で済ませられる。読む前と突き合わせ後で
   * 書き込み回数が変わっていないことを確かめ、変わっていたら読み直す。
   * 突き合わせから applyBulk までは await を挟まない（挟むと同じ隙間ができる）。
   */
  let merged = null;
  for (let tries = 0; tries < 3 && !merged; tries++) {
    await flushSave();
    const before = localWrites;
    const notes = await store.allNotes();
    const ranges = await store.allRanges();
    /*
     * **行列に入っただけの保存も「書かれた」と見る。**
     *
     * localWrites は store.putNote を呼んだときに増えるので、行列で
     * getNote を待っている保存は捕まらない。そのまま進むと、applyBulk が
     * 取り込んだ内容を、その保存が古い読み値で上書きする（Codex の指摘3）。
     * savesArePending は running を見るので、投入の時点で捕まる。
     *
     * 空振りしても害はない。3回まで読み直し、諦めたら「編集中のため
     * 取り込めませんでした」と言う。**取り込めないより、黙って消える方が悪い。**
     */
    if (localWrites !== before || savesArePending()) continue;
    const mine = buildSnapshot({
      notes, ranges, order: lawOrderRec,
      datasetId, writerId: deviceId, generation: 0,
    });
    let m = mine.records;
    for (const s of incoming) m = mergeSnapshots({ records: m }, s);
    merged = m;
  }
  if (!merged) {
    out.why = '編集中のため取り込めませんでした。少し待ってからもう一度どうぞ';
    return out;
  }
  out.conflicts = merged.notes.filter(hasConflict).length
    + merged.ranges.filter(hasConflict).length;

  try {
    await store.applyBulk({
      notes: merged.notes,
      ranges: merged.ranges,
      lawOrder: merged.lawOrder.ids,
      meta: { [LAW_ORDER_KEY]: merged.lawOrder },
    });
  } catch (e) {
    out.why = '取り込めません（何も変えていません）: ' + (e && e.message ? e.message : e);
    return out;
  }
  lawOrderRec = merged.lawOrder;
  lawOrder = merged.lawOrder.ids;
  await loadNotes();
  await loadRanges();
  await refreshLawList();
  /*
   * 開いている編集欄は同期前のオブジェクトを掴んでいる。作り直さないと、
   * 次にそこを編集したときに取り込んだ版や候補を落とす。
   * ただし書きかけを消さないよう、入力中は触らない。
   */
  if (!pendingSave && !pendingRange
    && !(document.activeElement && document.activeElement.closest
      && document.activeElement.closest('#popover'))) {
    renderNotePane();
  }
  say('取り込んだ');

  // 4. 自分の塊を置く
  let gen = 0;
  try {
    const rec = await store.getMeta(GENERATION_KEY);
    gen = Number((rec && rec.value) || 0);
  } catch (e) { /* 0 から */ }
  gen += 1;
  const snap = buildSnapshot({
    notes: merged.notes, ranges: merged.ranges, order: merged.lawOrder,
    // 目録は突き合わせない。置くときに、この端末がいま持っているものを書く
    laws: state.laws,
    datasetId, writerId: deviceId, generation: gen,
  });
  try {
    await remote.createSnapshot(snap);
  } catch (e) {
    // 取り込みは済んでいる。置けなかっただけなので、次に同じ状態から出し直す
    out.why = '取り込みましたが、置けませんでした: ' + (e && e.message ? e.message : e);
    return out;
  }
  /*
   * ほかの端末の目録を覚えておく。
   *
   * 「どの端末に何が入っているか」は、次に同期するまで変わらない。
   * 覚えておけば、通信できないときにも見られる。
   */
  try {
    const inv = {};
    for (const s2 of incoming) {
      if (s2.writerId === deviceId) continue;
      const list = (s2.records && s2.records.laws) || null;
      /*
       * at は「相手が置いた時刻」である。こちらが覚えた時刻ではない。
       *
       * Date.now() を入れていたので、5つの書き手が全部同じ時刻になり、
       * 引退した端末を見分けられなかった。見分けるためにある欄が、
       * 見分けられない値を持っていた。
       */
      if (list) {
        inv[s2.writerId] = {
          at: s2.placedAt ? Date.parse(s2.placedAt) || Date.now() : Date.now(),
          gen: s2.generation,
          laws: list,
        };
      }
    }
    if (Object.keys(inv).length) await store.putMeta(LAW_INV_KEY, inv);
  } catch (e) { /* 覚えられなくても同期は済んでいる */ }

  // 5. 置けた世代だけを確認済みにする
  try {
    await store.putMeta(GENERATION_KEY, gen);
    const seen = {};
    for (const s of incoming) seen[s.writerId] = s.generation;
    await store.putMeta(LAST_SEEN_KEY, seen);
    await store.putMeta(LAST_SYNC_KEY, Date.now());
  } catch (e) { /* 記録できなくても、次の同期でやり直せる */ }

  out.ok = true;
  out.published = true;
  say('置いた（世代 ' + gen + '）');
  return out;
}

/** 同期の結果を一言にする。 */
function syncSummary(r) {
  if (!r.ok) return r.why || '同期できませんでした';
  const parts = ['同期しました'];
  /*
   * 0件でも言う。黙っていると「取り込まれたのか、相手が居ないのか」が
   * 分からない。実際にそこで詰まった。
   */
  parts.push(r.read ? '他の端末 ' + r.read + '件を取り込み' : '他の端末のものは見つかりません');
  if (r.conflicts) parts.push('別々に直したものが ' + r.conflicts + '件（両方残しました）');
  if (r.skipped.length) parts.push('別のかたまり ' + r.skipped.length + '件は混ぜていません');
  return parts.join('　/　');
}


/* ----------------------------------------------------- 同期：入口 */

/*
 * 同期の入口。押したときにトークンが無ければ、画面ごと Google へ移る。
 * 戻ってきたら resumeSync が受けて、そのまま続きをやる。押すのは一度でよい。
 *
 * オフラインでは何も起きないので、そう言う。読むのは今までどおりできる。
 */
let syncing = false;

async function doSync() {
  if (syncing) return;
  if (!navigator.onLine) { toast('通信できません。読むのはこのまま続けられます'); return; }

  if (!gAlive()) {
    // 取りに行く。戻ってきたら resumeSync が続きをやる
    toast('Google に接続します…');
    gGo('sync');
    return;
  }
  await runSync();
}

async function runSync() {
  if (syncing) return;
  syncing = true;
  setSyncState('同期しています…');
  try {
    const r = await syncOnce(driveRemote(), { onStep: s => setSyncState(s) });
    toast(syncSummary(r));
    offerJoin(r.otherDatasets);
    if (r.ok) {
      // 置けたら古い世代を片付ける。失敗しても害はない
      try { await driveRemote().sweep(deviceId, 2); } catch (e) { /* 次に片付く */ }
    }
  } catch (e) {
    toast('同期できませんでした: ' + (e && e.message ? e.message : e));
  } finally {
    syncing = false;
    await showLastSync();
    /*
     * 本文の食い違いを調べ直す。
     *
     * 同期で目録が入れ替わるので、ここで調べないと帯が古い判断で出る。
     * 失敗しても読むのに差し支えないので、黙って諦める（checkStaleBodies
     * の中で捕まえている）。
     */
    const known = await checkStaleBodies();
    const stale = Object.keys(staleBody).length;
    if (stale) {
      toast('本文が他の端末と食い違う法令が ' + stale + '件あります。'
        + '注釈が別の条文に付いて見えることがあります。'
        + '「法令を追加」から、どの版に合わせるかを選んでください');
      /*
       * 開いている面が当たっているなら、開き直して帯を出す。
       *
       * 食い違っているときだけ開き直す。同期のたびに開き直すと、大きな
       * 法令を読んでいる最中に固まる。
       */
      for (const pane of livePanes()) {
        if (pane.current && staleBodyOf(pane.current.lawId)) {
          await openLaw(pane.current.lawId, null, pane.el.scrollTop, pane);
        }
      }
    } else if (known && typeof refreshLawNotices === 'function') {
      /*
       * **食い違いが無くなったときも描き直す。**
       *
       * ここが無かったので、直っても帯が残り続けた。利用者は「押しても
       * 効かない」と読み、実際には効いていた（2026-11-29、実機で）。
       * 本文を作り直すと高いので、切り出した帯だけを描く（view.js の
       * refreshLawNotices）。known が偽なら目録が読めていないので、
       * 何も言わずに前の帯を残す。
       */
      refreshLawNotices();
    }
  }
}

/** 戻ってきたときに呼ぶ。同期の途中で飛んだなら、そのまま続ける。 */
async function resumeSync() {
  const got = takeAuthFragment();
  const resume = takeResume();
  if (!got) return;
  if (!got.ok) {
    toast('Google に接続できませんでした: ' + got.why
      + (got.why === 'access_denied' ? '（許可が必要です）' : ''));
    return;
  }
  if (resume === 'sync') await runSync();
  else if (resume === 'peek') await peekRemote();
  else toast('Google に接続しました');
}

function setSyncState(s) {
  const el = $('#sync-state');
  if (el) el.textContent = s || '';
}

/*
 * 別のかたまりに分かれてしまったときに、合流する。
 *
 * 印は本来、最初の1台が決めて後から来た端末が合わせるものである。しかし
 * 両方が先に自分の印を作ってしまうと、互いを「別のかたまり」として飛ばし合い、
 * いつまでも揃わない。実際にそうなった。
 *
 * どちらに合わせても中身は失われない。合わせた側も、次に置くときは自分の
 * 持っているもの全部を新しい印で出すためである。だから片方を選べばよい。
 * ただし黙って混ぜない。混ぜてはいけないものだった場合に取り返しがつかない。
 */
let joinTarget = '';

function offerJoin(ids) {
  const btn = $('#btn-join');
  if (!btn) return;
  if (!ids || ids.length !== 1) { joinTarget = ''; btn.hidden = true; return; }
  joinTarget = ids[0];
  btn.hidden = false;
  btn.textContent = '相手のかたまりに合流する';
}

async function doJoin() {
  if (!joinTarget) return;
  const mine = await loadDatasetId();
  if (!confirm('この端末のかたまりを、相手のものに合わせます。\n\n'
    + 'いま: ' + (mine || '（無し）') + '\n'
    + 'あと: ' + joinTarget + '\n\n'
    + '中身は失われません。よろしいですか？')) return;
  try { await store.putMeta(DATASET_KEY, joinTarget); }
  catch (e) { toast('印を変えられません: ' + e.message); return; }
  const btn = $('#btn-join');
  if (btn) btn.hidden = true;
  joinTarget = '';
  toast('合流しました。同期します…');
  await runSync();
}

/*
 * ドライブに何が置いてあるかを見る。同期はしない。
 *
 * 取り込み0件のとき、原因が「相手がまだ置いていない」のか「別のアカウントを
 * 見ている」のかが分からなかった。置いてあるものを見せれば切り分けられる。
 */
/*
 * いまどのアカウントに繋がっているかを聞く。
 * drive.appdata のスコープでも、自分が誰かは答えてもらえる。
 * 取れなければ黙って諦める（これが取れなくても同期はできる）。
 */
async function whoAmI() {
  try {
    const r = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)',
      { headers: { Authorization: 'Bearer ' + gToken.value } });
    if (!r.ok) return '';
    const d = await r.json();
    return (d && d.user && (d.user.emailAddress || d.user.displayName)) || '';
  } catch (e) { return ''; }
}

async function peekRemote() {
  if (!navigator.onLine) { toast('通信できません'); return; }
  if (!gAlive()) { toast('Google に接続します…'); gGo('peek'); return; }
  const box = $('#sync-peek');
  if (box) { box.hidden = false; box.textContent = '調べています…'; }
  try {
    const who = await whoAmI();
    const list = await driveRemote().listSnapshots();
    const ds = await loadDatasetId();
    const lines = [];
    lines.push('アプリの版: ' + APP_VERSION);
    if (who) lines.push('繋がっているアカウント: ' + who);
    else lines.push('繋がっているアカウント: （分かりません）');
    lines.push('この端末: ' + (deviceId || '（空！　古い版です）')
      + (ds ? '　かたまり: ' + ds : '　かたまり: まだ無し'));

    /*
     * 名前で絞らずに、置いてあるものを生で見せる。
     *
     * 「置いたはずなのに見えない」とき、置けていないのか、名前の形が合わずに
     * こちらが弾いているのかが分からなかった。生の数と名前を出せば分かる。
     */
    try {
      const r = await fetch('https://www.googleapis.com/drive/v3/files'
        + '?spaces=appDataFolder&pageSize=100&fields=files(id,name,size,modifiedTime)',
        { headers: { Authorization: 'Bearer ' + gToken.value } });
      const d = await r.json();
      const fs2 = (d && d.files) || [];
      lines.push('--- 隠し場所の中身（名前で絞らず） ' + fs2.length + '件 ---');
      for (const f of fs2.slice(0, 20)) {
        lines.push('  ' + f.name + '　' + (f.size || '?') + 'バイト　' + (f.modifiedTime || ''));
      }
      if (!fs2.length) lines.push('  （空。置けていません）');
    } catch (e) {
      lines.push('--- 生の一覧を取れません: ' + (e && e.message ? e.message : e));
    }
    lines.push('--- 同期のファイルとして読めたもの ---');

    if (!list.length) {
      lines.push('置いてあるもの: なし');
      lines.push('（相手がまだ同期していないか、別の Google アカウントを見ています）');
      lines.push('※ 両方の端末で、上のアカウントが同じかを確かめてください');
    } else {
      lines.push('置いてあるもの ' + list.length + '件:');
      /*
       * 書き手ごとに、最新の世代と置いた時刻を出す。
       *
       * 時刻を出していなかったので、引退した端末が混じっていても見分けられ
       * なかった。印（deviceId）は人には読めないが、時刻は読める。
       * 実際に、公開先へ移る前の PC の印が残り続けて、消した規則7本を
       * 「自分は持っている」と言い続けていた。
       */
      const by = new Map();
      for (const f of list) {
        const cur = by.get(f.writerId);
        if (!cur || f.generation > cur.g) {
          by.set(f.writerId, { g: f.generation, t: f.modifiedTime || '' });
        }
      }
      for (const [w, v] of by) {
        const t = v.t ? Date.parse(v.t) : 0;
        const d = t ? Math.floor((Date.now() - t) / 86400000) : -1;
        lines.push('  ' + w + '　最新の世代 ' + v.g
          + (v.t ? '　' + new Date(t).toLocaleString('ja-JP') : '')
          + (d > 0 ? '（' + d + '日前）' : '')
          + (w === deviceId ? '　（この端末）' : ''));
      }
      const stale = [...by].filter(([w, v]) => w !== deviceId && v.t
        && Date.now() - Date.parse(v.t) > 7 * 86400000);
      if (stale.length) {
        lines.push('');
        lines.push('※ 7日以上置き直されていない端末が ' + stale.length + '件あります。');
        lines.push('   使っていない端末や、別の住所で開いていたときの記録が残ると、');
        lines.push('   「ほかの端末にあって、この端末に無い法令」に古いものが出ます。');
      }
      /*
       * 置いてあるものの印を覗いて、別のかたまりが居れば合流を出す。
       * 同期を待たずに気づけるようにする。
       */
      /*
       * 見るのは端末ごとの最新世代だけ。古い世代には合流前の印が残っている
       * ので、全部を見ると「別のかたまりが居る」と言い続けてしまう。
       * 同期の側は元から最新だけを見ている。ここだけ揃っていなかった。
       */
      const others = [];
      for (const [w, g] of by) {
        if (w === deviceId) continue;
        const f = list.find(x => x.writerId === w && x.generation === g);
        if (!f) continue;
        try {
          const s = await driveRemote().readSnapshot(f.id);
          if (s && s.datasetId && s.datasetId !== ds && !others.includes(s.datasetId)) {
            others.push(s.datasetId);
          }
        } catch (e) { /* 読めないものは飛ばす */ }
      }
      if (others.length) {
        lines.push('※ 別のかたまりが ' + others.length + '件あります: ' + others.join('、'));
        lines.push('　 「相手のかたまりに合流する」を押すと揃います');
      }
      offerJoin(others);
    }
    if (box) box.textContent = lines.join('\n');
  } catch (e) {
    if (box) box.textContent = '調べられません: ' + (e && e.message ? e.message : e);
  }
}

/** 「最後に同期: …」を出す。 */
async function showLastSync() {
  const el = $('#sync-state');
  if (!el) return;
  let at = 0;
  try {
    const rec = await store.getMeta(LAST_SYNC_KEY);
    at = Number((rec && rec.value) || 0);
  } catch (e) { /* 出さないだけ */ }
  if (!at) { el.textContent = 'まだ同期していません'; return; }
  const min = Math.floor((Date.now() - at) / 60000);
  el.textContent = '最後に同期: '
    + (min < 1 ? 'たった今' : min < 60 ? min + '分前'
      : min < 60 * 24 ? Math.floor(min / 60) + '時間前'
      : new Date(at).toLocaleString('ja-JP'));
}

/* -------------------------------------------------------- 書き出しと復元 */

const BACKUP_VERSION = 1;

function download(name, text, mime) {
  const blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const stamp = () => new Date().toISOString().slice(0, 10);

/** 全法令（無加工のXML）と全注釈を1ファイルに。これがあれば完全に戻せる。 */
async function exportBackup() {
  /*
   * 書きかけを先に確定させる。
   *
   * メモは500ms遅れて保存される。待たずに書き出すと、いま打った文が
   * 入らないバックアップができる。それを信じて端末を初期化したら失われる。
   */
  await flushSave();
  const laws = await store.allLaws();
  const notes = await store.allNotes();
  const ranges = await store.allRanges();
  const data = {
    format: 'roppo-backup',
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    laws,                 // xml を無加工のまま含む
    notes,                // 条・項・号への注釈
    ranges,               // 文言への注釈
    lawOrder,             // 自分で並べた順。端末を変えても残したい
  };
  // 数えて見せるのは生きているものだけ。墓石はファイルには入るが、数には入れない
  const living = livingOnly(notes).length + livingOnly(ranges).length;
  const tombs = notes.length + ranges.length - living;
  download(`roppo-backup-${stamp()}.json`, JSON.stringify(data), 'application/json');
  toast(`法令 ${laws.length}件 / 注釈 ${living}件 を書き出しました`
    + (tombs ? `（消した印 ${tombs}件も含む）` : '')
    + (unsavedCount() ? `　※保存できなかったものが ${unsavedCount()}件あります` : ''));
}

/**
 * バックアップから復元する。
 * 注釈は updatedAt が新しい方を残す（古い書き出しで上書きしないため）。
 *
 * 全部を検めてから、一度のトランザクションで書く。以前は1件ずつ別々に
 * 書いていたので、途中で失敗すると半分入った状態が残り、どこまで入ったのかも
 * 分からなかった。注釈は取り返せないので「全部入るか、何も入らないか」にする。
 *
 * 版（version）も見る。知らない版は読まない。部分的に読んで書き戻すと、
 * こちらが知らない項目を消してしまう。
 */
async function importBackup(file) {
  // 書きかけを先に確定させる。手元の新しい内容が「無い」と見なされないように
  await flushSave();

  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { toast('JSONとして読めません'); return; }
  if (data.format !== 'roppo-backup') { toast('このアプリのバックアップではありません'); return; }
  const ver = Number(data.version);
  if (!Number.isFinite(ver) || ver < 1) { toast('版が読み取れません'); return; }
  if (ver > BACKUP_VERSION) {
    toast(`新しい版のバックアップです（版${ver}）。このアプリを更新してください`);
    return;
  }

  /*
   * 比較の相手は IndexedDB を読み直したものにする。
   * state.notes は画面用の写しで、別のタブが書いていると古い。
   */
  const curNotes = await store.allNotes();
  const curRanges = await store.allRanges();
  const curLaws = new Map((await store.allLawMeta()).map(l => [l.lawId, l]));

  let keptNewer = 0;

  const laws = [];
  for (const law of data.laws || []) {
    if (!law.lawId || !law.xml) continue;
    /*
     * 法令XMLは時刻で比べる。本文には版を持たせていない（e-Gov から取り直せる
     * ものなので、編集の前後を追う必要がない）。以前は無条件に上書きしていたので、
     * 古いバックアップを読むと取り込み直した本文が古いものに戻っていた。
     * 取り込んだ規則のように取り直せないものだと、それが実害になる。
     */
    const cur = curLaws.get(law.lawId);
    if (cur && (cur.savedAt || 0) > (law.savedAt || 0)) { keptNewer++; continue; }
    laws.push(law);
  }

  /*
   * 注釈はマージの核に任せる。版があれば版で、無ければ時計で前後を決め、
   * 互いを見ずに編集されたものは両方残す（alts）。
   * ここに判定を書かない。同期でも同じ核を通すので、二重に書くと食い違う。
   */
  const notes = mergeLists(curNotes, data.notes || [], r => r.key);
  const ranges = mergeLists(curRanges, data.ranges || [], r => r.id);
  const conflicts = notes.filter(hasConflict).length + ranges.filter(hasConflict).length;

  /*
   * 並び順も版で比べる。バックアップには配列で入っていることがある
   * （版を入れる前の書き出し）ので、その形も受ける。
   */
  const inOrder = Array.isArray(data.lawOrder)
    ? { ids: data.lawOrder, updatedAt: 0, version: {} }
    : (data.lawOrder && Array.isArray(data.lawOrder.ids) ? data.lawOrder : null);
  let orderRec = null;
  if (inOrder && inOrder.ids.length) {
    const m = mergeRecord({ ...lawOrderRec, key: 'lawOrder' },
      { ...inOrder, key: 'lawOrder' });
    if (m && Array.isArray(m.ids) && m.ids.join() !== lawOrderRec.ids.join()) orderRec = m;
  }
  const order = orderRec ? orderRec.ids : null;

  try {
    await store.applyBulk({ laws, notes, ranges, lawOrder: order, local: true });
  } catch (err) {
    toast('復元できませんでした（何も変えていません）: ' + err.message);
    return;
  }

  for (const law of laws) state.indexCache.delete(law.lawId);
  if (orderRec) {
    lawOrderRec = { ids: orderRec.ids, updatedAt: orderRec.updatedAt || 0,
      version: orderRec.version || {} };
    lawOrder = lawOrderRec.ids;
  }
  await loadNotes();
  await loadRanges();
  await refreshLawList();
  if (P().current) await openLaw(P().current.lawId);
  const living = livingOnly(notes).length + livingOnly(ranges).length;
  toast(`法令 ${laws.length}件 / 注釈 ${living}件 を復元`
    + (keptNewer ? `（本文は手元が新しい ${keptNewer}件を残しました）` : '')
    + (conflicts ? `　※別々に直したものが ${conflicts}件あります（両方残しました）` : '')
    + (unsavedCount() ? `　※保存できなかったものが ${unsavedCount()}件あります` : ''));
}

function openExportDialog() {
  $('#dlg-export').showModal();
}

/* ------------------------------------------- ほかの端末にある法令 */

/*
 * ほかの端末が持っていて、この端末に無い法令を挙げる。
 *
 * 法令XMLは同期しない（数MBあるし、e-Gov から取り直せる）。しかし
 * 「どの端末に何が入っているか」を知る手段が無く、端末ごとに目で
 * 突き合わせるのが手作業になっていた。目録だけは同期に載せてあるので、
 * それを突き合わせて出す。
 *
 * ファイルから取り込んだもの（最高裁判所規則など）は e-Gov に無いので、
 * ここからは取り込めない。そう書いて、ファイルの取り込みへ案内する。
 */
async function missingLaws() {
  let inv = {};
  try {
    const rec = await store.getMeta(LAW_INV_KEY);
    inv = (rec && rec.value) || {};
  } catch (e) { return []; }

  const have = new Set(state.laws.map(l => l.lawId));
  const out = new Map();
  for (const [writer, got] of Object.entries(inv)) {
    for (const l of (got && got.laws) || []) {
      if (!l || !l.lawId || have.has(l.lawId)) continue;
      if (!out.has(l.lawId)) out.set(l.lawId, { ...l, writers: [], at: 0 });
      const o = out.get(l.lawId);
      o.writers.push(writer);
      // いちばん新しい記録の時刻を持つ。古い端末だけが持っているものが分かる
      if (got.at && got.at > o.at) o.at = got.at;
    }
  }
  return [...out.values()]
    .sort((a, b) => String(a.lawTitle).localeCompare(String(b.lawTitle), 'ja'));
}

/*
 * 本文が他の端末と食い違っている法令。
 *
 * 目録に載った版IDと、手元の版IDを比べる。
 *
 * **「相手の方が新しいときだけ言う」のはやめた。** 施行日の新旧では
 * 決められないからである（Codex の2回目の指摘4・7）。
 *
 *   ・入れ替えは取り消せる。取り消すと注釈は旧版の住所へ戻るが、相手の
 *     目録には新版が載ったままなので、「相手が新しい」で判断すると
 *     **戻したばかりの注釈を動かさずに本文だけ新版へ戻してしまう**
 *   ・施行日が同じで版IDが違うことがある（theirs <= ours で黙っていた）
 *   ・施行日を持たない記録もある
 *
 * だから新旧を決めず、「版が食い違っている」ことだけを言う。どちらに
 * 合わせるかは人が決める。**こちらの方が新しい場合も言う。** うるさく
 * なるが、黙って「別の条文に付いた注釈」を見続けるより軽い。
 *
 * 持っていない法令はここでは扱わない。それは missingLaws の話である。
 */
async function staleBodies() {
  /*
   * **読めなかったときに空を返さない。**
   *
   * 空配列は「食い違い0件」と見分けが付かない。呼ぶ側はそれを「直った」と
   * 読んで帯を消す。**警告を黙らせる向きの誤りなので、投げて知らせる**
   * （Codex の3回目の指摘2）。
   */
  const invRec = await store.getMeta(LAW_INV_KEY);
  const inv = (invRec && invRec.value) || {};

  const mine = new Map(state.laws.map(l => [l.lawId, l]));
  const out = new Map();
  for (const [writer, got] of Object.entries(inv)) {
    if (writer === deviceId) continue;
    for (const l of (got && got.laws) || []) {
      if (!l || !l.lawId || !l.lawRevisionId) continue;
      const here = mine.get(l.lawId);
      if (!here) continue;
      if ((here.lawRevisionId || '') === l.lawRevisionId) continue;
      const o = out.get(l.lawId)
        || { lawId: l.lawId, lawTitle: here.lawTitle || l.lawTitle || l.lawId,
          ours: here.lawRevisionId || '', oursEnforced: here.enforcementDate || '',
          others: [], at: 0 };
      o.others.push({ writer, rev: l.lawRevisionId,
        enforced: l.enforcementDate || '', at: got.at || 0 });
      if (got.at && got.at > o.at) o.at = got.at;
      out.set(l.lawId, o);
    }
  }
  return [...out.values()]
    .sort((a, b) => String(a.lawTitle).localeCompare(String(b.lawTitle), 'ja'));
}

/*
 * 分かっている食い違い。画面を開いている間だけ覚える。
 *
 * 帯を描くのは showLaw の中で、そこは同期していない関数である。
 * 目録を読み直すわけにいかないので、同期のあとに調べて覚えておく
 * （規則パックの packNewer と同じ運び）。
 */
let staleBody = {};

/*
 * 食い違いの一覧を描いた回数。**遅れて返った問い合わせを捨てるため。**
 * 画面を閉じたあとや描き直したあとに古い応答が届いても、触らせない
 * （Codex の3回目の指摘3）。
 */
let staleToken = 0;

async function checkStaleBodies() {
  try {
    const list = await staleBodies();
    const map = {};
    for (const s of list) map[s.lawId] = s;
    staleBody = map;
    return true;
  } catch (e) {
    /*
     * 分からないときは**前の判定をそのまま保つ。** 空にすると、目録が
     * 読めなかっただけで「食い違いは無い」と言うことになる。
     * 取れたかどうかを返すので、帯を描き直すかは呼ぶ側が決める。
     */
    return false;
  }
}

/** その法令の本文が古いと分かっているか。分かっていなければ null。 */
const staleBodyOf = lawId => staleBody[lawId] || null;

/*
 * 本文だけを取り直す。注釈には触らない。
 *
 * **これが「入れ替え」と違うところである。** 入れ替えは「本文が新しく
 * なるので注釈を動かす」操作だが、こちらは「注釈はもう新しい住所に居る
 * ので本文だけを合わせる」操作である。注釈を動かすと二度動かすことに
 * なり、条が入れ替わる改正では逆へ戻してしまう。
 *
 * 取る版は目録が名乗った版IDで指定する。法令IDで取り直すと、その間に
 * さらに改正されていたら別の本文が来る（Codex の助言）。
 */
async function takeStaleBody(lawId, pick) {
  const before = await store.getLaw(lawId);
  if (!before) throw new Error('法令が見つかりません');
  const xml = await apiFetchLaw(pick.rev);

  /*
   * 取っている間に、このタブ以外がこの法令を書き換えていないか。
   *
   * 通信の待ち時間に別のタブが入れ替え（や取り消し）を終えていると、
   * 取得前のレコードを丸ごと書き戻して **本文と注釈が別の版になる。**
   * swappedAt や keptAs も取得前の値へ巻き戻る（Codex の2回目の
   * 指摘5）。トランザクションの中で検める。
   */
  const next = { ...before, xml,
    lawRevisionId: pick.rev,
    /*
     * 施行日は、分かっているときだけ入れ替える。分からないなら**消す。**
     * 前の版の施行日を残すと、新しい版IDに別の版の施行日が組み合わさる
     * （Codex の2回目の指摘7）。
     */
    importedAt: today(), savedAt: Date.now() };
  if (pick.enforced) next.enforcementDate = pick.enforced;
  else delete next.enforcementDate;

  await store.applyBulk({
    laws: [next],
    local: true,
    expect: { laws: [{ lawId, savedAt: before.savedAt || 0 }] },
  });
  delete staleBody[lawId];
}

/*
 * 候補の文字だけで、どちらへ動くのか分かるか。
 *
 * 文字は施行日しか出していないので、**同じ日の版が2つあると同じ文字になる。**
 * 手元と候補が同日のときだけでなく、**候補どうしが同日のとき**も起きる
 * （手元が 2024-04-01、候補が 2026-10-01 の2版、など）。私は前者しか見て
 * いなかった（Codex の3回目の指摘1）。施行日を持たない候補も区別できない。
 */
function staleLabelsAmbiguous(oursEnforced, picks) {
  const seenDate = new Set();
  const dates = picks.map(o => o.enforced || '');
  if (oursEnforced) dates.push(oursEnforced);
  for (const d of dates) {
    if (!d) return true;
    if (seenDate.has(d)) return true;
    seenDate.add(d);
  }
  return false;
}

/*
 * 並べたものを見分ける短い印。
 *
 * **まず改正法のIDで見分ける。** 版IDは <法令ID>_<施行日>_<改正法> なので、
 * 同じ施行日の版はここだけが違う。「版を選ぶ」の一覧は改正法名を出している
 * のに、ここは施行日しか出していなかった。それが同じ文字のボタンの正体。
 *
 * 改正法で分からないときは版IDの末尾に落とすが、**8文字で足りると決めて
 * かからない。** 末尾が同じ別IDで表示が衝突する（Codex の3回目の指摘）。
 */
function revMarks(revs) {
  const list = [...new Set(revs.map(String))];
  const amend = list.map(r => r.split('_')[2] || '');
  if (amend.every(Boolean) && new Set(amend).size === amend.length) {
    return new Map(list.map((r, i) => [r, '改正法 ' + amend[i]]));
  }
  for (let n = 8; n <= 64; n++) {
    const tails = list.map(r => r.slice(-n));
    if (new Set(tails).size === tails.length) {
      return new Map(list.map((r, i) => [r, '版ID ' + tails[i]]));
    }
  }
  return new Map(list.map(r => [r, '版ID ' + r]));
}

/*
 * 文字で区別が付かないときだけ、e-Gov に「いま効いている版」を聞く。
 *
 * 聞くのは食い違っていて、かつ同じ文字になるときだけなので、ふだんは通信
 * しない。**取れなかったときは札を出さず、そう言う。** 札が無いことを
 * 「現行ではない」の証拠にしない（Codex の3回目の指摘3）。
 */
async function markCurrentPick(s, picksBox, token) {
  const rec = state.laws.find(l => l.lawId === s.lawId);
  if (!rec || lawOrigin(rec) !== 'egov') return;
  let cur = null;
  try { cur = await apiCurrentRevision(s.lawId); } catch (e) { cur = null; }
  if (token !== staleToken || !picksBox.isConnected) return;
  const say = text => {
    const p = document.createElement('div');
    p.className = 'hint';
    p.textContent = text;
    picksBox.appendChild(p);
  };
  if (!cur || !cur.law_revision_id) {
    say('どれがいま効いている版かは確かめられませんでした。'
      + '通信できるときに、もう一度開いてください');
    return;
  }
  for (const b of picksBox.querySelectorAll('button[data-rev]')) {
    const now = b.dataset.rev === cur.law_revision_id;
    b.textContent = (now ? 'いま効いている版　' : 'いまは効いていない版　')
      + b.dataset.base + 'に合わせる';
  }
  if (s.ours && s.ours === cur.law_revision_id) {
    say('この端末の版が、いま効いている版です');
  }
}

async function renderStale() {
  const token = ++staleToken;
  const box = $('#stale-box');
  const list = $('#stale-list');
  if (!box || !list) return;
  let miss;
  try {
    miss = await staleBodies();
  } catch (e) {
    return;          // 読めなかったときは、いまの表示をそのまま残す
  }
  box.hidden = !miss.length;
  if (!miss.length) return;

  $('#stale-count').textContent = miss.length + '件';
  list.innerHTML = '';
  for (const s of miss) {
    /*
     * 候補は端末ごとに出す。
     *
     * どちらが正しいかはアプリには決められない（入れ替えは取り消せるので、
     * 施行日の新しい方が正しいとは言えない）。相手ごとに「この版に合わせる」
     * を並べて、人に選ばせる（Codex の2回目の指摘4）。
     */
    const seen = new Map();
    for (const o of s.others) if (o.rev && !seen.has(o.rev)) seen.set(o.rev, o);
    const picks = [...seen.values()];
    /*
     * 文字だけで、どちらへ動くのか分かるか。分からないなら印を併記する。
     * **手元の方にも併記する。** 片方だけに出しても見比べられない。
     */
    const marks = staleLabelsAmbiguous(s.oursEnforced || '', picks)
      ? revMarks([...picks.map(o => o.rev), s.ours].filter(Boolean))
      : null;
    const markOf = rev => (marks && marks.get(String(rev))) || '';
    const d = document.createElement('div');
    d.className = 'r';
    const myMark = markOf(s.ours);
    const mine = s.oursEnforced
      ? s.oursEnforced + ' 施行の版' + (myMark ? '（' + myMark + '）' : '')
      : s.ours ? '版ID ' + String(s.ours).slice(-8) : '版の記録なし';
    d.innerHTML = `<div class="info"><div class="name">${esc(s.lawTitle)}</div>`
      + `<div class="sub">${esc('この端末は ' + mine + invAge(s.at))}</div></div>`;
    const box = document.createElement('div');
    box.className = 'stale-picks';
    for (const o of picks) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini';
      const mark = markOf(o.rev);
      b.dataset.rev = o.rev;
      /* 施行日が無いときは印そのものを出す。括弧で二重に出さない */
      b.dataset.base = o.enforced
        ? o.enforced + ' 施行の版' + (mark ? '（' + mark + '）' : '')
        : (mark || '版ID ' + String(o.rev).slice(-8));
      b.textContent = b.dataset.base + 'に合わせる';
      b.onclick = async () => {
        b.disabled = true; b.textContent = '取得中…';
        try {
          await takeStaleBody(s.lawId, o);
          await refreshLawList();
          if (typeof afterSwapRefresh === 'function') await afterSwapRefresh(s.lawId);
          toast(`「${s.lawTitle}」の本文を取り直しました`);
          /*
           * **再検査の結果を帯へ反映する。ここが抜けていた。**
           *
           * afterSwapRefresh は staleBody を消した直後に本文を描き直すので、
           * この再検査で3台目との食い違いが復活しても帯に出ない。
           * 同期のあとと逆向きの抜けで、**こちらは「食い違っているのに黙る」**。
           */
          const still = await checkStaleBodies();
          if (still && typeof refreshLawNotices === 'function') refreshLawNotices();
          await renderStale();
        } catch (e) {
          b.disabled = false; b.textContent = '再試行';
          toast('取り直せませんでした: ' + e.message);
        }
      };
      box.appendChild(b);
    }
    /* 待たずに続ける。一覧を問い合わせで塞がない */
    if (marks) markCurrentPick(s, box, token);
    d.appendChild(box);
    list.appendChild(d);
  }
}

/*
 * 目録がいつの記録かを言う。
 *
 * 目録は「その端末が最後に同期した時点の事実」で、墓石を持たない。だから
 * 引退した端末が「自分はこれを持っている」と言い続ける。実際にそうなって、
 * ファイルから取り込んで消した規則7本が、引退した端末の記録として残り続けた。
 * 原因を突き止めるのに、Drive の中身を直に見るしかなかった。
 *
 * どの端末のものかを出しても、印（deviceId）は人には読めない。いつの記録かを
 * 出せば、「古い記録だ」とだけは分かる。消す手立ては別に要る。
 */
function invAge(at) {
  if (!at) return '';
  const d = Math.floor((Date.now() - at) / 86400000);
  if (d <= 0) return '';                      // 今日の記録なら黙っている
  return '　' + d + '日前の記録';
}

/*
 * 目録に出すときの、出どころごとの言い方（lawOrigin の値で引く）。
 * e-Gov のものだけが押せるので、e-Gov の分は持たない。
 */
const MISSING_SUB = {
  file: '　ファイルから取り込んだもの。e-Gov には無い',
  pack: '　規則パックのもの。e-Gov には無い',
  pinned: '　他の端末で固定した版。住所が e-Gov のものではないので取り直せない',
  unknown: '　この版では扱えない出どころ。アプリを更新すること',
};
const MISSING_LABEL = {
  file: 'ファイルから',
  pinned: '固定した版',
  unknown: '扱えない',
};

/* 目録の1行が、どの札で説明されるか。出どころの手前に固定版を見る。 */
const missingKind = l => (isPinnedLawId(l.lawId) ? 'pinned' : lawOrigin(l));

/*
 * 目録から取り直せるか。
 *
 * e-Gov は住所を投げれば取れる。パックは pack/ に同梱されている。
 * ファイルから入れたものは、元のファイルを持っている人しか入れられない。
 */
const canTakeMissing = l => {
  /*
   * 固定版は取り直せない。
   *
   * 住所が `<法令ID>@<版ID>` で、e-Gov に無いIDである。takeMissing は
   * l.lawId をそのまま apiFetchLaw に渡すので、押せば必ず失敗する。目録は
   * lawRevisionId を運んでいないので、正しい版IDに直すこともできない。
   *
   * 本文の入れ替えが残す `@kept-…` は、そもそもどの版か分かっていない本文
   * なので、e-Gov から取り直すという考え自体が成り立たない。入れ替えを
   * 作ったことで、この行が普通に出るようになった（それまでは固定版を
   * 他の端末に作ったときだけだった）。
   */
  if (isPinnedLawId(l.lawId)) return false;
  const o = lawOrigin(l);
  return o === 'egov' || o === 'pack';
};

/*
 * 目録から1本取り込む。e-Gov のものだけ。
 *
 * **版IDが分かっているなら、それで取る。** 法令IDで取ると、相手が同期して
 * からAPIがさらに進んでいた場合に、相手の注釈とは別の本文が来る
 * （Codex の2回目の指摘8）。takeStaleBody で塞いだ穴が、こちらに残っていた。
 *
 * 版IDと施行日も記録する。書かないと、次の改正で「新しい版が出ています」と
 * 言えない（checkAmendment の behind 判定はどちらかを要る）。
 */
async function takeMissing(l) {
  const rev = l.lawRevisionId || '';
  const xml = await apiFetchLaw(rev || l.lawId);
  await store.putLaw({
    lawId: l.lawId, lawTitle: l.lawTitle, lawNum: l.lawNum,
    ...(rev ? { lawRevisionId: rev } : {}),
    ...(l.enforcementDate ? { enforcementDate: l.enforcementDate } : {}),
    importedAt: today(),
    xml, savedAt: Date.now(),
  });
  state.indexCache.delete(l.lawId);
}

async function renderMissing() {
  const box = $('#missing-box');
  const list = $('#missing-list');
  if (!box || !list) return;
  const miss = await missingLaws();
  box.hidden = !miss.length;
  if (!miss.length) return;

  $('#missing-count').textContent = miss.length + '件';
  /*
   * 出どころは lawOrigin で見る（core.js）。
   *
   * 前は「file でなければ e-Gov」としていた。パックのものが混じると、
   * pack-<sha256> という住所を e-Gov に投げることになって必ず失敗する。
   * 住所の形も e-Gov のものではないので、取り違えようがない誤りになる。
   */
  const can = miss.filter(l => canTakeMissing(l));
  const btnAll = $('#missing-all');
  if (btnAll) {
    btnAll.hidden = !can.length;
    btnAll.textContent = '取り直せるものをまとめて取り込む（' + can.length + '件）';
  }

  list.innerHTML = '';
  for (const l of miss) {
    const origin = lawOrigin(l);
    /*
     * 取り直せるのは e-Gov とパックのもの。ファイルから入れたものは、
     * 元のファイルを持っている人しか入れられないので押せなくする。
     *
     * パックは pack/ にあるので押せる。ここがパックの「まとめて」に相当する
     * 唯一の経路である。出るのは自分が選んだものだけなので、103本を一息に
     * 入れる話にはならない（pack.js の openPackList の冒頭）。
     *
     * 押せるかは canTakeMissing だけで決める。前はここに同じ条件をもう一度
     * 書いていた。条件が2か所にあると、片方だけ直したときに「押せるのに
     * 取り直せない」行ができる（固定版がまさにそれだった）。
     */
    const kind = missingKind(l);
    const sub = MISSING_SUB[kind] || '';
    const can = canTakeMissing(l);
    const d = document.createElement('div');
    d.className = 'r';
    d.innerHTML = `<div class="info"><div class="name">${esc(l.lawTitle || l.lawId)}</div>`
      + `<div class="sub">${esc(l.lawNum || '')}${sub}${esc(invAge(l.at))}</div></div>`
      + (can ? '<button>取り込む</button>'
        : `<button disabled>${esc(MISSING_LABEL[kind] || '取り込めない')}</button>`);
    const btn = d.querySelector('button');
    if (can) {
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = '取得中…';
        try {
          if (origin === 'pack') await takePack(l);
          else await takeMissing(l);
          await refreshLawList();
          btn.textContent = '取込済';
          toast(`「${l.lawTitle || l.lawId}」を取り込みました`);
          await renderMissing();
        } catch (err) {
          btn.disabled = false; btn.textContent = '再試行';
          toast(err.message);
        }
      };
    }
    list.appendChild(d);
  }
}

/*
 * 取り直せるものをまとめて取り込む。ファイルから入れたものは対象外。
 *
 * ここに出るのは「この端末に無いが、ほかの端末が持っているもの」だけである。
 * つまり自分が選んだぶんなので、パックの103本を一息に入れる話にはならない。
 */
async function takeAllMissing() {
  const miss = (await missingLaws()).filter(l => canTakeMissing(l));
  if (!miss.length) return;
  const btn = $('#missing-all');
  let done = 0;
  const failed = [];

  /*
   * パックの一覧は1回だけ取る。
   *
   * pack.json は 474KB ある。takePack に任せると1本ごとに取り直すので、
   * 10本で 4.7MB を重ねて取ることになる。
   *
   * ここで落ちてもパック以外は続ける。e-Gov のものが取れない理由にはならない。
   */
  let packRules = null;
  let packErr = '';
  if (miss.some(l => lawOrigin(l) === 'pack')) {
    try { packRules = (await fetchPackManifest()).rules; }
    catch (e) { packErr = e.message; }
  }

  for (const l of miss) {
    if (btn) btn.textContent = '取得中… ' + (done + failed.length + 1) + '/' + miss.length;
    try {
      if (lawOrigin(l) === 'pack') {
        if (!packRules) throw new Error(packErr || '規則パックが読めません');
        await takePack(l, packRules);
      } else await takeMissing(l);
      done++;
    } catch (e) { failed.push((l.lawTitle || l.lawId) + '：' + e.message); }
  }
  await refreshLawList();
  await renderMissing();
  await checkStaleBodies();
  toast(done + '件を取り込みました'
    + (failed.length ? '　※' + failed.length + '件は取り込めませんでした' : ''));
  if (failed.length) console.warn('取り込めなかったもの', failed);
}

