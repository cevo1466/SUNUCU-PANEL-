# Fail2ban

Fail2ban, sunucunun paketinden kurulur. Panel yalnız kendi dosyalarını yazar (`jail.d/studio-panel.local`,
`filter.d/studio-*.conf`, `action.d/studio-panel.conf`); elle eklediğiniz jail'lere dokunmaz. Tek istisna: panelin SSH
jail'i açıkken paketin `sshd` jail'i kapatılır, aynı adres iki kez engellenmesin diye.

Kurulum: `sudo bash /opt/studio-panel-installer/security-module.sh enable --fail2ban`. Ekran: **Güvenlik → Fail2ban**.

## Jail'ler

| Jail | Kaynak | Kapattığı portlar | Başlangıçta |
| --- | --- | --- | --- |
| SSH | systemd günlüğü | sunucunun SSH portları | açık |
| E-posta | Postfix ve Dovecot günlüğü | 25, 465, 587, 993, 995 | açık |
| FTP | Pure-FTPd günlüğü | 21, 30000-30100 | açık |
| Panel girişi | panelin giriş kaydı | 80, 443 | açık |
| WordPress girişi | Nginx erişim günlüğü | 80, 443 | açık |
| Web taramaları | Nginx erişim günlüğü | 80, 443 | kapalı: yanlış alarma en açık olan |

Varsayılan: 10 dakikada 5 hata, 1 saat engel. Aynı adres yeniden takılırsa süre katlanır, en çok 30 gün. Eşikler her jail
için panelden değişir (2-100 hata, 1 dakika-1 gün pencere, 1 dakika-30 gün engel).

Engeller Docker'ın yayınladığı portlardan önce uygulanır. Paketin hazır kuralları posta ve FTP portlarını Docker arkasında
kapatamadığı için panel kendi eylemini kullanır.

## Yanlış adresi engellememek için

- Sunucunun kendi adresleri, iç ağlar, **Cloudflare'in aralıkları** ve güvenlik duvarındaki güvenilir liste hiç engellenmez.
- Cloudflare arkasındaki sitede bağlantıyı Cloudflare kurar, günlükte onun adresi görünür ve o adres engellenmez. Böyle bir
  saldırıyı Cloudflare panelinden engelleyin.
- Panel adresi Cloudflare arkasındaysa gerçek ziyaretçi adresi yalnız sizin alanınızın eklediği gizli başlıkla kabul
  edilir: [CLOUDFLARE.md](CLOUDFLARE.md).
- Kullanıcı adına başka birinin IP adresini yazarak onu engelletmek mümkün değildir; bu durum testlerle sınanır.

Testler: `tests/guard/fail2ban.py`, `tests/regression/security.sh`.
