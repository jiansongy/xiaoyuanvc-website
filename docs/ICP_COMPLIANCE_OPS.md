# ICP Compliance Operations

This repo publishes two origins:

- `xiaoyuanvc.com`: Cloudflare Pages builds `main` with `build.sh`.
- `www.xiaoyuanvc.com`: Alibaba Cloud Simple Application Server in Beijing runs nginx from `/var/www/xiaoyuanvc`.

`www` must stay online on the Alibaba Cloud Beijing origin. Do not point the `www` DNS record back to Cloudflare Pages or another overseas origin.

## Automatic www Sync

`.github/workflows/deploy-www-origin.yml` runs on every push to `main` and can also be run manually from GitHub Actions.

`Check dual-domain sync` starts after a successful `Deploy www origin` run, or by manual dispatch. It checks the deployed run's `head_sha`, and skips commits superseded on `main`; it no longer spends its 10-minute convergence window while www is still building.

GitHub Actions runs `npm run build` with pinned Node.js 22.23.1 and packages only `dist/`. It uploads a temporary GitHub Actions artifact, obtains a fresh short-lived storage URL, and asks the existing Bangkok server to download it through Command Assistant. The GitHub token stays on the runner; only the signed storage URL is sent to Bangkok. A fresh URL is obtained on retry because GitHub download redirects expire quickly.

Bangkok verifies the archive SHA-256, safely expands it into files plus a pinned manifest, and serves them through the existing Caddy container at `https://approval.xiaoyuanvc.com/_xyvc-release/`. That path only accepts requests from the Beijing origin IP `39.106.61.204`; other addresses receive HTTP 403. The existing certificate, public ports, OpenClaw and approval routes are retained. No OSS bucket, OSS SDK, new VM, SSH key or long-lived GitHub token on either server is required.

Beijing only receives and activates the prebuilt release: no GitHub fetch, Node install, npm or build. It downloads the independently hashed manifest, reuses live files only when both size and SHA-256 match, and downloads changed/new files with up to 12 parallel transfers. Deleted files do not enter the next release. Every downloaded file must match its pinned digest before the live swap. This avoids sending the entire approximately 132 MB package across the slow Bangkok–Beijing link for small daily updates. `scripts/xyvc-sync.sh` verifies SHA-256, archive paths/types, exact commit marker, required pages and filing numbers before replacing `/var/www/xiaoyuanvc`. A failed local smoke test restores the prior release. Public verification also checks the served SHA.

### Existing host configuration

- Bangkok region: `ap-southeast-7`; instance: `b93cae9c2edb4346acdb7c012ea863dd`.
- Relay URL: `https://approval.xiaoyuanvc.com/_xyvc-release`.
- Host directory: `/var/lib/xyvc-daily-caddy/config/xyvc-releases`.
- Existing container: `xyvc-daily-caddy`; container directory: `/config/xyvc-releases`.
- Caddy host config: `/opt/xyvc-daily-caddy/Caddyfile`; pre-change backup: `Caddyfile.before-xyvc-relay`.
- Setup: run `python3 scripts/setup-www-relay.py` on Bangkok through Command Assistant. It validates before reloading and restores the original config if reload fails. It does not replace the existing container or open ports.
- Remote scripts support the existing Python 3.6 runtime. The CI packaging uses Python 3.12.

The existing `ALIYUN_ACCESS_KEY_ID`, `ALIYUN_ACCESS_KEY_SECRET`, `ALIYUN_INSTANCE_ID` and optional `ALIYUN_REGION_ID` remain in use. The existing RAM principal needs Command Assistant access in both Beijing and Bangkok; the documented `swas-open:RunCommand` / `DescribeInvocationResult` policy with resource `*` already covers both. No separate OSS or SSH credential is needed. GitHub's job token has `actions: write` to download and delete this run's temporary artifact, and `contents: read`.

The workflow removes its own Bangkok file and GitHub artifact after the operation. GitHub also has a one-day retention fallback, and Bangkok expires recognized relay trees older than one day during staging. It never deletes OpenClaw data, Caddy certificate storage, the old source Git cache or unrelated files. Both receivers require at least 1 GiB free; the file is limited to 512 MiB. The CI-to-Bangkok package is approximately 132 MB compressed; Beijing normally transfers only changed files. Each changed file has a bounded download/retry budget. A fresh host may need a longer initial seed; failure preserves the existing site. Existing host bandwidth and GitHub Actions allowances still apply; avoiding OSS does not itself guarantee every usage charge is zero.

### Verification and cutover

Offline (no cloud operations):

```bash
python3 scripts/test-www-command-retry.py
python3 scripts/test-www-deploy-guards.py
python3 scripts/test-www-artifact.py
python3 scripts/test-www-relay.py
bash scripts/test-www-deployment.sh
npm run build
```

