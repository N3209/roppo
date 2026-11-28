'use strict';

/*
 * 注釈。タグ・メモ・文言へのメモ・区切り・括弧書き・吹き出し。
 *
 * 分割前の app.js の次の節を、順を変えずに集めたものである。3つのまとまりに分かれる。
 *
 *   文言の位置（範囲注釈） / メモの遅延保存
 *   注釈のポップアップ / タグ・メモの描画
 *   マークとタグ一覧 / 文言へのメモ（範囲） / 区切りの印 / 括弧書き / 吹き出し
 *
 * 「文言の位置」をここに置いたのは、文字の数え方（textMapOf）と、その位置へ
 * 印を置く処理（placeRange）を一緒に見たいからである。どちらかを直すときは
 * 必ずもう一方を見ることになる。描画側に置いても動くが、離すと見落とす。
 *
 * トップレベルで組み立てているのは saveFailures（空の Set）だけ。
 *
 * 'use strict' はファイルごとに書く。前のファイルからは引き継がれない。
 */
/* ------------------------------------------------- 文言の位置（範囲注釈） */

/*
 * 文言へのメモは、条項号より細かい位置を指す。
 * ただし素の文字位置だけで持つと、改正で一文字変わった瞬間に全部ずれる。
 * そこで「どの条項号の中の、どの文言の、何番目の出現か」で持つ。
 *   { anchor: "M/709/1", text: "故意又は過失", nth: 1 }
 * 取り込み直したときは文言を探し直す。見つからなければ捨てずに「要確認」にする。
 *
 * ただし探し直すのは、いま描画している法令だけである。開いていない法令の
 * 文言メモは、開くまで見失ったことが分からない。件数の横にその旨を添えてある。
 * 全法令をまとめて調べるには、全法令を描画し直す必要がある。
 */

/**
 * 条文ブロックの中の文字列と、その文字が属するテキストノードの対応表を作る。
 * 入れ子の別アンカー（号など）、ルビの読み、注釈の付属表示は数に入れない。
 */
function textMapOf(el) {
  const nodes = [];
  let text = '';
  /*
   * 要素も見せてもらい、要らない塊は部分木ごと飛ばす。
   *
   * 前は文字だけを見て、一つひとつ closest で「この文字は自分のものか」を
   * 確かめていた。下位の号の文字も全部たどってから捨てるうえ、文字ごとに
   * 先祖を遡ることになる。会社法2条のように号が38ある項では、これを
   * 何度も払う。入口で切れば、たどりもしないし遡りもしない。
   */
  const SKIP_EL = '.memo-inline, .inline-tags, .note-summary, .slash';
  const walk = document.createTreeWalker(el,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (n.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
        // 自分で書いた文字は本文ではない。数に入れると文言メモの位置がずれる。
        if (n.matches(SKIP_EL)) return NodeFilter.FILTER_REJECT;
        if (n.tagName === 'RT') return NodeFilter.FILTER_REJECT;
        // 下位の条項号は、その条項号自身のもの。ここでは数えない
        if (n.dataset && n.dataset.anchor) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;        // この要素自身は要らないが、中は見る
      },
    });
  let n;
  while ((n = walk.nextNode())) {
    const v = n.nodeValue || '';
    if (!v) continue;
    nodes.push({ node: n, start: text.length, end: text.length + v.length });
    text += v;
  }
  return { nodes, text };
}

/** 対応表の中で (node, offset) が何文字目にあたるか */
function posInMap(map, node, offset) {
  for (const seg of map.nodes) if (seg.node === node) return seg.start + offset;
  return -1;
}

/** text の nth 番目（1始まり）の出現位置。無ければ -1。 */
function nthIndexOf(hay, needle, nth) {
  let i = -1;
  for (let k = 0; k < nth; k++) {
    i = hay.indexOf(needle, i + 1);
    if (i < 0) return -1;
  }
  return i;
}

/**
 * [s, e) を包む。要素をまたぐ場合はテキストノードごとに分けて包む。
 * tag を変えられるようにしてあるのは、文言メモ（mark）と括弧書き（span）を
 * 別物として扱い、片方の塗り直しでもう片方を巻き込まないようにするため。
 */
/*
 * el の中の s〜e 文字目を包む。
 *
 * map を渡さなければ毎回作り直す。渡す場合は、呼ぶ側が後ろから順に
 * 当てていること。前から当てると、包んだ拍子に後ろの位置がずれる。
 * 作り直しが効くのは、同じ条文に何十回も当てるとき（検索の強調・括弧）。
 */
function wrapInMap(el, s, e, cls, id, tag, map0) {
  const map = map0 || textMapOf(el);
  const hits = map.nodes.filter(seg => Math.max(s, seg.start) < Math.min(e, seg.end));
  for (const seg of hits) {
    const a = Math.max(s, seg.start), b = Math.min(e, seg.end);
    let node = seg.node;
    if (b < seg.end) node.splitText(b - seg.start);
    if (a > seg.start) node = node.splitText(a - seg.start);
    const m = document.createElement(tag || 'mark');
    m.className = cls;
    if (tag) m.dataset.mark = id; else m.dataset.rangeId = id;
    node.parentNode.insertBefore(m, node);
    m.appendChild(node);
  }
  return hits.length > 0;
}

/* ------------------------------------------- メモの遅延保存（取りこぼし防止） */

let pendingSave = null;      // 条項号のメモ { note, timer }
let pendingRange = null;     // 文言メモ { rec, timer }
/*
 * 保存に失敗したものの鍵。
 *
 * 遅延保存は時計から呼ばれるので、失敗しても受け取る相手がいない。
 * ここに残しておいて、書き出しや同期の前に見る。保存できていないのに
 * 送ると、まだDBに無いものが「無い」として相手に伝わる。
 *
 * 真偽値ひとつにすると、一度失敗したら以後ずっと書き出せなくなる。
 * 対象ごとに覚えて、同じものが保存できたら消す。空になれば止めない。
 */
const saveFailures = new Set();

/*
 * 走り出した保存。終わるまでここに入れておく。
 *
 * 遅延保存が時計から始まると、pendingSave は空になる。前はそこで追うのを
 * やめていたので、書き込みの最中に呼ばれた flushSave はその保存を待たず、
 * savesAreClean も「きれい」と答えた。メモ欄から更新ボタンへ移る blur が
 * まさにこれで、保存の途中でも読み込み直しを許していた（Codex の指摘4）。
 *
 * 成否も持ち帰らなければならない。待てても、失敗したことが分からなければ
 * 同じ判断を誤る。例外は false に直して受け止める（呼び手のいない保存が
 * 投げると、誰も受け取らない拒否になる）。
 */
const running = new Set();

/** 保存を走らせ、終わるまで running に入れておく。返すのは成否。 */
function runSave(p) {
  const job = Promise.resolve(p)
    .then(r => r !== false, () => false)
    .then(okSaved => { running.delete(job); return okSaved; });
  running.add(job);
  return job;
}

/*
 * 本文に挟んだ札（.memo-inline / .note-summary）は、**編集している間は触らない。**
 * 書くのは欄を閉じるとき・条文を移るとき・離れるときだけである。
 *
 * 札は本文の流れの中にある block である（style.css の .memo-inline）。文字を
 * 書き換えると行数が変わりうるので、その下に続く条を全部配置し直すことになる。
 * 民法は本文の高さが 488,825px ある。
 *
 * **実ブラウザで測った**（Chrome をスマホに見立て、CPU を10分の1に絞り、
 * 民法に近い法令に本物の打鍵を入れた。1件あたり）。
 *
 *   毎打、札へ書く（v125 まで）          体感 109ms   配置 34.1ms
 *   350ms 止まったら書く（v126・v127）
 *     速く打つ                           体感  51ms   配置  2.4ms
 *     ゆっくり打つ                       体感  36ms   配置  3.9ms
 *     **ゆっくり消す**                   体感  60ms   配置 11.9ms
 *   閉じるまで書かない（いまの形）
 *     ゆっくり消す                       体感  24ms   配置  1.3ms
 *     ゆっくり打つ                       体感  29ms   配置  2.8ms
 *
 * **遅延では足りなかった。** 350ms の時計は「次の打鍵がそれより早く来る」間しか
 * 効かない。消すときは1文字消して、見て、また消す——毎回 350ms を越えるので、
 * そのたびに全額払う。利用者の報告も「打つのは軽くなった。**消すと重い**」だった。
 * **手が止まるたびに払う作りは、手が止まる操作で破れる。**
 *
 * 時計をやめたので、変換中かを見る必要も無くなった。編集中は一度も書かないので、
 * 未確定の仮名が本文に出る道が無い。v127 で入れた compositionstart の監視は、
 * ここで要らなくなったので外した。
 *
 * 触らないのは**本文の札だけ**である。打った文字はメモ欄にその場で出ているし、
 * note への反映と保存の予約は従来どおり即座に行う。
 * 流すのは flushSave（その先頭で flushInline を呼ぶ）。欄を閉じるときも
 * closePopoverKeepSelection が flushSave を通る。
 *
 * **当てる前に、ほかの手も実測して落とした。**
 *   contain: layout / paint（.content・.popover・条・項・号）
 *     効かない、または悪化（.content では 236ms）。札の**高さ自体**が変わるので、
 *     条を閉じ込めても後ろの条はずれる。閉じ込めが効く形になっていない
 *   content-visibility: auto
 *     速いが本文の高さが 14,090px 狂う。帯（measureHeadings）と
 *     跳び先（scrollTopFor）が概算になる。v125 で直した所を壊す
 *   [data-anchor] の position: relative を外す
 *     2.3倍 悪化。条ごとの足場は害ではなく、配置と描画を条の中に閉じていた
 *   番号の transition を切る／保存の予約を止める／アンカー検索を控えに替える
 *     効果なし（検索は1回 0.68ms で、桁が違った）
 */
const pendingInline = new Map();      // 'memo' | 'summary' → { anchor, text, pane }

function applyInline(kind, rec) {
  if (kind === 'memo') updateInlineMemo(rec.anchor, rec.text, rec.pane);
  else updateInlineSummary(rec.anchor, rec.text, rec.pane);
}

/** 編集中の文字を預かる。本文へは書かない。書くのは flushInline。 */
function holdInline(kind, anchor, text, pane) {
  const cur = pendingInline.get(kind);
  // 別の住所へ移ったなら、前の住所ぶんは先に書いておく（書きかけを捨てない）
  if (cur && cur.anchor !== anchor) applyInline(kind, cur);
  pendingInline.set(kind, { anchor, text, pane });
}

