#!/usr/bin/env bash

set -euo pipefail

GITHUB_SHA="${XYVC_GITHUB_SHA:?XYVC_GITHUB_SHA is required}"
LIVE_ROOT="/var/www/xiaoyuanvc"
DEPLOY_PARENT="/var/www"
MIN_FREE_KB=1048576
ARTIFACT_URL="${XYVC_ARTIFACT_URL:?XYVC_ARTIFACT_URL is required}"
ARTIFACT_SHA256="${XYVC_ARTIFACT_SHA256:?XYVC_ARTIFACT_SHA256 is required}"
if [[ ! "$ARTIFACT_SHA256" =~ ^[0-9a-f]{64}$ || "$ARTIFACT_URL" != https://* ]]; then
  echo "Expected an HTTPS artifact URL and lowercase SHA-256 digest." >&2
  exit 2
fi

if [[ ! "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "XYVC_GITHUB_SHA must be a 40-character lowercase commit SHA." >&2
  exit 2
fi

# This server only downloads a prebuilt release. No Git, Node or npm required.
prepare_release_artifact() {
  local url="$1" digest="$2" sha="$3" destination="$4"
  local archive="$WORK_DIR/release.tar.gz"
  # Keep signed URLs out of output and disable user curl configuration.
  curl -q --fail --silent --show-error --proto '=https' \
    --connect-timeout 20 --max-time 240 \
    --speed-limit 1024 --speed-time 60 \
    --retry 1 --retry-delay 5 --retry-max-time 490 \
    "$url" --output "$archive"
  printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
  # Reject unsafe paths and links before extracting as root.
  tar -tzf "$archive" > "$WORK_DIR/archive-paths"
  if ! awk 'BEGIN {ok=1} /^\// || /(^|\/)\.\.(\/|$)/ {ok=0} END {exit !ok}' "$WORK_DIR/archive-paths"; then
    echo "Unsafe release archive path." >&2
    return 1
  fi
  tar -tvzf "$archive" > "$WORK_DIR/archive-types"
  if grep -qvE '^[-d]' "$WORK_DIR/archive-types"; then
    echo "Release archive must contain only directories and regular files." >&2
    return 1
  fi
  mkdir -p "$destination"
  tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$destination"
  [[ "$(cat "$destination/.well-known/deploy-sha.txt")" == "$sha" ]] || {
    echo "Artifact commit does not match requested release." >&2
    return 1
  }
}

WORK_DIR="$(mktemp -d /tmp/xyvc-sync.XXXXXX)"
RELEASE_DIR="$DEPLOY_PARENT/.xyvc-release-${GITHUB_SHA}-$$"
BACKUP_DIR="$DEPLOY_PARENT/.xyvc-backup-${GITHUB_SHA}-$$"
FAILED_DIR="$DEPLOY_PARENT/.xyvc-failed-${GITHUB_SHA}-$$"
SWAPPED=0
LIVE_MOVED=0
PRESERVE_RELEASE=0
PRESERVE_REDIRECT_WORK=0

remove_managed_tree() {
  local target="$1"
  case "$target" in
    /tmp/xyvc-sync.*|/var/www/.xyvc-release-*|/var/www/.xyvc-backup-*|/var/www/.xyvc-failed-*)
      if [[ -e "$target" ]]; then
        rm -rf -- "$target"
      fi
      ;;
    *)
      echo "Refusing to remove unmanaged path: $target" >&2
      return 1
      ;;
  esac
}

cleanup() {
  local status=$?
  trap - EXIT

  if (( status != 0 && LIVE_MOVED == 1 )); then
    echo "Deployment failed while the live path was empty; attempting immediate recovery." >&2
    if mv "$BACKUP_DIR" "$LIVE_ROOT"; then
      LIVE_MOVED=0
      echo "Previous release returned to the live path." >&2
    elif mv "$RELEASE_DIR" "$LIVE_ROOT"; then
      LIVE_MOVED=0
      echo "New release returned to the live path as a safety fallback." >&2
    else
      PRESERVE_RELEASE=1
      echo "Automatic recovery failed; preserving both candidate trees." >&2
      echo "Manual recovery required: $RELEASE_DIR and $BACKUP_DIR" >&2
    fi
  fi

  if (( status != 0 && SWAPPED == 1 )); then
    echo "Deployment failed after the live swap; restoring the previous release." >&2
    if [[ ! -e "$BACKUP_DIR" ]]; then
      echo "Rollback backup is missing; preserving the current live tree." >&2
    elif [[ -e "$LIVE_ROOT" ]] && ! mv "$LIVE_ROOT" "$FAILED_DIR"; then
      echo "Could not move the failed release aside; preserving live and backup trees." >&2
    elif mv "$BACKUP_DIR" "$LIVE_ROOT"; then
      echo "Previous release restored." >&2
      remove_managed_tree "$FAILED_DIR" || true
    else
      echo "Could not restore the previous release; preserving the backup tree." >&2
      if [[ ! -e "$LIVE_ROOT" && -e "$FAILED_DIR" ]]; then
        if mv "$FAILED_DIR" "$LIVE_ROOT"; then
          echo "The new release was returned to the live path as a safety fallback." >&2
        else
          echo "Manual recovery required: $FAILED_DIR and $BACKUP_DIR" >&2
        fi
      fi
    fi
  fi

  if (( PRESERVE_REDIRECT_WORK == 0 )); then
    remove_managed_tree "$WORK_DIR" || true
  fi
  if (( PRESERVE_RELEASE == 0 )); then
    remove_managed_tree "$RELEASE_DIR" || true
  fi
  if (( status == 0 )); then
    remove_managed_tree "$BACKUP_DIR" || true
  fi
  exit "$status"
}
trap cleanup EXIT

# ---- www nginx 301 重定向（旧资源地址） ----
# 仅在 nginx 站点配置的 www server 块内注入 include；幂等；失败时恢复原配置，若恢复失败则保留备份并显式返回失败。
WWW_REDIRECTS_CONF="/etc/nginx/xyvc-www-redirects.conf"
WWW_REDIRECTS_INCLUDE="include /etc/nginx/xyvc-www-redirects.conf;"

restore_www_redirects_state() {
  local www_conf="$1"
  local had_conf="$2"
  local conf_backup="$3"
  local had_include="$4"
  local www_conf_backup="$5"
  local ok=1

  if (( had_conf == 1 )); then
    if [[ -z "$conf_backup" || ! -f "$conf_backup" ]] || ! cp -p "$conf_backup" "$WWW_REDIRECTS_CONF"; then
      echo "[nginx-redirects] ERROR: 无法恢复原规则文件 ${WWW_REDIRECTS_CONF}，已保留备份：${conf_backup}" >&2
      ok=0
    fi
  elif ! rm -f "$WWW_REDIRECTS_CONF"; then
    echo "[nginx-redirects] ERROR: 无法删除新建规则文件 ${WWW_REDIRECTS_CONF}" >&2
    ok=0
  fi

  if (( had_include == 0 )) && [[ -n "$www_conf_backup" ]]; then
    if [[ ! -f "$www_conf_backup" ]] || ! cp -p "$www_conf_backup" "$www_conf"; then
      echo "[nginx-redirects] ERROR: 无法恢复原 nginx 配置 ${www_conf}，已保留备份：${www_conf_backup}" >&2
      ok=0
    fi
  fi

  if (( ok == 0 )); then
    PRESERVE_REDIRECT_WORK=1
    return 1
  fi
}

apply_www_redirects() {
  local www_conf
  local had_conf=0 had_include=0
  local staging_dir="$WORK_DIR/nginx-redirects"
  local conf_tmp="$staging_dir/redirects.conf"
  local conf_backup="" www_conf_backup=""

  www_conf="$(grep -rlE 'server_name[[:space:]]+www\.xiaoyuanvc\.com' /etc/nginx/ 2>/dev/null | head -n1 || true)"
  if [[ -z "$www_conf" ]]; then
    echo "[nginx-redirects] WARN: 未找到含 server_name www.xiaoyuanvc.com 的 nginx 配置，跳过重定向。" >&2
    return 0
  fi

  mkdir -p "$staging_dir"
  if ! cat > "$conf_tmp" <<'NGINX'
    # Generated by xyvc-sync.sh — 旧资源地址与规范化 URL 301 到现有页面
    location = /resources.html { return 301 /resources/$is_args$args; }
    location = /resources/podcast { return 301 /resources/$is_args$args; }
    location = /resources/podcast.html { return 301 /resources/$is_args$args; }
    location = /preview-v2 { return 301 /$is_args$args; }
    location ^~ /preview-v2/ { return 301 /$is_args$args; }
    location = /resources/find-what-you-want/ { return 301 /resources/find-what-you-want$is_args$args; }
    location = /resources/find-your-idea/ { return 301 /resources/find-your-idea$is_args$args; }
    location = /resources/rate-your-idea/ { return 301 /resources/rate-your-idea$is_args$args; }
    location = /resources/hard-tech-check/ { return 301 /resources/hard-tech-check$is_args$args; }
    location = /resources/entrecoach/ { return 301 /resources/entrecoach$is_args$args; }
    location = /resources/ai-ready-check              { return 301 /resources/; }
    location = /resources/ai-ready-check.html         { return 301 /resources/; }
    location = /resources/ai-employee-interview-guide { return 301 /resources/; }
    location = /resources/ai-employee-interview-guide.html { return 301 /resources/; }
    location = /resources/4p-market-lab { return 301 /resources/; }
    location = /resources/4p-market-lab/ { return 301 /resources/; }
    location = /resources/china-hackathon-calendar { return 301 /resources/china-hackathon-statistics; }
    # /about 与同名目录共存，内部读取 HTML 以保留统一的对外地址。
    rewrite ^/about$ /about.html last;
    location = /about/                             { return 301 /about$is_args$args; }
    location = /teacher/                           { return 301 /teacher$is_args$args; }
    location = /shuchuangban                       { return 301 /teacher/shuchuangban$is_args$args; }
    location = /digital-startup                    { return 301 /learn/digital-startup/$is_args$args; }
    location = /digital-startup/                   { return 301 /learn/digital-startup/$is_args$args; }
    location = /crypto-vc                          { return 301 /learn/crypto-vc/$is_args$args; }
    location = /crypto-vc/                         { return 301 /learn/crypto-vc/$is_args$args; }
    location = /learn                              { return 301 /learn/digital-startup/$is_args$args; }
    location = /learn/                             { return 301 /learn/digital-startup/$is_args$args; }
    location = /css/camp-3                         { return 301 /student#css; }
    location = /css/camp-3/                        { return 301 /student#css; }
    location = /teacher/workshop                   { return 301 /teacher$is_args$args; }
    location = /teacher/workshop.html              { return 301 /teacher$is_args$args; }

    # 教程站旧根路径子页兼容（与 Cloudflare Pages _redirects 对齐）
    rewrite ^/digital-startup/(.+)\.html$ /learn/digital-startup/$1 permanent;
    rewrite ^/digital-startup/(.+)$ /learn/digital-startup/$1 permanent;
    rewrite ^/crypto-vc/(.+)\.html$ /learn/crypto-vc/$1 permanent;
    rewrite ^/crypto-vc/(.+)$ /learn/crypto-vc/$1 permanent;

    # 加密教程由 29 个细分课时收敛为五个完整章节；与 _redirects 对齐，避免 www 产生 404
    rewrite ^/learn/crypto-vc/start/(?:bitcoin-introduction|what-is-blockchain|solana|chain-comparison|wallet-practice)/?$ /learn/crypto-vc/start/chapter1-overview/ permanent;
    rewrite ^/learn/crypto-vc/start/(?:exchanges|wallet-basics|security-basics|risk-management|tools-and-learning-method)(?:/.*)?$ /learn/crypto-vc/start/chapter2-overview/ permanent;
    rewrite ^/learn/crypto-vc/start/ethereum/?$ /learn/crypto-vc/advanced/chapter3-overview/ permanent;
    rewrite ^/learn/crypto-vc/advanced/(?:stablecoin-basics|yield-stablecoin|etf-traditional-finance|defi-basics|uniswap-practice|nft-digital-ownership|gamefi|memecoin-culture|pump-fun|kol-evaluation|rwa-tokenization)/?$ /learn/crypto-vc/advanced/chapter4-overview/ permanent;
    rewrite ^/learn/crypto-vc/advanced/(?:hyperliquid|polymarket|ai-agents|depin|nof1-quantitative-trading|ai-tools|graduation-project)/?$ /learn/crypto-vc/advanced/chapter5-overview/ permanent;

    # 修复历史相对链接导致爬虫在根目录误抓 /<slug> 的 404，以及旧 /projects 入口
    location = /projects { return 301 /resources/; }
    location = /projects/ { return 301 /resources/; }
    rewrite ^/(ai-entrepreneurship-programs-comparison|ai-era-entrepreneurship-skills|ai-opportunity|ai-startup-roadmap|china-hackathon-statistics|chinese-web3-startup-course|crypto-investing-guide|digital-entrepreneurship-platforms|digital-nomad-skills|entrecoach|find-what-you-want|find-your-idea|free-digital-entrepreneurship-courses|hackathon-starter-guide|hard-tech-check|how-to-find-first-users|how-to-validate-demand|my-explorations|no-code-ai-startup|opc-startup-hungry-crowd|platforms-comparison|rate-your-idea|returnee-startup-beijing-guide|scb11-opc-teaching-notes|tools-presentation|what-is-digital-entrepreneurship-education|yc-startup-school-chinese-alternative|zero-to-hero-book)/?$ /resources/$1 permanent;

    # 仅按原始 $request_uri 首个非斜杠路径段（[^?/][^?]*）做 .html 301 规范化，避免吞掉 query、产生 // 或触发内部循环
    if ($request_uri ~ ^/resources\.html(?:\?.*)?$) { return 301 /resources/$is_args$args; }
    if ($request_uri ~ ^/resources/podcast\.html(?:\?.*)?$) { return 301 /resources/$is_args$args; }
    if ($request_uri ~ ^/resources/ai-ready-check\.html(?:\?.*)?$) { return 301 /resources/; }
    if ($request_uri ~ ^/resources/ai-employee-interview-guide\.html(?:\?.*)?$) { return 301 /resources/; }
    if ($request_uri ~ ^/teacher/workshop\.html(?:\?.*)?$) { return 301 /teacher$is_args$args; }
    if ($request_uri ~ ^/shuchuangban\.html(?:\?.*)?$) { return 301 /teacher/shuchuangban$is_args$args; }
    if ($request_uri ~ ^/index\.html(?:\?.*)?$) { return 301 /$is_args$args; }
    if ($request_uri ~ ^/([^?/][^?]*)/index\.html(?:\?.*)?$) { return 301 /$1/$is_args$args; }
    if ($request_uri ~ ^/([^?/][^?]*)\.html(?:\?.*)?$) { return 301 /$1$is_args$args; }

    # 对存在同名 .html 且无目录 index.html 的尾斜杠路径做 301 归一化（修复 /student/、/resources/<slug>/ 404 与 /teacher/ 403）
    location ~ ^/(.+)/$ {
        if (-f $document_root/$1/index.html) {
            break;
        }
        if (-f $document_root/$1.html) {
            return 301 /$1$is_args$args;
        }
        try_files $uri $uri/ =404;
    }
NGINX
  then
    echo "[nginx-redirects] WARN: 无法生成临时重定向配置，跳过重定向。" >&2
    rm -rf "$staging_dir"
    return 0
  fi

  if [[ -f "$WWW_REDIRECTS_CONF" ]]; then
    had_conf=1
    conf_backup="$staging_dir/redirects.conf.bak"
    if ! cp -p "$WWW_REDIRECTS_CONF" "$conf_backup"; then
      echo "[nginx-redirects] WARN: 无法备份既有 $WWW_REDIRECTS_CONF，跳过重定向。" >&2
      rm -rf "$staging_dir"
      return 0
    fi
  fi

  if grep -Fq "$WWW_REDIRECTS_INCLUDE" "$www_conf"; then
    had_include=1
  else
    www_conf_backup="$staging_dir/www.conf.bak"
    if ! cp -p "$www_conf" "$www_conf_backup"; then
      echo "[nginx-redirects] WARN: 无法备份 $www_conf，跳过重定向。" >&2
      rm -rf "$staging_dir"
      return 0
    fi
  fi

  if ! cp "$conf_tmp" "$WWW_REDIRECTS_CONF"; then
    echo "[nginx-redirects] WARN: 无法写入 $WWW_REDIRECTS_CONF，正在恢复原配置。" >&2
    restore_www_redirects_state "$www_conf" "$had_conf" "$conf_backup" "$had_include" "$www_conf_backup" || return 1
    rm -rf "$staging_dir"
    return 0
  fi

  if (( had_include == 1 )); then
    echo "[nginx-redirects] www server 块已包含重定向 include，跳过注入。"
  elif grep -qE 'server_name[[:space:]]+www\.xiaoyuanvc\.com' "$www_conf"; then
    if ! awk -v inc="    $WWW_REDIRECTS_INCLUDE" '
        { print }
        /server_name[[:space:]]+www\.xiaoyuanvc\.com/ && !inserted { print inc; inserted=1 }
      ' "$www_conf" > "$www_conf.new" || ! mv "$www_conf.new" "$www_conf"; then
      echo "[nginx-redirects] WARN: 无法更新 $www_conf，正在恢复原配置。" >&2
      rm -f "$www_conf.new"
      restore_www_redirects_state "$www_conf" "$had_conf" "$conf_backup" "$had_include" "$www_conf_backup" || return 1
      rm -rf "$staging_dir"
      return 0
    fi
  else
    echo "[nginx-redirects] WARN: 无法定位 www server_name 行以注入 include，正在恢复原配置。" >&2
    restore_www_redirects_state "$www_conf" "$had_conf" "$conf_backup" "$had_include" "$www_conf_backup" || return 1
    rm -rf "$staging_dir"
    return 0
  fi

  if ! nginx -t >/dev/null 2>&1; then
    echo "[nginx-redirects] WARN: nginx -t 校验失败，正在恢复原配置。" >&2
    nginx -t >&2 || true
    restore_www_redirects_state "$www_conf" "$had_conf" "$conf_backup" "$had_include" "$www_conf_backup" || return 1
    rm -rf "$staging_dir"
    return 0
  fi

  if systemctl reload nginx 2>/dev/null || nginx -s reload 2>/dev/null; then
    echo "[nginx-redirects] 已生效：$WWW_REDIRECTS_CONF"
  else
    echo "[nginx-redirects] WARN: nginx reload 失败，正在恢复原配置，新规则未生效。" >&2
    restore_www_redirects_state "$www_conf" "$had_conf" "$conf_backup" "$had_include" "$www_conf_backup" || return 1
  fi

  rm -rf "$staging_dir"
}

echo "[1/6] Check origin and free space"
df -Pk "$DEPLOY_PARENT"
available_kb="$(df -Pk "$DEPLOY_PARENT" | awk 'NR == 2 { print $4 }')"
if [[ ! "$available_kb" =~ ^[0-9]+$ ]] || (( available_kb < MIN_FREE_KB )); then
  echo "At least 1 GiB of free space is required under $DEPLOY_PARENT." >&2
  exit 1
fi
[[ -d "$LIVE_ROOT" ]] || { echo "Missing live root: $LIVE_ROOT" >&2; exit 1; }

echo "[2/6] Download and verify prebuilt release SHA=$GITHUB_SHA"
source_dir="$WORK_DIR/dist"
if [[ -n "${XYVC_FILES_SCRIPT_B64:-}" ]]; then
  printf '%s' "$XYVC_FILES_SCRIPT_B64" | base64 -d | gzip -d > "$WORK_DIR/receive-files.py"
  python3 "$WORK_DIR/receive-files.py" "$ARTIFACT_URL" "${XYVC_MANIFEST_SHA256:?Missing manifest digest}" \
    "$GITHUB_SHA" "$LIVE_ROOT" "$source_dir"
else
  prepare_release_artifact "$ARTIFACT_URL" "$ARTIFACT_SHA256" "$GITHUB_SHA" "$source_dir"
fi

echo "[3/6] Validate build output"
required_files=(
  "index.html"
  "learn/crypto-vc/index.html"
  "learn/digital-startup/index.html"
)
for required_file in "${required_files[@]}"; do
  if [[ ! -s "$source_dir/$required_file" ]]; then
    echo "Missing required build output: $required_file" >&2
    exit 1
  fi
done
grep -Fq '京ICP备2021017602号-1' "$source_dir/index.html"
grep -Fq '京公网安备11010802035175号' "$source_dir/index.html"

if [[ "${XYVC_VALIDATE_ONLY:-0}" == "1" ]]; then
  echo "DONE-VALIDATE SHA=$GITHUB_SHA; live directory unchanged."
  exit 0
fi

mkdir "$RELEASE_DIR"
cp -a "$source_dir/." "$RELEASE_DIR/"
release_file_count="$(find "$RELEASE_DIR" -type f | wc -l | tr -d ' ')"
echo "Prepared $release_file_count files for release."

echo "[4/6] Replace nginx document root"
mv "$LIVE_ROOT" "$BACKUP_DIR"
LIVE_MOVED=1
mv "$RELEASE_DIR" "$LIVE_ROOT"
LIVE_MOVED=0
SWAPPED=1

# 在新文档根生效后，注入 www 的下架重定向（幂等、失败回滚，绝不影响站点可用性）
apply_www_redirects

echo "[5/6] Verify local nginx origin"
origin=(curl -q --noproxy '*' --silent --show-error --connect-timeout 5 --max-time 20 --resolve www.xiaoyuanvc.com:443:127.0.0.1)

verify_page() {
  local path="$1"
  local marker="$2"
  local body_file="$WORK_DIR/response.html"
  local status

  status="$("${origin[@]}" --output "$body_file" --write-out '%{http_code}' "https://www.xiaoyuanvc.com$path")"
  if [[ "$status" != "200" ]]; then
    echo "Local smoke test failed for $path: HTTP $status" >&2
    return 1
  fi
  grep -Fq "$marker" "$body_file"
}

# 下架资源的重定向：非致命，仅告警，避免阻断内容部署
verify_redirect_nonfatal() {
  local path="$1"
  local status
  status="$("${origin[@]}" --silent --show-error --output /dev/null --write-out '%{http_code}' "https://www.xiaoyuanvc.com$path")"
  if [[ "$status" != "301" ]]; then
    echo "WARN: expected HTTP 301 for $path, got $status (redirect may not have been applied)." >&2
  fi
}

verify_page "/" "京ICP备2021017602号-1"
verify_page "/resources/" "校园VC 资源中心"
verify_page "/learn/crypto-vc/" "加密创投教程"
verify_page "/learn/digital-startup/" "数字创业教程"
verify_redirect_nonfatal "/resources/ai-ready-check"
verify_redirect_nonfatal "/resources.html"
verify_redirect_nonfatal "/resources/ai-employee-interview-guide"
verify_redirect_nonfatal "/resources/china-hackathon-calendar"
verify_redirect_nonfatal "/learn/"
verify_redirect_nonfatal "/css/camp-3"
verify_redirect_nonfatal "/teacher/workshop"
verify_redirect_nonfatal "/about.html"
verify_redirect_nonfatal "/student.html"
verify_redirect_nonfatal "/learn/digital-startup/chapter-1.html"
verify_redirect_nonfatal "/learn/crypto-vc/start/chapter1-overview/index.html"
verify_redirect_nonfatal "/learn/crypto-vc/start/bitcoin-introduction"
verify_redirect_nonfatal "/learn/crypto-vc/advanced/ai-agents"
verify_redirect_nonfatal "/resources/podcast"
verify_redirect_nonfatal "/preview-v2"
verify_redirect_nonfatal "/digital-startup/chapter-1"
verify_redirect_nonfatal "/teacher/"
verify_redirect_nonfatal "/student/"
verify_redirect_nonfatal "/resources/china-hackathon-statistics/"

missing_path="/deployment-smoke-missing-${GITHUB_SHA}"
missing_status="$("${origin[@]}" --output /dev/null --write-out '%{http_code}' "https://www.xiaoyuanvc.com$missing_path")"
if [[ "$missing_status" != "404" ]]; then
  echo "Expected HTTP 404 for $missing_path, got $missing_status." >&2
  exit 1
fi

echo "[6/6] Finalize release"
SWAPPED=0
remove_managed_tree "$BACKUP_DIR"
echo "DONE-SYNC SHA=$GITHUB_SHA FILES=$release_file_count"
