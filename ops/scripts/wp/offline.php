<?php
/**
 * Plugin Name: Studio Panel deneme kopyası koruması
 * Description: Bu bir kopyadır. E-posta göndermez, ödeme almaz, arama motorlarına kapalıdır. Dosyayı silmek sunucudaki ağ engelini kaldırmaz.
 */
if (!defined('ABSPATH')) exit;
add_filter('pre_wp_mail', function ($null, $mail) {
    $log = get_option('sp_blocked_mail', []);
    $log[] = ['at' => time(), 'subject' => mb_substr((string) ($mail['subject'] ?? ''), 0, 120)];
    update_option('sp_blocked_mail', array_slice($log, -50), false);
    return true;
}, PHP_INT_MAX, 2);
add_filter('pre_http_request', function ($result, $args, $url) {
    $host = strtolower((string) parse_url($url, PHP_URL_HOST));
    if ($host === 'wordpress.org' || substr($host, -14) === '.wordpress.org' || $host === strtolower((string) parse_url(home_url(), PHP_URL_HOST)) || (defined('WP_CLI') && WP_CLI)) return $result;
    return new WP_Error('sp_offline', 'Deneme kopyası dışarı bağlanmaz: ' . $host);
}, PHP_INT_MAX, 3);
add_filter('woocommerce_available_payment_gateways', function ($gateways) {
    return array_intersect_key((array) $gateways, array_flip(['bacs', 'cheque', 'cod']));
}, PHP_INT_MAX);
add_filter('pre_option_blog_public', function () { return '0'; }, PHP_INT_MAX);
add_filter('automatic_updater_disabled', '__return_true');
add_action('send_headers', function () { header('X-Robots-Tag: noindex, nofollow', true); });
add_action('admin_notices', function () { echo '<div class="notice notice-warning"><p><strong>Deneme kopyası.</strong> E-posta ve ödeme kapalı, arama motorlarına kapalı.</p></div>'; });