/**
 * その住所の本文の札は、いま holdInline が預かっているか。
 *
 * **預かっている間、本文の札の持ち主は holdInline だけである。**
 * 保存のあとの塗り直し（saveNote → repaintNote → applyNoteTo → insertMemo）が
 * ここで書くと、編集中なのに本文を配置し直してしまう。
 *
 * これは2つの道で現に起きていた。
 *   ・変換中でも scheduleSave は 500ms で落ちる。候補を選ぶ間に手を止めると、
 *     **未確定の仮名が本文に出た**（通し試験が「あいうそうてほうが」で落ちた）
 *   ・saveNote は編集中と同じ note を掴んだまま非同期の書き込みを待つので、
 *     書き込みが終わった時点の中身——つまり**その後に打った文字まで**——を描く
 *
 * **持ち主を1つにする。** 預かっている文字は常に最新なので、流したときに
 * 正しい姿になる。
 */
function inlineHeld(anchor) {
  for (const rec of pendingInline.values()) if (rec.anchor === anchor) return true;
  return false;
}

/**
 * 預かっている文字を、いま本文へ書く。離れる前に必ず呼ぶ。
 *
 * **書いたら、位置の控えを取り直す。** 札の高さが変わるので、その下に続く
 * 条の位置がずれる。remeasureSoon は**幅の変化しか見ない**ので（v126 で
 * そうした。キーボードの出入りで全条を測り直さないため）、ここは拾えない。
 * 幅は変わっていないからである。取り直さないと、上の帯が本文より遅れたまま
 * になる——**v125 で直した不具合が、こちらの道から戻ってくる。**
 *
 * 触った面だけ取り直す。何も預かっていなければ何もしない。
 */
function flushInline() {
  if (!pendingInline.size) return;
  const panes = new Set();
  for (const [kind, rec] of [...pendingInline]) {
    pendingInline.delete(kind);
    applyInline(kind, rec);
    if (rec.pane) panes.add(rec.pane);
  }
  for (const pane of panes) { measureHeadings(pane); updateCrumb(pane); }
}

function scheduleSave(note) {
  if (pendingSave && pendingSave.note !== note) flushSave();
  if (pendingSave) clearTimeout(pendingSave.timer);
  pendingSave = { note, timer: setTimeout(() => { const n = pendingSave.note; pendingSave = null; queueNoteSave(n); }, 500) };
}

function scheduleRangeSave(rec) {
  if (pendingRange && pendingRange.rec !== rec) flushSave();
  if (pendingRange) clearTimeout(pendingRange.timer);
  pendingRange = {
    rec,
    timer: setTimeout(() => { const r = pendingRange.rec; pendingRange = null; queueRangeSave(r); }, 500),
  };
}

/*
 * 書きかけを走らせるだけ。**走っているものは待たない。**
 *
 * flushSave との違いはそこだけである。あちらは「もう書き終わった」ことを
 * 約束するので、外へ出す前（同期・書き出し・読み込み直し・離脱）に要る。
 *
 * **条文を移るだけなら、その約束は要らない。** 走っている保存は今いる住所の
 * ものではないし、すでに走っているので失われない。待つと、印を1つ付けた
 * 直後に次の条文を押せなくなる（iPhone の会社法で、その保存は数秒かかる）。
 *
 * これは印を先に見せるようにしたことで表に出た。**それまで印の保存は
 * running に乗っていなかったので、ここは素通りしていた**——つまり待てて
 * いなかった。穴を塞いだら、こちらが詰まった。両方を満たすには、強い確定と
 * 「走らせるだけ」を分けるしかない。
 *
 * メモの方では前からこうなっていた。scheduleSave の時計は running に乗るので、
 * 打ってすぐ次の条文を押すと、その保存を待っていた。
 * **「タップしてから枠が出るまで遅い」の一因はこれだと思う。**
 *
 * selectAnchor をここから flushSave に戻してはいけない。戻すと「タグを
 * 連続して付けられない」という形で返ってくる。
 */
function startPendingSaves() {
  flushInline();        // 預かっている文字を本文へ書く（holdInline の註）
  if (pendingSave) {
    clearTimeout(pendingSave.timer);
    const note = pendingSave.note;
    pendingSave = null;
    queueNoteSave(note);
  }
  if (pendingRange) {
    clearTimeout(pendingRange.timer);
    const rec = pendingRange.rec;
    pendingRange = null;
    queueRangeSave(rec);
  }
}

/**
 * 保留中の保存を今すぐ行い、**書き終わるまで待つ**。
 * 外へ出す前・離脱の前に必ず呼ぶ。条文を移るだけなら startPendingSaves でよい。
 * 条項号のメモと文言メモは別々に遅延させているので、両方をここで面倒を見る。
 * 片方だけ見ていると、見ていない側の書きかけが消える。
 */
async function flushSave() {
  startPendingSaves();

  /*
   * 走り出している保存も待つ。待っている間に時計が別の保存を始めることが
   * あるので、空になるまで繰り返す。
   *
   * 回数を区切るのは、万一終わらないものがあったときに固まらないため。
   * 区切りに達したら false を返す。待ち切れていないのに「保存できた」と
   * 答えると、呼び手がその先へ進んでしまう。
   */
  const rs = [];
  for (let round = 0; running.size && round < 10; round++) {
    rs.push(...await Promise.all([...running]));
  }
  if (running.size) return false;
  return rs.every(r => r !== false);          // 全部保存できたか
}

/*
 * 書き込み中のものが無いか。flushSave を呼べば解消する。
 *
 * 「保存に失敗したものがある」ことで止めはしない。失敗した内容はその時点で
 * もう失われているので、書き出しを止めても取り戻せない。止めるより、
 * 書き出せたものを残して、失敗があったことを添える方が役に立つ。
 * 外へ送る同期では、そこを厳しく見る（savesAreClean）。
 */
function savesArePending() { return !!(pendingSave || pendingRange || running.size); }

/** 書き込み中も無く、失敗も無いか。外へ送る前（同期）はここまで見る。 */
function savesAreClean() { return !savesArePending() && saveFailures.size === 0; }

/** 保存できなかったものの数。知らせるときに使う。 */
function unsavedCount() { return saveFailures.size; }

/*
 * 読み込み直してよいか。書きかけを保存してから答える。
 *
 * 新しい殻に入れ替えるときは、このタブを読み込み直すことになる。読み込み
 * 直せば画面上の編集欄は消えるので、保存できていない編集はその場で失われる。
 * だから「保存できたか」を見てから進まなければならない。
 *
 * 更新ボタンは flushSave を await するだけで、戻り値を見ていなかった
 * （Codex の指摘）。保存に失敗しても、そのまま読み込み直していた。
 * 前に失敗して残っているもの（saveFailures）も同じなので、そこも見る。
 *
 * 戻り値を見るだけでは足りなかった。走り出した保存を誰も持っていなかったので、
 * 書き込みの最中に呼ばれると flushSave がそれを待てなかった（running を
 * 入れて塞いだ）。メモ欄から更新ボタンへ移る blur が現にその経路だった。
 *
 * 書き出し（バックアップ）とは判断が違う。あちらは止めても取り戻せないので
 * 「書き出せたものを残して、失敗を添える」。こちらは止めれば失われない。
 */
async function okToReload() {
  const saved = await flushSave();
  return saved && savesAreClean();
}

/* ------------------------------------------------- 注釈のポップアップ */

/*
 * 選んだ条項号を本文で囲むか（表示設定。端末ごと）。
 *
 * 大事なのは「規則を抑える」のではなく「印を付けない」ことである。
 * 実機で速いと確かめたのは、付けない動作の方だった。規則だけ抑えても、
 * 印を付け替えた時点でブラウザは作り直しの必要を記録する（Codex の指摘）。
 */
const selBoxOn = () => (document.documentElement.dataset.selbox || 'on') !== 'off';

/*
 * いま枠を出している要素を、1つだけ覚えておく。
 *
 * 外すのに $$('.sel') を引いていた。**根を渡していないので文書全体が対象で、
 * 会社法は要素が2万ある。** しかも枠は常に1つしか出ない（付ける前に必ず
 * 全部外していた）。覚えておけば走査そのものが消える。
 *
 * 通る道を3つともここに集める。選ぶ（selectAnchor）・閉じる（closePopover）・
 * 設定で枠をやめる（applyView）。別々に書くと、片方だけ覚え忘れて
 * 「外したのに枠が残る」という直しにくい形で壊れる。
 */
let selEl = null;

/** 枠を外す。覚えていないなら何もしない。 */
function clearSelBox() {
  if (!selEl) return;
  selEl.classList.remove('sel');
  selEl = null;
}

/*
 * 枠を付け替える。設定で切ってあるときは覚えない。
 *
 * 法令を開き直すと innerHTML ごと差し替わるので、覚えている要素は文書から
 * 外れる。外れた要素の class を外しても害は無いので、見張らない。
 */
function markSelBox(el) {
  /*
   * **すでにその要素に出ているなら、何もしない。**
   *
   * 外して付け直すと、同じ見た目のためにスタイルの無効化を2回起こす。
   * ここは「選んだとき」だけの道ではない。保存の最後で必ず通るので、
   * **後メモを打っている間は 500ms ごとに通る。**
   *
   * これは走査を潰したときに作った劣化である。元の書き方は add だけで、
   * すでに付いていれば何も起きなかった。外す処理を1か所に集めた拍子に、
   * 「毎回外してから付ける」に変えてしまっていた（Codex の指摘）。
   */
  if (el && selEl === el && selBoxOn()) return;
  clearSelBox();
  if (!el || !selBoxOn()) return;
  el.classList.add('sel');
  selEl = el;
}

/** 枠を出している番号の要素。ポップアップはこれに寄せて開く。 */
function numberElOf(el) {
  return el.querySelector(':scope > .para-num, :scope > .item-title, :scope > .article-title, :scope > .article-caption')
    || el.querySelector(':scope > .para > .article-title')
    || el;
}

function positionPopover() {
  const pop = $('#popover');
  if (pop.hidden || !state.selected) return;
  if (window.innerWidth <= 640) { pop.style.left = ''; pop.style.top = ''; return; }

  const block = findAnchorEl(state.selected, P());
  if (!block) return;
  const r = numberElOf(block).getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const pad = 12;

  let left = Math.min(Math.max(pad, r.left), window.innerWidth - w - pad);
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - pad) {
    const above = r.top - h - 8;
    top = above >= pad ? above : Math.max(pad, window.innerHeight - h - pad);
  }
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

function openPopover() {
  const pop = $('#popover');
  if (!P().current || !state.selected) { closePopover(); return; }
  $('#pop-anchor').textContent = anchorLabel(state.selected);
  pop.hidden = false;
  renderNotePane();
  positionPopover();
}

