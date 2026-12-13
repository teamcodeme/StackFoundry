/**
 * The only code that writes generated projects to disk. It enforces what the pure planners cannot: every path stays
 * inside the project root, no symlink is followed, and each file is replaced atomically (temp file + rename).
 */
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

export class UnsafePathError extends Error {}

/** Project-relative POSIX path with portable, non-escaping segments. */
export function checkRelativePath(path: string): void {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) throw new UnsafePathError(`invalid path '${path}'`);
  if (isAbsolute(path) || path.includes('\\') || path.includes('\0') || /^[A-Za-z]:/.test(path)) throw new UnsafePathError(`path must be relative and POSIX: '${path}'`);
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') throw new UnsafePathError(`path may not contain empty, '.' or '..' segments: '${path}'`);
    if (/[<>:"|?*\x00-\x1f]/.test(segment)) throw new UnsafePathError(`path has characters that are not portable: '${path}'`);
  }
}

export class ProjectFs {
  readonly root: string;

  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    if (lstatSync(root).isSymbolicLink()) throw new UnsafePathError('the output directory may not be a symlink');
    this.root = realpathSync(root);
  }

  /** Absolute path after checking that no existing component (directory or file) is a symlink. */
  private resolve(path: string): string {
    checkRelativePath(path);
    let current = this.root;
    for (const segment of path.split('/')) {
      current = join(current, segment);
      try {
        const st = lstatSync(current);
        if (st.isSymbolicLink()) throw new UnsafePathError(`refusing to follow symlink at '${relative(this.root, current)}'`);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') break;
        throw e;
      }
    }
    const full = join(this.root, ...path.split('/'));
    if (!(full === this.root || full.startsWith(this.root + sep))) throw new UnsafePathError(`path escapes the project: '${path}'`);
    return full;
  }

  read(path: string): string | undefined {
    const full = this.resolve(path);
    try {
      const st = lstatSync(full);
      if (!st.isFile()) throw new UnsafePathError(`'${path}' exists and is not a regular file`);
      return readFileSync(full, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }

  write(path: string, content: string, executable = false): void {
    const full = this.resolve(path);
    this.mkdirs(dirname(path));
    const tmp = `${full}.stackfoundry-${randomBytes(6).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'wx', executable ? 0o755 : 0o644);
    try {
      writeSync(fd, content, null, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      if (executable) chmodSync(tmp, 0o755);
      renameSync(tmp, full);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }

  /**
   * Delete one regular file (never through a symlink), then the directories it leaves empty, up to the project root.
   * Missing files are ignored; a directory that still holds anything (yours) stays.
   */
  remove(path: string): void {
    const full = this.resolve(path);
    try {
      if (!lstatSync(full).isFile()) throw new UnsafePathError(`'${path}' is not a regular file`);
      unlinkSync(full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const segments = path.split('/').slice(0, -1);
    while (segments.length) {
      const dir = this.resolve(segments.join('/'));
      try {
        const st = lstatSync(dir);
        if (!st.isDirectory() || readdirSync(dir).length > 0) break;
        rmdirSync(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') { segments.pop(); continue; }
        throw e;
      }
      segments.pop();
    }
  }

  /** Names of the regular files directly inside a project directory (empty when it does not exist). */
  list(dir: string): string[] {
    const full = this.resolve(dir);
    try {
      const st = lstatSync(full);
      if (!st.isDirectory()) return [];
      return readdirSync(full, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  private mkdirs(dir: string): void {
    if (dir === '.' || dir === '') return;
    let current = this.root;
    for (const segment of dir.split('/')) {
      current = join(current, segment);
      try {
        const st = lstatSync(current);
        if (st.isSymbolicLink()) throw new UnsafePathError(`refusing to follow symlink at '${relative(this.root, current)}'`);
        if (!st.isDirectory()) throw new UnsafePathError(`'${relative(this.root, current)}' exists and is not a directory`);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        mkdirSync(current);
      }
    }
  }
}