Delivery validation: run **Deploy www origin** manually with `operation=verify-delivery`. All non-main branches also force validation-only even if the UI offers only `deploy`. The GitHub → Bangkok artifact transfer and complete Beijing file-manifest validation run, but the live directory is unchanged. Require `RELAY-READY`, `VERIFIED-FILES reused=... downloaded=... bytes=...`, `DONE-VALIDATE SHA=<expected>` and successful temporary-file cleanup. Certificate renewal skips build and relay stages.

Only a main-branch `deploy` activates files. Require `DONE-SYNC SHA=<expected>`, successful public page tests and matching public `.well-known/deploy-sha.txt`. The dual-domain monitor then checks apex/www convergence. Do not commit `dist/` or generated search output. For main publication use `scripts/publish-main.sh` as described in AGENTS.md.

Read-only network checks:

```bash
# From Beijing: expect body xyvc-relay-ready and valid HTTPS.
curl -fsS https://approval.xiaoyuanvc.com/_xyvc-release/health.txt
# From a different source: expect HTTP 403.
curl -sS -o /dev/null -w '%{http_code}\n' https://approval.xiaoyuanvc.com/_xyvc-release/health.txt
```

The nginx root is currently a directory rather than a release symlink. Its same-filesystem swap uses two
renames and can create a sub-second gap between the old and new directory names. Converting the existing
production root to a symlink would widen the migration risk, so this workflow accepts that bounded gap and
immediately verifies the local and public origins.

Required GitHub repository secrets:

- `ALIYUN_ACCESS_KEY_ID`
- `ALIYUN_ACCESS_KEY_SECRET`
- `ALIYUN_INSTANCE_ID`

Optional GitHub repository variable:

- `ALIYUN_REGION_ID`, defaults to `cn-beijing` when unset.

Use a RAM user with the smallest practical policy:

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "swas-open:RunCommand",
        "swas-open:DescribeInvocationResult"
      ],
      "Resource": "*"
    }
  ]
}
```

Current setup:

- RAM user: `xyvc-github-www-deploy`
- Custom policy: `XYVCGitHubWWWDeployPolicy`
- GitHub secrets configured: `ALIYUN_ACCESS_KEY_ID`, `ALIYUN_ACCESS_KEY_SECRET`, `ALIYUN_INSTANCE_ID`
- GitHub variable configured: `ALIYUN_REGION_ID=cn-beijing`

Run the workflow manually once after pushing this workflow before relying on push-triggered deploys.

Official API references:

- [RunCommand](https://help.aliyun.com/zh/simple-application-server/developer-reference/api-swas-open-2020-06-01-runcommand)
- [DescribeInvocationResult](https://www.alibabacloud.com/help/zh/simple-application-server/developer-reference/api-swas-open-2020-06-01-describeinvocationresult)

## External Monitors

Keep a third-party monitor for `www` because GitHub Actions only proves deploys, not ongoing uptime.

This repo also has `.github/workflows/check-www-origin.yml`, a daily GitHub Actions check for DNS, HTTPS 200, filing numbers, and certificate expiry. Treat it as a backup alarm, not the only monitor.

Recommended checks:

- HTTPS URL monitor: `https://www.xiaoyuanvc.com/`, expect HTTP 200.
- Course monitor: `https://www.xiaoyuanvc.com/learn/crypto-vc/`, expect HTTP 200 and `加密创投教程`.
- Course monitor: `https://www.xiaoyuanvc.com/learn/digital-startup/`, expect HTTP 200 and `数字创业教程`.
- Keyword monitor: response body contains `京ICP备2021017602号-1`.
- Certificate monitor: alert at least 14 days before expiry.

Current UptimeRobot monitors:

- `803386136`: HTTP/S monitor for `https://www.xiaoyuanvc.com/`, 5-minute interval, email alert to `jiansongy@gmail.com`.
- `803386144`: keyword monitor for `京ICP备2021017602号-1`, alerts when the keyword is missing.
- `803386146`: keyword monitor for `京公网安备11010802035175号`, alerts when the keyword is missing.

UptimeRobot SSL and domain expiry checks are locked behind a paid plan on the current account. The GitHub daily workflow remains the no-cost certificate expiry check.

Existing certbot renewal remains the first line of defense. The monitor is only the alarm.

If the certificate warning fires, run **Deploy www origin** manually and select
`renew-certificate`. It uses the existing Alibaba Cloud Command Assistant permissions to run
the fixed `certbot renew` command and reload nginx only when a certificate was renewed; it does
not publish site files. Check that the workflow prints the new certificate expiry before closing
the alert.

## www nginx Redirects (automated)

