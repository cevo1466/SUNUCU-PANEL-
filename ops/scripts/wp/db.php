<?php
// wp-ctl.py: WordPress'i yüklemeden wp-config.php'deki veritabanı bilgisini okur.
eval(WP_CLI::get_runner()->get_wp_config_code());
echo json_encode(['name' => DB_NAME, 'user' => DB_USER, 'password' => DB_PASSWORD, 'host' => DB_HOST, 'prefix' => $table_prefix ?? 'wp_']);
