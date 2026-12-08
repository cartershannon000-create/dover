import * as fs from 'fs';
import * as path from 'path';

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Write via temp file + rename so a crash never leaves a half-written file.
 * On Windows, rename can fail with EPERM/EBUSY while antivirus or another process holds the
 * target briefly; retry a few times before giving up.
 */
export function writeFileAtomic(file: string, data: string): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  let lastErr: unknown;
  for (let i = 0; i < 5; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
      const until = Date.now() + 20 * (i + 1);
      while (Date.now() < until) {
        /* short synchronous backoff */
      }
    }
  }
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* ignore */
  }
  throw lastErr;
}

export function writeJsonAtomic(file: string, value: unknown): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function appendJsonl(file: string, value: unknown): void {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(value) + '\n');
}

export function readJsonl<T>(file: string): T[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* skip a torn last line from a crash */
    }
  }
  return out;
}

export function fileExists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Changes whenever the file is replaced or rewritten; '' when it doesn't exist. */
export function fileStamp(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

/**
 * Read a JSON file someone may be editing by hand. Missing file: `fallback`. A file that
 * doesn't parse (half-saved, a typo): undefined, so callers keep what they have rather than
 * treating it as empty and later writing that back.
 */
export function readJsonEdited<T>(file: string, fallback: T): T | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/**
 * Call `onChange` (debounced) when `file` may have changed. Watches the folder, not the file,
 * because atomic writes replace the file, and also polls, because fs.watch is unreliable on
 * network drives. Callers compare a fileStamp to ignore their own writes. Returns a disposer.
 */
export function watchFile(file: string, onChange: () => void, opts: { debounceMs?: number; pollMs?: number } = {}): () => void {
  const debounceMs = opts.debounceMs ?? 150;
  let timer: NodeJS.Timeout | undefined;
  const fire = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      onChange();
    }, debounceMs);
  };
  let watcher: fs.FSWatcher | undefined;
  try {
    ensureDir(path.dirname(file));
    const base = path.basename(file);
    watcher = fs.watch(path.dirname(file), (_ev, name) => {
      if (!name || name.toString() === base) fire();
    });
    watcher.on('error', () => undefined);
  } catch {
    /* polling still covers it */
  }
  const poll = setInterval(onChange, opts.pollMs ?? 5000);
  poll.unref?.();
  return () => {
    watcher?.close();
    clearInterval(poll);
    if (timer) clearTimeout(timer);
  };
}