/** 文言メモの編集。条項号の注釈とは別の内容を同じパネルに出す。 */
function openRangePopover(id) {
  // id を渡すのが本筋だが、レコードを渡す呼び方を一度取り違えたので受ける
  const rec = state.ranges.get(typeof id === 'string' ? id : (id && id.id));
  if (!rec) return;
  state.selected = rec.anchor;
  clearSelBox();

  const pop = $('#popover');
  $('#pop-anchor').textContent = anchorLabel(rec.anchor) + '　の文言';
  pop.hidden = false;

  const body = $('#notes-body');
  body.innerHTML = `
    ${conflictHtml(rec)}
    <div class="note-quote">${esc(rec.text)}</div>
    <p class="note-label">色</p>
    <div class="palette" id="palette"></div>
    <p class="note-label">メモ</p>
    <textarea id="memo-input" placeholder="この文言についてのメモ"></textarea>
    <div style="display:flex;align-items:center;gap:8px;margin-top:10px">
      <button type="button" id="range-del" class="mini">削除</button>
      <span class="saved-at" id="saved-at"></span>
    </div>
  `;

  wireConflict(body, rec, async solved => {
    // 決着も行列を通す（queueNoteWork の註）
    if (isTomb(solved)) {
      await queueRangeWork(async () => {
        await store.tombRange(solved);
        state.ranges.delete(solved.id);
      });
      paintRanges();
      renderMarkList();
      closePopover();
      return;                          // 消したものの画面は開き直さない
    }
    await queueRangeWork(async () => {
      await store.putRange(solved);
      state.ranges.set(solved.id, solved);
    });
    paintRanges();
    renderMarkList();
    openRangePopover(solved.id);
  });

  const palette = $('#palette');
  const paint = () => {
    palette.innerHTML = '';
    for (const c of RANGE_STYLES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = c.label;
      // 下線は色を敷かない。見本も下線で示す。
      if (c.key === 'ul') b.className = 'ul';
      else b.style.background = `var(--mk-${c.key})`;
      if (rec.color === c.key) b.classList.add('on');
      /*
       * 文言の印も同じ形だった（上の色のボタンの註）。rec は state.ranges に
       * 入っている物そのものなので、書き換えた時点で塗り直しは正しく映る。
       */
      b.onclick = () => {
        rec.color = c.key;
        paint();
        repaintRangesAt(rec.lawId, rec.anchor);
        queueRangeSave(rec);
      };
      palette.appendChild(b);
    }
  };
  paint();

  const memo = $('#memo-input');
  memo.value = rec.memo || '';
  memo.oninput = () => { rec.memo = memo.value; scheduleRangeSave(rec); };
  memo.onblur = () => flushSave();

  $('#range-del').onclick = async () => {
    if (!confirm('この文言のメモを削除します。よろしいですか？')) return;
    // 保留中の保存を先に止めないと、削除したあとに書き戻されて復活する
    if (pendingRange) { clearTimeout(pendingRange.timer); pendingRange = null; }
    await deleteRange(rec.id);
  };
  $('#saved-at').textContent = rec.updatedAt
    ? '最終更新 ' + new Date(rec.updatedAt).toLocaleString('ja-JP') : '';

  const el = $(`mark[data-range-id="${CSS.escape(rec.id)}"]`, P().el);
  if (el) {
    const r = el.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight, pad = 12;
    pop.style.left = Math.min(Math.max(pad, r.left), window.innerWidth - w - pad) + 'px';
    const top = r.bottom + 8;
    pop.style.top = (top + h > window.innerHeight - pad
      ? Math.max(pad, r.top - h - 8) : top) + 'px';
  }
}

function closePopover() {
  closePopoverKeepSelection();
  clearSelBox();
  state.selected = null;
}

/** パネルだけ畳む。枠（選択）は残す。ジャンプ直後はこちらを使う。 */
function closePopoverKeepSelection() {
  const pop = $('#popover');
  if (pop.hidden) return;
  flushSave();
  pop.hidden = true;
}

/* ------------------------------------------------------ タグ・メモの描画 */

async function loadNotes() {
  /*
   * 読めない形のものがDBに残っていても、起動はできるようにする。
   *
   * 検証を通り抜けて入ってしまったものがあると、ここで例外になり、以後は
   * 起動するたびに同じ場所で止まる。画面が出ないので消すこともできない。
   * DBからは消さず（後で直せるように）、画面に出すものからだけ外す。
   */
  const rows = await store.allNotes();
  const bad = rows.filter(n => noteProblem(n, true));
  const all = livingOnly(rows.filter(n => !noteProblem(n, true)));
  if (bad.length) toast('読めない注釈が ' + bad.length + '件あります（表示していません）');
  state.notes = new Map(all.map(n => [n.key, n]));
  renderMarkList();
  renderFilterPicker();
}

function paintNotes() {
  for (const pane of livePanes()) paintNotesIn(pane);
}

function paintNotesIn(pane) {
  /*
   * 前に塗ったものを外す。全アンカー（会社法で6,318件）を舐めるのではなく、
   * 実際に塗ってあるものだけを外す。注釈が1件も無ければ何も起きない。
   */
  for (const el of $$('.mk', pane.el)) {
    el.classList.remove('mk');
    MARK_COLORS.forEach(c => el.classList.remove('mk-' + c.key));
  }
  for (const el of $$('.inline-tags, .memo-inline, .note-summary', pane.el)) el.remove();

  if (!pane.current) return;

  // 塗る先も、注釈のある場所だけを引く。本文を端から見ない。
  for (const n of state.notes.values()) {
    if (n.lawId !== pane.current.lawId) continue;
    const el = findAnchorEl(n.anchor, pane);
    if (!el) continue;
    applyNoteTo(el, n);
  }
}

/** その注釈が持っている差し込みだけを外す（入れ子の中に入っていても引ける）。 */
function dropOwned(el, cls, anchor) {
  for (const x of el.querySelectorAll(cls + '[data-for="' + attrEsc(anchor) + '"]')) x.remove();
}

/**
 * 1つの条項号に、その注釈の見た目を当てる。n が無ければ外す。
 * paintNotesIn と repaintNote が同じ道を通るように、ここに集めておく。
 */
function applyNoteTo(el, n) {
  const anchor = el.dataset.anchor || '';

  /*
   * **色は、変わっていなければ触らない。**
   *
   * 毎回「mk と色6つを外して、付け直す」をしていた。見た目が同じでも
   * 7回 class を触るので、そのたびにブラウザは作り直しの必要を記録する。
   *
   * ここが効くのは、**mk-<色> が --dot という継承するカスタムプロパティを
   * 置くからである**（style.css の .mk-yellow ほか）。継承する値を変えると、
   * 無効化はその節の子孫に及ぶ。会社法2条は38号を抱えているので、
   * 節として大きい。
   *
   * しかも後メモを打っている間は 500ms ごとに保存が走り、そのたびに
   * 色は1度も変わらないのにここを通っていた（Codex の指摘）。
   *
   * mk の有無も一緒に見る。色の class だけ落ちた要素が残っていたら、
   * 「どちらも空」と読んで素通りしてしまう。
   */
  const want = (n && n.color) || '';
  const cur = MARK_COLORS.find(c => el.classList.contains('mk-' + c.key));
  if ((cur ? cur.key : '') !== want || el.classList.contains('mk') !== !!want) {
    el.classList.remove('mk');
    for (const c of MARK_COLORS) el.classList.remove('mk-' + c.key);
    if (want) el.classList.add('mk', 'mk-' + want);
  }

  /*
   * 文字タグは画面から外した（使われていなかった。実データで0件）。
   * 記録の tags 欄は残してあるので、古い版が本文に置いた札が残っていたら
   * 外すだけはやる。
   */
  dropOwned(el, '.inline-tags', anchor);

  /*
   * 編集中の住所は、本文の札を holdInline が預かっている。
   * ここで書くと遅延を迂回する（inlineHeld の註）。色や印は上で当て終わって
   * いるので、文字の面だけを譲る。
   */
  if (inlineHeld(anchor)) return;

  /*
   * 前メモは insertSummary が必ず新しく作るので、すでにあるものは中身だけ
   * 書き換える。外して付け直すと、打っている途中に差し込み位置が飛ぶ。
   */
  const sum = String((n && n.summary) || '').trim();
  const had = el.querySelector(':scope > .note-summary');
  if (sum) {
    if (had) { if (had.textContent !== sum) had.textContent = sum; }
    else insertSummary(el, sum);
  }
  else if (had) had.remove();

  const memo = String((n && n.memo) || '').trim();
  if (memo) insertMemo(el, memo);
  else dropOwned(el, '.memo-inline', anchor);
}

/*
 * 1つの条項号ぶんだけ塗り直す。
 *
 * タグを1つ付けるたびに、開いている法令の注釈を全部外して付け直していた。
 * 外す量そのものより、そのあとに配置を計算し直す量が効く。会社法は要素が
 * 2万・文字が75万あり、iPhone では一手に数秒かかっていた。触ったところだけ
 * 触る。ほかの条項号の見た目は、そもそも変わっていない。
 */
function repaintNote(lawId, anchor, rec) {
  /*
   * rec を渡せば、それで塗る。**まだ保存していない記録を先に見せるため。**
   *
   * 渡さなければ state.notes を見る（これまでの振る舞い）。
   * 一度も保存していない住所は state.notes に載っていないので、
   * 渡さずに呼ぶと「注釈が無い」と読んで印を消してしまう。
   */
  const use = rec !== undefined ? rec : state.notes.get(noteKey(lawId, anchor));
  for (const pane of livePanes()) {
    if (!pane.current || pane.current.lawId !== lawId) continue;
    const el = findAnchorEl(anchor, pane);
    if (el) applyNoteTo(el, use);
  }
}

/*
 * 保存は1本ずつ流す。
 *
 * 先に見せるようにすると、返事が速いので続けて押せる。重ねると、2本目の
 * getNote が1本目の putNote より先に読み、**自分が書いたものを「他の端末の
 * 編集」と読んで偽の衝突を作る**（saveNote は old と版を突き合わせる）。
 * 押した順に1本ずつ流せば起きない。
 *
 * runSave に通すのも大事である。通さないと running に乗らないので、
 * flushSave が待てない。印を押した直後に同期や書き出しへ進むと、
 * 書きかけを置いて行くことになる（これは await していた頃からの穴）。
 */
/*
 * **画面が持っている記録を、保存より先に state.notes へ載せる。**
 *
 * 載せないと、保存中に同じ条文を開き直したときに**別のオブジェクトができる**。
 * renderNotePane は state.notes に無ければ空の記録を作るので、本文には●が
 * 出ているのにパレットは「マークなし」になる。そこでメモを打つと、色を
 * 持たない別のオブジェクトが後から保存され、●が消える。
 *
 * **しかも衝突にならない。** 新しいオブジェクトの版は空から数え直すので
 * {この端末:1} になり、先の保存が書いた版と同じになる。vvDominates は
 * 等しい版を「含んでいる」と見る（>= で比べる）ため、見ていない編集を
 * 承知したものとして扱い、黙って上書きする（Codex の指摘1）。
 *
 * 同じオブジェクトを載せておけば、開き直しても同じものを掴む。行列で待って
 * いる保存も、走り出す時点の最新の中身を見る。
 *
 * **空の記録を載せたままにしてよい。** saveNote が墓石にして state.notes から
 * 消す。消す前に中身が書き足されたら墓石にならないが、それが正しい振る舞いで
 * ある（書き足した人は、消えると思っていない）。
 *
 * これは先に見せるようにしたことで**作った穴ではなく、踏みやすくなった穴**
 * である。以前も state.notes は保存完了まで更新されなかったが、4秒間画面が
 * 無反応だったので、その間に別の条文を触る人がいなかった。
 */
