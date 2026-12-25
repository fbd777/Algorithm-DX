import { difficultyLabel, difficultyClass, languageLabel, platformNames } from './stat-labels.js';

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const duration = s => s == null ? '未记录' : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
const time = s => new Date(s * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

function metric(label, value) {
  const tile = el('div');
  tile.append(el('span', label), el('strong', value));
  return tile;
}

function timelineCard(card) {
  const item = el('article', null, 'today-card');
  const stamp = el('div', null, 'today-stamp');
  stamp.append(el('strong', time(card.lastAc)), el('span', card.fresh ? '首次 AC' : '再次 AC'));

  const content = el('div', null, 'today-card-content');
  const meta = el('div', null, 'today-card-meta');
  meta.append(
    el('span', platformNames[card.platform] || card.platform),
    el('span', card.problemId),
    el('span', difficultyLabel(card.platform, card.difficulty), difficultyClass(card.platform, card.difficulty)),
    el('span', card.userName),
  );
  const link = el('a', card.title);
  if (card.url && /^https?:\/\//i.test(card.url)) {
    link.href = card.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  const name = el('h4');
  name.append(link);
  name.title = `${card.submissions} 次提交 · ${card.ac} 次 AC · ${languageLabel(card.language)}`;
  const performance = el('div', null, 'today-performance');
  performance.append(
    metric('练习用时', duration(card.seconds)),
    metric('DX 完成度', card.score ? `${card.score.achievementShown.toFixed(4)}%` : '—'),
    metric('DX 单题分', card.score ? card.score.rating.toFixed(1) : '—'),
  );
  content.append(meta, name, performance);
  if (card.seconds === null) {
    const record = el('a', '记录练习用时 ↗', 'today-record');
    record.href = '/dx.html?' + new URLSearchParams({
      view: 'history', add: '1', user: String(card.userId), platform: card.platform, problem: card.problemId,
    });
    content.append(record);
  }
  const badge = el('div', card.score?.rank ?? 'AC', `today-rank${card.score ? ' is-rated' : ''}`);
  item.append(stamp, content, badge);
  return item;
}

export function renderToday(data) {
  const host = document.getElementById('todayHost');
  host.replaceChildren();
  host.removeAttribute('aria-busy');
  host.dataset.date = data.date;
  const { summary: s, cards } = data;
  const head = el('div', null, 'today-heading');
  const title = el('div');
  title.append(el('span', 'TODAY / DAILY SESSION', 'stats-eyebrow'), el('h2', '今天，又前进了一点'));
  head.append(title, el('span', `${s.solved} AC`, 'today-total'));

  const metrics = el('div', null, 'today-metrics');
  metrics.append(
    metric('今日 AC 题目', s.solved),
    metric('提交通过率', s.submissions ? `${Math.round(s.ac / s.submissions * 100)}%` : '—'),
    metric('已记录用时', s.timed ? duration(s.seconds) : '未记录'),
    metric('最佳 DX Rank', s.bestRank ?? '—'),
  );

  const rhythm = el('div', null, 'today-rhythm');
  const bars = el('div', null, 'today-hours');
  const max = Math.max(1, ...data.hours.map(h => h.submissions));
  for (const h of data.hours) {
    const bar = el('div', null, 'today-hour');
    bar.title = `${h.hour}:00 · ${h.submissions} 次提交 / ${h.ac} 次 AC`;
    const track = el('i');
    track.style.height = `${Math.max(3, h.submissions / max * 48)}px`;
    const fill = el('b');
    fill.style.height = `${h.submissions ? h.ac / h.submissions * 100 : 0}%`;
    track.append(fill);
    bar.append(track, el('span', h.hour % 3 === 0 ? String(h.hour).padStart(2, '0') : ''));
    bars.append(bar);
  }
  rhythm.append(el('div', '24 小时提交节奏', 'today-section-title'), bars);
  const heading = el('div', null, 'today-list-heading');
  heading.append(el('h3', '今日 AC 时间线'));
  const list = el('div', null, 'today-cards');
  for (const card of cards) list.append(timelineCard(card));
  if (!cards.length) list.append(el('div', '今日暂无 AC 记录', 'today-empty'));
  host.append(head, metrics, rhythm, heading, list);
}
