import { initDxTimer } from './dx-timer.js';
import { mascotImage } from './mascot.js';
import { resultBackground } from './result-background.js';
import { clearWord, trackLabel, trackNumber, rankWord, scoreNumber, achievementColour, achievementLabel, medalPair, problemCard, cardTone } from './maimai-glyphs.js';
import { startAutoSync } from './auto-sync.js';
import { cfRatingColor, cfToneColors, CF_TONE_COLORS as TRACK_TONE } from './cf-rating-colors.js';

/*
 * 随机练习 / 每日一题 / 段位認定 的页面逻辑。
 *
 * 这一页刻意**不缓存、不预取**任何题目信息：服务端在下发时就不给未开始的题号与链接
 * （见 src/dx/dan.ts 的口径 A），所以这里也没有任何「提前藏起来」的东西可以做 ——
 * 唯一的入口是 beginStage()，它在 claim 成功之后才拿到 url 并立刻跳转。
 * 自定义抽题（难度范围 + 标签）走同一条链：条件在 start 时发给服务端，
 * 题目照样只在服务端抽，页面在这之前拿不到它是哪一道。
 *
 * 结算是两层的，和街机原作一致：
 *   - 每道题做完 → 单题结算（复用 public/dx-result.css 那套，与普通计时结算同一张皮）；
 *   - 四道打完 → 段位認定结算页（`合格`/`不合格` 印章 + 逐题卡 + 合计）。
 * 轮询只调 /api/dan/settle（只结算不抽题），所以出了成绩会停在结算上；
 * 下一道由用户在单题结算上点「抽选下一题」才抽（/api/dan/next）。
 */

const $ = (id) => document.getElementById(id);
const KIND_LABEL = { challenge: '四题挑战', single: '随机练习', daily: '每日一题' };
const STATUS_LABEL = { active: '进行中', cleared: '通过', failed: '未通过', abandoned: '已放弃' };
const OUTCOME_LABEL = { cleared: '可', timeout: '不可', interrupted: '中断' };
const STATUS_CLASS = { active: 'idle', cleared: 'ok', failed: 'bad', abandoned: 'bad' };
/** 结算页的印章文字：对齐原作的「合格 / 不合格」。 */
const VERDICT_TEXT = { cleared: '合格', failed: '不合格', abandoned: '中断' };
/** 页面加载时，结束在这个秒数以内的一轮会把结算补弹一次（只补一次，不反复弹旧成绩）。 */
const FRESH_RUN_SECONDS = 90;

const tz = -new Date().getTimezoneOffset();
let userId = null;
let board = null;
let clockOffset = 0;
let pollTimer = null;
let tickTimer = null;
let lastActiveId = null;
let busy = false;
/** 已经弹过结算的那几道题（`sessionId:index`），避免轮询反复弹窗。 */
let shownStages = null;
/** 待展示的单题结算；有值就弹。 */
let pendingSheet = null;

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
const field = (root, selector) => root.querySelector(selector);

function setMessage(text, isError = false) {
  $('message').textContent = text || '';
  $('message').classList.toggle('error', Boolean(isError));
}

async function request(path, options = {}) {
  const res = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(20000), ...options });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) throw new Error(body?.error || `请求失败（HTTP ${res.status}）`);
  return body ?? {};
}
const get = (path) => request(path);
const post = (path, body) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const serverNow = () => Date.now() / 1000 + clockOffset;
const fmtClock = (seconds) => {
  const total = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};
