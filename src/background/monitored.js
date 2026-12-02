// The workspace's monitored companies, kept in the extension and matched
// here, so that FTM never learns from a signed-in person which pages they
// read or which companies those pages name (docs/api-contract.md section 5).
//
// The list is fetched whole with its ETag and kept in chrome.storage.local
// (key "monitored"); later fetches send If-None-Match and usually get 304.
// It is fetched sparingly: after the person's own Monitor or Stop, when the
// side panel opens, when a `me` answer counts a different number of monitored
// companies (changed on the website), and otherwise when a page needs it and
// the copy is older than 15 minutes (account.js decides when). A list of 25,000 numbers is
// about 350 KB of JSON; matching a page's companies is a Set lookup each.

export const MONITORED_KEY = 'monitored';
export const STALE_MS = 15 * 60 * 1000;
const CODE = /^\d{9,11}$/;

/** The answer of GET monitoring/companies, with anything that is not a registration number dropped. */
export function readCompanies(body) {
  const list = (value) => (Array.isArray(value) ? [...new Set(value.filter((c) => typeof c === 'string' && CODE.test(c)))] : []);
  if (!body || typeof body !== 'object') return null;
  if (!Array.isArray(body.direct) && !Array.isArray(body.group)) return null;
  return { direct: list(body.direct), group: list(body.group) };
}

export class MonitoredList {
  /**
   * @param {{get: Function, set: Function, remove: Function}} store chrome.storage.local or a stand-in
   * @param {() => number} [now]
   */
  constructor(store, now = () => Date.now()) {
    this.store = store;
    this.now = now;
    this.data = null;
    this.loading = null;
  }

  load() {
    if (this.data) return Promise.resolve(this.data);
    if (!this.loading) {
      this.loading = this.store.get(MONITORED_KEY).then((saved) => {
        const entry = saved && saved[MONITORED_KEY];
        const lists = entry ? readCompanies(entry) : null;
        this.data = lists
          ? { direct: new Set(lists.direct), group: new Set(lists.group), etag: typeof entry.etag === 'string' ? entry.etag : null, at: Number(entry.at) || 0, workspace: entry.workspace || null }
          : { direct: new Set(), group: new Set(), etag: null, at: 0, workspace: null };
        this.loading = null;
        return this.data;
      });
    }
    return this.loading;
  }

  /** Forget the in-memory copy (storage changed elsewhere). */
  reload() {
    this.data = null;
  }

  async save() {
    const d = this.data;
    await this.store.set({ [MONITORED_KEY]: { direct: [...d.direct], group: [...d.group], etag: d.etag, at: d.at, workspace: d.workspace } });
  }

  /** Whether the copy is for this workspace and younger than `maxAge`. */
  async fresh(workspace, maxAge = STALE_MS) {
    const d = await this.load();
    return d.workspace === workspace && d.at > 0 && this.now() - d.at < maxAge;
  }

  /** The ETag to send, only for the same workspace (a token for another workspace gets the whole list). */
  async etagFor(workspace) {
    const d = await this.load();
    return d.workspace === workspace ? d.etag : null;
  }

  /** A 200 answer: the new list. */
  async replace(body, etag, workspace) {
    const lists = readCompanies(body);
    if (!lists) return false;
    this.data = { direct: new Set(lists.direct), group: new Set(lists.group), etag: etag || null, at: this.now(), workspace };
    await this.save();
    return true;
  }

  /** A 304 answer: the list is still right as of now. */
  async touch() {
    const d = await this.load();
    d.at = this.now();
    await this.save();
  }

  /**
   * The person's own change, applied at once (the server answered `state`);
   * the next fetch brings the authoritative list. The ETag is dropped so
   * that fetch cannot answer 304 for a list that has changed.
   */
  async apply(regcode, state) {
    const d = await this.load();
    d.direct.delete(regcode);
    d.group.delete(regcode);
    if (state === 'direct') d.direct.add(regcode);
    if (state === 'group') d.group.add(regcode);
    d.etag = null;
    await this.save();
  }

  /** 'direct', 'group' or null. A company monitored both ways is direct: the person can stop that. */
  stateOf(regcode) {
    const d = this.data;
    if (!d) return null;
    if (d.direct.has(regcode)) return 'direct';
    if (d.group.has(regcode)) return 'group';
    return null;
  }

  /** States for a page's companies: only the monitored ones are listed. */
  async states(regcodes) {
    await this.load();
    const out = {};
    for (const regcode of regcodes || []) {
      if (typeof regcode !== 'string') continue;
      const state = this.stateOf(regcode);
      if (state) out[regcode] = state;
    }
    return out;
  }

  /** How many distinct companies the copy holds. */
  async size() {
    const d = await this.load();
    let n = d.direct.size;
    for (const regcode of d.group) if (!d.direct.has(regcode)) n++;
    return n;
  }

  async clear() {
    this.data = { direct: new Set(), group: new Set(), etag: null, at: 0, workspace: null };
    await this.store.remove(MONITORED_KEY);
  }
}