function rememberNote(note) {
  state.notes.set(note.key, note);
}

let noteSaveTail = Promise.resolve(true);

/*
 * 行列に仕事を1つ流す。
 *
 * **注釈を書き換える操作は、1つの例外もなくここを通すこと。** 保存だけを
 * 通しても、削除や衝突の決着が直に書けば、行列で待っている保存が後から
 * 走って、消したものが戻り、決着が覆る（Codex の指摘2）。
 *
 * runSave に通すのも大事である。通さないと running に乗らないので、
 * flushSave が待てない。外へ出す操作が書きかけを置いて行くことになる。
 */
function queueNoteWork(fn) {
  const job = noteSaveTail.catch(() => {}).then(fn);
  noteSaveTail = job.catch(() => {});
  return runSave(job);
}

function queueNoteSave(note) {
  return queueNoteWork(() => saveNote(note));
}

let rangeSaveTail = Promise.resolve(true);

/** 文言の方の行列。言うことは queueNoteWork の註と同じ。 */
function queueRangeWork(fn) {
  const job = rangeSaveTail.catch(() => {}).then(fn);
  rangeSaveTail = job.catch(() => {});
  return runSave(job);
}

function queueRangeSave(rec) {
  return queueRangeWork(() => saveRange(rec));
}

/**
 * 要約を本文の前に差し込む。条文番号のすぐ後ろ、本文の手前に置く。
 * 自分で書いた言葉が条文本文に紛れないよう、書体と色で明確に分ける。
 */
function insertSummary(el, text) {
  const span = document.createElement('span');
  span.className = 'note-summary';
  span.textContent = text;
  const num = el.querySelector(':scope > .para-num, :scope > .item-title, :scope > .article-title');
  if (num) { num.after(span); return span; }
  // 条に付けた場合。条番号は第1項の中にあるので直下には無い。法令の見出しの後ろに置く。
  const cap = el.querySelector(':scope > .article-caption');
  if (cap) cap.after(span);
  else el.prepend(span);
  return span;
}

/*
 * 後メモを入れる位置を決める。下位の条項号があれば、その直前を返す。
 *
 * 刑訴60条1項のように号を持つ項では、末尾に足すと第三号の下に出てしまう。
 * 号にもそれぞれのアンカーがあるので、項に付けたメモと第三号に付けたメモが
 * 見分けられない。会社法2条1項なら38号ぶん流れた先に出る。
 *
 * ただし自分の文を持たない要素は末尾のままにする。条は本文を持たず項を
 * 並べるだけなので、前に入れると見出しの直後、つまり前メモと同じ場所になり、
 * 「前」「後」の区別が消える。番号と見出しは自分の文には数えない。
 */
/*
 * 「自分の文」に数えないもの。番号・見出し・自分で書いた注釈。
 *
 * h-section は編章節款目の見出しで、renderBlock が出す。別記のように
 * 本文を持たない容器の中に見出しと項が並ぶと、これを本文と数えてしまい
 * 「見出し → 後メモ → 第1項」の順になる（Codex の指摘）。
 * 本文を落とす向きの誤りを避けるため、除くのは見出しだけに限る。
 */
const NOT_BODY = ['article-title', 'para-num', 'item-title', 'article-caption',
  'h-section', 'suppl-label', 'note-dup',
  'note-summary', 'inline-tags', 'memo-inline'];

/** el が「自分の文」を持っているか。番号・見出し・自分で書いた注釈は数えない。 */
function hasOwnBody(el, until) {
  for (let n = el.firstChild; n && n !== until; n = n.nextSibling) {
    if (n.nodeType === 3) {                       // 素のテキスト。本文はここに出る
      if (n.nodeValue.trim()) return true;
      continue;
    }
    if (n.nodeType !== 1) continue;
    if (NOT_BODY.some(c => n.classList.contains(c))) continue;
    if (n.textContent.trim()) return true;        // 括弧書き・ルビ・印なども本文
  }
  return false;
}

/*
 * 後メモを置く場所。親と、その直前に入れる要素を返す。
 *
 * 自分の文があれば、その直後（＝下位の条項号の直前）に置く。
 *
 * 条は自分の文を持たず、項を並べるだけである。しかし **項が1つだけの条** では、
 * その項の中身が「この条の本文」そのものなので、中に入って柱書の直後に置く。
 * ここを末尾のままにすると、号を持つ条で号の後ろへ回ってしまう。
 * 刑訴89条（号6個）で末尾、会社法2条なら38号ぶん離れた先に出ていた。
 *
 * 項が2つ以上ある条は末尾のままにする。どの項に付けたのか紛れるし、
 * 「この条について」のメモは最後にある方が自然である。
 */
function memoSlot(el) {
  const first = [...el.children].find(c => c.dataset && c.dataset.anchor);
  if (!first) return { parent: el, before: null };      // 下位が無い。末尾でよい
  if (hasOwnBody(el, first)) return { parent: el, before: first };

  if (el.classList.contains('article')) {
    const paras = [...el.children]
      .filter(c => c.classList.contains('para') && c.dataset && c.dataset.anchor);
    if (paras.length === 1) return memoSlot(paras[0]);   // 項1つ＝この条の本文
  }
  return { parent: el, before: null };
}

/** 後方互換のための薄い包み（試験と、以前の呼び出しのため）。 */
function memoInsertPoint(el) {
  const slot = memoSlot(el);
  return slot.parent === el ? slot.before : slot.before;
}

/*
 * 後メモを本文に置く。すでにあるものは、必要なときだけ動かす。
 *
 * 置き場所が入れ子の中（項の中）になることがあるので、どのアンカーのメモかを
 * data-for に書いておく。直下だけを探すと、中に入れたものを見つけられず、
 * 塗り直すたびに増えてしまう。
 */
function insertMemo(el, text) {
  const anchor = el.dataset.anchor || '';
  const sel = '.memo-inline[data-for="' + attrEsc(anchor) + '"]';
  let div = el.querySelector(sel);
  if (!div) {
    div = document.createElement('div');
    div.className = 'memo-inline';
    div.dataset.for = anchor;
  }
  const { parent, before } = memoSlot(el);
  // 打っている途中に飛ばさないよう、場所が変わるときだけ動かす
  if (div.parentNode !== parent || div.nextSibling !== before) {
    parent.insertBefore(div, before);
  }
  /*
   * 同じ文字なら書かない。書けば本文を配置し直すことになる。
   * 保存のあとの塗り直し（applyNoteTo → insertMemo）が、すでに合っている札を
   * 書き直していた。遅延で1回に減らしても、ここで元に戻ってしまう。
   */
  if (div.textContent !== text) div.textContent = text;
  return div;
}

/** 要約の打ち込みを本文側へ即時反映する */
function updateInlineSummary(anchor, text, pane) {
  const el = findAnchorEl(anchor, pane || P());
  if (!el) return;
  const old = el.querySelector(':scope > .note-summary');
  if (!String(text).trim()) { if (old) old.remove(); return; }
  if (old) old.textContent = text;
  else insertSummary(el, text);
}

/** 本文に置いているメモを、打ち込みに合わせて即時更新する */
function updateInlineMemo(anchor, text, pane) {
  const el = findAnchorEl(anchor, pane || P());
  if (!el) return;
  if (!String(text).trim()) {
    const old = el.querySelector('.memo-inline[data-for="'
      + attrEsc(el.dataset.anchor || '') + '"]');
    if (old) old.remove();
    return;
  }
  insertMemo(el, text);
}

/* ------------------------------------------------------- マークとタグ一覧 */

/**
 * 位置を見つけられなかった文言メモを画面に出す。
 * 出さないと、消えていないのに消えたようにしか見えない。
 * 「黙って消さない」方針は、利用者が気づける形になって初めて満たされる。
 */
function renderOrphans() {
  const box = $('#orphan-box');
  const ul = $('#orphan-list');
  const list = state.orphanRanges;
  box.hidden = !list.length;
  ul.innerHTML = '';
  if (!list.length) return;
  $('#orphan-count').textContent = list.length + '件';

  for (const r of list) {
    const law = state.laws.find(l => l.lawId === r.lawId);
    const li = document.createElement('li');
    li.innerHTML = `<div class="phrase">${esc(r.text)}</div>`
      + `<div class="where">${esc(law ? law.lawTitle : r.lawId)}　${esc(anchorLabel(r.anchor))}`
      + '　本文に見つかりません</div>'
      + (r.memo ? `<div class="where">${esc(r.memo.slice(0, 60))}</div>` : '')
      + '<div class="acts"><button class="mini go">その条文へ</button>'
      + '<button class="mini del">削除</button></div>';
    li.querySelector('.go').onclick = () => navigate(r.lawId, r.anchor);
    li.querySelector('.del').onclick = async () => {
      if (!confirm(`「${r.text}」の文言メモを削除します。よろしいですか？`)) return;
      await deleteRange(r.id);
    };
    ul.appendChild(li);
  }
}

/*
 * 自分で書いたものを1つの形に揃える。
 *
 * 条項号への注釈（state.notes）と、文言への注釈（state.ranges）は
 * 保存先も指す場所も違うが、「あとで引きたい」という点では同じである。
 * 一覧が片方しか集めていないと、色もタグも付けずにメモだけ書いた場所や、
 * 文言に塗った色が、どこからも辿れなくなる。語を覚えていないと探せない。
 */
function allMarks() {
  const out = [];
  for (const n of state.notes.values()) {
    out.push({
      kind: 'note', lawId: n.lawId, anchor: n.anchor, at: n.updatedAt || 0,
      color: n.color || '',
      /*
       * memo は前メモと後メモを繋いだもの。**表示と「メモのあるもの」の判定に
       * 使うので、意味を変えない。** 後メモだけにすると、前メモしか書いていない
       * 注釈が件数からも一覧からも漏れる（annot.js の memoCount と
       * showMarkResults、find.js の結果の文の3か所）。
       */
      memo: [n.summary, n.memo].map(t => String(t || '').trim()).filter(Boolean).join('　'),
      /*
       * 絞るための欄。繋いだ memo では「前メモだけ書いたもの」を集められない。
       *
       * 文字タグを画面から外すまで、独立して絞れる欄はタグだけだった。無くして
       * みて、この粗さが見えた。足すだけにして、既にある呼び先は触らない。
       */
      summary: String(n.summary || '').trim(),
      body: String(n.memo || '').trim(),
      phrase: '',
    });
  }
  for (const r of state.ranges.values()) {
    out.push({
      kind: isSlash(r) ? 'slash' : 'range', id: r.id, lawId: r.lawId, anchor: r.anchor,
      at: r.updatedAt || 0,
      slash: SLASH_KINDS[r.kind] || '',
      color: r.color || '',
      memo: String(r.memo || '').trim(),
      phrase: r.text || '',
    });
  }
  return out;
}