const fmtLimit = (seconds) => `${Math.round(seconds / 60)} 分钟`;
const fmtDuration = (seconds) => (seconds == null ? '—'
  : seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒` : `${seconds} 秒`);
const fmtHMS = (seconds) => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  .map((n) => String(n).padStart(2, '0')).join(':');
const signed = (value, digits = 1) => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;

function difficultyNode(value, caption) {
  const wrap = el('div', 'dan-difficulty');
  wrap.append(document.createTextNode(String(value)), el('small', '', caption));
  return wrap;
}

/** DX Rating 的分段数字（与 dx-timer.js 同一套 class，样式来自 dx-result.css）。 */
function ratingDigits(text) {
  const host = el('strong');
  host.setAttribute('aria-label', text);
  for (const character of text.padStart(Math.max(6, text.length), ' ')) {
    const node = el('span', character === '.' ? 'dx-rating-point' : 'dx-rating-digit');
    node.dataset.empty = String(character === ' ');
    node.setAttribute('aria-hidden', 'true');
    if (character === ' ') node.textContent = '\u00a0'; else node.textContent = character;
    host.append(node);
  }
  return host;
}

const pageParams = new URLSearchParams(location.search);
const requested = pageParams.get('mode');
const modes = document.querySelectorAll('.practice-modes a');
const mode = [...modes].some(link => link.dataset.mode === requested) ? requested : 'timer';
const markMode = current => {
  for (const link of modes) {
    if (link.dataset.mode === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
};
markMode(mode);

async function boot() {
  const { users, accounts } = await get('/api/meta');
  const self = users.find(user => user.is_self);
  const preferred = mode === 'timer' ? users.find(user => user.id === Number(pageParams.get('user'))) : null;
  userId = (preferred || self)?.id ?? null;
  const preview = pageParams.get('resultPreview') === '1';
  if (!preview && !accounts.some(a => a.user_id === userId && a.platform === 'codeforces' && !a.is_archived)) {
    $('bindAccount').hidden = false;
    setMessage('请先为' + (preferred ? preferred.name : '自己') + '绑定 Codeforces 账号。');
    return;
  }
  // Direct timer links skip the random pool. The timer endpoint also checks for active runs.
  const data = preview || requested === 'timer' ? null : await get(`/api/dan?user=${userId}&tz=${tz}`);
  const justFinished = !requested && data?.history.some(row => row.finishedAt && data.serverNow - row.finishedAt < FRESH_RUN_SECONDS);
  if (!data || (!data.active && ((mode === 'timer' && !justFinished) || data.timerRunning))) {
    markMode('timer');
    await openTimer(users, accounts);
    startAutoSync();
    return;
  }
  acceptBoard(data);
  startAutoSync(refresh);
}

// Only leave the practice center if this exact result made the B50.
async function openBoard({ userId, problemId, seconds }) {
  const { board } = await get('/api/dx?user=' + userId);
  const selected = [...board.old, ...board.current].some(({ entry }) =>
    entry?.problemId === problemId && entry.recordedSeconds === seconds);
  if (selected) location.assign('/dx.html?' + new URLSearchParams({ user: userId, focus: problemId, seconds }));
}

async function openTimer(users, accounts) {
  const select = $('timerUser');
  for (const user of users) {
    if (accounts.some(a => a.user_id === user.id && a.platform === 'codeforces' && !a.is_archived)) {
      select.add(new Option(user.name + (user.is_self ? '（我）' : ''), user.id));
    }
  }
  select.value = String(userId);
  select.onchange = () => location.assign('/dan.html?mode=timer&user=' + select.value);
  $('timerPanel').hidden = false;
  $('timerProblem').value = (pageParams.get('problem') || '').slice(0, 300);
  if (pageParams.get('kind') === 'repeat') $('timerKind').value = 'repeat';
  for (const id of ['timerHistory', 'timerManual']) $(id).href += '&user=' + userId;
  const timerController = initDxTimer({
    getUser: () => userId, onResultClose: openBoard,
    onActiveRun: () => location.replace('/dan.html?mode=current&user=' + userId),
  });
  await timerController.refresh();
  if (!timerController.running() && !pageParams.has('resultPreview')) {
    ($('timerProblem').value ? $('timerStart') : $('timerProblem')).focus({ preventScroll: true });
  }
  if (pageParams.get('resultPreview') === '1') {
    const previewDifficulty = pageParams.get('difficulty');
    const previewRating = pageParams.get('rating');
    const rating = previewRating === null || previewRating.trim() === ''
      ? 1523.4 : Number(previewRating);
    timerController.previewResult({
      problemId: pageParams.get('problem') ?? '1999A',
      result: {
        dailyTrack: 3,
        difficulty: previewDifficulty === null ? '1700' : (previewDifficulty.trim() === '' ? null : previewDifficulty),
        title: pageParams.get('title') ?? 'Two Permutations',
        practiceKind: 'first',
        seconds: 1837,
        // 段位不用给：弹窗按达成率自己查表（评级只跟达成率有关），
        // 这样显示的数字和段位不会打架
        score: { achievementShown: 98.7654, rating },
        comparison: { previousScore: { achievementShown: 97.2, rating: rating - 23.3 }, ratingAfter: rating, ratingDelta: 23.3 },
        verdicts: { AC: 12, WA: 0, TLE: 0, RE: 0, CE: 0 },
      },
    });
  }
}

async function refresh() {
  const data = await get(`/api/dan?user=${userId}&tz=${tz}`);
  if (data.timerRunning) {
    location.replace('/dan.html?mode=timer&user=' + userId);
    return;
  }
  acceptBoard(data);
}

function acceptBoard(data) {
  const current = data.active?.kind ?? (mode === 'timer' ? data.history[0]?.kind ?? 'single' : mode);
  markMode(current);
  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== current;
  board = data;
  clockOffset = data.serverNow - Date.now() / 1000;
  render();
}

function render() {
  if (!board) return;
  detectFinished();
  renderIdle();
  renderActive();
  renderHistory();
  schedule();
  drainSheet();
}

/**
 * 找出「刚刚结算」的那道题。
 * 第一次渲染只建立基线，不弹窗 —— 否则中途刷新页面会把旧成绩全部弹一遍。
 */
/** 已结束的一轮要弹哪一屏：有成绩就弹最后一道的单题结算，按钮上给「查看本轮结算」。 */
function sheetFor(run, finished) {
  const last = run.stages.filter((stage) => stage.outcome).at(-1) ?? null;
  return last ? { session: run, stage: last, finished, run } : { session: run, stage: null, finished, run };
}

function detectFinished() {
  const session = board.active;
  const settled = new Set();
  if (session) {
    for (const stage of session.stages) if (stage.outcome) settled.add(`${session.id}:${stage.index}`);
    // 记下来：下一帧 active 消失时就靠它判断「刚刚结束的是哪一轮」。
    lastActiveId = session.id;
  }

  if (shownStages === null) {
    shownStages = settled;
    if (session && session.stages.at(-1)?.outcome) pendingSheet = { session, stage: session.stages.at(-1), finished: false };
    // 页面加载时这一轮其实已经打完了（服务端的同步任务常常比刷新更快把 AC 结算掉）：
    // 把结果补给你，但只补刚结束不久的那一轮，避免每次打开页面都把旧成绩弹一遍。
    if (!session) {
      const run = (board.history ?? []).find((row) => row.finishedAt !== null && serverNow() - row.finishedAt < FRESH_RUN_SECONDS);
      if (run) {
        for (const stage of run.stages) shownStages.add(`${run.id}:${stage.index}`);
        pendingSheet = sheetFor(run, true);
      }
    }
    return;
  }

  if (session) {
    const fresh = session.stages.filter((stage) => stage.outcome && !shownStages.has(`${session.id}:${stage.index}`));
    shownStages = settled;
    if (fresh.length) pendingSheet = { session, stage: fresh[fresh.length - 1], finished: false };
    return;
  }

  // 进行中的那一轮消失了：刚打完（或刚被放弃）。
  if (lastActiveId) {
    const finished = (board.history ?? []).find((run) => run.id === lastActiveId);
    lastActiveId = null;
    if (finished) {
      const key = finished.stages.map((stage) => `${finished.id}:${stage.index}`).filter((k) => !shownStages.has(k));
      for (const stage of finished.stages) shownStages.add(`${finished.id}:${stage.index}`);
      setMessage(`本轮已结束：${STATUS_LABEL[finished.status] ?? finished.status}${finished.totalRating === null ? '' : ` · 总分 ${finished.totalRating.toFixed(1)}`}`, finished.status !== 'cleared');
      // 最后一道的单题结算先弹，按钮上给「查看本轮结算」；没有可弹的就直接弹整轮。
      pendingSheet = key.length ? sheetFor(finished, true) : { session: finished, stage: null, finished: true, run: finished };
    }
  }
}

function tierButton(tier, kind) {
  const button = el('button', 'dan-tier');
  button.type = 'button';
  button.append(el('strong', '', tier.name.replace('段位', '')));
  const timing = kind === 'challenge' ? '' : ' · 限时 ' + fmtLimit(tier.limitSeconds);
  button.append(el('small', '', `${tier.minRating}–${tier.maxRating}${timing}`));
  if (tier.draw === 'problem') button.append(el('small', 'dan-tier-warn', '每道题的抽中机会相同'));
  else if (tier.perStageLimit) button.append(el('small', 'dan-tier-warn', '每个难度的抽中机会相同'));
  button.disabled = busy;
  button.addEventListener('click', () => startRun(kind, tier.key));
  return button;
}

function renderIdle() {
  const session = board.active;
  $('idle').hidden = Boolean(session);
  if (session) return;

  $('dailyDate').textContent = board.dateKey ?? '';
  const dailyHost = $('dailyDifficulty');
  dailyHost.replaceChildren();
  if (board.daily) dailyHost.append(difficultyNode(board.daily.difficulty, '今日难度 · CF 官方 Rating'));
  else dailyHost.append(el('p', 'dan-note', board.poolReady ? '推荐范围内暂无可抽题目。' : '题库尚未加载。'));
  $('dailyStart').disabled = busy || (board.poolReady && !board.daily);

  const singles = $('singleTiers');
  singles.replaceChildren(...(board.tiers ?? []).map((tier) => tierButton(tier, 'single')));
  const challenges = $('challengeTiers');
  challenges.replaceChildren(...(board.tiers ?? []).map((tier) => tierButton(tier, 'challenge')));
  const randoms = $('randomTiers');
  randoms.replaceChildren(...(board.randomTiers ?? []).map((tier) => tierButton(tier, 'challenge')));
  renderTagCloud();
}

/** 选中的标签存在这里（Set），点标签切换；空集 = 不限标签。 */
const pickedTags = new Set();

/** 计数器要说清两件事：选了几个、多个标签之间是「含任一」而不是「全含」。 */
function syncTagCount() {
  $('tagCount').textContent = pickedTags.size ? `已选 ${pickedTags.size} 个 · 匹配任一标签` : '不限标签';
}

function renderTagCloud() {
  const host = $('tagCloud');
  host.replaceChildren();
  const tags = board.tags ?? [];
  const known = new Set(tags.map((tag) => tag.name));
  // 缓存刷新后个别标签可能消失：留在选择集里只会让服务端拒一次，先清掉。
  for (const name of pickedTags) if (!known.has(name)) pickedTags.delete(name);
  if (!tags.length) {
    host.append(el('span', 'dan-note', board.poolReady ? '标签暂不可用，抽题时会尝试更新。' : '题库尚未加载。'));
  } else {
    for (const tag of tags) {
      const chip = el('button', 'dan-tag');
      chip.type = 'button';
      chip.append(document.createTextNode(tag.name), el('small', '', String(tag.count)));
      chip.classList.toggle('on', pickedTags.has(tag.name));
      chip.addEventListener('click', () => {
        if (pickedTags.has(tag.name)) pickedTags.delete(tag.name); else pickedTags.add(tag.name);
        chip.classList.toggle('on', pickedTags.has(tag.name));
        syncTagCount();
      });
      host.append(chip);
    }
  }
  syncTagCount();
}

function progressBar(session) {
  const bar = el('div', 'dan-progress');
  for (let index = 1; index <= session.stageCount; index += 1) {
    const stage = session.stages.find((row) => row.index === index);
    const cls = !stage ? '' : stage.outcome === 'cleared' ? 'done' : stage.outcome ? 'fail' : 'now';
    bar.append(el('span', `dan-pip ${cls}`.trim()));
  }
  return bar;
}

function stageCard(session, stage) {
  const card = el('div', 'dan-stage');
  const head = el('div', 'dan-stage-head');
  head.append(el('strong', '', `第 ${stage.index} / ${session.stageCount} 道`));
  if (stage.claimed && stage.startedAt && session.life) {
    const clock = el('span', 'dan-clock'); clock.dataset.started = String(stage.startedAt); head.append(clock);
  } else if (stage.claimed && stage.deadlineAt) {
    const clock = el('span', 'dan-clock');
    clock.dataset.deadline = String(stage.deadlineAt);
    head.append(clock);
  } else {
    head.append(el('span', 'dan-chip', '还没开始'));
  }
  card.append(head);
  card.append(difficultyNode(stage.difficulty, '题目难度 · CF 官方 Rating'));

  const actions = el('div', 'dan-actions');
  if (!stage.claimed) {
    card.append(el('p', 'dan-note', '准备好后点击「开始做题」，揭晓题目并开始计时。'));
    const start = el('button', 'btn btn-primary', '开始做题');
    start.type = 'button';
    start.disabled = busy;
    start.addEventListener('click', () => beginStage(session));
    actions.append(start);
  } else {
    const go = el('a', 'btn btn-primary', '回到 Codeforces');
    go.href = stage.problemUrl ?? '#';
    go.rel = 'noreferrer noopener';
    go.target = '_blank';
    actions.append(go);
    const done = el('button', 'btn btn-ghost', '立即检查 AC');
    done.type = 'button';
    done.disabled = busy;
    done.addEventListener('click', () => settleNow());
    actions.append(done);
    if (stage.problemId) actions.append(el('span', 'dan-chip', stage.problemId));
  }
  card.append(actions);
  return card;
}

function renderActive() {
  const host = $('active');
  host.replaceChildren();
  const session = board.active;
  host.hidden = !session;
  if (!session) return;

  const head = el('div', 'dan-active-head');
  head.append(el('h2', '', `${session.tierName.replace('段位', '')} · ${KIND_LABEL[session.kind] ?? session.kind}`));
  head.append(el('span', `dan-badge ${STATUS_CLASS[session.status] ?? 'idle'}`, STATUS_LABEL[session.status] ?? session.status));
  // 逐题限时的模式报不出确定的数，就照实说（与档位按钮同一句话）。
  head.append(el('span', 'dan-chip', session.life ? '共享时间槽 · 四题独立计时' : session.perStageLimit ? '限时按当题难度' : `限时 ${fmtLimit(session.limitSeconds)} / 道`));
  head.append(el('span', 'dan-chip', `${session.minRating}–${session.maxRating}`));
  if (session.tags?.length) head.append(el('span', 'dan-chip', `标签：${session.tags.join('、')}`));
  host.append(head);
  host.append(progressBar(session));
  if (session.life) host.append(lifePanel(session));

  const current = session.stages.find((stage) => !stage.outcome);
  if (current) host.append(stageCard(session, current));
  else if (session.stages.some((stage) => stage.outcome)) {
    // 出了成绩就停在这儿，等用户点了「抽选下一题」再抽。
    const last = session.stages.filter((stage) => stage.outcome).at(-1);
    host.append(el('p', 'dan-note', `第 ${last.index} 道已完成，计时已暂停。`));
    const next = el('button', 'btn btn-primary', '开始下一题');
    next.disabled = busy; next.addEventListener('click', () => settleThenDraw()); host.append(next);
  }
  if (session.stages.some((stage) => stage.outcome)) {
    const review = el('button', 'btn btn-ghost', '查看上一题结算');
    review.type = 'button';
    review.addEventListener('click', () => { pendingSheet = { session, stage: session.stages.filter((s) => s.outcome).at(-1), finished: false }; drainSheet(); });
    const actions0 = el('div', 'dan-actions');
    actions0.append(review);
    host.append(actions0);
  }

  const settled = session.stages.filter((row) => row.outcome);
  if (settled.length) {
    const list = el('div', 'dan-run-list');
    for (const stage of settled) list.append(settledLine(stage));
    host.append(list);
  }

  const actions = el('div', 'dan-actions');
  const abandon = el('button', 'btn btn-ghost', '放弃这一轮');
  abandon.type = 'button';
  abandon.disabled = busy;
  abandon.addEventListener('click', () => abandonRun(session.id));
  actions.append(abandon);
  host.append(actions);
}

function settledLine(stage) {
  const row = el('div', 'dan-run-row');
  row.append(el('span', '', `#${stage.index}`));
  const middle = el('span');
  middle.append(document.createTextNode(`${stage.difficulty} 分`));
  if (stage.rank) middle.append(document.createTextNode(` · ${stage.rank} ${stage.achievement?.toFixed(2) ?? ''}%`));
  if (stage.rating !== null) middle.append(document.createTextNode(` · ${stage.rating.toFixed(1)} 分`));
  middle.append(document.createTextNode(` · ${OUTCOME_LABEL[stage.outcome] ?? stage.outcome}`));
  row.append(middle);
  row.append(el('span', '', stage.problemId ?? '—'));
  return row;
}