`_redirects` is honored by the Cloudflare Pages origin (`xiaoyuanvc.com`) but **not** by the `www`
Alibaba Cloud nginx origin. `scripts/xyvc-sync.sh` therefore applies the `www` redirects directly
to the nginx server block on every deploy (idempotent, and it reverts on `nginx -t` failure so it
never leaves the origin down).

The sync script:
- Locates the nginx config that declares `server_name www.xiaoyuanvc.com`.
- Writes `/etc/nginx/xyvc-www-redirects.conf` (a `location`-only include) and injects
  `include /etc/nginx/xyvc-www-redirects.conf;` into that `server` block.
- Runs `nginx -t`; on success it reloads nginx, on failure it rolls the include back and keeps the
  origin serving the previous config.
- Logs `[nginx-redirects] ...` lines so the deploy output shows whether the rules were applied.

Do not hand-edit `/etc/nginx/xyvc-www-redirects.conf` — the sync script rewrites it each deploy.

Reference snippet (what the sync script writes):

```nginx
location = /resources/ai-ready-check              { return 301 /resources/; }
location = /resources/ai-ready-check.html         { return 301 /resources/; }
location = /resources/ai-employee-interview-guide { return 301 /resources/; }
location = /resources/ai-employee-interview-guide.html { return 301 /resources/; }
location = /resources/china-hackathon-calendar { return 301 /resources/china-hackathon-statistics; }
```

Verify after a deploy:

```bash
curl --noproxy '*' -sI https://www.xiaoyuanvc.com/resources/ai-ready-check | grep -i '^location'
curl --noproxy '*' -sI https://www.xiaoyuanvc.com/resources/ai-employee-interview-guide | grep -i '^location'
```

Expected: each returns `Location: https://www.xiaoyuanvc.com/resources/` with HTTP 301.

## Manual Verification

```bash
dig +short www.xiaoyuanvc.com A @223.5.5.5
curl --noproxy '*' -sI https://www.xiaoyuanvc.com/ | grep -i '^location'
curl --noproxy '*' -s https://www.xiaoyuanvc.com/ | grep -oE '京ICP备2021017602号-1|京公网安备11010802035175号'
curl --noproxy '*' -fsS https://www.xiaoyuanvc.com/learn/crypto-vc/ | grep -F '加密创投教程'
curl --noproxy '*' -fsS https://www.xiaoyuanvc.com/learn/digital-startup/ | grep -F '数字创业教程'
echo | openssl s_client -connect www.xiaoyuanvc.com:443 -servername www.xiaoyuanvc.com 2>/dev/null | openssl x509 -noout -issuer -dates
```

Expected:

- `www` resolves to `39.106.61.204`.
- No cross-host redirect from `https://www.xiaoyuanvc.com/`.
- Both `/learn/` course entry points return HTTP 200 with their expected page markers.
- Both ICP and public security filing numbers are present.
- Certificate issuer is Let's Encrypt and expiry is not near.


## Search and Legacy URL Maintenance Notes (2026-09-13)

Carried forward during cleanup of local website research documents. This is documentation maintenance,
not a live infrastructure audit. Old SEO action lists are retired; recheck current state before acting.

- Preserve the two-origin arrangement above. A June 2026 report recorded a `www` to apex redirect;
  that historical observation must not override the current requirement that `www` serves the Beijing
  origin. Keep canonical signals consistent with the apex without making an unsolicited host migration.
- A 2026-06-08 report recorded a Cloudflare Bulk Redirect Rule `retire learn.xiaoyuanvc.com`, linked to
  `learn_xiaoyuanvc_retirement`, with 12 old learning-site URL mappings verified as `301 -> 200` at that
  time. These rules live in Cloudflare, not the retired content repository. Preserve them unless a
  replacement mapping has been verified. Their current dashboard state was not checked during cleanup.
  Before changes, export the live mappings; afterward verify each old URL and final destination.
- Historical `.html` and extensionless URLs in search reports are not by themselves evidence of a
  current duplicate-page fault. Check the actual redirect and canonical before changing routing.
- Local `scripts/generate-sitemap.mjs` currently derives sitemap entries from canonical/noindex and
  emits `lastmod` only from a valid `dateModified` date. Do not replace it with the build date.
  Local `teacher.html` uses `https://xiaoyuanvc.com/#org` for the organization ID and reference.
  These source checks do not establish deployment or search-engine processing.
- Crawler access, observed crawling, AI citations, traffic, and business outcomes require separate
  evidence. Check live robots and actual WAF/bot identity before changing Cloudflare controls;
  a request with a spoofed user agent alone does not establish official crawler access.

The source archive and dated metrics are linked from
已于 2026-11-18 清理的历史观察记录.
