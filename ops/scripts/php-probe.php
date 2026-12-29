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
$status = @file_get_contents('/proc/self/status');
preg_match('/^Uid:\s+(\d+)/m', $status ?: '', $uid);
echo json_encode(['version' => PHP_VERSION, 'sapi' => PHP_SAPI, 'user' => (int) ($uid[1] ?? 0), 'values' => $values, 'extensions' => $extensions]);