function renderHistory() {
  const host = $('history');
  host.replaceChildren();
  const runs = board.history ?? [];
  host.closest('.dan-history').hidden = !runs.length;
  for (const run of runs) host.append(runCard(run));
}

function runCard(run) {
  const card = el('article', 'dan-run');
  const head = el('div', 'dan-run-head');
  head.append(el('strong', '', `${run.tierName.replace('段位', '')} · ${KIND_LABEL[run.kind] ?? run.kind}`));
  head.append(el('span', `dan-badge ${STATUS_CLASS[run.status] ?? 'idle'}`, STATUS_LABEL[run.status] ?? run.status));
  head.append(el('span', 'dan-chip', new Date(run.startedAt * 1000).toLocaleString('zh-CN', { hour12: false })));
  if (run.tags?.length) head.append(el('span', 'dan-chip', `标签：${run.tags.join('、')}`));
  if (run.totalRating !== null) head.append(el('span', 'dan-total', `总分 ${run.totalRating.toFixed(1)}`));
  card.append(head);

  const list = el('div', 'dan-run-list');
  for (const stage of run.stages) {
    const row = el('div', 'dan-run-row');
    row.append(el('span', '', `#${stage.index}`));
    const middle = el('span');
    middle.append(document.createTextNode(`${stage.difficulty} 分`));
    if (stage.rank) middle.append(document.createTextNode(` · ${stage.rank}`));
    if (stage.achievement !== null) middle.append(document.createTextNode(` · ${stage.achievement.toFixed(2)}%`));
    if (stage.seconds !== null) middle.append(document.createTextNode(` · ${fmtDuration(stage.seconds)}`));
    if (stage.outcome) middle.append(document.createTextNode(` · ${OUTCOME_LABEL[stage.outcome] ?? stage.outcome}`));
    row.append(middle);
    if (stage.problemUrl) {
      const link = el('a', '', stage.problemId);
      link.href = stage.problemUrl;
      link.rel = 'noreferrer noopener';
      row.append(link);
    } else {
      row.append(el('span', '', '—'));
    }
    list.append(row);
  }
  card.append(list);

  const actions = el('div', 'dan-actions');
  const open = el('button', 'btn btn-ghost', '查看结算');
  open.type = 'button';
  open.addEventListener('click', () => openRunResult(run));
  actions.append(open);
  card.append(actions);
  return card;
}

/* ---------------- 单题结算（与普通计时结算同一张皮） ---------------- */

let stageDialog = null;
function buildStageDialog() {
  const dialog = el('dialog', 'dx-result');
  dialog.setAttribute('aria-labelledby', 'danResultTitle');
  dialog.innerHTML = `<div class="dx-result-sheet">
    <button class="dx-result-close" type="button" aria-label="关闭结算">×</button>
    <div class="dx-result-kicker"><span class="dx-result-track-word"></span><b>01</b><span class="dx-result-context"></span></div>
    <h2 id="danResultTitle" class="dx-result-clear"></h2>
    <div class="dx-result-track"></div>
    <section class="dx-result-achievement-section" aria-label="达成率结算">
      <div class="dx-result-achievement-top"><div class="dx-result-achievement-label"></div></div>
      <div class="dx-result-achievement"><span class="dx-result-achievement-value"></span></div>
    </section>
    <div class="dx-result-main"><div class="dx-result-performance"><div class="dx-result-rank" aria-label="本次评级"></div><div class="dx-result-badges"></div></div>
      <div class="dx-result-side"><figure class="dx-result-mascot" aria-hidden="true"></figure><div class="dx-result-detail"><div class="dx-result-time"><small>PLAY TIME</small><strong></strong><small class="dx-result-limit"></small></div><div class="dx-result-verdicts" aria-label="本次提交判定"></div><div class="dx-result-rating"><small>Rating</small><strong></strong><span class="dx-result-single-delta"></span></div></div></div>
    </div>
    <div class="dx-result-bottom"><div class="dx-result-total"><div class="dx-result-total-label"><b>DX</b><span>RATING</span></div><div class="dx-result-total-score"><strong></strong></div><span class="dx-result-total-delta"></span></div>
    <div class="dx-result-footer"><button class="dx-result-next" type="button">下一步 <span aria-hidden="true">›</span></button></div></div>
    <div class="dan-sheet-strip"></div></div>`;
  document.body.append(dialog);
  field(dialog, '.dx-result-close').addEventListener('click', () => dialog.close());
  return dialog;
}

