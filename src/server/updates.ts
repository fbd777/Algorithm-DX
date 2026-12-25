import pkg from '../../package.json' with { type: 'json' };

export const version = pkg.version;
const repo = 'fbd777/Algorithm-DX';
const releases = `https://github.com/${repo}/releases`;

function parts(tag: string) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  const values = match?.slice(1).map(Number);
  return values?.every(Number.isSafeInteger) ? values : null;
}

export async function checkForUpdates(request = fetch) {
  const base = { version, url: releases };
  try {
    const response = await request(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Algorithm-DX' },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) return { ...base, status: 'missing' };
    if (response.status === 403 || response.status === 429) return { ...base, status: 'limited' };
    if (!response.ok) return { ...base, status: 'unavailable' };
    const data = await response.json();
    const latest = typeof data?.tag_name === 'string' ? parts(data.tag_name) : null;
    const local = parts(version);
    if (!latest || !local || data.draft || data.prerelease) return { ...base, status: 'invalid' };
    const diff = latest.map((n, i) => n - local[i]).find(Boolean) ?? 0;
    return {
      ...base, latest: latest.join('.'), url: `${releases}/tag/${data.tag_name}`,
      status: diff > 0 ? 'update' : diff === 0 ? 'current' : 'ahead',
    };
  } catch {
    return { ...base, status: 'unavailable' };
  }
}
