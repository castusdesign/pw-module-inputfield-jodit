/**
 * Fails if the bundled Jodit (jodit/VERSION) is affected by an advisory that
 * Jodit has published on its own GitHub repository.
 *
 *   npm run check-jodit-advisories
 *
 * Dependabot, npm audit, OSV and Trivy only see advisories once they reach the
 * GitHub Advisory Database, and Jodit's often don't for weeks (on 30 Nov 2026,
 * six advisories affecting the bundled 4.16.0, one of them critical, were
 * published on xdan/jodit and in none of those databases). This asks Jodit's
 * repository directly. Uses GITHUB_TOKEN if set; xdan/jodit is public, so it
 * also works without one, at a lower rate limit.
 */
const fs = require('fs');
const path = require('path');

const UPSTREAM = 'xdan/jodit';
const PACKAGE = 'jodit';
const root = path.join(__dirname, '..');

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v).trim());
  if (!m) throw new Error(`Can't parse version "${v}"`);
  return m.slice(1, 4).map(Number);
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Whether version is inside a GitHub range such as ">= 3.3.1, < 4.19.14" or "<= 4.17.2". */
function inRange(version, range) {
  const v = parseVersion(version);
  return range.split(',').every((part) => {
    const m = /^\s*(<=|>=|<|>|=)?\s*(\S+)\s*$/.exec(part);
    if (!m) throw new Error(`Can't parse range "${range}"`);
    const c = compare(v, parseVersion(m[2]));
    switch (m[1] || '=') {
      case '<': return c < 0;
      case '<=': return c <= 0;
      case '>': return c > 0;
      case '>=': return c >= 0;
      default: return c === 0;
    }
  });
}

async function fetchAdvisories() {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const all = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${UPSTREAM}/security-advisories?state=published&per_page=100&page=${page}`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`GET ${url}: ${res.status} ${await res.text()}`);
    const batch = await res.json();
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

async function main() {
  const version = fs.readFileSync(path.join(root, 'jodit', 'VERSION'), 'utf8').split(/\s/)[0];
  const advisories = await fetchAdvisories();

  const affecting = [];
  for (const a of advisories) {
    for (const vuln of a.vulnerabilities || []) {
      if (vuln.package?.ecosystem !== 'npm' || vuln.package?.name !== PACKAGE) continue;
      if (vuln.vulnerable_version_range && inRange(version, vuln.vulnerable_version_range)) {
        affecting.push({ id: a.ghsa_id, severity: a.severity, fixed: vuln.patched_versions || 'no fix yet', summary: a.summary, url: a.html_url });
      }
    }
  }

  console.log(`Bundled Jodit ${version}: checked ${advisories.length} published advisories on ${UPSTREAM}.`);
  if (affecting.length === 0) {
    console.log('None affect it.');
    return;
  }

  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  affecting.sort((x, y) => (order[x.severity] ?? 4) - (order[y.severity] ?? 4));
  for (const a of affecting) {
    console.log(`::error::${a.severity.toUpperCase()} ${a.id} (fixed in ${a.fixed}): ${a.summary} ${a.url}`);
  }

  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    const rows = affecting.map((a) => `| ${a.severity} | [${a.id}](${a.url}) | ${a.fixed} | ${a.summary.replace(/\|/g, '\\|')} |`);
    fs.appendFileSync(summary, [
      `## Bundled Jodit ${version} is affected by ${affecting.length} upstream advisor${affecting.length === 1 ? 'y' : 'ies'}`,
      '',
      'Update with `npm install jodit@<fixed version> --save-exact && npm run sync-jodit`, then release and publish an advisory (see SECURITY.md).',
      '',
      '| severity | advisory | fixed in | summary |',
      '|---|---|---|---|',
      ...rows,
      '',
    ].join('\n'));
  }
  process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`::error::${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { inRange };