function renderMarkList() {
  const marks = allMarks();
  const byColor = new Map();
  let memoCount = 0;
  for (const m of marks) {
    if (m.color) byColor.set(m.color, (byColor.get(m.color) || 0) + 1);
    if (m.memo) memoCount++;
  }

  const ml = $('#mark-list');
  ml.innerHTML = '';
  const used = RANGE_STYLES.filter(c => byColor.get(c.key));
  const anySlash = marks.some(m => m.kind === 'slash');
  if (!used.length && !memoCount && !anySlash) {
    ml.innerHTML = '<li style="color:var(--fg-faint);cursor:default">まだありません</li>';
  }
  for (const c of used) {
    const li = document.createElement('li');
    li.innerHTML = (c.key === 'ul'
      ? '<span class="sw ul"></span>'
      : `<span class="sw" style="background:var(--mk-${c.key})"></span>`)
      + `<span>${esc(c.label)}</span><span class="n">${byColor.get(c.key)}</span>`;
    li.onclick = () => showMarkResults(m => m.color === c.key,
      c.key === 'ul' ? '下線' : `${c.label}のマーク`);
    ml.appendChild(li);
  }
  /*
   * 固定した版に付けた注釈は、元の法令とは別の住所になる。端末ごとに片方
   * しか持っていないと揃わないので、移せることを知らせる。
   */
  const rev = countRevisionNotes();
  const revBox = $('#rev-move-box');
  if (revBox) {
    revBox.hidden = !rev.moved;
    const body = $('#rev-move-body');
    const btn = $('#btn-rev-move');
    if (rev.moved && body) {
      body.textContent = '固定した版に付けた注釈が ' + rev.moved + '件あります。'
        + '元の法令とは別のものとして扱われるため、ほかの端末と揃いません。'
        + (rev.missing.length
          ? '（移した先の ' + rev.missing.join('、')
            + ' はこの端末にありません。同期すれば、持っている端末で揃います。）'
          : '');
    }
    if (btn) btn.hidden = !rev.moved;
  }

  /*
   * 別々に直したものは、放っておくと気づけない。専用の行で数を出す。
   * 押せばその一覧が出るので、そこから開いて決められる。
   */
  const cfCount = [...state.notes.values()].filter(hasConflict).length
    + [...state.ranges.values()].filter(hasConflict).length;
  if (cfCount) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="sw" style="background:var(--mk-red-b,#c00)"></span>'
      + `<span>別の編集があるもの</span><span class="n">${cfCount}</span>`;
    li.onclick = () => showMarkResults(m => {
      const r = m.kind === 'note'
        ? state.notes.get(m.lawId + ':' + m.anchor) : state.ranges.get(m.id);
      return hasConflict(r);
    }, '別の編集があるもの');
    ml.appendChild(li);
  }

  // 区切りは色もメモも持たないので、専用の行が無いと一覧から辿れない
  const slashCount = marks.filter(m => m.kind === 'slash').length;
  if (slashCount) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="sw" style="background:var(--ink)"></span>'
      + `<span>区切りの印</span><span class="n">${slashCount}</span>`;
    li.onclick = () => showMarkResults(m => m.kind === 'slash', '区切りの印');
    ml.appendChild(li);
  }

  if (memoCount) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="sw" style="background:var(--ink)"></span>'
      + `<span>メモのあるもの</span><span class="n">${memoCount}</span>`;
    li.onclick = () => showMarkResults(m => !!m.memo, 'メモ');
    ml.appendChild(li);
  }

}

function renderNotePane() {
  const body = $('#notes-body');
  if (!P().current || !state.selected) return;
  const pane = P();
  const lawId = pane.current.lawId;
  const anchor = state.selected;
  const key = noteKey(lawId, anchor);
  const note = state.notes.get(key)
    || { key, lawId, anchor, tags: [], summary: '', memo: '', color: '' };
  const entry = P().index.find(e => e.anchor === anchor);

  /*
   * いま選んでいる位置が、取り込んだデータの中で他と重なっているなら、
   * そのときに言う。付けても「どちらに付けたのか」が決まらない。
   */
  const dupHere = (pane.current.dupAnchors || []).includes(anchor);

  body.innerHTML = `
    ${dupHere ? '<div class="note-dup">この位置は、同じ番号の別の条項と重なっています。'
      + 'ここに付けた注釈は、どちらを指すか決まりません。</div>' : ''}
    ${conflictHtml(note)}
    <div class="note-quote">${esc(entry ? entry.text : '')}</div>
    <p class="note-label">マーク</p>
    <div class="palette" id="palette"></div>
    <p class="note-label">前メモ</p>
    <input id="summary-input" type="text" placeholder="この条文を一言でいうと" autocomplete="off">
    <p class="note-label">後メモ</p>
    <textarea id="memo-input" placeholder="詳しく書き足したいこと"></textarea>
    <div class="saved-at" id="saved-at"></div>
  `;

  wireConflict(body, note, async solved => {
    /*
     * 選んだ中身で置き換える。版は resolveConflict が組んである。
     *
     * **決着も行列を通す**（queueNoteWork の註）。通さないと、待っている
     * 保存が決着の後から走って、せっかく選んだ方を覆す。
     */
    if (isTomb(solved)) {
      // 「消した方」を選んだ。消した印として書き、画面からは外す
      await queueNoteWork(async () => {
        await store.tombNote(solved);
        state.notes.delete(solved.key);
      });
      closePopover();
    } else {
      await queueNoteWork(async () => {
        await store.putNote(solved);
        state.notes.set(solved.key, solved);
      });
    }
    paintNotes();
    renderMarkList();
    renderNotePane();
  });

  const palette = $('#palette');
  const paintPalette = () => {
    palette.innerHTML = '';
    for (const c of MARK_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = c.label;
      b.style.background = `var(--mk-${c.key})`;
      if (note.color === c.key) b.classList.add('on');
      /*
       * **先に見せて、それから保存する。**
       *
       * 以前は await saveNote(note) のあとで paintPalette() を呼んでいた。
       * その await の前に目に見えるものが1つも無いので、保存が終わるまで
       * 押した手応えが返らなかった。iPhone の会社法で4秒である。
       *
       * 比べるとよい。**メモの文字が速いのは、textarea の文字をブラウザが
       * 描くからで、アプリが速いからではない。** 保存は scheduleSave が
       * 500ms後に裏で走り、誰も待っていない。印だけが待たされていた。
       */
      b.onclick = () => {
        note.color = note.color === c.key ? '' : c.key;   // 同じ色を押したら外す
        paintPalette();
        // 開き直しても同じ記録を掴めるようにする（rememberNote の註）
        rememberNote(note);
        // state.notes に載せたが、手元の note も渡しておく（意図を残すため）
        repaintNote(note.lawId, note.anchor, note);
        queueNoteSave(note);
      };
      palette.appendChild(b);
    }
    const none = document.createElement('button');
    none.type = 'button';
    none.className = 'none';
    none.title = 'マークなし';
    none.textContent = '／';
    if (!note.color) none.classList.add('on');
    none.onclick = () => {
      note.color = '';
      paintPalette();
      rememberNote(note);
      repaintNote(note.lawId, note.anchor, note);
      queueNoteSave(note);
    };
    palette.appendChild(none);
  };
  paintPalette();

  const summary = $('#summary-input');
  summary.value = note.summary || '';
  summary.oninput = () => {
    note.summary = summary.value;
    rememberNote(note);                 // 開き直しで別オブジェクトにしない
    holdInline('summary', anchor, summary.value, pane);
    scheduleSave(note);
  };
  summary.onblur = () => flushSave();

  const memo = $('#memo-input');
  memo.value = note.memo || '';
  /*
   * 入力は即座に note へ反映し、DB 書き込みだけを遅らせる。
   * こうしないと、500ms 以内に条文を切り替えたときに古い状態で上書きされる。
   *
   * **本文のぶら下げ表示は、閉じるまで触らない**（holdInline の註）。
   * ここで毎打書いていたため、長い法令ほど指が止まっていた。
   */
  memo.oninput = () => {
    note.memo = memo.value;
    rememberNote(note);                 // 開き直しで別オブジェクトにしない
    holdInline('memo', anchor, memo.value, pane);
    scheduleSave(note);
  };
  memo.onblur = () => flushSave();

  $('#saved-at').textContent = note.updatedAt
    ? '最終更新 ' + new Date(note.updatedAt).toLocaleString('ja-JP') : '';
}

/*
 * 保存できたかどうかを返す（true / false）。
 *
 * 以前は失敗しても toast を出して正常に返っていたので、呼び側が成否を
 * 区別できなかった。同期では「保存できていないのに送る」ことになる。
 * 例外にはしない。打っている最中の自動保存が失敗したときに、操作全体を
 * 止めてしまうため。
 */
