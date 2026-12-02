# Hostinger에 매일 SNS 수집 올리기

수집기는 Node.js 22 이상에서 한 번 실행하고 종료하는 명령이다. Hostinger가 매일 이 명령을 깨우고 결과는 기존 Supabase 프로젝트 `woajelcxewisysfugeie`의 비공개 `everycoll` 스키마에 쌓인다. 기본 예약은 **매일 오전 9시 한국시간**이다. 사이트 도메인과 HTTP 수신 포트는 VPS 수집 작업에 필요하지 않다.

| hPanel에서 보이는 상품 | 적용할 절차 |
|---|---|
| **VPS**, SSH와 sudo 사용 가능, Ubuntu/Debian + systemd | 아래 1~4절. 전용 서비스 계정과 systemd 타이머를 설치한다. |
| **Websites** 아래 Node.js 앱을 지원하는 Web/Cloud 상품 | 2절에서 DB 계정을 준비한 다음 5절. hPanel의 Node.js Cron Jobs를 사용한다. |
| PHP 사이트만 있는 Web/Cloud 상품 | hPanel에서 Node.js 웹사이트 추가 가능 여부를 먼저 확인한다. Node.js 앱을 지원하는 상품 또는 VPS에서 이 수집기를 실행할 수 있다. [Hostinger 지원 런타임](https://www.hostinger.com/support/which-programming-languages-and-frameworks-are-supported-at-hostinger/) |

## 1. VPS에 코드 올리기

Hostinger의 **VPS → Manage**에서 IP·SSH 사용자·포트를 확인한다. 아래 Windows PowerShell 예시는 프로젝트 폴더에서 준비된 배포 파일을 올린다. IP와 사용자명은 hPanel에 나온 값으로 바꾼다. 기본 포트는 22이며 변경한 서버는 `scp -P 포트`, `ssh -p 포트`를 사용한다. [Hostinger SSH 접속](https://www.hostinger.com/support/5723772-how-to-connect-to-your-vps-via-ssh-at-hostinger/)

```powershell
$vps = 'SSH_USER@VPS_IP'
$bundle = (Resolve-Path 'release/everycoll-worker.tgz').Path
scp $bundle "${vps}:~/everycoll-worker.tgz"
ssh $vps
```

이후 소스를 수정했다면 업로드 전에 프로젝트 폴더에서 `tar -czf release/everycoll-worker.tgz package.json package-lock.json .env.example worker dashboard/keywords.mjs dashboard/recommendations.mjs dashboard/collected-keywords.mjs dashboard/keyword-score.mjs dashboard/categories.mjs dashboard/archive-date.mjs deploy/hostinger docs/hostinger.md supabase/migrations supabase/schedule-youtube-review.sql supabase/schedule-youtube-discovery.sql`로 갱신한다.

서버에서 압축을 풀고 런타임을 확인한다. `sudo`를 사용하는 계정으로 진행한다.

```sh
mkdir -p ~/everycoll-upload
tar -xzf ~/everycoll-worker.tgz -C ~/everycoll-upload
cd ~/everycoll-upload
env PATH=/opt/everycoll-node/bin:/usr/local/bin:/usr/bin:/bin node --version
env PATH=/opt/everycoll-node/bin:/usr/local/bin:/usr/bin:/bin npm --version
```

Node가 없거나 22 미만이면 아래 명령으로 서버 아키텍처에 맞는 공식 **Node 24 LTS Linux 바이너리**를 받아 SHA256을 검증한 뒤 프로젝트 전용 경로에 설치할 수 있다. 기존 시스템 Node를 이용하는 서버는 이 단계를 건너뛴다. [Node.js 공식 다운로드](https://nodejs.org/en/download)

```sh
(
set -eu
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo 'Node.js 다운로드에서 이 서버 아키텍처를 확인하세요.' >&2; exit 1 ;;
esac
cd "$(mktemp -d)"
base=https://nodejs.org/dist
curl -fsSL "$base/latest-v24.x/SHASUMS256.txt" -o SHASUMS256.txt
archive=$(awk -v arch="$arch" '$2 ~ ("^node-v[0-9.]+-linux-" arch "\\.tar\\.xz$") {print $2; exit}' SHASUMS256.txt)
test -n "$archive"
version=${archive#node-}
version=${version%-linux-*}
curl -fsSL "$base/$version/$archive" -o "$archive"
awk -v file="$archive" '$2 == file' SHASUMS256.txt | sha256sum -c -
sudo install -d -m 0755 /opt/everycoll-node
sudo tar -xJf "$archive" -C /opt/everycoll-node --strip-components=1
)
```

```sh
cd ~/everycoll-upload
sudo sh deploy/hostinger/install-vps.sh
```

설치기는 운영 의존성을 새 릴리스 폴더에 설치하고 `/opt/everycoll/current`를 전환한 뒤 일반 수집·탐색·한국 차트·미국 차트 타이머를 모두 활성화한다. 네 타이머는 VPS를 재부팅해도 자동으로 시작한다. 서비스 계정은 `everycoll`, 설정 파일은 `/etc/everycoll/collector.env`다. 새 서버는 2절의 DB와 YouTube API 키를 준비하고, 설치 후 3절에서 설정 파일을 채워 첫 예약 전에 연결을 점검한다. 의존성 설치나 실행 계획 검증이 실패하면 기존 릴리스가 계속 선택된다.

국가별 일반 차트 최대 1,000편과 검증 기준을 충족한 분야별 일반 영상 최대 20편 수집을 배포할 때는 프로젝트 폴더의 Windows PowerShell에서 아래 명령을 실행한다. SSH 로그인 후 릴리스 해시와 국가별 분야 작업 수를 검증하고, 정기 타이머를 활성화한 뒤 첫 회차를 실행한다. 이미 성공한 국가·분야·예약 시각의 자료는 다시 쓰지 않는다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\hostinger\apply-youtube-1000.ps1
```

## 2. Supabase에 수집기 계정 준비하기

### 한국·미국 일일 영상 각 10,000편

기존 한국 차트 DB에는 `20261130013000_everycoll_us_video_chart.sql`을 적용한다. 새 DB에는 먼저 `20261130009000_everycoll_kr_video_chart.sql`과 `20261130010000_everycoll_chart_channel_country.sql`이 필요하다. 두 나라 모두 기존 수집기의 DB 계정과 YouTube 키를 사용한다. Windows PowerShell에서 아래 명령을 실행하면 Hostinger가 릴리스의 SHA-256을 확인하고 한국·미국 타이머를 활성화한 뒤 두 나라의 당일 회차를 실행한다. SSH 별칭은 `-Vps`, 개인키 파일은 `-IdentityFile`, 다른 포트는 `-Port`로 지정할 수 있다. 기본 접속 계정은 root이며 다른 계정은 설치 단계에서 sudo 권한을 사용한다.

```powershell
.\deploy\hostinger\apply-kr-chart.ps1
```

`everycoll-kr-chart.timer`와 `everycoll-us-chart.timer`는 매일 한국시간 09:35, 13:35, 18:35에 실행된다. 각국의 09:00 국가·분야 차트와 현지 등록 채널의 최근 28일 공개 업로드에서 당일 조회수가 확인된 고유 영상 최대 10,000편을 싣는다. 해당 국가의 영상이나 API 할당량이 부족하면 확보한 편수만 싣는다. 신규 YouTube 요청은 국가별 일일 회차당 최대 1,300회다. VPS 재시작 후 각국의 마지막 저장 위치에서 이어간다. 서비스 로그의 `country`는 국가, `observed`는 관측한 고유 영상 수, `published`는 순위에 싣는 편수다.

```sh
systemctl list-timers --all everycoll-kr-chart.timer everycoll-us-chart.timer
journalctl -u everycoll-us-chart.service -n 20 --no-pager
```

하루 고유 영상 1만 편 수집은 `20261130004000`부터 `20261130008000`까지의 마이그레이션을 순서대로 적용한 뒤 [원본 적재 예약](../supabase/schedule-youtube-discovery.sql)을 등록한다. Supabase는 10분마다 완료된 수집 회차를 읽는다. 활성 원본의 과거 자료는 `select everycoll.import_discovery(date '2026-11-29',80)`처럼 오래된 날짜부터 실행하고, 반환값이 0이 될 때까지 반복할 수 있다. 영상별 원본과 관측값은 보관 기한에 정리하며 이후에는 일별 집계와 최초 발견 시각의 비공개 지문이 남는다.

위 VPS 배포 명령은 `everycoll-discovery.timer`도 활성화한다. 기존 서버의 YouTube 키와 DB 계정으로 06:20, 09:20, 12:20, 15:20, 18:20, 21:20 KST에 실행한다. 회차는 DB에서 한 번만 점유하며 중단된 작업은 임대 시간이 지나면 재시도할 수 있다. `journalctl -u everycoll-discovery.service`와 `everycoll.discovery_slots`에서 추가 탐색 오류와 저장 결과를 확인한다. 운영 PC에서 즉시 실행할 때는 `node deploy/run-discovery-local.mjs`가 같은 회차를 사용한다. 별도 대시보드 DB 역할에는 스키마 사용과 `everycoll.discovery_dashboard(date)` 실행 권한이 필요하다.

국가별 하루 1,000편 점검은 Supabase에서 실행한다. `20261130000000_everycoll_youtube_daily_review.sql` 및 `20261130002000_everycoll_collection_scope.sql` 마이그레이션과 [예약 SQL](../supabase/schedule-youtube-review.sql)을 관리자 계정으로 적용한다. `everycoll-youtube-daily-review` 작업은 UTC 15:10(한국시간 다음 날 00:10)에 전날의 고유 영상·채널과 미완료 회차를 10개국별로 집계한다. 첫 점검과 재확인은 `select everycoll.review_youtube_day()`로 실행한다. 같은 날짜·국가의 결과를 갱신한다. 대상일별 결과는 `everycoll.youtube_daily_reviews`에 저장되고 스튜디오의 **국가별 하루 1,000편 수집 점검**에서 조회한다. [Supabase Cron](https://supabase.com/docs/guides/cron/quickstart)

새 수집기를 배포하기 전에 `20261130001000_everycoll_topic_view_order.sql`을 적용한다. 분야별 조회수순 위치는 `items.position_basis='sample_views'`로 저장하고 원래 검색·차트·업로드 위치는 `items.attributes.chartOrigin`에 보존한다. 운영 로그의 `channel_search_error`와 여행 회차의 `parameters.channelChecks`에서 검색 할당량 제한과 점검 채널의 결과를 확인할 수 있다.

`20261130003000_everycoll_topic_search_reuse.sql`을 적용하면 같은 한국 날짜에 반복 실행할 때 국가·분야·검색 방식이 일치하는 원본 검색 순서와 영상 ID를 재사용한다. 조회수, 채널 등록 국가와 재생 가능 여부는 다시 조회한다. 여행 일반 영상의 분야 근거는 `items.attributes.chartOrigin.travelContent`, 근거 부족으로 보류한 편수는 `parameters.topicSample.contentHeldVideos`에 기록한다.

국가별 키워드 마이그레이션에 이어 `supabase/migrations/20261129010000_everycoll_topic_keywords.sql`을 적용하면 수집기가 각 국가·분야의 공개 영상 회차에 키워드 최대 100개와 근거를 함께 저장한다. 실행 로그의 `category`, `collected_videos`, `collected_keywords`에서 분야별 결과를 확인한다. 분야별 영상만 있는 이전 회차를 열면 대시보드가 그때 저장된 제목과 태그로 같은 규칙을 적용한다.

구독 및 브리핑 마이그레이션 `20261129020000`, `20261129030000`, `20261129031000`을 순서대로 적용한다. 같은 타이머가 근거 영상 성과를 저장하고 구독자가 지정한 국가·키워드 조합마다 YouTube 검색 결과를 한 번 평가한다. 완료 로그 `briefings_prepared`의 `editions`는 분야 브리핑 수, `trackedSearches`는 저장된 관심 키워드 평가 수, `preparedIssues`는 발송 대기 중인 개인 브리핑 수다. 화면 미리보기와 개인 브리핑은 원본 회차와 같은 날짜와 보관 기한을 따른다. 수집기 역할은 이메일 주소에 접근하지 않는다.

`20261129032000_everycoll_national_coverage.sql`은 국가 인기 차트의 페이지 수, 응답 영상 수, 고유 ID 수와 마지막 응답의 다음 페이지 유무를 `collection_runs.parameters.chartCoverage`에 기록한다. 각 영상의 등록 장르는 `items.source_category`, 수집 당시 세부 분류와 판별 근거는 `items.attributes.editorialCategory`, 20개 분야 차트의 소속은 해당 회차의 `scope_key`에서 확인한다.

프로젝트 마이그레이션 `supabase/migrations/20261129000000_everycoll_youtube_keywords.sql`을 적용하면 국가별 수집 키워드는 `everycoll.youtube_keywords`에 영상과 같은 트랜잭션으로 저장된다. `run_id`로 `collection_runs`에 연결해 국가와 관측 시각을 조회한다. `keyword_rank`는 해당 회차 안에서 제목·태그로 확인한 단어의 수집 순서다. `evidence`에는 원본 영상의 차트 순위, 제목·태그 근거 구분, 적용된 원본 태그가 들어간다. 원본 영상은 같은 `run_id`와 `items.position`으로 찾을 수 있다. 보관 기한이 지나 회차가 정리되면 키워드와 근거도 함께 삭제된다.

프로젝트의 **Connect → Session pooler**에서 실제 호스트를 확인한다. 포트는 **5432**다. 동시에 실행한 수집기를 구별하는 PostgreSQL 세션 잠금을 사용한다. VPS가 IPv6 연결을 지원하면 Supabase Direct connection도 사용할 수 있다. [Supabase 연결 방식](https://supabase.com/docs/guides/database/connecting-to-postgres)

1. 새 수집기 계정이 필요한 경우 프로젝트 관리자 권한으로 업로드한 `deploy/hostinger/collector-role.sql`을 **한 번** 실행한다. Supabase SQL Editor 또는 `psql`을 사용할 수 있다. 이 계정은 필요한 비공개 테이블에 관측을 추가하고 기한이 지난 회차를 정리할 수 있다.
2. 관리자 `psql` 세션에서 `\password everycoll_worker`로 런타임 비밀번호를 설정한다. 기존에 필요한 권한을 가진 전용 백엔드 계정이 있으면 그 계정도 사용할 수 있다. [Supabase psql 연결](https://supabase.com/docs/guides/database/psql) · [psql 비밀번호 명령](https://www.postgresql.org/docs/current/app-psql.html)

예를 들어 VPS에서 처음 설정할 때 아래 순서로 실행한다. `POOLER_HOST`는 Supabase Connect 안내의 호스트다. 서버 루트 인증서는 **Database settings → SSL Configuration → Download Certificate**에서 받을 수 있다. VPS에 복사한 뒤 `sudo install -o root -g everycoll -m 0640 ~/prod-supabase.cer /etc/everycoll/supabase-ca.pem`으로 설치한다. 내려받은 파일명이 다르면 실제 이름으로 바꾼다. `-W`는 관리자 DB 비밀번호를 화면에 표시하지 않고 입력받는다. [Supabase SSL 설정](https://supabase.com/docs/guides/database/connecting-to-postgres)

```sh
sudo apt-get update
sudo apt-get install -y postgresql-client
cd ~/everycoll-upload
psql "host=POOLER_HOST port=5432 dbname=postgres user=postgres.woajelcxewisysfugeie sslmode=verify-full sslrootcert=$HOME/prod-supabase.cer" -W
```

```text
\i deploy/hostinger/collector-role.sql
\password everycoll_worker
\q
```

DB 연결 문자열에는 **DB 계정 비밀번호**를 사용한다. Supabase 개인 액세스 토큰은 프로젝트 관리 API용이다. Session pooler의 사용자 이름은 `everycoll_worker.woajelcxewisysfugeie`다. 비밀번호에 URI 예약 문자가 있으면 URL 인코딩한다. Supabase에서 받은 인증서 파일이 필요한 연결에서는 서비스 계정이 읽을 수 있는 위치에 두고 `sslrootcert`로 지정한다.

```text
postgresql://everycoll_worker.woajelcxewisysfugeie:ENCODED_PASSWORD@POOLER_HOST:5432/postgres?sslmode=verify-full&sslrootcert=/etc/everycoll/supabase-ca.pem
```

## 3. SNS 키 설정과 사전 점검

VPS에서 `sudoedit /etc/everycoll/collector.env`를 연다. `EVERYCOLL_DATABASE_URL`과 사용할 플랫폼의 키를 입력한다. 예를 들어 YouTube 키만 준비된 날에는 `EVERYCOLL_PLATFORMS=youtube`로 시작할 수 있다. 예제 설정 파일에는 실제 키가 들어 있지 않다.

| 플랫폼 | 설정값 | 예약 수집 내용 |
|---|---|---|
| X | `X_BEARER_TOKEN` | 국가별 트렌드 이름·응답 순서·제공된 게시물 수. 기본 매핑 밖의 국가는 X의 지원 지역 목록에서 식별자를 찾는다. 이미 확인한 값은 `X_COUNTRY_WOEIDS`로 지정할 수 있다. |
| TikTok | `TIKTOK_ADVERTISER_ID`, `TIKTOK_ACCESS_TOKEN` | Discovery의 국가별 7일 인기 해시태그, ID, 순위 및 반환 지표. |
| YouTube | `YOUTUBE_API_KEY` | 국가별 인기 영상과 채널 ID, 원문 설명·카테고리·영상 전체 누적 조회수 등 반환 지표. Google Cloud 프로젝트에서 YouTube Data API v3를 활성화한다. |
| Threads | `THREADS_APP_TOKEN` | 미국·일본 트렌드 ID·제목·제공된 설명. 한국 국가 트렌드는 `unsupported`로 기록한다. |
| Threads 추가 조회 | `THREADS_USER_TOKEN`과 `THREADS_KEYWORDS` 또는 `THREADS_OWN_POST_IDS` | 쉼표로 지정한 검색어의 공개 게시물 또는 승인한 소유자 게시물의 조회·좋아요·답글·재게시·인용·공유. |

기본 국가는 `KR,TH,VN,US,PH,JP,LK,RU,IN,ID`다. `EVERYCOLL_YOUTUBE_LIMIT=1000`이면 국가 전체 차트를 읽은 뒤 같은 지역에서 제공하는 카테고리별 인기 차트를 순회해 고유 영상 최대 1,000편을 `chart:categories1000` 범위에 저장한다. 이전 국가 차트 전용 회차도 달력에서 조회할 수 있다. 성공 로그의 `collected_videos`는 전체 고유 영상 수, `category_videos`는 분야 차트에서 추가한 편수다. 다른 플랫폼의 목록 크기는 `EVERYCOLL_LIMIT`로 설정하며 기본값은 10이다.

기본 보관 기간은 7일이다. 출처별 허용 범위를 확인해 조정한다. 공개 YouTube 관측의 보관 기간에는 최대 30일이 적용된다. 수집기의 공개 소스 기본값은 `EVERYCOLL_DISPLAY_SOURCES=most_popular`이며 YouTube 국가·분야 차트에 적용된다. 기존 VPS에서 이 설정이 빈 값이면 `/etc/everycoll/collector.env`의 목록에 `most_popular`를 추가한다. 타이머가 다음 수집부터 이 값을 읽는다. 모든 차트를 내부용으로 수집하려면 `EVERYCOLL_DISPLAY_SOURCES=`로 명시한다.

```sh
sudo -u everycoll /usr/bin/env PATH=/opt/everycoll-node/bin:/usr/local/bin:/usr/bin:/bin node --env-file=/etc/everycoll/collector.env /opt/everycoll/current/worker/cli.mjs plan
sudo -u everycoll /usr/bin/env PATH=/opt/everycoll-node/bin:/usr/local/bin:/usr/bin:/bin node --env-file=/etc/everycoll/collector.env /opt/everycoll/current/worker/cli.mjs check
```

`plan`은 API 호출 없이 대상 국가·소스·누락된 변수 이름을 보여준다. `check`는 실제 DB 연결·쓰기 권한과 필수 변수 설정을 점검한다. SNS 토큰의 유효성과 해당 앱의 승인 범위는 첫 `run`에서 확인한다.

## 4. VPS에서 예약 확인과 복구

설치가 끝나면 아래 명령으로 타이머 네 개의 상태를 확인한다. 각 타이머가 `enabled`이고 `active`이며 `NEXT`에 다음 실행 시각이 있어야 한다. `Persistent=true`인 타이머는 서버가 꺼져 있던 동안 놓친 일정이 있으면 기동 후 최근 회차를 실행한다. [systemd 타이머](https://www.freedesktop.org/software/systemd/man/255/systemd.timer.html)

```sh
for timer in everycoll-collect.timer everycoll-discovery.timer everycoll-kr-chart.timer everycoll-us-chart.timer; do
    printf '\n%s\n' "$timer"
    systemctl is-enabled "$timer"
    systemctl is-active "$timer"
done
TZ=Asia/Seoul systemctl list-timers --all --no-pager 'everycoll-*.timer'
```

기존 설치에서 타이머가 `disabled` 또는 `inactive`이면 아래 명령으로 복구하고 위 상태를 다시 확인한다. 유닛을 찾을 수 없다고 나오면 1절의 최신 배포 파일로 설치기를 다시 실행한다.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now everycoll-collect.timer everycoll-discovery.timer everycoll-kr-chart.timer everycoll-us-chart.timer
```

실제 수집 성공 여부는 서비스별로 확인한다. `ExecMainExitTimestamp`가 최근 예정 시각 이후이고 `Result=success`, `ExecMainStatus=0`이면 해당 프로세스가 정상 종료된 것이다. 첫 예약 전에는 종료 시각이 비어 있을 수 있다. 서비스는 한 번 실행한 뒤 종료하므로 다음 회차를 기다리는 동안 `inactive`로 표시된다.

```sh
TZ=Asia/Seoul systemctl show everycoll-collect.service everycoll-discovery.service everycoll-kr-chart.service everycoll-us-chart.service \
    -p Id -p Result -p ExecMainStatus -p ExecMainExitTimestamp --no-pager
```

일반 수집을 지금 확인하려면 아래 명령을 실행한다. **실제 API를 조회하고 수집 결과를 저장한다.** 수동 실행도 가장 최근에 지난 예정 시각에 귀속되며, 실제 관측 시각을 따로 기록한다. 다른 서비스의 로그는 `-u` 뒤에 해당 서비스 이름을 지정해 확인한다.

```sh
sudo systemctl start everycoll-collect.service
sudo journalctl -u everycoll-collect.service -n 40 --no-pager
```

정상 로그에는 소스별 `succeeded`, 실제 관측 시간과 항목 수, 마지막에 `finished`가 나온다. 이미 성공한 회차를 다시 실행하면 `skipped_existing`으로 표시한다. 일시적인 HTTP 오류는 같은 실행에서 제한적으로 재시도한다. 일부 소스가 끝내 실패하면 나머지 소스를 마친 뒤 실패 코드로 종료한다. VPS 서비스는 5분 뒤 다시 시도하며 한 시간에 최대 3번 시작한다.

Supabase SQL Editor에서 최근 실행을 조회한다.

```sql
select (scheduled_for at time zone 'Asia/Seoul') as scheduled_kst,
       (observed_at at time zone 'Asia/Seoul') as observed_kst,
       platform, source, country_code, status, error_code
from everycoll.collection_runs
where dataset = 'live'
order by scheduled_for desc, platform, country_code
limit 30;
```

예약 시각을 바꿀 때는 환경 파일의 `EVERYCOLL_TIME_KST`와 타이머를 함께 변경한다. 예를 들어 오전 10시 30분이면 `EVERYCOLL_TIME_KST=10:30`으로 설정하고 `sudo systemctl edit everycoll-collect.timer`에서 아래 값을 넣는다. 드롭인에 빈 `OnCalendar=`를 먼저 적으면 이전 일정이 지워진다.

```ini
[Timer]
OnCalendar=
OnCalendar=*-*-* 10:30:00 Asia/Seoul
```

```sh
sudo systemctl daemon-reload
sudo systemctl restart everycoll-collect.timer
systemctl list-timers --all everycoll-collect.timer
```

예약 중지는 `sudo systemctl disable --now everycoll-collect.timer`다. 실패로 재시작을 대기 중인 서비스까지 중지하려면 `sudo systemctl stop everycoll-collect.service`도 실행한다. 수정 후 바로 재검증하려면 `sudo systemctl reset-failed everycoll-collect.service` 후 수동 실행한다. 이 명령들은 VPS의 예약 작업을 제어한다.

## 5. Web/Cloud의 hPanel Node.js Cron Jobs

Node.js 웹사이트의 배포 소스에 `worker/`와 `pg` 운영 의존성을 포함한다. 기존 웹 앱을 운영 중이라면 이 프로젝트의 `package.json`으로 덮어쓰지 않고 앱의 기존 의존성에 `pg`를 추가한다. 지원 런타임은 Node 22 또는 24를 선택한다. hPanel Cron Jobs는 웹사이트의 환경 변수를 자동으로 상속하지 않으므로 환경 파일의 절대 경로를 지정한다. [Hostinger Node.js Cron Jobs 공식 가이드](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/)

1. 웹 루트 밖의 계정 전용 폴더에 설정 파일을 두고 `chmod 600`을 적용한다. 계정 이름·도메인·배포 경로는 hPanel에서 확인한다. SSH에서 아래 명령의 마지막 `run`을 `check`로 바꿔 DB 연결과 설정을 점검한다.
2. **Websites → 해당 Node.js 사이트 → Advanced → Cron Jobs**에서 Custom 명령을 등록한다. 아래 예시의 사용자명, 도메인, Node 버전을 실제 값으로 바꾼다.

```sh
/opt/alt/alt-nodejs22/root/bin/node --env-file=/home/u123456789/everycoll/collector.env /home/u123456789/domains/example.com/hbuilds/current/nodejs/worker/cli.mjs run
```

3. 오전 9시 한국시간이면 hPanel의 **UTC 기준 `0 0 * * *`**를 선택한다. 분 0, 시 0, 일·월·요일은 매일이다. 오후 6시 한국시간이면 시 9다. 실행 후 Cron Jobs의 출력과 4절의 DB 조회로 성공을 확인한다. Hostinger의 Node.js cron 실행 제한은 30분이다. [Hostinger 예약 시간대](https://www.hostinger.com/support/1583465-how-to-set-up-a-cron-job-at-hostinger/) · [Node.js cron 제한](https://www.hostinger.com/support/how-to-run-cron-jobs-for-node-js-websites-at-hostinger/)

## 실패 원인 확인

| 로그 또는 상태 | 확인할 곳 |
|---|---|
| `missing_credentials` | `plan`의 누락 변수와 활성 플랫폼 목록. |
| `source_http_401`, `source_http_403`, `tiktok_api_…` | 토큰 만료, 승인 범위, 광고주 ID 또는 플랫폼별 이용 권한. |
| `source_http_429` | 플랫폼 사용 한도와 재개 시각. 허용 시각에 다시 실행하면 완료한 회차는 건너뛴다. |
| `source_response_shape`, `source_filter_mismatch` | 공식 API의 필드나 국가·기간 응답 변경 여부. 잘못된 응답은 성공 스냅샷으로 게시되지 않는다. |
| DB 권한·인증서 오류 | Session pooler 호스트·사용자 접미사·포트, 비밀번호 인코딩, 서버 인증서 경로·파일 읽기 권한, 수집기 역할과 RLS 정책. |

한국어 배경 설명은 근거가 확인될 때 보강한다. 현재 수집기는 제공된 원문 설명을 보존하고, X·TikTok에서 배경을 확인할 수 없는 키워드는 `unverified`로 기록한다.
