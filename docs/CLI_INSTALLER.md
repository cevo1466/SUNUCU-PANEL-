# Terminalden kurulum

Web sihirbazıyla aynı kuralları ve aynı motoru kullanır. Kaynak indikten sonra betik
`/opt/studio-panel-installer/install.sh` altındadır; ilk indirmede seçenek `bootstrap.sh`'a da verilebilir:

```bash
curl -fsSL https://raw.githubusercontent.com/cevo1466/SUNUCU-PANEL-/main/bootstrap.sh | sudo bash -s -- --cli
```

| Seçenek | Ne yapar |
| --- | --- |
| *(yok)* | [Tarayıcıdan kurulum](WEB_INSTALLER.md) |
| `--cli` | Soru-cevapla kurulum |
| `--check` | Sunucuyu denetler, hiçbir şeyi değiştirmez. Uygun değilse çıkış kodu 1 |
| `--resume` | Yarım kalan kuruluma kaldığı adımdan devam eder; süren kurulum varsa onu izler |
| `--unattended <dosya>` | Etkileşimsiz kurulum |
| `--port <numara>` | Tarayıcı kurulumunun yerel portu (varsayılan 8484) |

`Ctrl+C` yalnız izlemeyi bırakır; kurulum arka planda sürer, `--resume` ile yeniden izlenir.

## Etkileşimsiz kurulum

```bash
sudo install -m 600 /dev/null /root/studio-panel.conf
sudo nano /root/studio-panel.conf
sudo bash /opt/studio-panel-installer/install.sh --unattended /root/studio-panel.conf
sudo shred -u /root/studio-panel.conf
```

```ini
# Zorunlu
admin_email=yonetici@ornek.com
admin_password=...

# İsteğe bağlı; yazılmayan alan varsayılanı alır
domain=ornek.com
panel_name=Studio Panel
container_name=core-panel
shell_user=devuser
public_ip=203.0.113.10
admin_user=admin
timezone=Europe/Istanbul
swap=true
apps=false
backups=true
```

- Dosya parola taşıdığı için yalnız root okuyabilmelidir (`600`); değilse kurulum başlamaz.
- Bilinmeyen anahtar, geçersiz değer veya uygun olmayan sunucu varsa hiçbir şey değiştirilmeden durur.
- Tahmin edilmesi kolay parola reddedilir. Bilerek kullanacaksanız `allow_weak_password=true` ekleyin.
- `public_ip` yazılmazsa sunucunun genel IPv4 adresi algılanır.
- Değerler tırnaksız yazılır; `=` işaretinden sonrası olduğu gibi okunur.

Çıkış kodları: `0` kuruldu, `1` durdu (neden ekranda), `2` hatalı seçenek, `3` yönetici parolası gerekli
(`--resume` sorar), `130` iptal.
