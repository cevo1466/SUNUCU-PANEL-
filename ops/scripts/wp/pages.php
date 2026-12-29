<?php
// Güncellemeden önce ve sonra karşılaştırılacak sayfalar: ana sayfa, son yazı, son sayfalar, mağaza, giriş ve REST.
$urls = ['home' => home_url('/')];
foreach (get_posts(['numberposts' => 2, 'post_status' => 'publish']) as $post) $urls['post-' . $post->ID] = get_permalink($post);
foreach (get_posts(['numberposts' => 4, 'post_status' => 'publish', 'post_type' => 'page', 'orderby' => 'menu_order', 'order' => 'ASC']) as $post) $urls['page-' . $post->ID] = get_permalink($post);
if (function_exists('wc_get_page_permalink')) {
    foreach (['shop', 'cart', 'checkout'] as $page) $urls["shop-$page"] = wc_get_page_permalink($page);
    foreach (get_posts(['numberposts' => 1, 'post_type' => 'product', 'post_status' => 'publish']) as $post) $urls['product-' . $post->ID] = get_permalink($post);
}
$urls['login'] = wp_login_url();
$urls['rest'] = rest_url();
$home = home_url();
$out = [];
foreach ($urls as $key => $url) if ($url && strpos($url, $home) === 0) $out[$key] = substr($url, strlen($home)) ?: '/';
echo "\n@@SP@@" . json_encode($out);
