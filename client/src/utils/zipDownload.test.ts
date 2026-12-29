import { unzipSync } from 'fflate';
import { downloadAsZips, partName } from './zipDownload';

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);

function response(body: Uint8Array) {
  return {
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h === 'Content-Length' ? String(body.length) : null) },
    body: {
      getReader() {
        let sent = false;
        return {
          read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: body })),
        };
      },
    },
  };
}

describe('downloadAsZips', () => {
  const saved: { name: string; blob: Blob }[] = [];
  const files: Record<string, Uint8Array> = { a: bytes(10, 1), b: bytes(10, 2), c: bytes(10, 3) };

  beforeEach(() => {
    saved.length = 0;
    (global as any).fetch = jest.fn(async (url: string) => response(files[url]));
    (URL as any).createObjectURL = jest.fn(() => 'blob:x');
    (URL as any).revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, blob: (URL.createObjectURL as jest.Mock).mock.calls.slice(-1)[0][0] });
    });
  });

  const unzip = async (blob: Blob) => unzipSync(new Uint8Array(await new Response(blob).arrayBuffer()));

  it('saves one zip with every file when they fit', async () => {
    const progress: number[] = [];
    await downloadAsZips(
      [{ fileName: 'a.jpg', url: 'a' }, { fileName: 'b.jpg', url: 'b' }],
      'fotos',
      (p) => progress.push(p.done),
    );

    expect(saved.map((s) => s.name)).toEqual(['fotos.zip']);
    const entries = await unzip(saved[0].blob);
    expect(Object.keys(entries)).toEqual(['a.jpg', 'b.jpg']);
    expect(entries['b.jpg']).toEqual(files.b);
    expect(progress).toEqual([0, 1, 2]);
  });

  it('splits into numbered parts past the size limit', async () => {
    await downloadAsZips(
      [{ fileName: 'a.jpg', url: 'a' }, { fileName: 'b.jpg', url: 'b' }, { fileName: 'c.jpg', url: 'c' }],
      'fotos',
      () => undefined,
      15,
    );

    expect(saved.map((s) => s.name)).toEqual(['fotos-1.zip', 'fotos-2.zip', 'fotos-3.zip']);
    expect(Object.keys(await unzip(saved[2].blob))).toEqual(['c.jpg']);
  });
});

describe('partName', () => {
  it('numbers parts only when there is more than one', () => {
    expect(partName('fotos', 1, true)).toBe('fotos.zip');
    expect(partName('fotos', 2, false)).toBe('fotos-2.zip');
  });
});