async function saveNote(note) {
  note.updatedAt = Date.now();

  let old = null;
  try { old = await store.getNote(note.key); }
  catch (e) { /* 読めなくても保存は続ける */ }

  /*
   * 版の継ぎ方は、相手が墓石か、生きている記録かで分ける。
   *
   * 墓石なら継ぐ。消した印は state.notes に載せていないので、同じ場所に
   * 書き直すと版が 1 から数え直しになる。他の端末には進んだ版の墓石が
   * 残っているため、同期すると「消した」が勝ち、書き直した中身が消える。
   * 墓石には中身が無いので、継いでも失うものがない。
   *
   * 生きている記録は継がない。継ぐと、こちらが見ていない中身を
   * 「承知したうえで書き換えた」ことになり、相手の編集を黙って消す。
   * これを継いでいたため、同期で受け取ったメモが、開いたままの古い編集欄から
   * 色を1つ変えるだけで消えていた（衝突の候補も残らない）。
   */
  const base = (old && isTomb(old)) ? vvMerge(note.version, old.version) : note.version;
  note.version = vvBump(base, deviceId);

  /*
   * 空かどうか。tags は画面から外したが、判定には残す。
   *
   * 古い控えや同期で届いた記録にはタグが入っていることがある。判定から
   * 外すと、メモを消したときにその記録を墓石にしてしまう。**見せなくなった
   * だけで、持っているものは捨てない。**
   *
   * 無い場合に備える。noteProblem は tags が無い記録も通すので、
   * note.tags.length だとそこで落ちる。
   */
  const empty = !(note.tags || []).length && !(note.memo || '').trim()
    && !(note.summary || '').trim() && !note.color;
  // 消した印を残す。本当に消すと、古いバックアップから復活する
  let out = empty ? noteTomb(note, note.updatedAt) : note;

  /*
   * こちらの版が相手を含んでいないなら、相手を見ていない。
   * 片方を捨てず、両方残す。
   *
   * 表に出すのは、いま打った方にする。時計の前後で決めると、打った文字が
   * 候補に回って画面から消える（相手の時計が進んでいれば現に起きる）。
   * 版は相手のぶんを取り込まない。取り込むと「承知した」ことになり、
   * 次の突き合わせで相手の候補が落とされる。そこが①の副作用の正体だった。
   *
   * ただし、こちらが空にした（墓石）ときは同期と同じ決まりに任せる。
   * 墓石を表に出すと、相手の生きた中身が画面から消えてしまう。
   */
  let merged = false;
  if (old && !isTomb(old) && !vvDominates(note.version, old.version)) {
    if (isTomb(out)) {
      out = mergeRecord(old, out);
    } else {
      const { alts: _mine, ...mineClean } = out;
      const { alts: _old, ...oldClean } = old;
      const alts = pruneAlts([oldClean, ...collectAlts(old, out)], mineClean);
      out = alts.length ? { ...mineClean, alts } : mineClean;
    }
    merged = true;
  }

  try {
    if (isTomb(out)) {
      await store.tombNote(out);
      state.notes.delete(note.key);
    } else {
      await store.putNote(out);
      state.notes.set(note.key, out);
    }
    saveFailures.delete('note:' + note.key);      // 保存できたので、前の失敗は解く
  } catch (err) {
    saveFailures.add('note:' + note.key);
    toast('保存できませんでした: ' + err.message);
    return false;
  }
  renderMarkList();
  renderFilterPicker();
  /*
   * 触った条項号だけを塗り直す。
   *
   * 文言注釈（paintRanges）はここでは触らない。条項号のタグ・メモは
   * textMapOf が本文から外しているので、文言注釈の位置に影響しない。
   * 毎回すべての印を外して包み直していたが、まるごと無駄だった。
   */
  repaintNote(note.lawId, note.anchor);
  /*
   * 突き合わせが起きたなら、編集欄を作り直す。
   *
   * 作り直さないと、欄はこちらの古いオブジェクトを掴んだままなので、
   * 打つたびに同じ突き合わせを繰り返す。作り直せば、相手の版まで取り込んだ
   * 記録を掴み直すので、次からは普通の編集に戻る。
   * 表に出るのはこちらの中身なので、打ったものが消えることはない。
   */
  if (merged && state.selected === note.anchor
    && P().current && P().current.lawId === note.lawId) {
    toast('別の端末でも直されていました。両方残しました');
    renderNotePane();
  }
  // 設定で切ってあれば markSelBox が何もしない（上の注記）
  if (state.selected) markSelBox(findAnchorEl(state.selected, P()));
  const at = $('#saved-at');
  if (at && state.selected === note.anchor && P().current && P().current.lawId === note.lawId) {
    at.textContent = '最終更新 ' + new Date(note.updatedAt).toLocaleString('ja-JP');
  }
  return true;
}

/* ------------------------------------------------------ 文言へのメモ（範囲） */


async function loadRanges() {
  // 墓石は画面に出さない。読めない形のものも外す（loadNotes と同じ理由）
  const rows = await store.allRanges();
  const bad = rows.filter(r => rangeProblem(r, true));
  if (bad.length) toast('読めない文言注釈が ' + bad.length + '件あります（表示していません）');
  state.ranges = new Map(
    livingOnly(rows.filter(r => !rangeProblem(r, true))).map(r => [r.id, r]));
}

/** 現在の法令の範囲注釈を本文に塗る。位置が見つからないものは印を付けて残す。 */
function paintRanges() {
  state.orphanRanges = [];
  for (const pane of livePanes()) paintRangesIn(pane);
  renderOrphans();
}

/** 包んである印を、その場所から外して元の文に戻す。 */
function stripRangeMarks(root) {
  for (const m of $$('mark[data-range-id]', root)) {
    const parent = m.parentNode;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    m.remove();
    parent.normalize();
  }
  // 区切りの印は中身を持たないので、そのまま外す。片付けを忘れると重なって増える。
  for (const m of $$('span[data-slash-id]', root)) {
    const parent = m.parentNode;
    m.remove();
    parent.normalize();
  }
}

/** 文言注釈を1件、その条項号の中に置く。置けなければ false（要確認行き）。 */
function placeRange(el, r) {
  const map = textMapOf(el);
  // 指定の出現が無いときに最初の一致へ寄せると、別の文言に注釈が移ってしまう。
  // 「黙って別の場所に付けない」方針のとおり、見つからなければ要確認にする。
  const at = nthIndexOf(map.text, r.text, r.nth || 1);
  if (at < 0) return false;
  if (isSlash(r)) {
    // 「。」の直後に置く。文言そのものは包まない。
    placePointInMap(el, at + r.text.length,
      'slash' + (r.kind === 'dslash' ? ' dslash' : ''), r.id, map);
  } else {
    wrapInMap(el, at, at + r.text.length,
      'rng' + (r.color ? ' rng-' + r.color : '') + (r.memo ? ' has-memo' : ''), r.id);
  }
  return true;
}

function paintRangesIn(pane) {
  stripRangeMarks(pane.el);
  if (!pane.current) return;

  for (const r of state.ranges.values()) {
    if (r.lawId !== pane.current.lawId) continue;
    const el = findAnchorEl(r.anchor, pane);
    if (!el || !placeRange(el, r)) state.orphanRanges.push(r);
  }
}

/*
 * **いま本文に入っている印の素性。** 控え（キャッシュ）ではなく本文を読む。
 * 本文は view.js の4箇所で差し替わるので、控えを持つと古くなる。
 *
 * id ごとに class と包んでいる文字を集める。1つの記録が複数の mark に分かれて
 * 入ることがあるため（wrapInMap は文節ごとに包む）。区切りの印は中身を持たない。
 */
function domRangeSig(el) {
  const by = new Map();
  for (const m of $$('mark[data-range-id], span[data-slash-id]', el)) {
    const id = m.dataset.rangeId || m.dataset.slashId;
    const o = by.get(id) || { cls: m.className, text: '' };
    o.text += m.textContent;
    by.set(id, o);
  }
  return [...by.entries()]
    .map(([id, o]) => id + '\u0001' + o.cls + '\u0001' + o.text)
    .sort().join('\u0002');
}

/** これから描く印の素性。domRangeSig と同じ形に揃える（placeRange の class と同じ） */
function wantRangeSig(lawId, anchor) {
  const out = [];
  for (const r of state.ranges.values()) {
    if (!r || r.lawId !== lawId || r.anchor !== anchor) continue;
    const cls = isSlash(r)
      ? 'slash' + (r.kind === 'dslash' ? ' dslash' : '')
      : 'rng' + (r.color ? ' rng-' + r.color : '') + (r.memo ? ' has-memo' : '');
    out.push(r.id + '\u0001' + cls + '\u0001' + (isSlash(r) ? '' : (r.text || '')));
  }
  return out.sort().join('\u0002');
}

/*
 * 1つの条項号ぶんの文言注釈だけを塗り直す（repaintNote と同じ理由）。
 *
 * 要確認の一覧は全体を見て作るので、この条項号ぶんだけ入れ替える。
 *
 * **ifChanged を立てると、描く絵が変わらないときは本文を触らない。**
 *
 * iOS Safari では、本文の見た目が変わると法令全体ぶんの処理が走る。会社法
 * （要素 23,512）で1回 約710ms。色を押す経路はここを2回通っていた——押した
 * 直後（createRangeFrom）と、保存が終わった後（saveRange）。2回目は1回目と
 * 同じ絵を描き直すだけなので、**丸損だった。**
 *
 * 実機（iPhone 13 / iOS 18.6）で心拍の空きを数えて確かめた：
 *   717ms の止まり → 8ms おいて → 707ms の止まり（合計 1,490ms）
 * 手順と数字は measure/README.md。
 *
 * 立てるのは保存後の1回だけにしてある。版移行・区切りの印・削除など他の経路は
 * 従来どおり無条件に塗る（それらは絵が変わる前提で呼ばれる）。
 *
 * **文言メモはこの呼び出しに全面的に依存している。** 打っている間は塗り直しを
 * 一度も呼ばない（annot.js の memo.oninput）。点線の下線（has-memo）が出るのは
 * 保存後のここだけなので、素性に memo の有無を必ず含めること。
 */
function repaintRangesAt(lawId, anchor, ifChanged) {
  const panes = livePanes().filter(p => p.current && p.current.lawId === lawId);
  if (!panes.length) return;          // 開いていない法令。要確認の一覧も動かさない

  if (ifChanged) {
    /*
     * 判定で落ちたら、黙って塗らないのが最悪である（点線が出ない・一覧が古い）。
     * **落ちたら塗る側に倒す。**
     */
    let same = false;
    try {
      const want = wantRangeSig(lawId, anchor);
      same = panes.every(pane => {
        const el = findAnchorEl(anchor, pane);
        return el && domRangeSig(el) === want;
      });
    } catch (e) { same = false; }
    if (same) return;                 // 描く絵が同じ。本文も要確認の一覧も触らない
  }

  state.orphanRanges = state.orphanRanges
    .filter(r => !(r.lawId === lawId && r.anchor === anchor));
  for (const pane of panes) {
    const el = findAnchorEl(anchor, pane);
    if (el) stripRangeMarks(el);          // 先に外してから置く。順を逆にすると消える
    for (const r of state.ranges.values()) {
      if (r.lawId !== lawId || r.anchor !== anchor) continue;
      if (!el || !placeRange(el, r)) state.orphanRanges.push(r);
    }
  }
  renderOrphans();
}


/* ------------------------------------------------------- 区切りの印（/ //） */

/*
 * 紙の六法に手で引く「/」と同じもの。本文とただし書、前段と後段の境目に
 * 自分で引く。自動では引かない。
 *
 * 法令標準XMLは、ただし書を Sentence@Function="proviso" として持っているし、
 * 前段後段も Sentence が分かれている（民法339組・会社法339組など実測）。
 * それを読んで自動で出すこともできるが、そうしない。民法だけで339箇所に
 * 一斉に出ても、ほとんどは線を引きたい場所ではない。印を付ける行為そのものが
 * 読むことの一部であり、自動で出たものは自分が引いた線ではない。
 * 加えて、取り込んだデータには構造が無いことがある（民事訴訟規則は Function
 * ゼロ・文の分割もゼロ）。手で引く形なら、データの質に左右されない。
 *
 * 位置の持ち方は文言メモと同じ。「。」までの数文字と、その条項号の中で
 * 何番目の出現かで持つ。文字の位置では持たない。改正で一字変われば全部ずれる。
 *
 * 本文に「/」の文字は入れない。条文に無い文字なので、検索・コピー・書き出し・
 * 他の注釈の位置計算に混ざる。幅ゼロの印を置いて CSS で描く。
 */

const SLASH_KINDS = { slash: '/', dslash: '//' };

/** 区切りか。kind を持たない古い記録は、これまでどおり文言メモ。 */
function isSlash(r) { return !!(r && SLASH_KINDS[r.kind]); }

