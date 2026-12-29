<?php
// Tek kullanımlık giriş dosyası yazar. $args: kullanıcı no, anahtarın sha256 özeti, bitiş zamanı, dosya adı.
[$user, $hash, $until, $name] = $args;
$found = get_user_by('id', (int) $user);
if (!$found || !user_can($found, 'manage_options')) { fwrite(STDERR, 'Yönetici bulunamadı.'); exit(1); }
if (!preg_match('/^sp-giris-[0-9a-f]{32}\.php$/', $name) || !preg_match('/^[0-9a-f]{64}$/', $hash)) exit(1);
foreach (glob(ABSPATH . 'sp-giris-*.php') ?: [] as $old) if (filemtime($old) < time() - 60) unlink($old);
$code = "<?php\n// Studio Panel tek kullanımlık giriş; ilk açılışta kendini siler.\n@unlink(__FILE__);\n"
    . '$key = (string) ($_GET["k"] ?? "");' . "\n"
    . 'header("Referrer-Policy: no-referrer"); header("Cache-Control: no-store"); header("X-Robots-Tag: noindex");' . "\n"
    . 'if (time() > ' . (int) $until . ' || !hash_equals("' . $hash . '", hash("sha256", $key))) { http_response_code(403); exit("Bu giriş bağlantısının süresi doldu. Panelden yenisini açın."); }' . "\n"
    . 'require __DIR__ . "/wp-load.php";' . "\n"
    . '$user = get_user_by("id", ' . (int) $user . ');' . "\n"
    . 'if (!$user) exit;' . "\n" . 'wp_set_current_user($user->ID); wp_set_auth_cookie($user->ID, false, is_ssl()); do_action("wp_login", $user->user_login, $user);' . "\n"
    . 'wp_safe_redirect(admin_url()); exit;' . "\n";
if (file_put_contents(ABSPATH . $name, $code, LOCK_EX) === false) { fwrite(STDERR, 'Giriş dosyası yazılamadı.'); exit(1); }
echo "\n@@SP@@" . json_encode(['url' => site_url('/' . $name), 'login' => $found->user_login]);
