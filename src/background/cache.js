// FTM's answers kept in chrome.storage.session: in memory only, gone when
// the browser closes, never written to disk, not readable by page scripts.
// Resolve answers by number and by name live 24 hours at most; cards as long
// as the card's Cache-Control allows, also 24 hours at most. A copy in a Map
// saves a storage round trip while the service worker is awake.

export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const PREFIX = 'c:';
const MAX_ENTRIES = 5000;

export class SessionCache {
  /**
   * @param {{get: Function, set: Function, remove: Function}} store chrome.storage.session or a stand-in
   * @param {() => number} [now]
   */
  constructor(store, now = () => Date.now()) {
    this.store = store;
    this.now = now;
    this.memory = new Map();
    this.loaded = null;
  }

  load() {
    if (!this.loaded) {
      this.loaded = this.store.get(null).then((all) => {
        for (const [key, entry] of Object.entries(all || {})) {
          if (key.startsWith(PREFIX) && entry && typeof entry.x === 'number') this.memory.set(key.slice(PREFIX.length), entry);
        }
      });
    }
    return this.loaded;
  }

  /** Forget the in-memory copy of entries removed from storage by another context (or a clear). */
  forgetRemoved(changes) {
    for (const [key, change] of Object.entries(changes)) {
      if (key.startsWith(PREFIX) && change.newValue === undefined) this.memory.delete(key.slice(PREFIX.length));
    }
  }

  /** Values for the keys that are present and not expired. */
  async get(keys) {
    await this.load();
    const out = new Map();
    const t = this.now();
    const expired = [];
    for (const key of keys) {
      const entry = this.memory.get(key);
      if (!entry) continue;
      if (entry.x <= t) {
        this.memory.delete(key);
        expired.push(PREFIX + key);
        continue;
      }
      out.set(key, entry.v);
    }
    if (expired.length) await this.store.remove(expired);
    return out;
  }

  /** @param {Array<[string, any, number]>} entries key, value, lifetime in ms (capped at 24 hours) */
  async set(entries) {
    await this.load();
    const t = this.now();
    const batch = {};
    for (const [key, value, ttl] of entries) {
      const entry = { v: value, x: t + Math.min(MAX_TTL_MS, Math.max(0, ttl)) };
      this.memory.delete(key);
      this.memory.set(key, entry);
      batch[PREFIX + key] = entry;
    }
    await this.store.set(batch);
    if (this.memory.size > MAX_ENTRIES) await this.prune();
  }

  /** Drop expired entries, then the oldest until the cache is under its size. */
  async prune() {
    await this.load();
    const t = this.now();
    const drop = [];
    for (const [key, entry] of this.memory) if (entry.x <= t) drop.push(key);
    const live = this.memory.size - drop.length;
    if (live > MAX_ENTRIES) {
      let extra = live - Math.floor(MAX_ENTRIES * 0.8);
      for (const key of this.memory.keys()) {
        if (extra <= 0) break;
        if (drop.includes(key)) continue;
        drop.push(key);
        extra--;
      }
    }
    for (const key of drop) this.memory.delete(key);
    if (drop.length) await this.store.remove(drop.map((key) => PREFIX + key));
  }
}