/**
 * el の中の pos 文字目に、幅ゼロの印を置く。
 * wrapInMap は正の長さが無いと何も作らないので、こちらは別に用意する。
 */
function placePointInMap(el, pos, cls, id, map0) {
  const map = map0 || textMapOf(el);
  const seg = map.nodes.find(x => pos >= x.start && pos <= x.end);
  if (!seg) return false;
  const node = seg.node;
  const off = pos - seg.start;
  const mark = document.createElement('span');
  mark.className = cls;
  mark.dataset.slashId = id;

  if (off <= 0) {
    node.parentNode.insertBefore(mark, node);
  } else if (off >= node.nodeValue.length) {
    // その文字ノードの末尾。親の末尾ではなく、この文字ノードのすぐ後ろに置く。
    // 親の末尾に付けると、後ろにぶら下がるメモより外に出てしまう。
    node.parentNode.insertBefore(mark, node.nextSibling);
  } else {
    const rest = node.splitText(off);
    rest.parentNode.insertBefore(mark, rest);
  }
  return true;
}

/*
 * 押した場所の近くにある「。」を探す。
 *
 * 「。」を一つずつ要素で包むことはしない。民法だけで3,000個を超えるので、
 * 読むための本文がそのぶん重くなる。押された座標から文字の位置を割り出し、
 * その前後だけを見る。
 */
function sentenceEndNear(x, y) {
  let node = null, off = 0;
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; off = r.startOffset; }
  } else if (document.caretPositionFromPoint) {
    const r = document.caretPositionFromPoint(x, y);
    if (r) { node = r.offsetNode; off = r.offset; }
  }
  if (!node || node.nodeType !== 3) return null;

  const el = node.parentElement && node.parentElement.closest('[data-anchor]');
  if (!el) return null;

  const map = textMapOf(el);
  const seg = map.nodes.find(s2 => s2.node === node);
  if (!seg) return null;
  const at = seg.start + off;

  // 押した位置の前後3文字だけを見る。離れた「。」には反応しない。
  const NEAR = 3;
  let best = -1;
  for (let d = 0; d <= NEAR; d++) {
    for (const i of [at + d, at - d]) {
      if (i < 0 || i >= map.text.length) continue;
      if (map.text[i] === '。') { best = i; break; }
    }
    if (best >= 0) break;
  }
  if (best < 0) return null;

  // 「。」までの数文字を覚える。これが位置決めの手がかりになる。
  const from = Math.max(0, best - 7);
  const text = map.text.slice(from, best + 1);
  let nth = 0;
  for (let i = 0; i + text.length <= best + 1; i++) {
    if (map.text.startsWith(text, i)) nth++;
  }
  // どの法令のどの面で押したかを一緒に持つ。バーを開いたまま別の法令へ
  // 移って押すと、この文言を別の法令に付けてしまう。
  const pane = P();
  return {
    anchor: el.dataset.anchor, text, nth, at: best + 1,
    lawId: pane.current && pane.current.lawId, paneIdx: pane.idx,
  };
}

/*
 * その場所にすでに区切りが付いているか。
 *
 * 印は幅ゼロなので、指で直接押すことはできない。「。」を押したときに、
 * 同じ場所の印を探して、種類の変更と削除の入口にする。
 */
function existingSlash(lawId, anchor, text, nth) {
  for (const r of state.ranges.values()) {
    if (!isSlash(r)) continue;
    if (r.lawId === lawId && r.anchor === anchor && r.text === text && (r.nth || 1) === nth) return r;
  }
  return null;
}

let slashPending = null;      // これから付ける位置、または付いている印

function showSlashBar(atRect, current) {
  const bar = $('#slashbar');
  bar.hidden = false;
  const w = bar.offsetWidth, h = bar.offsetHeight, pad = 12;
  bar.style.left = Math.min(Math.max(pad, atRect.left + atRect.width / 2 - w / 2),
    window.innerWidth - w - pad) + 'px';
  // 選択の色バーと同じ考え方で、下に出す。iOS の「コピー・調べる」と重ならない。
  const barEl = $('#bottombar');
  const floor = window.innerHeight - pad - (barEl && !barEl.hidden ? barEl.offsetHeight : 0);
  let top = atRect.bottom + 10;
  if (top + h > floor) top = atRect.top - h - 10;
  bar.style.top = Math.max(pad, top) + 'px';

  for (const b of $$('#slashbar button')) {
    b.classList.toggle('on', !!current && b.dataset.slash === current.kind);
  }
}

function hideSlashBar() { $('#slashbar').hidden = true; slashPending = null; }

/*
 * 印を付けた参照リンクを押したときに出すバー。
 * 置き方は区切りの印のバーと同じ（下に出し、入らなければ上へ回す）。
 */
let refPending = null;

function showRefBar(atRect) {
  const bar = $('#refbar');
  bar.hidden = false;
  const w = bar.offsetWidth, h = bar.offsetHeight, pad = 12;
  bar.style.left = Math.min(Math.max(pad, atRect.left + atRect.width / 2 - w / 2),
    window.innerWidth - w - pad) + 'px';
  const barEl = $('#bottombar');
  const floor = window.innerHeight - pad - (barEl && !barEl.hidden ? barEl.offsetHeight : 0);
  let top = atRect.bottom + 10;
  if (top + h > floor) top = atRect.top - h - 10;
  bar.style.top = Math.max(pad, top) + 'px';
}

function hideRefBar() { $('#refbar').hidden = true; refPending = null; }

function applyRefPick(kind) {
  const p = refPending;
  hideRefBar();
  if (!p) return;
  /*
   * 開いたときと同じ法令・同じ面でなければ何もしない。
   * バーを出したまま別の法令へ移ると、別の条文を指すことになる。
   */
  if (p.lawId && (!P().current || p.lawId !== P().current.lawId || p.paneIdx !== P().idx)) return;
  if (kind === 'go') { if (p.target.isConnected) followRef(p.target, false); return; }
  openRangePopover(p.id);
}

async function applySlash(kind) {
  const p = slashPending;
  hideSlashBar();
  if (!p || !P().current) return;

  // 開いたときと同じ法令・同じ面でなければ、何もしない。
  if (p.lawId && (p.lawId !== P().current.lawId || p.paneIdx !== P().idx)) return;

  if (p.id) {                                   // すでに付いている印を押した
    if (kind === 'none') { await deleteRange(p.id); return; }
    const rec = state.ranges.get(p.id);
    if (!rec) return;
    rec.kind = kind;
    /*
     * **先に塗ってから保存する**（色のボタンと同じ形）。
     *
     * v129 では色だけを直したので、ここは「保存が終わるまで線が変わらない」
     * ままだった。線が出るのは saveRange の末尾の repaintRangesAt なので、
     * IndexedDB の読み・書きとトランザクションの完了を待っていた。
     *
     * 待たない形にするだけで、費用は減っていない。減らしていないものを
     * 減らしたと書かないこと（v129 の註と同じ）。
     */
    repaintRangesAt(rec.lawId, rec.anchor);
    queueRangeSave(rec);
    return;
  }
  if (kind === 'none') return;

  const rec = {
    id: newRangeId(),
    lawId: P().current.lawId,
    anchor: p.anchor,
    kind,
    text: p.text,
    nth: p.nth,
    color: '', memo: '',
  };
  /*
   * **state.ranges に先に載せる。**
   *
   * repaintRangesAt は state.ranges を見て置き直すので、載せないと塗るものが
   * 無い。ここが rememberNote と同じ理由であり、同じ効きがある。
   *
   * 載せておくと、保存中に同じ条文を開き直しても同じ記録を掴む。載せないと
   * 別のオブジェクトができ、版が 1 から数え直しになる。vvDominates は等しい
   * 版を「含んでいる」と見るので、見ていない編集を承知したものとして扱い、
   * 黙って上書きする（Codex の指摘1と同じ形）。
   */
  state.ranges.set(rec.id, rec);
  repaintRangesAt(rec.lawId, rec.anchor);
  queueRangeSave(rec);
}

/** 選択範囲から範囲注釈を作る。単一の条項号の中に収まっている場合だけ。 */
function rangeFromSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  const el = r.startContainer.parentElement && r.startContainer.parentElement.closest('[data-anchor]');
  if (!el) return null;
  if (!el.contains(r.endContainer)) return null;            // 条文をまたぐ選択は受けない
  const endEl = r.endContainer.parentElement && r.endContainer.parentElement.closest('[data-anchor]');
  if (endEl !== el) return null;

  const map = textMapOf(el);
  const s = posInMap(map, r.startContainer, r.startOffset);
  const e = posInMap(map, r.endContainer, r.endOffset);
  if (s < 0 || e < 0 || e <= s) return null;

  // 前後の空白を落とすときは、数える基準の位置も一緒にずらす。
  // ずらさないと「甲、 甲」の後半を選んでも1番目の甲に付いてしまう。
  const picked = map.text.slice(s, e);
  const lead = picked.length - picked.replace(/^\s+/, '').length;
  const trail = picked.length - picked.replace(/\s+$/, '').length;
  const s2 = s + lead;
  const text = map.text.slice(s2, e - trail);
  if (!text) return null;

  // 同じ文言が何度も出る条文があるので、何番目の出現かを数えておく
  let nth = 0;
  for (let i = map.text.indexOf(text); i >= 0 && i <= s2; i = map.text.indexOf(text, i + 1)) nth++;

  return { anchor: el.dataset.anchor, text, nth: Math.max(1, nth), el };
}

/** 保存できたかを返す。理由は saveNote の注記を見よ。 */
/*
 * 文言メモを保存する。条項号の注釈（saveNote）と同じ約束で動かす。
 *
 * 前はDBの現状を見ずに、編集欄が掴んでいるレコードをそのまま書いていた。
 * 欄を開いたあとに同期で別の編集が入ると、色を1つ変えるだけで相手の
 * メモ本文が古い内容に戻り、衝突の候補も残らなかった。
 * saveNote には入れた仕組みが、こちらには無かった（レビューの指摘 R05）。
 */