function showStageSheet(pending) {
  const { session, stage, finished } = pending;
  if (!stage) { openRunResult(pending.run ?? session); return; }
  stageDialog ??= buildStageDialog();
  const dialog = stageDialog;
  const score = stage.comparison?.currentScore ?? null;
  const comparison = stage.comparison ?? null;

  field(dialog, '.dx-result-track-word').replaceChildren(trackLabel());
  field(dialog, '.dx-result-kicker b').replaceChildren(trackNumber(String(stage.index).padStart(2, '0')));
  field(dialog, '.dx-result-context').textContent = `${session.tierName.replace('段位', '')} · 第 ${stage.index} / ${session.stageCount} 题`;
  const title = field(dialog, '#danResultTitle');
  if (stage.life) {
    const stamp = el('img', 'dan-stage-stamp');
    stamp.src = stage.life.failed ? '/assets/maimai/stamp-fail.png' : '/assets/maimai/stamp-clear.png';
    stamp.alt = stage.life.failed ? '不可' : '可';
    title.replaceChildren(stamp);
  } else if (stage.outcome === 'cleared') title.replaceChildren(clearWord());
  else title.textContent = stage.outcome === 'timeout' ? 'TIME UP' : 'INTERRUPTED';
  const color = cfRatingColor(stage.difficulty), tone = cardTone(color.tone);
  const card = field(dialog, '.dx-result-track');
  card.dataset.ratingTone = color.tone;
  card.style.setProperty('--mm-plate', `url('/assets/mm-result/${tone.plate}')`);
  card.style.setProperty('--mm-field', tone.field);
  card.style.setProperty('--mm-plate-filter', tone.filter);
  const [main, deep] = cfToneColors(color.tone);
  card.style.setProperty('--track-main', main); card.style.setProperty('--track-deep', deep);
  card.replaceChildren(problemCard({ problemId: stage.problemId, kind: KIND_LABEL[session.kind] ?? session.kind,
    title: stage.title, difficulty: stage.difficulty, tone: color.tone }));
  field(dialog, '.dx-result-achievement-label').replaceChildren(achievementLabel());
  field(dialog, '.dx-result-achievement-value').replaceChildren(stage.achievement == null
    ? document.createTextNode('没有成绩') : scoreNumber(`${stage.achievement.toFixed(4)}%`, { colour: achievementColour(stage.achievement) }));
  field(dialog, '.dx-result-rank').replaceChildren(rankWord(stage.rank ?? '—'));
  resultBackground(field(dialog, '.dx-result-sheet'), stage.rank);
  const previous = comparison?.previousScore ?? null;
  const mascot = field(dialog, '.dx-result-mascot');
  if (!mascot.firstChild) mascot.append(mascotImage({ className: 'dx-result-mascot-img' }));
  field(dialog, '.dx-result-time strong').textContent = stage.seconds === null ? '—' : fmtHMS(stage.seconds);
  field(dialog, '.dx-result-limit').textContent = session.life ? '本题实际用时 · 不含扣时' : `限时 ${Math.round(stage.limitSeconds / 60)}:00`;
  field(dialog, '.dx-result-rating strong').textContent = stage.rating === null ? '—' : stage.rating.toFixed(1);
  field(dialog, '.dx-result-rating').lastElementChild.textContent = previous && score ? signed(score.rating - previous.rating, 1) : '';

  // AC / CS 勋章
  const verdicts = stage.verdicts ?? {};
  const cleanSolve = (verdicts.AC ?? 0) > 0 && Object.entries(verdicts).every(([verdict, count]) => verdict === 'AC' || count === 0);
  field(dialog, '.dx-result-badges').replaceChildren(medalPair({ cleanSolve, accepted: (verdicts.AC ?? 0) > 0 }));
  const verdictHost = field(dialog, '.dx-result-verdicts');
  verdictHost.replaceChildren();
  for (const verdict of ['AC', 'WA', 'TLE', 'RE', 'CE', 'MLE', 'OTHER']) {
    const count = verdicts[verdict] ?? 0;
    if (!count && ['MLE', 'OTHER'].includes(verdict)) continue;
    const tag = el('div', `dx-result-verdict dx-result-verdict-${verdict.toLowerCase()}`);
    tag.append(el('span', '', verdict), el('strong', '', String(count)));
    verdictHost.append(tag);
  }

  const totalHost = field(dialog, '.dx-result-total-score');
  totalHost.replaceChildren();
  const totalFrame = field(dialog, '.dx-result-total');
  if (comparison) {
    const totalText = Number(comparison.ratingAfter).toFixed(1);
    totalHost.append(ratingDigits(totalText));
    field(dialog, '.dx-result-total-delta').textContent = signed(Number(comparison.ratingDelta), 1);
    const color = cfRatingColor(Number(comparison.ratingAfter));
    totalFrame.dataset.ratingTone = color.tone;
    totalFrame.title = `DX Rating · ${color.label}（${color.range}）`;
  } else {
    totalHost.append(ratingDigits('—'));
    field(dialog, '.dx-result-total-delta').textContent = '—';
    delete totalFrame.dataset.ratingTone;
    totalFrame.title = '本次没有生成 B50 对比（超时或中断不计分）';
  }

  const done = session.stages.filter((row) => row.outcome);
  const accumulated = done.reduce((sum, row) => sum + (row.rating ?? 0), 0);
  const strip = field(dialog, '.dan-sheet-strip');
  strip.replaceChildren(
    el('span', '', `本轮 ${done.length} / ${session.stageCount} 完成`),
    el('span', '', `已累计 ${accumulated.toFixed(1)} 分`),
    el('span', '', finished || done.length >= session.stageCount ? '本轮已打完'
      // 随机段位下一道还没抽出来，限时是多少现在还不知道 —— 不编一个数字。
      : session.perStageLimit ? '下一道限时按当题难度'
        : `下一道仍是${session.tierName.replace('段位', '')}，限时 ${fmtLimit(session.limitSeconds)}`),
  );

  if (stage.life) {
    strip.replaceChildren(
      el('span', 'dan-stage-verdict', stage.life.failed ? '不可 · 本轮已失去合格资格' : '可 · 本题完成'),
      el('span', '', `剩余 ${fmtClock(stage.life.remainingSeconds)}`),
      el('span', '', `扣时 ${fmtClock(stage.life.penaltySeconds)}`),
      el('span', 'dan-recovery-earned', stage.index >= session.stageCount ? '本轮结束' : stage.life.recoverySeconds ? `待恢复 +${fmtClock(stage.life.recoverySeconds)}` : '无时间恢复'),
    );
  }
  dialog.dataset.stageVerdict = stage.life?.failed ? 'failed' : 'cleared';
  const next = field(dialog, '.dx-result-next');
  const isLast = finished || done.length >= session.stageCount;
  next.textContent = isLast ? '查看本轮结算 ›' : '返回挑战 ›';
  next.onclick = () => { dialog.close(); if (isLast) openRunResult(pending.run ?? session); else { render(); $('active').scrollIntoView({ behavior: 'smooth', block: 'center' }); } };

  if (!dialog.open) dialog.showModal();
}

/** 轮询/按钮触发的「只结算」：不抽题。 */
async function settleNow() {
  if (busy) return;
  busy = true;
  try {
    const data = await post('/api/dan/settle', { userId, tz });
    clockOffset = data.serverNow - Date.now() / 1000;
    await refresh();
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    busy = false;
    render();
  }
}

/** 「抽选下一题」：这一步才真的抽。 */
function reserveProblemTab() {
  const tab = window.open('about:blank', '_blank');
  if (tab) {
    tab.opener = null;
    tab.document.title = '准备下一题 · Algorithm DX';
    tab.document.body.textContent = '正在准备题目，请稍候。练习页面会保留倒计时。';
    tab.document.body.style.cssText = 'margin:0;padding:48px;background:#0b0f16;color:#dcecff;font:18px system-ui';
    window.focus();
  }
  return tab;
}
async function openClaimedStage(session, tab) {
  const claimed = await post('/api/dan/claim', { userId, sessionId: session.id });
  const opened = Boolean(tab && !tab.closed);
  if (opened) tab.location.replace(claimed.url);
  await refresh();
  setMessage(opened ? '题目已在新标签页打开，这里会继续显示计时。' : '题目已开始计时。请点击「回到 Codeforces」打开题目。');
}
async function recoveryAnimation(life) {
  const overlay = el('div', 'dan-transition');
  overlay.setAttribute('role', 'status');
  const amount = life?.recoverySeconds ?? 0, from = life?.remainingSeconds ?? 0;
  const title = el('span', 'dan-transition-label', amount ? '时间恢复' : '准备下一题');
  const bonus = el('strong', 'dan-transition-bonus', amount ? `+${fmtClock(amount)}` : '继续练习');
  const balance = el('span', 'dan-transition-balance', fmtClock(from));
  overlay.append(title, bonus, balance, el('small', '', '动画结束后揭题并开始计时'));
  document.body.append(overlay);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    await new Promise(resolve => {
      const duration = reduced ? 150 : 1100;
      let start;
      function frame(now) {
        start ??= now;
        const ratio = Math.min(1, (now - start) / duration);
        balance.textContent = fmtClock(from + amount * (1 - Math.pow(1-ratio,3)));
        if (ratio < 1) requestAnimationFrame(frame); else resolve();
      }
      requestAnimationFrame(frame);
    });
  } finally { overlay.remove(); }
}
async function settleThenDraw() {
  if (busy) return;
  const previous = board.active?.stages.at(-1)?.life;
  const tab = reserveProblemTab();
  busy = true;
  render();
  try {
    const data = await post('/api/dan/next', { userId, tz });
    if (data.poolEmpty || !data.session) throw new Error(data.poolEmpty ? '当前范围没有可抽题目，可以结束本轮。' : '本轮已经结束，请刷新查看结果。');
    if (data.session.life) await recoveryAnimation(previous);
    await openClaimedStage(data.session, tab);
  } catch (error) {
    if (tab && !tab.closed) tab.close();
    setMessage(error.message, true);
  } finally { busy = false; render(); }
}

