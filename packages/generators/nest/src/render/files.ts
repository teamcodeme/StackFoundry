import type { GeneratedFile } from '@teamcodeme/stackfoundry-generator-core';

/** A file before the layout has said who owns it. */
export type RenderedFile = Omit<GeneratedFile, 'ownership'>;

/** Collects files: templates decide content, the callers decide paths. */
export class FileList {
  readonly files: RenderedFile[] = [];

  readonly put = (path: string, content: string, executable = false): void => {
    this.files.push({ path, content, ...(executable ? { executable } : {}) });
  };
}
