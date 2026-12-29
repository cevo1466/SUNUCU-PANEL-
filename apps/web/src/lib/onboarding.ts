import { request } from "./api";

export type OnboardingKey = "panel_domain" | "two_factor" | "backups" | "offsite" | "plan" | "site" | "customer";
export interface Onboarding { steps: Array<{ key: OnboardingKey; done: boolean; skipped: boolean }>; complete: boolean }
export const readOnboarding = () => request<Onboarding>("/api/onboarding");
export const skipStep = (key: OnboardingKey, skipped: boolean) => request<unknown>(`/api/onboarding/${key}`, { method: "PUT", body: JSON.stringify({ skipped }) });

/** Her adımın işi ve yapıldığı yer. */
export const ONBOARDING: Record<OnboardingKey, { title: string; text: string; href: string; action: string }> = {
  panel_domain: { title: "Panele alan adı ve HTTPS verin", text: "Panel IP adresiyle açılıyorsa parolanız şifresiz gidebilir.", href: "/settings", action: "Panel adresini ayarla" },
  two_factor: { title: "İki adımlı girişi açın", text: "Yönetici hesabı sunucunun tamamına erişir.", href: "/account", action: "İki adımlı girişi aç" },
  backups: { title: "Otomatik yedeği açın", text: "Siteler, veritabanları ve posta her gün yedeklenir.", href: "/backups", action: "Yedekleri ayarla" },
  offsite: { title: "Yedekleri başka yere de gönderin", text: "Aynı diskteki yedek, sunucu kaybında işe yaramaz.", href: "/backups", action: "Uzak hedef ekle" },
  plan: { title: "Bir paket oluşturun", text: "Müşterilerin site, disk ve kaynak sınırlarını belirler.", href: "/plans", action: "Paket oluştur" },
  site: { title: "İlk alan adını ekleyin", text: "Klasör, DNS bölgesi ve web ayarı birlikte hazırlanır.", href: "/domains?new=1", action: "Alan adı ekle" },
  customer: { title: "İlk müşteriyi ekleyin", text: "Yalnız kendi sitelerinizi yönetiyorsanız bu adımı atlayın.", href: "/customers", action: "Müşteri ekle" },
};