function lifePanel(session) {
  const life = session.life;
  const panel = el('section', 'dan-life-panel');
  panel.dataset.failed = String(life.inheritedFailure || (life.failed && !life.running));
  const header = el('div', 'dan-life-heading');
  header.append(el('span', '', life.running ? '剩余挑战时间' : '计时已暂停'),
    el('span', 'dan-life-stage', `${session.stages.filter(s => s.outcome).length} / ${session.stageCount} 完成`));
  const clock = el('strong', 'dan-life-clock');
  clock.dataset.life = String(life.remainingSeconds);
  clock.dataset.at = String(life.serverNow);
  clock.dataset.running = String(life.running);
  clock.textContent = fmtClock(life.remainingSeconds);
  const bar = el('div', 'dan-life-track'), fill = el('span', 'dan-life-fill');
  fill.style.width = `${Math.max(0,life.remainingSeconds/life.maxSeconds*100)}%`; bar.append(fill);
  panel.append(header, clock, bar);
  const hint = life.inheritedFailure || (life.failed && !life.running)
    ? '本轮不合格 · 可以继续完成剩余题目，成绩仍会保存'
    : life.running && life.remainingSeconds <= 0 ? '时间已耗尽，等待提交同步确认；可以继续练习'
    : life.pendingRecovery ? `下一题开始前恢复 +${fmtClock(life.pendingRecovery)}`
    : `前三题 AC 恢复 10 分钟 · WA / TLE / MLE / RE 每次扣 ${(life.penaltyPerSubmissionSeconds ?? (life.version >= 3 ? 600 : 120)) / 60} 分钟`;
  panel.append(el('p', 'dan-life-hint', hint));
  if (life.events?.length) {
    const events = el('div', 'dan-life-events');
    for (const event of life.events.slice(-5)) events.append(el('span', '', `${event.verdict} −${fmtClock(-event.seconds)}`));
    panel.append(events);
  }
  return panel;
}

function drainSheet() {
  if (!pendingSheet) return;
  if (stageDialog?.open) return;
  const pending = pendingSheet;
  pendingSheet = null;
  showStageSheet(pending);
}

/* ---------------- 段位認定结算页（对齐原作 UI_DNM_Result_* 的构成） ---------------- */

// The round layout uses the same CF color scale as single-question results.
let resultDialog = null;
function buildResultDialog() {
  const dialog = el('dialog', 'dan-result');
  dialog.setAttribute('aria-labelledby', 'danRunTitle');
  // 盘面是一张 980×928 的固定设计尺寸舞台，里面所有组件都用**官方预制体量出来的像素坐标**
  // （见 dan.css 顶部注释）。窄屏横向滚动，不做响应式重排 —— 重排就还原不出来了。
  dialog.innerHTML = `<div class="dan-result-sheet">
    <button class="dan-result-close" type="button" aria-label="关闭结算">×</button>
    <div class="dan-result-body">
      <div class="dan-result-art">
        <div class="dan-result-stage">
          <h2 class="dan-result-title" id="danRunTitle">段位認定</h2>
          <ol class="dan-result-tracks"></ol>
          <div class="dan-bottom">
            <!-- 左下那格：原版是段位名牌（十段/皆伝…）。我们发的是档位不是段位名，
                 所以照原版的字重与描边把**档位名**写在里面，而不是盖一枚合格印。 -->
            <div class="dan-verdict">
              <span class="dan-plate-name"></span>
              <small class="dan-verdict-count"></small>
            </div>
            <div class="dan-life">
              <img class="dan-life-base" alt="">
              <span class="dan-life-count"></span>
            </div>
            <!-- 原作这两块的**位置**写在底图的预留白格里（见 dan.css）：标签进白格，
                 大数字落在色带上，下面是官方那个白底的「DX分数」条。 -->
            <div class="dan-total-row">
              <span class="dan-total-label">总达成率</span>
              <span class="dan-total-num"></span>
            </div>
            <div class="dan-dxscore-row">
              <span class="dan-dxscore-label">DX分数</span>
              <span class="dan-dxscore-num"></span>
            </div>
          </div>
        </div>
      </div>
      <p class="dan-result-sub"></p>
      <p class="dan-result-note"></p>
      <div class="dan-result-actions">
        <button class="dan-result-again" type="button"></button>
        <button class="dan-result-ok" type="button">好</button>
      </div>
    </div></div>`;
  document.body.append(dialog);
  field(dialog, '.dan-result-close').addEventListener('click', () => dialog.close());
  field(dialog, '.dan-result-ok').addEventListener('click', () => dialog.close());
  return dialog;
}

/* ---------- 官方数字字体（图集逐格切） ----------
 * 图集是规整的 4×4 网格，每格的位置由素材包里同名的 Sprite 给出
 * （UI_CMN_Num_90p_0 … _14），不用自己量。
 * 「下标 → 字符」是拿对照表一张张看出来的：
 *   白字族（UI_CMN_Num_26p/90p）0-9 · [10]'+' · [11]'-' · [12]',' · [13]'.' · [14]'%'
 *   分数族（UI_NUM_Score_0001111_*）0-9 · [10]'+' · [11]'/' · [12]'%' · [13]'.'
 * 白字族各带一层 _Outline（同布局的实心剪影）—— 官方就是这么叠出描边数字的：
 * 两个背景层同一位置，填充层画在描边层之上。
 */
const NUM_INDEX = {
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  '+': 10, '-': 11, ',': 12, '.': 13, '%': 14,
};
const SCORE_INDEX = {
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  '+': 10, '/': 11, '%': 12, '.': 13,
};
/** 白字族借用的小数点已经不需要了：注释见 NUM_FONTS 的 `dotBaseline`。 */
/**
 * 图集每格留了空白边（90p 那格 89px 宽、字形只有 63px），照格宽排字会读起来「一个字一个字
 * 分开」。官方是等距密排（字与字几乎贴上），所以每格按 `advance` 收回去一点，见 numText。
 *
 * `baseline`：数字墨迹底线在格高里的比例（量出来的）—— 旁边有小字标签时用它把两边按同一条
 * 基线排（见 numText 的 `baseline` 选项）。
 *
 * `decimal`：**借来的小数点**。白字族里没有句点这一格 —— `[13]` 是中黑点（画在字高中线上）、
 * `[12]` 是逗号，都不是小数点该有的样子（小字号下读出来像断字符）。分数族 `[13]` 才是这套
 * 数字里真正的句点（方形、压在基线附近），官方达成率图里的「101.0000%」用的就是它。
 * `dotBaseline`：小数点那一格（`[13]`）墨迹底线在格高里的比例。这一格在字高中线上
 * （26p 只有 8×8、90p 24×24），照原样排出来是浮在数字中间的一粒、像断字符 —— 官方那只
 * 方块的底边压在数字基线上，所以按它压下去（字号小的那两个族才需要，见 numText）。
 */
const NUM_FONTS = {
  n26: {
    fill: 'num-26p', outline: 'num-26p-outline', atlas: [136, 160], cell: [34, 40], advance: 24,
    baseline: 0.825, dotBaseline: 0.775, chars: NUM_INDEX,
  },
  n90: {
    fill: 'num-90p', outline: 'num-90p-outline', atlas: [356, 420], cell: [89, 105], advance: 67,
    baseline: 0.886, dotBaseline: 0.6, chars: NUM_INDEX,
  },
  // 分数数字是**三套**同布局不同颜色的图集（自带颜色，不再叠描边层）：
// blue / gold / red，按达成率高低换。官方还有一张 `UI_NUM_Score_0001111_Base`，
// 但那是一张**空图集**（整张几乎全透明，量下来 16 格一个字形都没有），不能用；
// 「%」字形也正好只有蓝/金/红三张 —— 所以官方的档位就是三档，不是四档。
'score-blue': { fill: 'num-score-blue', outline: '', atlas: [296, 392], cell: [74, 98], advance: 67, baseline: 0.949, dotBaseline: 0.827, chars: SCORE_INDEX },
  'score-gold': { fill: 'num-score-gold', outline: '', atlas: [296, 392], cell: [74, 98], advance: 67, baseline: 0.949, dotBaseline: 0.827, chars: SCORE_INDEX },
  'score-red': { fill: 'num-score-red', outline: '', atlas: [296, 392], cell: [74, 98], advance: 67, baseline: 0.949, dotBaseline: 0.827, chars: SCORE_INDEX },
};
const NUM_COLS = 4;
/** 达成率末尾那个大「%」字形：官方按分数分色，蓝/金/红三张。 */
const PERCENT_ART = { gold: 'score-per-gold.png', blue: 'score-per-blue.png', red: 'score-per-red.png' };

