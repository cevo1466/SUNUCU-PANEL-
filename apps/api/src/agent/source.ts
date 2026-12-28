import fs from "node:fs/promises";
import path from "node:path";

export type AppKind = "dockerfile" | "next" | "nuxt" | "node" | "spa" | "static" | "django" | "fastapi" | "python" | "laravel" | "php" | "compose";

export interface Plan {
  kind: AppKind;
  install_command: string | null;
  build_command: string | null;
  start_command: string | null;
  /** Yayınlanacak klasör: spa'da derleme çıktısı, PHP'de site kökü. */
  output_dir: string | null;
  node_version: string;
  /** Python veya PHP sürümü. */
  runtime_version: string | null;
  /** Derlemeden önce kurulacak sistem paketleri. */
  system_packages: string[];
  /** PHP projesinin ön yüzü ayrı bir Node aşamasında derlenir. */
  assets: boolean;
  /** Compose projesinde alan adına bağlanan servis. */
  compose_service: string | null;
  port: number;
}

export class DetectError extends Error {
  /** `plan`: tür anlaşıldı, yalnız başlatma komutu veya bağlanacak servis bulunamadı. */
  constructor(message: string, readonly plan: Plan | null = null) {
    super(message);
  }
}

/**
 * Depodaki dosyayı okur. Depo güvenilmezdir: dosya adı depo dışını gösteren bir
 * bağ olabilir, bu yüzden gerçek yol depo içinde değilse yok sayılır.
 */
export async function readInside(root: string, name: string, max = 1024 * 1024): Promise<string | null> {
  try {
    const [base, real] = await Promise.all([fs.realpath(root), fs.realpath(path.join(root, name))]);
    if (!real.startsWith(base + path.sep)) return null;
    const stat = await fs.stat(real);
    return stat.isFile() && stat.size <= max ? await fs.readFile(real, "utf8") : null;
  } catch {
    return null;
  }
}

/** "^8.3" gibi alt sınırlar varsayılan sürümle çalışır; "3.12" veya "~8.3.0" tam o sürümü ister. */
export function pickVersion(spec: string | undefined, known: string[], fallback: string): string {
  const wanted = /\d+\.\d+/.exec(spec ?? "")?.[0];
  if (!wanted || !known.includes(wanted)) return fallback;
  const minimum = /^\s*(\^|>=?)/.test(spec ?? "");
  return minimum && known.indexOf(wanted) < known.indexOf(fallback) ? fallback : wanted;
}

/** Komut JSON biçiminde yazılır: içeriği Dockerfile'a yeni satır ekleyemez. */
export const shell = (command: string) => JSON.stringify(["sh", "-c", command]);

/** Tek komut kabuğun yerine geçer ki durdurma sinyalini alsın; birleşik komut ve `AD=değer komut` olduğu gibi çalışır. */
export function startShell(command: string): string {
  const single = /^[\w./@-]+(\s|$)/.test(command) && !/[;&|<>()`\n]/.test(command);
  return shell(single ? `exec ${command}` : command);
}

/** `secrets` derlemede ortam değişkeni olur, imaja yazılmaz. */
export function runner(secrets: string[]) {
  const mounts = secrets.map((name) => `--mount=type=secret,id=${name},env=${name}`).join(" ");
  return (command: string | null) => (command ? [`RUN ${mounts}${mounts && " "}${shell(command)}`] : []);
}

/** Kalıcı alan ilk kez bağlanırken klasörün sahibini imajdan alır. */
export const dataFolders = (paths: string[], owner: string) =>
  paths.flatMap((folder) => [`RUN ${JSON.stringify(["mkdir", "-p", folder])}`, `RUN ${JSON.stringify(["chown", owner, folder])}`]);

export const aptInstall = (packages: string[]) =>
  packages.length
    ? [`RUN apt-get update && apt-get install -y --no-install-recommends ${packages.join(" ")} && rm -rf /var/lib/apt/lists/*`]
    : [];
