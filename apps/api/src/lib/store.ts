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
  /** Kurulumda panelin ürettiği giriş bilgisi. Kullanıcıya bir kez gösterilir. */
  secret?: { label: string; user: string | null; env: string; hashed: boolean };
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
  {
    id: "gitea",
    name: "Gitea",
    summary: "Kendi sunucunuzda Git depoları, sorun takibi ve kod incelemesi.",
    version: "28.5.0",
    image: "gitea/gitea:28.5.0-rootless@sha256:90653821ae0010ec43d8cc186521dc4a967f24c48b28cece3200468e5409da06",
    port: 3000,
    health_path: "/api/healthz",
    data_path: "/var/lib/gitea",
    memory_mb: 384,
    licence: "MIT",
    licence_note: "Depolara HTTPS ile erişilir; SSH ile erişim bu kurulumda kapalıdır.",
    website: "https://about.gitea.com",
    first_run: "Adresi hemen açın, kurulum ekranında Yönetici Hesabı Ayarları bölümünü doldurup kurulumu bitirin.",
    env: (host) => ({
      // Ayar dosyası da veri klasöründe durur ki yedeğe girsin.
      GITEA_APP_INI: "/var/lib/gitea/app.ini",
      GITEA__server__ROOT_URL: `https://${host}/`,
      GITEA__server__DOMAIN: host,
      GITEA__server__DISABLE_SSH: "true",
      GITEA__server__START_SSH_SERVER: "false",
      GITEA__service__DISABLE_REGISTRATION: "true",
      TZ: "Europe/Istanbul",
    }),
  },
  {
    id: "grafana",
    name: "Grafana",
    summary: "Ölçümleri grafik ve panolarla gösterir. Veri kaynağını siz bağlarsınız.",
    version: "13.4.1",
    image: "grafana/grafana:13.4.1@sha256:5733544633c2af3000acf7cb689848aaa9a87f8562d15e3f27b3f0f1341263a7",
    port: 3000,
    health_path: "/api/health",
    data_path: "/var/lib/grafana",
    memory_mb: 512,
    licence: "AGPL-3.0",
    licence_note: null,
    website: "https://grafana.com/oss/grafana/",
    first_run: "Kurulumda gösterilen kullanıcı adı ve parolayla girin.",
    secret: { label: "Yönetici parolası", user: "admin", env: "GF_SECURITY_ADMIN_PASSWORD", hashed: false },
    env: (host) => ({
      GF_SERVER_ROOT_URL: `https://${host}/`,
      GF_SECURITY_COOKIE_SECURE: "true",
      GF_USERS_ALLOW_SIGN_UP: "false",
      GF_ANALYTICS_REPORTING_ENABLED: "false",
      TZ: "Europe/Istanbul",
    }),
  },
  {
    id: "vaultwarden",
    name: "Vaultwarden",
    summary: "Bitwarden uygulamalarıyla çalışan parola kasası.",
    version: "1.38.0",
    image: "vaultwarden/server:1.38.0-alpine@sha256:2a74f1a9c84a5c51a516e506628b0ceadc4b86d59612857a724f4a0f91aa9707",
    port: 8080,
    health_path: "/alive",
    data_path: "/data",
    memory_mb: 128,
    licence: "AGPL-3.0",
    licence_note: "Yeni üyelik kapalıdır. Bitwarden şirketinin ürünü değildir.",
    website: "https://github.com/dani-garcia/vaultwarden",
    first_run: "/admin adresine kurulumda gösterilen anahtarla girin, Users bölümünden kendi e-postanızı davet edin, sonra ana sayfadan hesabınızı oluşturun.",
    secret: { label: "Yönetim anahtarı", user: null, env: "ADMIN_TOKEN", hashed: true },
    env: (host) => ({ DOMAIN: `https://${host}`, ROCKET_PORT: "8080", SIGNUPS_ALLOWED: "false", TZ: "Europe/Istanbul" }),
  },
];

export const storeApp = (id: string | null): StoreApp | null => STORE_APPS.find((item) => item.id === id) ?? null;
