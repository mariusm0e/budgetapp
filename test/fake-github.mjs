// Simuliertes GitHub mit genau den Endpunkten, die die App benutzt.
import { blobSha } from '../docs/js/github.js';

export class FakeGitHub {
  constructor() {
    this.commits = [{ oid: 'c0', files: new Map([['README.md', '# Daten\n']]), message: 'init' }];
    this.token = 'ok';
    this.private = true;
    this.offline = false;
    this.loseNextCommitResponse = false;
    this.beforeCommit = null; // einmaliger Eingriff direkt vor dem nächsten Commit
    this.requests = 0;
  }

  get tip() { return this.commits.at(-1); }

  /** Direkter Commit "von aussen" */
  put(path, text) {
    const files = new Map(this.tip.files);
    if (text === null) files.delete(path); else files.set(path, text);
    this.#add(files, 'extern');
  }
  #add(files, message) { this.commits.push({ oid: `c${this.commits.length}`, files, message }); }

  fetch = async (url, opts) => {
    this.requests++;
    if (this.offline) throw new TypeError('Failed to fetch');
    const [status, data] = await this.handle(url, opts);
    return new Response(JSON.stringify(data), { status });
  };

  async handle(url, { method, headers, body }) {
    const auth = headers.Authorization ?? headers.authorization;
    if (auth !== `Bearer ${this.token}`) return [401, { message: 'Bad credentials' }];
    const { pathname } = new URL(url);
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+$/.test(pathname)) return [200, { private: this.private }];
    if (method === 'GET' && pathname.includes('/git/ref/heads/')) return [200, { object: { sha: this.tip.oid } }];
    if (method === 'GET' && pathname.includes('/git/trees/')) {
      const commit = this.commits.find((c) => c.oid === pathname.split('/').at(-1));
      const tree = [];
      for (const [path, text] of commit.files) tree.push({ path, type: 'blob', sha: await blobSha(text) });
      return [200, { tree, truncated: false }];
    }
    const { query, variables } = JSON.parse(body);
    if (query.startsWith('query')) {
      const all = new Map();
      for (const c of this.commits) for (const t of c.files.values()) all.set(await blobSha(t), t);
      const repository = {};
      for (const [, k, sha] of query.matchAll(/(b\d+): object\(oid: "(\w+)"\)/g)) {
        repository[k] = all.has(sha) ? { text: all.get(sha) } : null;
      }
      return [200, { data: { repository } }];
    }
    const hook = this.beforeCommit;
    this.beforeCommit = null;
    await hook?.();
    const { expectedHeadOid, fileChanges, message } = variables.input;
    if (expectedHeadOid !== this.tip.oid) {
      // Beide Formen kommen beim echten GitHub vor.
      const error = hook
        ? { type: 'FORBIDDEN', message: `is at ${this.tip.oid} but expected ${expectedHeadOid}` }
        : { type: 'STALE_DATA', message: 'Expected branch to point to "…" but it did not.  Pull and try again.' };
      return [200, { data: { createCommitOnBranch: null }, errors: [error] }];
    }
    const files = new Map(this.tip.files);
    for (const { path } of fileChanges.deletions) {
      if (!files.delete(path)) return [200, { errors: [{ type: 'UNPROCESSABLE', message: `missing ${path}` }] }];
    }
    for (const { path, contents } of fileChanges.additions) files.set(path, Buffer.from(contents, 'base64').toString());
    this.#add(files, message.headline);
    if (this.loseNextCommitResponse) {
      this.loseNextCommitResponse = false;
      throw new TypeError('network lost');
    }
    return [200, { data: { createCommitOnBranch: { commit: { oid: this.tip.oid } } } }];
  }
}