/**
 * 达成率取哪一档颜色 —— 原作就是按分数换 `UI_NUM_Score_0001111_*` 那一套。
 * 三档的界限（2026-10-10 用户给的官方口径）：**97% 以上金、80% 以上红、再低蓝**。
 * 注意低分段是**蓝**、不是红 —— 别按「高金/中蓝/低红」的直觉写。
 */
function scoreTone(achievement) {
  if (achievement >= 97) return 'gold';
  if (achievement >= 80) return 'red';
  return 'blue';
}

/** 达成率数字 + 官方「%」字形。 */
function achievementNumber(achievement, height) {
  const tone = scoreTone(achievement);
  const art = PERCENT_ART[tone];
  const text = achievement.toFixed(4);
  const wrap = numText(text, `score-${tone}`, height);
  // 「%」是独立字形（img 的 alt 为空），读屏那行 aria-label 要把它补回去。
  wrap.setAttribute('aria-label', `${text}%`);
  const percent = el('img', 'dan-per');
  percent.src = `/assets/maimai/${art}`;
  percent.alt = '';
  // 官方那个「%」跟数字差不多高，而且**贴着**最后一个数字。`score-per-*` 是 80×80 的方图、
  // 四周留白（墨迹 x 8..70 / y 10..69），直排会在数字和 % 之间多出一截空隙，所以放大一点
  // 再把左边那圈留白用负边距抵掉。
  percent.style.height = `${Math.round(height * 1.1)}px`;
  percent.style.marginLeft = `${-Math.round(height * 0.16)}px`;
  wrap.append(percent);
  return wrap;
}

/** DX 分数（其实是单题 rating）用的深蓝：和边框里的标题条、标签同一个色 —— 不走分数色，
 * 那套三色专门留给达成率。 */
const DX_NUM_COLOR = '#0d2a63';

/**
 * 把一串字符渲染成官方数字贴图。`height` 是字高（px，按 980×928 的设计尺寸）。
 * 每格拆成两个叠起来的层：官方 `_Outline` 剪影上深色（描边）+ 官方填充图集。
 * 之所以要两个真元素而不是两个 background 层：图集是**纯白剪影**（游戏运行时才上色），
 * background 层没法单独染色，而伪元素又只能画在宿主背景之上（描边会盖住填充）。
 * `color` 给定时就用图集当**遮罩**把数字染成这个颜色 —— 这正是游戏里给白字族上色的做法
 * （分数族自带颜色，不走这条路；注意 `UI_NUM_Score_0001111_Base` 是张空图集，不能用）。
 * 字体里没有的字符（例如数字族没有 '/'）退回普通文字，不会静默丢字符。
 *
 * `opts.outline === false`：**不叠描边层**。小号的 DX 分数在官方那里是干净的深蓝数字，
 * 叠一层 4px 描边会糊成一团 —— 小字一律不用描边。
 * `opts.trim === false`：不收紧字距（留给需要等宽对齐的场景）。
 *
 * 排版就一件事：**一个字形一格**，格子之间按 `advance` 等距。小数点（含逗号、加号这些）
 * 跟数字走同一条路 —— 它本来就是图集里的一格，官方也是这么排的，别为它开小灶。
 *
 * `opts.baseline`：把整块数字往下补 `(1 − baseline) × 字高`。旁边有小字标签、两边用
 * `align-items: baseline` 排的时候要用它 —— flex 认的基线是这一格的**底边**，而图集里数字的
 * 墨迹底线在格高的 `baseline` 处，不补这一下，数字就会浮在标签上面。
 */
const NUM_OUTLINE_COLOR = '#2b3350';
function numText(text, fontKey, height, color, opts = {}) {
  const font = NUM_FONTS[fontKey];
  const scale = height / font.cell[1];
  const wrap = el('span', `dan-num dan-num-${fontKey}`);
  wrap.setAttribute('role', 'img');
  wrap.setAttribute('aria-label', text);
  wrap.style.height = `${height}px`;
  if (opts.baseline) {
    wrap.style.position = 'relative';
    wrap.style.top = `${((1 - font.baseline) * height).toFixed(2)}px`;
  }
  const chars = [...text];
  if (opts.trim !== false) {
    // 图集每格右边都留了空（分数族格宽 74、字形只有 60 左右），照格宽排会把一串数字
    // 读成「一个字一个字分开」。收回 (格宽 − 步进)：注意 CSS 里是**负**边距。
    wrap.style.setProperty('--dan-num-trim', `${(font.cell[0] - (font.advance ?? font.cell[0])) * scale}px`);
  }
  chars.forEach((ch, index) => {
    const cell = el('i', 'dan-num-char');
    cell.style.height = `${height}px`;
    if (index === chars.length - 1) cell.classList.add('dan-num-last');
    const idx = font.chars[ch];
    if (idx === undefined) {
      cell.textContent = ch;
      cell.classList.add('dan-num-plain');
      if (color) cell.style.color = color;
      wrap.append(cell);
      return;
    }
    const sx = (idx % NUM_COLS) * font.cell[0];
    const sy = Math.floor(idx / NUM_COLS) * font.cell[1];
    const size = `${font.atlas[0] * scale}px ${font.atlas[1] * scale}px`;
    // 小数点那一格画在字高中线上（26p 只有 8×8、90p 24×24），照原样排出来就是浮在数字中间
    // 的一粒，像断字符。官方那只方块是**底边压在数字基线上**的，所以按 `dotBaseline`
    // （那一格墨迹底线在格高里的比例）把它压下去 —— 字体自己的字形，只是摆到该在的位置。
    //
    // 注意：**不能**用挪 `background-position` 的办法下压 —— 图集是整张背景，往下挪 dy 就会把
    // 上一格（同一列、上一行）的下半截露在这一格里（用户提过两次的那个 bug）。裁剪也救不了，
    // 因为承载背景的那个 `b` 就是格子本身、并没有溢出。改成把**整格**往下挪：图集位置不动，
    // 字形还是它自己那一格，只是这一格整体下沉 dy。
    const dy = ch === '.' && font.dotBaseline ? (font.baseline - font.dotBaseline) * height : 0;
    if (dy) cell.style.top = `${dy}px`;
    const pos = `${-sx * scale}px ${-sy * scale}px`;
    cell.style.width = `${font.cell[0] * scale}px`;
    if (font.outline && opts.outline !== false) {
      const outline = el('b', 'dan-num-outline');
      const url = `url(/assets/maimai/${font.outline}.png)`;
      outline.style.setProperty('background-color', NUM_OUTLINE_COLOR);
      for (const prop of ['mask-image', '-webkit-mask-image']) outline.style.setProperty(prop, url);
      for (const prop of ['mask-size', '-webkit-mask-size']) outline.style.setProperty(prop, size);
      for (const prop of ['mask-position', '-webkit-mask-position']) outline.style.setProperty(prop, pos);
      for (const prop of ['mask-repeat', '-webkit-mask-repeat']) outline.style.setProperty(prop, 'no-repeat');
      cell.append(outline);
    }
    const fill = el('b', 'dan-num-fill');
    const fillUrl = `url(/assets/maimai/${font.fill}.png)`;
    if (color) {
      // 白字族是纯白剪影：当遮罩 + 纯色背景 = 想染什么色就什么色（游戏里也是运行时染色）。
      fill.style.setProperty('background-color', color);
      for (const prop of ['mask-image', '-webkit-mask-image']) fill.style.setProperty(prop, fillUrl);
      for (const prop of ['mask-size', '-webkit-mask-size']) fill.style.setProperty(prop, size);
      for (const prop of ['mask-position', '-webkit-mask-position']) fill.style.setProperty(prop, pos);
      for (const prop of ['mask-repeat', '-webkit-mask-repeat']) fill.style.setProperty(prop, 'no-repeat');
    } else {
      fill.style.backgroundImage = fillUrl;
      fill.style.backgroundSize = size;
      fill.style.backgroundPosition = pos;
    }
    cell.append(fill);
    wrap.append(cell);
  });
  return wrap;
}

