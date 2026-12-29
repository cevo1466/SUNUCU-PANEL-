<?php
// Sitenin sürüm ve sağlık envanteri. $args[0] === 'refresh' ise güncellemeler wordpress.org'a yeniden sorulur.
require_once ABSPATH . 'wp-admin/includes/plugin.php';
require_once ABSPATH . 'wp-admin/includes/update.php';
require_once ABSPATH . 'wp-admin/includes/theme.php';
global $wpdb, $wp_version, $wp_db_version;
$refreshed = null;
if (($args[0] ?? '') === 'refresh') {
    wp_version_check([], true);
    wp_update_plugins();
    wp_update_themes();
    // İstek başarısızsa WordPress eski bilgiyi sessizce korur; denetim zamanından anlaşılır.
    $refreshed = (get_site_transient('update_core')->last_checked ?? 0) >= time() - 120;
}
$plugin_updates = get_site_transient('update_plugins')->response ?? [];
$theme_updates = get_site_transient('update_themes')->response ?? [];
$plugins = [];
foreach (get_plugins() as $file => $data) {
    $update = $plugin_updates[$file] ?? null;
    $plugins[] = ['file' => $file, 'slug' => strpos($file, '/') ? dirname($file) : basename($file, '.php'), 'name' => $data['Name'], 'version' => $data['Version'], 'active' => is_plugin_active($file),
        'update' => $update->new_version ?? null, 'package' => !empty($update->package), 'requires_php' => $update->requires_php ?? $data['RequiresPHP'] ?: null];
}
$themes = [];
foreach (wp_get_themes() as $slug => $theme) {
    $update = $theme_updates[$slug] ?? null;
    $themes[] = ['slug' => (string) $slug, 'name' => $theme->get('Name'), 'version' => $theme->get('Version'), 'active' => $slug === get_stylesheet(), 'parent' => $slug === get_template() && $slug !== get_stylesheet(),
        'update' => $update['new_version'] ?? null, 'package' => !empty($update['package'])];
}
$core = null;
foreach (get_site_transient('update_core')->updates ?? [] as $offer) {
    if (in_array($offer->response, ['upgrade', 'autoupdate'], true) && version_compare($offer->current, $wp_version, '>') && ($core === null || version_compare($offer->current, $core, '>'))) $core = $offer->current;
}
$admins = [];
foreach (get_users(['role' => 'administrator', 'number' => 50, 'orderby' => 'ID']) as $user) $admins[] = ['id' => $user->ID, 'login' => $user->user_login, 'name' => $user->display_name];
$size = $wpdb->get_var($wpdb->prepare('SELECT SUM(data_length + index_length) FROM information_schema.tables WHERE table_schema = %s AND table_name LIKE %s', DB_NAME, $wpdb->esc_like($wpdb->prefix) . '%'));
$late = 0;
foreach (_get_cron_array() ?: [] as $at => $jobs) if ($at < time() - 900) $late += count($jobs);
$woo = class_exists('WooCommerce');
echo "\n@@SP@@" . json_encode([
    'version' => $wp_version, 'php' => PHP_VERSION, 'url' => home_url(), 'site_url' => site_url(), 'title' => get_bloginfo('name'), 'language' => get_locale(),
    'public' => (bool) get_option('blog_public'), 'multisite' => is_multisite(), 'plugins' => $plugins, 'themes' => $themes, 'core_update' => $core, 'admins' => $admins,
    'db_bytes' => (int) $size, 'prefix' => $wpdb->prefix, 'db_upgrade' => (int) get_option('db_version') !== (int) $wp_db_version, 'late_cron' => $late,
    'debug' => defined('WP_DEBUG') && WP_DEBUG, 'debug_display' => defined('WP_DEBUG') && WP_DEBUG && (!defined('WP_DEBUG_DISPLAY') || WP_DEBUG_DISPLAY),
    'file_mods' => !(defined('DISALLOW_FILE_MODS') && DISALLOW_FILE_MODS), 'maintenance' => file_exists(ABSPATH . '.maintenance'),
    'woocommerce' => $woo, 'orders_in_posts' => $woo && get_option('woocommerce_custom_orders_table_enabled') !== 'yes',
    'permalinks' => (string) get_option('permalink_structure'), 'refreshed' => $refreshed, 'last_checked' => (int) (get_site_transient('update_plugins')->last_checked ?? 0),
], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
