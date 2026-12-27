<?php
require __DIR__ . '/../vendor/autoload.php';
$eksik = array_filter(['pdo_mysql', 'pdo_pgsql', 'gd', 'intl', 'zip', 'bcmath'], fn ($ad) => !extension_loaded($ad));
echo 'php-', getenv('SURUM'), '-uid', getmyuid() === posix_getuid() ? posix_getuid() : 'farkli',
    '-', interface_exists(Psr\Log\LoggerInterface::class) ? 'composer' : 'composer-yok', '-eksik:', implode(',', $eksik);
