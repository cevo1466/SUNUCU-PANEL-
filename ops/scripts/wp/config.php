// Kopyanın wp-config.php dosyasını kendi veritabanına ve adresine çevirir. $data panelden gelir; parola komut satırında görünmez.
// Yeni sabitler $table_prefix satırından önce eklenir: her wp-config.php'de bulunur, hazır metindeki yorum satırı ise silinmiş olabilir.
$file = new WPConfigTransformer(\WP_CLI\Utils\locate_wp_config());
$place = ['anchor' => '$table_prefix', 'placement' => 'before'];
foreach ($data['text'] as $name => $value) $file->update('constant', $name, $value, $place);
foreach ($data['raw'] as $name => $value) $file->update('constant', $name, $value, $place + ['raw' => true]);
// Canlının oturum anahtarları kopyada kalırsa canlıdaki çerez kopyada da geçerdi.
foreach (['AUTH_KEY', 'SECURE_AUTH_KEY', 'LOGGED_IN_KEY', 'NONCE_KEY', 'AUTH_SALT', 'SECURE_AUTH_SALT', 'LOGGED_IN_SALT', 'NONCE_SALT'] as $name) $file->update('constant', $name, bin2hex(random_bytes(32)), $place);
echo "\n@@SP@@true";
