import { startAutoSync } from './auto-sync.js';
import { drawDxRatingFrame } from './dx-rating-frame.js';

const $ = id => document.getElementById(id);
const accountUrl = '/records.html?admin=1';
const releaseUrl = 'https://github.com/fbd777/Algorithm-DX/releases';
const modes = { daily: '每日一题', single: '随机练习', challenge: '四题挑战', timer: '计时练习' };

async function read(path) {
  const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('读取失败');
  return response.json();
}

let avatarKey;
function renderAvatar(player) {
  const key = player?.handle ? player.id + ':' + player.handle : '';
  if (key === avatarKey) return;
  avatarKey = key;
  const img = $('avatar');
  img.hidden = true;
  img.removeAttribute('src');
  if (!key) return;
  img.onload = () => { img.hidden = false; };
  img.onerror = () => { img.hidden = true; };
  fetch('/api/dx/profile', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: player.id }), signal: AbortSignal.timeout(10000),
  }).then(response => response.ok ? response.json() : null).then(data => {
    if (key === avatarKey && data?.profile?.avatar) img.src = data.profile.avatar;
  }).catch(() => { /* The initial stays visible while offline. */ });
}

function renderWeek(days) {
  const peak = Math.max(1, ...days.map(d => d.solved));
  $('week').replaceChildren(...days.map(({ date, solved }, i) => {
    const link = document.createElement('a');
    link.href = '/records.html?status=ac&date=' + date;
    link.title = `${date} · AC ${solved} 题`;
    link.setAttribute('aria-label', link.title);
    const bar = document.createElement('i');
    bar.style.height = (4 + 29 * solved / peak) + 'px';
    link.append(bar, i === 6 ? '今' : '日一二三四五六'[new Date(date).getUTCDay()]);
    return link;
  }));
}

let clock;
function render({ version, player, today, week, solved, streak, active, serverNow }) {
  $('version').textContent = 'v' + version;
  $('homeError').hidden = true;
  const name = player?.handle || player?.name || '新玩家';
  $('nickname').textContent = name;
  $('initial').textContent = (Array.from(name)[0] || 'D').toUpperCase();
  renderAvatar(player);
  document.querySelector('.home-profile').href = player?.handle ? '/dx.html' : accountUrl;
  $('welcome').hidden = Boolean(player?.handle);
  $('rating').hidden = !player?.handle;
  if (player?.handle) {
    $('rating').setAttribute('aria-label', 'DX Rating ' + player.rating.toFixed(1));
    drawDxRatingFrame($('rating').getContext('2d'), player.rating, 0, 0);
  }
  $('todayLink').href = '/records.html?status=ac&date=' + today;
  $('today').textContent = week?.at(-1).solved ?? 0;
  $('streak').textContent = streak ?? 0;
  $('solved').textContent = solved?.toLocaleString() ?? 0;
  if (week) renderWeek(week);
  else $('week').replaceChildren();

  clearInterval(clock);
  $('quickStart').hidden = !player?.handle || Boolean(active);
  $('resume').hidden = !$('quickStart').hidden;
  if (active) {
    $('kicker').textContent = 'NOW PLAYING';
    $('actionTitle').textContent = modes[active.mode] + (active.mode === 'challenge' && active.stage ? ` · 第 ${active.stage} 题` : '');
    $('resume').href = '/dan.html?mode=' + active.mode;
    $('resume').textContent = '继续练习 →';
    if (active.mode === 'timer') {
      $('actionTitle').textContent = active.problem;
      const start = Date.now() - (serverNow - active.startedAt) * 1000;
      const tick = () => {
        const elapsed = Math.max(0, Math.floor((Date.now() - start) / 1000));
        const duration = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
          .map(n => String(n).padStart(2, '0')).join(':');
        $('resume').textContent = `继续计时　${duration} →`;
      };
      tick();
      clock = setInterval(tick, 1000);
    }
  } else if (!player?.handle) {
    $('kicker').textContent = 'GET STARTED';
    $('actionTitle').textContent = '开始第一次练习';
    $('resume').href = accountUrl;
    $('resume').textContent = '绑定 Codeforces 账号 →';
  } else {
    $('kicker').textContent = 'TIME ATTACK';
    $('actionTitle').textContent = '计时练习';
  }
}

let loading;
function refresh() {
  loading ??= loadHome().finally(() => { loading = null; });
  return loading;
}

async function loadHome() {
  try {
    const data = await read('/api/home?tz=' + (-new Date().getTimezoneOffset()));
    render(data);
  } catch {
    $('homeError').hidden = false;
    $('homeError').textContent = '读取本地数据失败，请刷新页面重试。';
  }
}

$('checkUpdates').addEventListener('click', async () => {
  const button = $('checkUpdates');
  button.disabled = true;
  button.textContent = '正在检查…';
  $('updateResult').hidden = true;
  const { status, latest, url } = await read('/api/updates').catch(() => null) ?? {};
  const messages = {
    update: `发现新版本 v${latest}`,
    ahead: `本地版本领先，最新正式版为 v${latest}`,
    current: '已是最新正式版',
    missing: '未找到公开的正式版',
    limited: 'GitHub 限制了请求，请稍后再试',
    invalid: '无法识别发布版本号',
  };
  $('updateText').textContent = messages[status] || '暂时无法检查更新，请稍后再试';
  $('releaseLink').href = url || releaseUrl;
  $('updateResult').hidden = false;
  button.textContent = '检查更新';
  button.disabled = false;
});

window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();
startAutoSync(refresh, { syncOnReturn: true });
