import type { Metadata } from "next";
import { headers } from "next/headers";
import { BrandProvider } from "@/components/layout/Brand";
import { ToastProvider } from "@/components/ui/Toast";
import { readBranding } from "@/lib/branding";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

/*
  YAZI TİPİ — bilinçli olarak indirilmiyor.

  Aile adları Plesk Obsidian'ın kendi token'larından birebir alındı
  (`--pul-font-family-body` ve `--pul-font-family-code`). Plesk de bu
  yazıları kendi barındırmıyor, yalnızca aileyi bildiriyor.

  `next/font/google` kullanılmıyor: her `next build`, fonts.googleapis.com'a
  istek atıyor ve bu konteynerde o istek dakikalarca "Retrying n/3" ile
  dönüyordu — derleme dış bir servise bağımlı hale geliyor, panel o sürede
  kapalı kalıyordu. Yığın, sistemde bulunması çok muhtemel yedeklerle
  bittiği için görünüm her makinede öngörülebilir.

  Aile tanımları globals.css'teki @theme bloğunda.
*/

export async function generateMetadata(): Promise<Metadata> {
  const { name, logo_url } = await readBranding();
  return { title: name, description: "Web hosting kontrol paneli", ...(logo_url && { icons: { icon: logo_url } }) };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // middleware.ts CSP'sinin script-src'sindeki nonce'un AYNISI — eslesmezse
  // tarayici bu betigi SESSIZCE bloklar ve tema hep acikta kalir (FOUC).
  // /adminer ve webmail.* icin middleware CSP eklemedigi icin orada bu
  // baslik yok; `null` durumunda script nonce'suz basar (o yollarda CSP
  // zaten yok, tarayici engellemez).
  const nonce = (await headers()).get("x-nonce");
  return (
    /*
      suppressHydrationWarning: aşağıdaki betik `data-theme`'i sunucu HTML'ine
      göre DEĞİŞTİRİR (sunucu kullanıcının tercihini bilemez). Uyarı yalnızca
      bu elemanın kendi öznitelikleri için susturulur, ağacın geri kalanı
      normal şekilde denetlenir.
    */
    <html lang="tr" suppressHydrationWarning>
      <head>
        {/* İlk boyamadan önce temayı yerine koyar; gerekçe: lib/theme.ts */}
        <script suppressHydrationWarning nonce={nonce ?? undefined} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <BrandProvider value={await readBranding()}>
          <ToastProvider>{children}</ToastProvider>
        </BrandProvider>
      </body>
    </html>
  );
}
