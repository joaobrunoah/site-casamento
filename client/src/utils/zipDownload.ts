import { Zip, ZipPassThrough } from 'fflate';

export interface ZipFile {
  fileName: string;
  url: string;
}

export interface ZipProgress {
  done: number;
  total: number;
}

/**
 * Each zip is held in memory until it is saved, so a big selection is split
 * into parts of about this size. Originals average ~15 MB, so a part holds
 * ~30 photos; the cap also keeps every part far below the 4 GB a zip without
 * ZIP64 (which fflate does not write) can hold.
 */
export const PART_LIMIT_BYTES = 450 * 1024 * 1024;

/** The name of part `n`; a download that needed only one part has no number. */
export function partName(baseName: string, n: number, onlyPart: boolean): string {
  return onlyPart ? `${baseName}.zip` : `${baseName}-${n}.zip`;
}

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked later: some browsers read the blob after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** One zip being built in memory. */
class ZipPart {
  private readonly chunks: Uint8Array[] = [];
  private readonly zip: Zip;
  private readonly done: Promise<void>;
  bytes = 0;
  files = 0;

  constructor() {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    this.done = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.zip = new Zip((err, chunk, final) => {
      if (err) return reject(err);
      this.chunks.push(chunk);
      if (final) resolve();
    });
  }

  /** JPEGs are stored as they are: compressing them again gains nothing. */
  async add(fileName: string, body: ReadableStream<Uint8Array>): Promise<void> {
    const entry = new ZipPassThrough(fileName);
    this.zip.add(entry);
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      entry.push(value);
      this.bytes += value.length;
    }
    entry.push(new Uint8Array(0), true);
    this.files += 1;
  }

  async finish(): Promise<Blob> {
    this.zip.end();
    await this.done;
    return new Blob(this.chunks as BlobPart[], { type: 'application/zip' });
  }
}

/**
 * Downloads every file and saves them as `<baseName>.zip`, or as
 * `<baseName>-1.zip`, `-2.zip`, ... when they do not fit in one part.
 * Each part is saved as soon as it is complete, so its memory can go.
 */
export async function downloadAsZips(
  files: ZipFile[],
  baseName: string,
  onProgress: (p: ZipProgress) => void,
  limit = PART_LIMIT_BYTES,
): Promise<void> {
  let done = 0;
  let partNumber = 1;
  let part = new ZipPart();
  onProgress({ done, total: files.length });

  for (const file of files) {
    const res = await fetch(file.url);
    if (!res.ok || !res.body) throw new Error(`Erro ${res.status} ao baixar ${file.fileName}`);

    const size = Number(res.headers.get('Content-Length')) || 0;
    if (part.files > 0 && part.bytes + size > limit) {
      save(await part.finish(), partName(baseName, partNumber, false));
      partNumber += 1;
      part = new ZipPart();
    }

    await part.add(file.fileName, res.body);
    done += 1;
    onProgress({ done, total: files.length });
  }

  save(await part.finish(), partName(baseName, partNumber, partNumber === 1));
}