async function saveRange(rec) {
  rec.updatedAt = Date.now();

  let old = null;
  try { old = await store.getRange(rec.id); }
  catch (e) { /* 読めなくても保存は続ける */ }

  /*
   * 版の継ぎ方は saveNote と同じ。墓石なら継ぎ（中身が無いので失うものがない）、
   * 生きている記録は継がない（継ぐと相手の編集を承知したことになる）。
   */
  const base = (old && isTomb(old)) ? vvMerge(rec.version, old.version) : rec.version;
  rec.version = vvBump(base, deviceId);

  let out = rec;
  let merged = false;
  if (old && !isTomb(old) && !vvDominates(rec.version, old.version)) {
    // 表に出すのは、いま触った方。相手は候補に回す（理由は saveNote の注記）
    const { alts: _mine, ...mineClean } = out;
    const { alts: _old, ...oldClean } = old;
    const alts = pruneAlts([oldClean, ...collectAlts(old, out)], mineClean);
    out = alts.length ? { ...mineClean, alts } : mineClean;
    merged = true;
  }

  try {
    await store.putRange(out);
  } catch (err) {
    saveFailures.add('range:' + rec.id);
    toast('文言メモを保存できませんでした: ' + err.message);
    return false;
  }
  saveFailures.delete('range:' + rec.id);         // 保存できたので、前の失敗は解く
  state.ranges.set(rec.id, out);
  // 触った条項号だけ（repaintNote と同じ理由）。
  // **第3引数：押した直後に描いた絵と同じなら本文を触らない。**
  // iOS で 約710ms の止まりが1回ぶん消える（repaintRangesAt の註）
  repaintRangesAt(rec.lawId, rec.anchor, true);
  renderMarkList();
  renderFilterPicker();
  /*
   * 突き合わせたなら編集欄を作り直す。作り直さないと、欄が古いレコードを
   * 掴んだまま、触るたびに同じ突き合わせを繰り返す（saveNote と同じ）。
   */
  if (merged && !$('#popover').hidden
    && $('#notes-body').querySelector('#range-del')) {
    toast('別の端末でも直されていました。両方残しました');
    openRangePopover(rec.id);
  }
  return true;
}

async function deleteRange(id) {
  const rec = state.ranges.get(id) || { id };
  /*
   * 墓石も行列を通す（queueRangeWork の註）。通さないと、色を押した直後に
   * 消したときに、待っていた色の保存が墓石の後から走り、**消した線が本文と
   * 一覧に戻る**（Codex の指摘2）。
   *
   * 版は行列の中で組む。外で組むと、待っている保存が rec.version を進める
   * 前の値を見るので、墓石が古い版を持つ。
   */
  /*
   * **先に消して見せてから、墓石を書く。**
   *
   * rec は上で掴んである。state.ranges から外しても墓石の材料は残る。
   * repaintRangesAt は「全部外してから state.ranges のぶんを置き直す」ので、
   * 先に外しておけば線は消える。
   */
  state.ranges.delete(id);
  if (rec.lawId && rec.anchor) repaintRangesAt(rec.lawId, rec.anchor);
  else paintRanges();                             // どこの印か分からないときは全部見る
  renderMarkList();
  renderFilterPicker();
  /*
   * **closePopover を墓石より前に置くのは、見た目のためだけではない。**
   *
   * closePopover は flushSave を呼ぶ（closePopoverKeepSelection）。flushSave の
   * 頭の startPendingSaves は同期に走るので、預かっていた保存はここで行列に
   * 入る。そのあとに墓石を入れれば、**墓石が最後に残る。**
   *
   * 逆だと、墓石を書いたあとに預かっていた保存が流れ込み、saveRange が墓石を
   * 見て版を継いで生きた記録を書く。**消したはずの線が戻る。** 文言メモの
   * 削除ボタンは pendingRange を手で捨てて避けていたが、applySlash の
   * 「なし」と要確認の一覧の削除は捨てていないので、現に踏めた。
   */
  closePopover();
  /*
   * 墓石も行列を通す（queueRangeWork の註）。通さないと、色を押した直後に
   * 消したときに、待っていた色の保存が墓石の後から走り、**消した線が本文と
   * 一覧に戻る**（Codex の指摘2）。
   *
   * 版は行列の中で組む。外で組むと、待っている保存が rec.version を進める
   * 前の値を見るので、墓石が古い版を持つ。
   */
  await queueRangeWork(() =>
    store.tombRange(rangeTomb(rec, Date.now(), vvBump(rec.version, deviceId))));
}

/* ----------------------------------------------------------- 括弧書き */

function clearParens(pane) {
  for (const el of $$('span.paren', pane.el)) {
    const parent = el.parentNode;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    el.remove();
    parent.normalize();
  }
}

/*
 * 法令の一文は括弧書きで長く伸びる。主文を追えるように、括弧の中を薄くする。
 * 括弧は入れ子になる（「（…（…）…）」）ので深さを数え、深いほど薄くする。
 *
 * **薄くする設定のときだけ包みを作る。** 薄さの指定は CSS が持つが、
 * 包み自体は作らない設定なら作らない（下の註。会社法で3千個になる）。
 * 設定を切り替えたときに、表示中の面ぶんを包み直す（view.js の
 * 括弧のピッカー）。
 *
 * **前はここに「常に印を付けておく」と書いてあった。** 実装を変えたのに
 * 註が残っていたので、外側と内側の註が互いに矛盾していた（Codex の指摘）。
 */
function paintParens(pane) {
  /*
   * まず外す。呼び直しは設定の切り替えで起きるので、外さずに包むと
   * 二重・三重に入れ子になって増えていく。clearParens はあったのに
   * どこからも呼ばれていなかった。
   */
  clearParens(pane);

  /*
   * 薄くしない設定なら、包み自体を作らない。
   *
   * 以前は常に包んでおき、薄くするかどうかはCSSだけで切り替えていた。
   * そのほうが切り替えは速いが、使わない人にも会社法で3千個ほどの
   * 包みを持たせることになる。切り替えたときにここを呼び直せば足りる。
   */
  if ((document.documentElement.dataset.paren || 'dim') !== 'dim') return;

  for (const el of $$('.para[data-anchor], .item[data-anchor]', pane.el)) {
    const map = textMapOf(el);
    const t = map.text;
    if (!t.includes('（')) continue;

    // 1文字ずつ深さを数える
    const depth = new Array(t.length).fill(0);
    let d = 0;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '（') d++;
      depth[i] = d;                       // 括弧そのものも中身と同じ深さにする
      if (t[i] === '）') d = Math.max(0, d - 1);
    }

    // 深さが同じ区間をまとめて包む。後ろから当てて位置がずれないようにする。
    const runs = [];
    for (let i = 0; i < t.length;) {
      if (depth[i] === 0) { i++; continue; }
      let j = i;
      while (j < t.length && depth[j] === depth[i]) j++;
      runs.push({ s: i, e: j, d: depth[i] });
      i = j;
    }
    for (let k = runs.length - 1; k >= 0; k--) {
      const r = runs[k];
      wrapInMap(el, r.s, r.e, 'paren p' + Math.min(r.d, 3), 'paren', 'span', map);
    }
  }
}

/* --------------------------------------------------------- メモの吹き出し */

let tipTimer = null;

function showTip(el, head, body) {
  const tip = $('#tip');
  tip.innerHTML = `<div class="tip-head">${esc(head)}</div>${esc(body)}`;
  tip.hidden = false;

  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth, h = tip.offsetHeight, pad = 10;
  tip.style.left = Math.min(Math.max(pad, r.left), window.innerWidth - w - pad) + 'px';
  const above = r.top - h - 8;
  tip.style.top = (above >= pad ? above : r.bottom + 8) + 'px';
}

function hideTip() {
  clearTimeout(tipTimer);
  $('#tip').hidden = true;
}

/**
 * カーソルを合わせたらメモを出す。
 * 文言メモは常に、条項号のメモは本文にぶら下げていないときだけ。
 */
function handleHover(e) {
  if (annotMode() === 'none') { hideTip(); return; }

  const mk = e.target.closest && e.target.closest('mark[data-range-id]');
  if (mk) {
    const rec = state.ranges.get(mk.dataset.rangeId);
    if (rec && rec.memo) {
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => showTip(mk, anchorLabel(rec.anchor) + '　の文言', rec.memo), 150);
      return;
    }
  }

  if (annotMode() !== 'all') {
    const el = e.target.closest && e.target.closest('[data-anchor]');
    // 操作中の面ではなく、カーソルがある面の法令で引く
    const pane = el && paneOf(el);
    if (el && pane && pane.current) {
      const n = state.notes.get(noteKey(pane.current.lawId, el.dataset.anchor));
      if (n && n.memo) {
        clearTimeout(tipTimer);
        tipTimer = setTimeout(() => showTip(el, anchorLabel(el.dataset.anchor), n.memo), 150);
        return;
      }
    }
  }
  hideTip();
}

const annotMode = () => document.documentElement.dataset.annot || 'all';

/** 選択直後に出る小さな色バー */
function showSelBar() {
  const bar = $('#selbar');
  const info = rangeFromSelection();
  if (!info) { bar.hidden = true; return; }

  const sel = window.getSelection();
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  bar.hidden = false;
  const w = bar.offsetWidth, h = bar.offsetHeight, pad = 12;
  bar.style.left = Math.min(Math.max(pad, rect.left + rect.width / 2 - w / 2),
    window.innerWidth - w - pad) + 'px';

  /*
   * 選択の「下」に出す。
   * iOS は選択すると「コピー・調べる」を選択の上に出してくるので、
   * こちらも上に出すと重なって押せなくなる。下なら競合しない。
   * 下に入らないときだけ上へ回す。
   */
  const barEl = $('#bottombar');
  const floor = window.innerHeight - pad
    - (barEl && !barEl.hidden ? barEl.offsetHeight : 0);
  let top = rect.bottom + 10;
  if (top + h > floor) top = rect.top - h - 10;
  bar.style.top = Math.max(pad, top) + 'px';
  bar.dataset.pending = JSON.stringify({ anchor: info.anchor, text: info.text, nth: info.nth });
}

function hideSelBar() { $('#selbar').hidden = true; }

async function createRangeFrom(color, openMemo) {
  const bar = $('#selbar');
  let pending;
  try { pending = JSON.parse(bar.dataset.pending || 'null'); } catch (e) { pending = null; }
  if (!pending || !P().current) return;

  const rec = {
    id: newRangeId(),
    lawId: P().current.lawId,
    anchor: pending.anchor,
    text: pending.text,
    nth: pending.nth,
    color: color || 'yellow',
    memo: '',
    /*
     * 作った時刻をここで入れる。**保存を待たずに欄を開くので、入れないと
     * 「最終更新」が空のままになる**（欄は開いたときの rec を見るだけで、
     * 保存が終わっても描き直さない）。saveRange が同じ欄を上書きするので、
     * 持たせても害はない。
     */
    updatedAt: Date.now(),
  };
  /*
   * **先に載せて、先に塗る**（applySlash の註と同じ）。
   *
   * ここが「文言に色」の入口である。v129 では色のパレット（すでにある印の
   * 色を変える方）だけを直したので、**新しく作る方は手つかずだった。**
   * 選択を外すのもバーを隠すのも欄を開くのも保存のうしろにあったため、
   * 押してから2秒ほど何も起きなかった。
   *
   * state.ranges に先に載せるのは、repaintRangesAt がそこを見て置き直す
   * からである。開く欄も id から state.ranges を引くので、載せてあれば
   * 保存を待たずに正しい記録を掴む。
   */
  state.ranges.set(rec.id, rec);
  repaintRangesAt(rec.lawId, rec.anchor);
  window.getSelection().removeAllRanges();
  hideSelBar();
  if (openMemo) openRangePopover(rec.id);
  queueRangeSave(rec);
}