/**
 * 官方评级徽章：`UI_GAM_Rank_*` —— 游戏内那套**单级全套**（D/C/B/BB/BBB/A/AA/AAA/S/S+/SS/SS+/SSS/SSS+）。
 *
 * 之前用的是 `UI_CMN_TabTitle_Rank_*`，但那是**页签标题**用的区间图：AAA 那张画的是
 * 「A～AAA」、BBB 那张是「～BBB」，摆在逐题卡片上根本不是那一级的评级（而且没有
 * D/C/B/BB/A/AA 这些级，低分全挤到同一张牌上）。换成游戏内那套之后 14 级各有一张。
 */
const RANK_ART = {
  'SSS+': 'gam-rank-sssp.png', SSS: 'gam-rank-sss.png', 'SS+': 'gam-rank-ssp.png', SS: 'gam-rank-ss.png',
  'S+': 'gam-rank-sp.png', S: 'gam-rank-s.png',
  AAA: 'gam-rank-aaa.png', AA: 'gam-rank-aa.png', A: 'gam-rank-a.png',
  BBB: 'gam-rank-bbb.png', BB: 'gam-rank-bb.png', B: 'gam-rank-b.png',
  C: 'gam-rank-c.png', D: 'gam-rank-d.png',
};

function openRunResult(run) {
  resultDialog ??= buildResultDialog();
  const dialog = resultDialog;
  const verdict = run.status === 'cleared' ? 'cleared' : run.status === 'failed' ? 'failed' : 'abandoned';
  const cleared = run.stages.filter((stage) => stage.outcome === 'cleared');
  const scored = run.stages.filter((stage) => stage.achievement !== null);

  dialog.dataset.verdict = verdict;
  // 底图用原作素材，按模式选：档位挑战是「段位認定」那一版，
  // 小/大随机段位是「ランダム段位認定」那一版（原作本来就把这两件事分成两块屏）。
  // 页头文字与两侧水引都烘焙在底图里，所以标题 h2 只留给读屏。
  field(dialog, '.dan-result-art').dataset.art =
    run.tier === 'small_random' || run.tier === 'big_random' ? 'random' : 'dani';
  const clearedRun = run.status === 'cleared';
  // 左下那格是原版的段位名牌：照原版写**名字**（我们发档位不发段位名），不盖合格印。
  // 通关几道另起一行小字放在名字下面，别把名字挤掉。
  const plateName = field(dialog, '.dan-plate-name');
  plateName.textContent = run.tierName.replace('段位', '');
  plateName.dataset.len = String([...plateName.textContent].length);
  // 结论（合格/不合格/中断）从原来那枚印改成名字下面的小字：印让位给段位名，
  // 但「到底过没过」这句话还是得留着。
  field(dialog, '.dan-verdict-count').textContent =
    `${VERDICT_TEXT[run.status] ?? '中断'} · ${cleared.length} / ${run.stageCount} 道通关`;

  const limitText = run.life ? '共享 120 分钟 · 前三题有效 AC 恢复时间' : run.perStageLimit ? '每道限时按当题难度' : `每道限时 ${fmtLimit(run.limitSeconds)}`;
  field(dialog, '.dan-result-sub').textContent =
    `${run.tierName} · ${run.minRating}–${run.maxRating} · 共 ${run.stageCount} 道 · ${limitText}`
    + ` · ${run.draw === 'problem' ? '按题目均匀' : '按 rating 均匀'}`
    + (run.tags?.length ? ` · 标签 ${run.tags.join('、')}` : '');

  const tracks = field(dialog, '.dan-result-tracks');
  tracks.replaceChildren();
  for (const stage of run.stages) {
    const color = cfRatingColor(stage.difficulty);
    const tone = TRACK_TONE[color.tone] ?? TRACK_TONE.violet;
    const item = el('li', 'dan-track');
    item.dataset.outcome = stage.outcome ?? 'pending';
    // 逐题行的纵向节距是官方的 122px（见 dan.css）。
    item.style.top = `${152 + 122 * (stage.index - 1)}px`;
    // 底色变量挂在这一行上：乐曲边框读它（--tc1 主色场 / --tc2 外圈主色环）。
    // 官方那五张边框的颜色与难度名是烘死的，我们按自己的 CF 分档上色。
    item.style.setProperty('--tc1', tone[0]);
    item.style.setProperty('--tc2', tone[1]);

    // 可 / 不可 用原作那两枚印（UI_DNM_Icon_Result_01/02）。
    const stamp = el('img', 'dan-track-stamp');
    stamp.src = stage.outcome === 'cleared' ? '/assets/maimai/stamp-clear.png' : '/assets/maimai/stamp-fail.png';
    stamp.alt = stage.outcome === 'cleared' ? '可' : '不可';
    if (!stage.outcome) { stamp.hidden = true; item.append(el('span', 'dan-track-pending', '未开始')); }
    item.append(stamp);

    // 行底板还是原作那张（UI_DNM_Result_musicBase_01）；边框本体比行内区小 3.6px，
    // 四条边会露出一点底板（原版贴图本来就留了这圈透明边）。
    item.append(el('div', 'dan-track-plate'));

    // 乐曲边框：照原作 UI_CMN_RSL_KopMBase_* 的版式画一层（尺寸全是从那张贴图量出来的比例，
    // 见 dan.css 的「逐题行」一节）—— 外圈主色环 + 平色主色场 + 底部浅色带 + 左侧曲绘槽
    // + 深蓝歌名条（占顶部一整行）+ 白色达成率盒 + 右下角 DX 分数白牌。
    // 官方那五张（BSC/ADV/EXP/MST/MST_Re）颜色与难度名都烘死在图里，套不上我们的 CF 分档。
    const frame = el('div', 'dan-track-frame');
    // 底带先 append：它在白盒与右下白牌**下面**（原版就是这样一层浅色）。
    frame.append(el('div', 'dan-track-band'));
    // 歌名条：原版左上那格是难度名牌（MASTER 那块），删掉之后歌名条顶满上面一整行。
    frame.append(el('span', 'dan-track-titlebar'));
    // 题目名压在歌名条上（两者框内坐标相同）。抽到的题在本人提交里还没有记录时，退回题号 ——
    // 空着比写「—」更难看，题号至少能对上。
    frame.append(el('span', 'dan-track-name', stage.title ?? stage.problemId ?? '—'));
    const achBox = el('div', 'dan-track-achbox');
    // 官方白盒左上角那行小字（原作烘在边框贴图里，我们画边框所以自己写）。
    // 用原版那三个字：`達成率` —— 别自己写英文，官方结算这一行就是日文。
    achBox.append(el('small', 'dan-track-achlabel', '達成率'));
    // 官方分数图集（按分数分色）+ 官方彩色「%」字形 —— 这是这一行最大的一块数字。
    // 没有成绩时用白字族的「—」，**染深蓝**：白字族是纯白剪影，落在达成率那个白框上会看不见
    // （numText 里没这个字形，会退回普通文字，不会静默丢字符）。
    const achValue = stage.achievement === null
      ? numText('—', 'n90', 44, DX_NUM_COLOR)
      : achievementNumber(stage.achievement, 44);
    achValue.classList.add('dan-track-achvalue');
    achBox.append(achValue);
    frame.append(achBox);
    item.append(frame);

    // 单题 DX 分数（= 该题算出的 rating）挪到**卡片右下角**：原版那块白牌就压在底带右端，
    // 上面烘的是日文 `でらっくスコア`（我们写「DX分数」）。底带的左半边留给限时。
    const dxBox = el('div', 'dan-track-dxbox');
    dxBox.append(el('small', 'dan-track-dxlabel', 'DX分数'));
    // 这一格是**小字**：不叠描边层 —— 官方那处也是干净的深蓝数字，叠上去只会糊。
    const dx = stage.rating === null
      ? numText('—', 'n26', 16, DX_NUM_COLOR, { outline: false, baseline: true })
      : numText(String(stage.rating.toFixed(1)), 'n26', 16, DX_NUM_COLOR, { outline: false, baseline: true });
    dx.classList.add('dan-track-dxnum');
    dxBox.append(dx);
    item.append(dxBox);

    // 官方的 JacketImage_S 那一格：我们抽的是 CF 题、没有曲绘，槽里放**题号**（`1554C`：
    // 场次 + 小问）与这题在 CF 上的 rating。原来那版把场次和小问拆成两行、题号只留个小问
    // 字母，一屏四张卡看不出是哪道题 —— 现在一行题号、一行 rating。
    const [contest, index] = (stage.problemId ?? '').split(':');
    const jacket = el('div', 'dan-track-jacket');
    jacket.append(
      el('b', '', stage.problemId ? `${contest}${index}` : '未开始'),
      // 题号没下发（还没开始做）时 rating 也不写：那边 `problemId` 是 null，这一格照同一口径。
      el('small', '', stage.problemId && stage.difficulty != null ? String(stage.difficulty) : '—'),
    );
    item.append(jacket);

    // 题目名已经在上面跟歌名条一起 append 了（两者框内坐标相同）。原来标题条左边还有一格
    // **档位名牌**（写「上级」「初级」），删掉了：同一张卡上达成率、单题分、题号已经把信息
    // 说全，档位名重复而且占了半个标题条 —— 歌名条因此顶满上面一整行。

    // 评级用官方徽章；超时／中断／未开始没有评级，退回文字。徽章放在**右上那块紫场**里
    // （白盒右端…边框内右沿 / 歌名条下沿…右下白牌上沿）：原版那一块本来就是空的。
    if (RANK_ART[stage.rank]) {
      const badge = el('img', 'dan-track-badge');
      badge.src = `/assets/maimai/${RANK_ART[stage.rank]}`;
      badge.alt = stage.rank;
      item.append(badge);
    } else {
      item.append(el('span', 'dan-track-judge',
        stage.outcome === 'timeout' ? '超时' : stage.outcome === 'interrupted' ? '中断' : '未开始'));
    }

    // 限时写在**底带的左侧**（原版这条底带是空的一块浅色，右端才是 DX 分数那块白牌）。
    item.append(el('small', 'dan-track-limit', stage.life ? `用时 ${fmtDuration(stage.seconds)}` : `限时 ${fmtLimit(stage.limitSeconds)}`));

    tracks.append(item);
  }

  // New rounds show the remaining time; legacy rounds retain the cleared-count display.
  const life = field(dialog, '.dan-life');
  life.title = run.life ? '剩余时间' : '通过题数';
  life.dataset.state = run.status === 'cleared' ? 'ok' : 'bad';
  field(dialog, '.dan-life-base').src = clearedRun
    ? '/assets/maimai/life-base-green.png' : '/assets/maimai/life-base-red.png';
  field(dialog, '.dan-life-base').alt = clearedRun ? '通关' : '未通关';
  field(dialog, '.dan-life-count').replaceChildren(
    run.life ? el('span', 'dan-life-time', fmtClock(run.life.remainingSeconds)) : numText(String(cleared.length), 'n26', 46));
  life.setAttribute('aria-label', run.life ? `剩余时间 ${fmtClock(run.life.remainingSeconds)}` : `${cleared.length} 道通过`);

  // 原作的「总达成率」是四首歌达成率之和、「でらっくスコア」是四首单曲 DX 分数之和。
  // 我们这边对应：各道达成率之和，以及**各道单题 rating 之和**（同一道题进 B50 用的就是
  // 这个单题 rating；之和只是展示，不等于 B50 总分真的涨这么多）。
  const totalAchievement = scored.reduce((sum, stage) => sum + stage.achievement, 0);
  field(dialog, '.dan-total-num').replaceChildren(
    scored.length ? achievementNumber(totalAchievement, 60) : numText('—', 'n90', 60, DX_NUM_COLOR));
  field(dialog, '.dan-dxscore-num').replaceChildren(
    numText(run.totalRating === null ? '—' : String(run.totalRating.toFixed(1)), 'n90', 30, DX_NUM_COLOR, { outline: false, baseline: true }));

  const deltas = run.stages.map((stage) => stage.comparison?.ratingDelta).filter((value) => typeof value === 'number');
  let note = run.status === 'cleared'
    ? `全部 ${run.stageCount} 道题均在限时内完成，成绩已保存并参与 B50 排名。`
    : run.status === 'failed'
      ? `本轮因超时结束。已完成的 ${cleared.length} 道题成绩保留，超时题不计分。`
      : `本轮已结束，已完成的 ${cleared.length} 道题成绩保留。`;
  if (run.life) note = run.status === 'cleared' ? '四题全部为「可」，本轮合格。各题成绩已保存。' : '本轮不合格。已完成题目的实际用时和成绩均已保存。';
  if (deltas.length) note += ` B50 总分变化：${signed(Math.round(deltas.reduce((sum, value) => sum + value, 0) * 10) / 10)}。`;
  field(dialog, '.dan-result-note').textContent = note;

  const again = field(dialog, '.dan-result-again');
  again.textContent = `再来一轮 · ${run.tierName}`;
  again.onclick = () => {
    dialog.close();
    if (run.kind === 'challenge') startRun('challenge', run.tier);
    // 自定义轮次的「再来」要带上当时的条件，否则变成全段乱抽。
    else if (run.tier === 'custom') startRun('single', 'custom',
      { minRating: run.minRating, maxRating: run.maxRating, tags: run.tags ?? [] });
    else startRun(run.kind === 'daily' ? 'daily' : 'single', run.tier);
  };

  if (!dialog.open) dialog.showModal();
}

