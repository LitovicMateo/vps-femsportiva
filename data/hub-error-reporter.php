<?php
/**
 * Plugin Name: Project Hub Error Reporter
 * Description: Reports PHP fatal errors to Project Hub (source "wordpress").
 * Version: 1.0.0
 *
 * Configured with env vars on the wordpress container:
 *   HUB_INGEST_URL  e.g. https://project-hub-xi-smoky.vercel.app/api/ingest
 *   HUB_INGEST_KEY  per-project ingest key (empty = disabled)
 *   APP_ENV         environment label (production / staging)
 *
 * Runs as a shutdown function. WordPress's own fatal error handler
 * (WP_Fatal_Error_Handler) renders its "critical error" page with
 * wp_die(..., ['exit' => false]), so it doesn't stop later shutdown functions
 * and this one still runs after it.
 *
 * The page is flushed to the visitor first, then the report is sent with a
 * 2 s timeout. ('blocking' => false only skips reading the response: the
 * cURL transport still waits for the request to finish.)
 */

if (!defined('ABSPATH')) {
    exit;
}

const HUB_ERROR_FATAL_TYPES = E_ERROR | E_PARSE | E_CORE_ERROR | E_COMPILE_ERROR | E_USER_ERROR | E_RECOVERABLE_ERROR;
const HUB_ERROR_THROTTLE_SECONDS = 60;

function hub_error_type_name($type) {
    $names = array(
        E_ERROR             => 'E_ERROR',
        E_PARSE             => 'E_PARSE',
        E_CORE_ERROR        => 'E_CORE_ERROR',
        E_COMPILE_ERROR     => 'E_COMPILE_ERROR',
        E_USER_ERROR        => 'E_USER_ERROR',
        E_RECOVERABLE_ERROR => 'E_RECOVERABLE_ERROR',
    );
    return isset($names[$type]) ? $names[$type] : (string) $type;
}

/**
 * Skip an error already reported in the last minute (per container), so a
 * fatal on every request doesn't use up the hub's rate limit.
 */
function hub_error_throttled($signature) {
    $file = rtrim(sys_get_temp_dir(), '/') . '/hub-error-' . $signature;
    $mtime = @filemtime($file);
    if ($mtime && (time() - $mtime) < HUB_ERROR_THROTTLE_SECONDS) {
        return true;
    }
    @touch($file);
    return false;
}

function hub_error_report($error) {
    static $reported = false;
    if ($reported || !is_array($error) || empty($error['type'])) {
        return;
    }
    if (!($error['type'] & HUB_ERROR_FATAL_TYPES)) {
        return;
    }
    $reported = true;

    try {
        $url = getenv('HUB_INGEST_URL');
        $key = getenv('HUB_INGEST_KEY');
        if (empty($url) || empty($key) || !function_exists('wp_remote_post')) {
            return;
        }

        // Out-of-memory fatals leave no room to build and send the report.
        if (strpos((string) $error['message'], 'Allowed memory size') !== false) {
            @ini_set('memory_limit', '512M');
        }

        $raw  = (string) $error['message'];
        $file = isset($error['file']) ? (string) $error['file'] : '';
        $line = isset($error['line']) ? (int) $error['line'] : 0;

        // Uncaught exceptions carry their trace inside the message.
        $message = $raw;
        $trace   = '';
        $pos = strpos($raw, 'Stack trace:');
        if ($pos !== false) {
            $message = rtrim(substr($raw, 0, $pos));
            $trace   = substr($raw, $pos);
        }
        // "... in /var/www/html/x.php:12" adds nothing the stack doesn't have.
        $message = preg_replace('/ in \/\S+(:\d+| on line \d+)$/', '', $message);
        $message = substr($message, 0, 1000);

        // First stack line is the error location, so the hub groups by it.
        $stack = substr(trim("at {$file}:{$line}\n{$trace}"), 0, 8000);

        if (hub_error_throttled(md5($message . '|' . $file . ':' . $line))) {
            return;
        }

        $path = isset($_SERVER['REQUEST_URI']) ? strtok((string) $_SERVER['REQUEST_URI'], '?') : '';
        $site = rtrim((string) getenv('WORDPRESS_URL'), '/');

        $body = array(
            'message'     => $message !== '' ? $message : 'PHP fatal error',
            'level'       => 'error',
            'stack'       => $stack,
            'url'         => $site . $path,
            'source'      => 'wordpress',
            'environment' => getenv('APP_ENV') ?: (function_exists('wp_get_environment_type') ? wp_get_environment_type() : ''),
            'release'     => isset($GLOBALS['wp_version']) ? 'wp-' . $GLOBALS['wp_version'] : '',
            'context'     => array(
                'type'   => hub_error_type_name($error['type']),
                'file'   => $file,
                'line'   => $line,
                'method' => isset($_SERVER['REQUEST_METHOD']) ? (string) $_SERVER['REQUEST_METHOD'] : 'CLI',
                'php'    => PHP_VERSION,
            ),
        );

        $json = function_exists('wp_json_encode') ? wp_json_encode($body) : json_encode($body);
        if (!$json) {
            return;
        }

        // Let the visitor get the error page before we talk to the hub.
        while (ob_get_level() > 0) {
            @ob_end_flush();
        }
        @flush();

        wp_remote_post($url, array(
            'timeout'     => 2,
            'redirection' => 0,
            'blocking'    => false,
            'headers'     => array(
                'Content-Type' => 'application/json',
                'X-Hub-Key'    => $key,
            ),
            'body'        => $json,
        ));
    } catch (\Throwable $e) {
        // Reporting must never make a fatal worse.
    }
}

register_shutdown_function(function () {
    hub_error_report(error_get_last());
});
