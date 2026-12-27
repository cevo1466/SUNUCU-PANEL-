/**
 * İzole sitenin dosya işçisi — ops/scripts/site-user.sh exec ile, sitenin
 * yetkisiz kullanıcısı olarak çalışır. Tek istek işler ve kapanır.
 *
 * stdin : bir satır JSON (SiteRequest); yüklemede ardından uzunluk önekli parçalar
 * stdout: bir satır JSON (SiteResponse); indirmede ardından dosya
 */
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { FileOpError, fsErrorToFileOpError, resolveDownloadTarget, saveUploadedStream } from "./lib/files.js";
import { SITE_OPS, type SiteRequest, type SiteResponse } from "./lib/site-ops.js";

const domainName = process.argv[2] ?? "";
process.umask(0o022);

/** stdin'i istenen uzunlukta okur; veri biterse null. */
class Input {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly source = process.stdin[Symbol.asyncIterator]();

  private async more(): Promise<boolean> {
    const { value, done } = await this.source.next();
    if (done) return false;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, value as Buffer]) : (value as Buffer);
    return true;
  }
  async line(): Promise<string> {
    let newline: number;
    while ((newline = this.buffer.indexOf(10)) < 0) if (!(await this.more())) throw new Error("istek eksik");
    const line = this.buffer.subarray(0, newline).toString("utf8");
    this.buffer = this.buffer.subarray(newline + 1);
    return line;
  }
  async take(size: number): Promise<Buffer> {
    while (this.buffer.length < size) {
      if (!(await this.more())) throw new FileOpError("Yükleme yarıda kesildi; dosya kaydedilmedi.", 400);
    }
    const taken = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return taken;
  }
  async *body(): AsyncGenerator<Buffer> {
    for (;;) {
      const length = (await this.take(4)).readUInt32BE(0);
      if (length === 0) return;
      yield await this.take(length);
    }
  }
}

function respond(response: SiteResponse): Promise<void> {
  return new Promise((resolve) => process.stdout.write(`${JSON.stringify(response)}\n`, () => resolve()));
}

async function main(): Promise<void> {
  const input = new Input();
  const { op, args } = JSON.parse(await input.line()) as SiteRequest;

  if (op === "download") {
    const target = await resolveDownloadTarget(domainName, String(args[0]));
    const file = await fs.open(target.absolutePath, "r");
    const { size } = await file.stat();
    await respond({ ok: true, result: { fileName: target.fileName, size } });
    if (size > 0) await pipeline(file.createReadStream({ end: size - 1 }), process.stdout);
    return;
  }
  if (op === "upload") {
    const { name, size } = await saveUploadedStream(
      domainName,
      String(args[0]),
      String(args[1]),
      Readable.from(input.body(), { objectMode: false }),
    );
    return respond({ ok: true, result: { name, size } });
  }
  if (!Object.hasOwn(SITE_OPS, op)) throw new FileOpError("Bilinmeyen dosya işlemi.", 400);
  const run = SITE_OPS[op] as (domain: string, ...rest: unknown[]) => Promise<unknown>;
  return respond({ ok: true, result: (await run(domainName, ...args)) ?? null });
}

main().catch(async (err: unknown) => {
  const known = err instanceof FileOpError ? err : fsErrorToFileOpError(err, "Dosya işlemi");
  await respond({ ok: false, status: known.status, error: known.message });
  process.exit(1);
});
