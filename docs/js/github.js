// Die wenigen GitHub-Aufrufe, die der Abgleich braucht.

const API = 'https://api.github.com';

/** kind: offline | auth | access | public | empty | limit | stale | other */
export class GitHubError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

const toBase64 = (text) => {
  let s = '';
  for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b);
  return btoa(s);
};

/** Dieselbe SHA, die git für eine Datei mit diesem Inhalt vergibt. */
export async function blobSha(text) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const hash = await crypto.subtle.digest('SHA-1', all);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class GitHub {
  constructor({ repo, token, branch = 'main', fetch = globalThis.fetch.bind(globalThis) }) {
    [this.owner, this.name] = repo.split('/');
    this.token = token;
    this.branch = branch;
    this.fetch = fetch;
  }

  async #request(method, path, body) {
    let res, data;
    try {
      res = await this.fetch(API + path, {
        method,
        cache: 'no-store', // sonst liefert der Browser bis zu 60 s alte Daten
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      throw new GitHubError('offline', 'Keine Verbindung');
    }
    if (res.ok) return data;
    if (res.status === 401) throw new GitHubError('auth', 'Token ungültig oder abgelaufen');
    if (res.status === 429 || (res.status === 403 && /rate limit/i.test(data.message))) {
      throw new GitHubError('limit', 'GitHub-Limit erreicht, später nochmals versuchen');
    }
    if (res.status === 409) throw new GitHubError('empty', 'Das Repo ist leer');
    if (res.status === 403 || res.status === 404) {
      throw new GitHubError('access', 'Repo nicht gefunden oder Token ohne Zugriff');
    }
    throw new GitHubError('other', `GitHub-Fehler ${res.status}`);
  }

  async #graphql(query, variables) {
    const { data, errors } = await this.#request('POST', '/graphql', { query, variables });
    if (!errors?.length) return data;
    const { type, message } = errors[0];
    // Bei echt gleichzeitigen Commits meldet GitHub FORBIDDEN "is at … but expected …" statt STALE_DATA.
    if (type === 'STALE_DATA' || /is at \w+ but expected/i.test(message)) {
      throw new GitHubError('stale', message);
    }
    if (type === 'FORBIDDEN') throw new GitHubError('access', 'Token hat keine Schreibrechte');
    if (type === 'NOT_FOUND') throw new GitHubError('access', 'Repo nicht gefunden oder Token ohne Zugriff');
    if (/RATE_LIMIT/.test(type)) throw new GitHubError('limit', 'GitHub-Limit erreicht, später nochmals versuchen');
    throw new GitHubError('other', `GitHub-Fehler: ${message}`);
  }

  /** Budgets und Ausgaben gehören nie in ein Repo, das alle lesen können. */
  async assertPrivate() {
    const repo = await this.#request('GET', `/repos/${this.owner}/${this.name}`);
    if (!repo.private) {
      throw new GitHubError('public', 'Das Repo ist öffentlich, es wird nicht synchronisiert. Bitte auf GitHub auf privat stellen');
    }
  }

  async head() {
    const ref = await this.#request('GET', `/repos/${this.owner}/${this.name}/git/ref/heads/${this.branch}`);
    return ref.object.sha;
  }

  /** Map Pfad → Blob-SHA */
  async tree(commit) {
    const t = await this.#request('GET', `/repos/${this.owner}/${this.name}/git/trees/${commit}?recursive=1`);
    // Eine unvollständige Liste sähe aus wie gelöschte Dateien.
    if (t.truncated) throw new GitHubError('other', 'Das Repo ist zu gross');
    return new Map(t.tree.filter((n) => n.type === 'blob').map((n) => [n.path, n.sha]));
  }

  /** Map Blob-SHA → Text */
  async blobs(shas) {
    const out = new Map();
    for (let i = 0; i < shas.length; i += 100) {
      const part = shas.slice(i, i + 100);
      const fields = part.map((sha, j) => `b${j}: object(oid: "${sha}") { ... on Blob { text } }`).join('\n');
      const data = await this.#graphql(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
        { owner: this.owner, name: this.name });
      part.forEach((sha, j) => {
        const blob = data.repository[`b${j}`];
        if (!blob) throw new GitHubError('other', 'Datei konnte nicht geladen werden');
        out.set(sha, blob.text ?? '');
      });
    }
    return out;
  }

  /** Alle Änderungen in einem Commit. Scheitert mit "stale", wenn jemand schneller war. */
  async commit({ parent, message, files }) {
    const data = await this.#graphql(
      `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`,
      {
        input: {
          branch: { repositoryNameWithOwner: `${this.owner}/${this.name}`, branchName: this.branch },
          expectedHeadOid: parent,
          message: { headline: message },
          fileChanges: {
            additions: files.filter((f) => f.text !== null).map((f) => ({ path: f.path, contents: toBase64(f.text) })),
            deletions: files.filter((f) => f.text === null).map((f) => ({ path: f.path })),
          },
        },
      });
    return data.createCommitOnBranch.commit.oid;
  }
}
