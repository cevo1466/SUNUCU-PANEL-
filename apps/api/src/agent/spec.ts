import { z } from "zod";

/** Panelin agent'a gönderebileceği istekler. Burada olmayan hiçbir ayar Docker'a geçmez. */
export const resourceName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{1,40}$/, "Ad küçük harf, rakam, - ve _ içerebilir (2-41 karakter).");
export const objectId = z.string().regex(/^(sha256:)?[a-f0-9]{12,64}$|^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/, "Geçersiz kimlik.");
export const imageRef = z
  .string()
  .max(255)
  .regex(
    /^(?:[a-z0-9.-]+(?::\d{2,5})?\/)?[a-z0-9]+(?:[._/-]+[a-z0-9]+)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/,
    "İmaj adı geçersiz (ör. nginx:1.31-alpine).",
  );

const memoryMb = z.number("Bellek sınırını sayı olarak yazın.").int("Bellek tam sayı olmalı.").min(32, "Bellek en az 32 MB olmalı.").max(65_536, "Bellek en çok 65536 MB olabilir.");
const cpus = z.number("İşlemci sınırını sayı olarak yazın.").min(0.1, "İşlemci sınırı en az 0,1 olmalı.").max(64, "İşlemci sınırı en çok 64 olabilir.");
export const limitsInput = z.object({ memory_mb: memoryMb, cpus }).strict();
export const containerUpdateInput = z.object({ image: imageRef, pull: z.boolean().default(false) }).strict();

export const containerInput = z
  .object({
    name: resourceName,
    image: imageRef,
    env: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, "Ortam değişkeni adı geçersiz."), z.string().max(32_768))
      .refine((env) => Object.keys(env).length <= 200, "En çok 200 ortam değişkeni eklenebilir.")
      .default({}),
    /** Uygulamanın konteyner içinde dinlediği port. */
    port: z.number("Port sayı olmalı.").int("Port tam sayı olmalı.").min(1, "Port 1-65535 arasında olmalı.").max(65_535, "Port 1-65535 arasında olmalı.").nullable().default(null),
    volumes: z
      .array(
        z.object({
          name: resourceName,
          path: z
            .string()
            .max(255)
            .regex(/^\/[A-Za-z0-9._/-]+$/, "Klasör yolu geçersiz.")
            .refine((path) => !/(^|\/)\.\.?(\/|$)/.test(path) && !/^\/(proc|sys|dev)(\/|$)/.test(path), "Bu klasöre veri bağlanamaz."),
        }),
      )
      .max(20)
      .default([]),
    network: resourceName.nullable().default(null),
    memory_mb: memoryMb,
    cpus,
    restart: z.boolean().default(true),
  })
  .strict();
export type ContainerInput = z.infer<typeof containerInput>;

export const MANAGED = "studio-panel.managed";
export const NAME_PREFIX = "sp-";

/**
 * Docker'a giden tam tanım. Ayrıcalıklı kip, sunucu ağı, sunucu klasörü ve
 * cihaz bağlama için bilerek hiçbir alan yoktur.
 */
export function containerConfig(input: ContainerInput) {
  const port = input.port ? `${input.port}/tcp` : null;
  return {
    Image: input.image,
    Env: Object.entries(input.env).map(([key, value]) => `${key}=${value}`),
    Labels: { [MANAGED]: "1", "studio-panel.name": input.name },
    ...(port && { ExposedPorts: { [port]: {} } }),
    HostConfig: {
      // Dışarıya açılmaz; siteye bağlanınca Nginx, agent üzerinden ulaşır.
      ...(port && { PortBindings: { [port]: [{ HostIp: "127.0.0.1", HostPort: "" }] } }),
      Mounts: input.volumes.map((volume) => ({
        Type: "volume",
        Source: NAME_PREFIX + volume.name,
        Target: volume.path,
        VolumeOptions: { Labels: { [MANAGED]: "1" } },
      })),
      Memory: input.memory_mb * 1024 * 1024,
      MemorySwap: input.memory_mb * 1024 * 1024,
      NanoCpus: Math.round(input.cpus * 1e9),
      PidsLimit: 512,
      CapDrop: ["NET_RAW", "MKNOD", "AUDIT_WRITE"],
      SecurityOpt: ["no-new-privileges"],
      RestartPolicy: { Name: input.restart ? "unless-stopped" : "no" },
      ...(input.network && { NetworkMode: NAME_PREFIX + input.network }),
    },
  };
}
