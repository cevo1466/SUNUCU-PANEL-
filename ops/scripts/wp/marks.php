<?php
// Tabloların izi: kopya alındıktan sonra canlıda değişen tablo buradan anlaşılır.
global $wpdb;
$out = [];
foreach ($wpdb->get_results($wpdb->prepare('SHOW TABLE STATUS LIKE %s', $wpdb->esc_like($wpdb->prefix) . '%'), ARRAY_A) as $row) {
    $name = $row['Name'];
    $rows = (int) $wpdb->get_var("SELECT COUNT(*) FROM `$name`");
    $sum = $wpdb->get_row("CHECKSUM TABLE `$name`", ARRAY_A)['Checksum'] ?? null;
    $out[substr($name, strlen($wpdb->prefix))] = ['rows' => $rows, 'sum' => $sum, 'next' => $row['Auto_increment'] === null ? null : (int) $row['Auto_increment']];
}
$orders = 0;
if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $wpdb->esc_like($wpdb->prefix . 'posts')))) $orders = (int) $wpdb->get_var("SELECT COUNT(*) FROM {$wpdb->posts} WHERE post_type LIKE 'shop_order%' OR post_type LIKE 'edd_payment%'");
echo "\n@@SP@@" . json_encode(['tables' => $out, 'orders_in_posts' => $orders]);