/* ---------------- 动作 ---------------- */

async function startRun(kind, tier, extra = {}) {
  if (busy) return;
  busy = true;
  setMessage(kind === 'daily' ? '正在抽今天的题…' : '正在抽题…');
  render();
  try {
    await post('/api/dan/start', { userId, kind, tier, tz, ...extra });
    await refresh();
    setMessage('');
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    busy = false;
    render();
  }
}

async function beginStage(session) {
  if (busy) return;
  const tab = reserveProblemTab();
  busy = true; render();
  try {
    if (session.life && session.stages.length > 1) {
      await recoveryAnimation(session.stages.at(-2)?.life);
    }
    await openClaimedStage(session, tab);
  } catch (error) {
    if (tab && !tab.closed) tab.close();
    setMessage(error.message, true);
    await refresh();
  } finally { busy = false; render(); }
}

async function abandonRun(sessionId) {
  if (busy || !window.confirm('结束本轮练习？已完成的题目成绩会保留。')) return;
  busy = true;
  try {
    await post('/api/dan/abandon', { userId, sessionId });
    await refresh();
    setMessage('已放弃这一轮。');
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    busy = false;
    render();
  }
}

/**
 * 做了题就轮询。这里调的是 **settle 而不是 next**：只结算、不抽题，
 * 所以出了成绩会停在结算页上，等用户自己点「抽选下一题」。没在计时就不轮询。
 */
function schedule() {
  clearTimeout(pollTimer);
  clearInterval(tickTimer);
  const session = board?.active;
  const current = session?.stages.find((stage) => !stage.outcome);
  if (session && current?.claimed) {
    pollTimer = setTimeout(async () => {
      try {
        const data = await post('/api/dan/settle', { userId, tz });
        clockOffset = data.serverNow - Date.now() / 1000;
        await refresh();
      } catch {
        schedule();
      }
    }, 5000);
  }
  tickTimer = setInterval(() => {
    updateClocks();
  }, 1000);
  updateClocks();
}

function updateClocks() {
  for (const node of document.querySelectorAll('.dan-clock[data-deadline]')) tick(node);
  for (const node of document.querySelectorAll('.dan-clock[data-started]')) node.textContent = `本题用时 ${fmtClock(serverNow()-Number(node.dataset.started))}`;
  for (const node of document.querySelectorAll('.dan-life-clock[data-life]')) {
    const remaining = Math.max(0, Number(node.dataset.life) - (node.dataset.running === 'true' ? Math.max(0, serverNow()-Number(node.dataset.at)) : 0));
    node.textContent = fmtClock(remaining);
    node.classList.toggle('urgent', remaining <= 300);
    const fill = node.parentElement.querySelector('.dan-life-fill');
    if (fill) fill.style.width = `${remaining / (board.active?.life?.maxSeconds ?? 7200) * 100}%`;
  }
}

function tick(node) {
  const left = Number(node.dataset.deadline) - serverNow();
  node.textContent = left > 0 ? `剩 ${fmtClock(left)}` : '限时已到 · 等待同步判定';
  node.classList.toggle('urgent', left > 0 && left <= 60);
}

$('dailyStart').addEventListener('click', () => startRun('daily'));
$('customStart').addEventListener('click', () => {
  const min = Number($('customMin').value), max = Number($('customMax').value);
  // 本地先拦一道明显的错（非数字、区间反了），省一次网络往返；真正的口径校验在服务端。
  if (!Number.isFinite(min) || !Number.isFinite(max)) { setMessage('请输入有效的难度范围。', true); return; }
  if (min > max) { setMessage('难度下限不能大于上限。', true); return; }
  startRun('single', 'custom', { minRating: min, maxRating: max, tags: [...pickedTags] });
});
$('refresh').addEventListener('click', () => refresh().catch((error) => setMessage(error.message, true)));

boot()
  .catch((error) => setMessage(error.message, true));
