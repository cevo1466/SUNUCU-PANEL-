<?php
// site-user.sh php-probe geçici olarak kopyalar; web'den çağrılamaz.
$names = ['memory_limit', 'upload_max_filesize', 'post_max_size', 'max_execution_time', 'max_input_time', 'max_input_vars',
    'display_errors', 'log_errors', 'opcache.enable', 'opcache.validate_timestamps', 'opcache.revalidate_freq', 'date.timezone',
    'disable_functions', 'allow_url_fopen', 'open_basedir'];
$values = [];
foreach ($names as $name) {
    $values[$name] = ini_get($name);
}
$extensions = get_loaded_extensions();
sort($extensions);
// Sürecin kullanıcısı: posix eklentisi yoksa yeni açılan dosyanın sahibinden okunur.
$file = tempnam(sys_get_temp_dir(), 'sp');
$user = $file ? fileowner($file) : 0;
@unlink($file);
echo json_encode(['version' => PHP_VERSION, 'sapi' => PHP_SAPI, 'user' => $user, 'values' => $values, 'extensions' => $extensions]);
