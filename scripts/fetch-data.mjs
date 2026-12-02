// Builds src/galaxy.json from the signed-in GitHub account, through `gh`.
// Private repos are anonymized HERE, before anything is written: no name, no URL,
// no commit message ever leaves this script. Only counts per day survive.
// Run locally: `npm run data` (needs `gh auth login` with the repo scope).
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const QUERY = `query($from: DateTime!, $to: DateTime!) {
  viewer {
    login createdAt
    contributionsCollection(from: $from, to: $to) {
      commitContributionsByRepository(maxRepositories: 100) {
        repository { nameWithOwner url isPrivate primaryLanguage { color } }
        contributions(first: 100) { nodes { occurredAt commitCount } }
      }
    }
  }
}`;

const gql = (from, to) =>
  JSON.parse(execFileSync('gh', ['api', 'graphql', '-f', `query=${QUERY}`, '-F', `from=${from}`, '-F', `to=${to}`], { maxBuffer: 64 << 20 })).data.viewer;

const DAY = 86400000;
const now = new Date();
const first = gql(new Date(now - DAY).toISOString(), now.toISOString());
const start = new Date(first.createdAt);
start.setUTCHours(0, 0, 0, 0);

// ponytail: 90-day windows keep every repo under the 100-nodes page (one node per active day), so no nested pagination.
const repos = new Map();
for (let t = start.getTime(); t < now.getTime(); t += 90 * DAY) {
  const from = new Date(t).toISOString();
  const to = new Date(Math.min(t + 90 * DAY - 1000, now.getTime())).toISOString();
  for (const { repository: r, contributions } of gql(from, to).contributionsCollection.commitContributionsByRepository) {
    const entry = repos.get(r.nameWithOwner) ?? { r, days: new Map() };
    for (const n of contributions.nodes) {
      const d = Math.floor((Date.parse(n.occurredAt) - start.getTime()) / DAY);
      entry.days.set(d, (entry.days.get(d) ?? 0) + n.commitCount);
    }
    repos.set(r.nameWithOwner, entry);
  }
  process.stdout.write('.');
}

const out = [...repos.values()]
  .map(({ r, days }) => ({
    name: r.isPrivate ? null : r.nameWithOwner.split('/')[1],
    url: r.isPrivate ? null : r.url,
    color: r.primaryLanguage?.color ?? null,
    days: [...days].sort((a, b) => a[0] - b[0]),
  }))
  .map((x) => ({ ...x, commits: x.days.reduce((s, [, c]) => s + c, 0) }))
  .filter((x) => x.commits > 0)
  .sort((a, b) => b.commits - a.commits);

// Safety net: refuse to write if anything private still carries an identity.
for (const x of out) if (x.name === null && (x.url !== null || JSON.stringify(x).includes(first.login))) throw new Error('private repo leaked identity');

const data = {
  login: first.login,
  start: start.toISOString().slice(0, 10),
  generated: now.toISOString().slice(0, 10),
  total: out.reduce((s, x) => s + x.commits, 0),
  repos: out,
};
writeFileSync(new URL('../src/galaxy.json', import.meta.url), JSON.stringify(data));
console.log(`\n${out.length} repos (${out.filter((x) => !x.name).length} private, anonymized), ${data.total} commits since ${data.start}`);
