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
  secret?: { label: string; user: string | null; env: string; hashed: boolean; basic_auth?: boolean };
  /** Yanında çalışan veritabanı. Uygulama ona "db" adıyla ulaşır; parolasını agent üretir. */
  database?: {
    image: string;
    path: string;
    env: Record<string, string>;
    password_env: string[];
    app_password_env: string;
    command: string[];
    test: string;
    /** Sunucu AppArmor'ı dış sinyali engellerse (ör. /usr/sbin/mysqld) içten temiz kapatır. */
    stop?: { cmd: string[]; password_env: string };
    memory_mb: number;
  };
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
  {
    id: "nextcloud",
    name: "Nextcloud",
    summary: "Dosya paylaşımı, takvim ve kişiler için kendi bulutunuz.",
    version: "35.0.4",
    image: "nextcloud:35.0.4-apache@sha256:8c1f902eaa3790823facb734357a6697d606ef483a19a9db2b4999635085cfe1",
    port: 80,
    health_path: "/status.php",
    data_path: "/var/www/html",
    memory_mb: 768,
    licence: "AGPL-3.0",
    licence_note: "Yüklenen dosyalar sunucunun diskinde durur. Güncelleme ve yedek sırasında hepsi kopyalanır; en az o kadar boş alan bırakın.",
    website: "https://nextcloud.com",
    first_run: "Kurulumda gösterilen kullanıcı adı ve parolayla girin.",
    secret: { label: "Yönetici parolası", user: "admin", env: "NEXTCLOUD_ADMIN_PASSWORD", hashed: false },
    database: {
      image: "mariadb:11.8.10-noble@sha256:2b25eed044d8a905fc485627cd479a424b44561ae5f5a39b63cc3e89edbb20d8",
      path: "/var/lib/mysql",
      env: { MARIADB_DATABASE: "nextcloud", MARIADB_USER: "nextcloud", MARIADB_AUTO_UPGRADE: "1" },
      password_env: ["MARIADB_PASSWORD", "MARIADB_ROOT_PASSWORD"],
      app_password_env: "MYSQL_PASSWORD",
      command: ["--transaction-isolation=READ-COMMITTED", "--innodb-buffer-pool-size=128M"],
      test: "healthcheck.sh --connect --innodb_initialized",
      memory_mb: 384,
    },
    env: (host) => ({
      MYSQL_HOST: "db",
      MYSQL_DATABASE: "nextcloud",
      MYSQL_USER: "nextcloud",
      NEXTCLOUD_ADMIN_USER: "admin",
      NEXTCLOUD_TRUSTED_DOMAINS: host,
      OVERWRITEPROTOCOL: "https",
      OVERWRITEHOST: host,
      OVERWRITECLIURL: `https://${host}`,
      // Uygulamanın ağına yalnız panelin aktarıcısı ulaşır.
      TRUSTED_PROXIES: "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16",
      TZ: "Europe/Istanbul",
    }),
  },
  {
    id: "ghost",
    name: "Ghost",
    summary: "Blog ve üyelikli yayınlar için içerik yönetimi.",
    version: "6.85.1",
    image: "ghost:6.85.1-alpine@sha256:835ae2abd78903126254746aa4ec47e9fb2572d347dd92c29958780f252785b8",
    port: 2368,
    health_path: "/ghost/api/admin/site/",
    data_path: "/var/lib/ghost/content",
    memory_mb: 512,
    licence: "MIT",
    licence_note: "E-posta sunucusu ayarlanmaz: bülten ve parola sıfırlama iletilerine güvenmeyin.",
    website: "https://ghost.org",
    first_run: "Adresin sonuna /ghost ekleyip yönetici hesabını hemen oluşturun: ilk açan kişi yönetici olur.",
    database: {
      // Ghost yalnız MySQL 8'i destekler.
      image: "mysql:8.4.13@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea",
      path: "/var/lib/mysql",
      env: { MYSQL_DATABASE: "ghost", MYSQL_USER: "ghost" },
      password_env: ["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"],
      app_password_env: "database__connection__password",
      command: ["--performance-schema=OFF", "--innodb-buffer-pool-size=64M", "--skip-log-bin"],
      test: 'mysql -h 127.0.0.1 -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" -e "SELECT 1" "$MYSQL_DATABASE"',
      stop: { cmd: ["mysqladmin", "--protocol=TCP", "-h", "127.0.0.1", "-u", "root", "shutdown"], password_env: "MYSQL_PWD" },
      memory_mb: 512,
    },
    env: (host) => ({
      url: `https://${host}`,
      database__client: "mysql",
      database__connection__host: "db",
      database__connection__user: "ghost",
      database__connection__database: "ghost",
      // Doğrulama kodu e-postayla gider; e-posta yokken yönetici dışarıda kalırdı.
      security__staffDeviceVerification: "false",
      TZ: "Europe/Istanbul",
    }),
  },
  {
    id: "prometheus",
    name: "Prometheus",
    summary: "Zaman serisi ölçüm toplama ve sorgulama motoru. Önünde parola korumasıyla açılır.",
    version: "v3.17.0",
    image: "prom/prometheus:v3.17.0@sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c",
    port: 9090,
    health_path: "/-/ready",
    data_path: "/prometheus",
    memory_mb: 384,
    licence: "Apache-2.0",
    licence_note: "Prometheus'un kendi giriş ekranı olmadığı için panel önüne HTTP temel kimlik doğrulama ekler.",
    website: "https://prometheus.io",
    first_run: "Adresi açtığınızda tarayıcının sorduğu kullanıcı adı ve parolayla girin.",
    secret: { label: "Giriş parolası", user: "admin", env: "_SP_BASIC_AUTH", hashed: true, basic_auth: true },
    env: () => ({ TZ: "Europe/Istanbul" }),
  },
  {
    id: "rustfs",
    name: "RustFS",
    summary: "MinIO yerine geçen, S3 uyumlu açık kaynaklı nesne deposu.",
    version: "1.1.0",
    image: "rustfs/rustfs:1.1.0@sha256:2b7ab5b97481d4670de29826b09999ec809ad94e1825cec39642023477742620",
    port: 9000,
    health_path: "/health",
    data_path: "/data",
    memory_mb: 384,
    licence: "Apache-2.0",
    licence_note: "MinIO'nun açık kaynak deposu arşivlendiği için ticari kullanıma açık Apache-2.0 lisanslı RustFS sunulur.",
    website: "https://rustfs.com",
    first_run: "Alan adınızı S3 uç noktası olarak kullanın; Access Key: rustfsadmin, Secret Key: kurulumda gösterilen anahtar.",
    secret: { label: "S3 gizli anahtarı (Secret Key)", user: "rustfsadmin", env: "RUSTFS_SECRET_KEY", hashed: false },
    env: () => ({
      RUSTFS_ACCESS_KEY: "rustfsadmin",
      RUSTFS_ADDRESS: ":9000",
      RUSTFS_CONSOLE_ENABLE: "false",
      RUSTFS_VOLUMES: "/data",
      TZ: "Europe/Istanbul",
    }),
  },
];

export const storeApp = (id: string | null): StoreApp | null => STORE_APPS.find((item) => item.id === id) ?? null;
