/**
 * Uygulama mağazası. Liste yalnız seçenektir: "Kur" denmeden hiçbir imaj
 * indirilmez. İmajlar özetiyle sabittir; sürüm yükseltmek için sürüm ve özet
 * birlikte değiştirilir ve tests/apps-store-test.sh çalıştırılır.
 */
export interface StoreApp {
  id: string;
  name: string;
  summary: string;
  version: string;
  image: string;
  port: number;
  health_path: string;
  data_path: string;
  memory_mb: number;
  licence: string;
  licence_note: string | null;
  website: string;
  first_run: string;
  env: (host: string) => Record<string, string>;
}

export const STORE_APPS: StoreApp[] = [
  {
    id: "n8n",
    name: "n8n",
    summary: "Uygulamaları birbirine bağlayan iş akışı otomasyonu.",
    version: "3.7.6",
    image: "n8nio/n8n:3.7.6@sha256:159f0a34add1ebc16dfc788997f2c2d7efafc505527ce735564245520df7d7b4",
    port: 5678,
    health_path: "/healthz/readiness",
    data_path: "/home/node/.n8n",
    memory_mb: 1024,
    licence: "Sustainable Use License",
    licence_note: "Kendi işinizde ücretsizdir. Müşterilere ücretli hizmet olarak sunmadan önce n8n lisans koşullarını inceleyin.",
    website: "https://n8n.io",
    first_run: "Adresi açıp sahip hesabını hemen oluşturun: ilk açan kişi yönetici olur.",
    // Şifreleme anahtarını n8n kendi veri klasöründe üretir; yedekle birlikte taşınır.
    env: (host) => ({
      N8N_HOST: host,
      N8N_PORT: "5678",
      N8N_PROTOCOL: "https",
      N8N_EDITOR_BASE_URL: `https://${host}/`,
      N8N_WEBHOOK_URL: `https://${host}/`,
      N8N_PROXY_HOPS: "1",
      GENERIC_TIMEZONE: "Europe/Istanbul",
      TZ: "Europe/Istanbul",
    }),
  },
  {
    id: "uptime-kuma",
    name: "Uptime Kuma",
    summary: "Sitelerin açık olup olmadığını izler, kesintide bildirim gönderir.",
    version: "2.5.13",
    image: "louislam/uptime-kuma:2.5.13-slim@sha256:4028be66c425621731407e992343d486f7b74e4e28956de032ce85552285beaa",
    port: 3001,
    health_path: "/",
    data_path: "/app/data",
    memory_mb: 384,
    licence: "MIT",
    licence_note: "HTTP, TCP ve DNS izlemesi içindir. Ping ve tarayıcı motoruyla izleme bu kurulumda kapalıdır.",
    website: "https://uptime.kuma.pet",
    first_run: "Adresi açıp yönetici hesabını hemen oluşturun: ilk açan kişi yönetici olur.",
    env: () => ({ UPTIME_KUMA_DB_TYPE: "sqlite", TZ: "Europe/Istanbul" }),
  },
];

export const storeApp = (id: string | null): StoreApp | null => STORE_APPS.find((item) => item.id === id) ?? null;
