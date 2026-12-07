# Everycoll · 국가별 SNS 트렌드 데이터 설계

매일 같은 시각에 각 플랫폼이 제공한 목록을 관측하고, 사용자가 키워드의 의미, 관련 게시물, 순위 변화와 근거를 확인하는 서비스다. 국가, 기간, 제공 지표의 의미는 출처별로 기록한다.

YouTube의 일일 저장 목표는 **한국시간 기준 10개국 합산 고유 영상 10,000편**이다. 같은 영상 ID의 여러 국가·분야·관측 시각은 한 편으로 집계한다. 각 관측에는 발견 경로와 국가, 실제 조회 시각, 영상 전체 누적 조회수가 남는다. 국가·분야 차트 원본, 현지 채널 신작, 분야 탐색, Google 급상승 검색어를 사용한다. 기록 시작 이후 첫 발견과 이전에 발견한 영상, 재관측 수, 급상승 수, 게시 후 첫 발견 시간을 [하루 수집 현황](http://localhost:3008/studio#discoveryReview)에서 확인할 수 있다.

Hostinger는 한국시간 06:20부터 21:20까지 3시간 간격으로 최대 600편을 다시 확인하고 순환하는 두 시장에서 신작과 새 채널을 찾는다. 각 영상의 공개 상태와 현지 재생 가능 여부를 확인한다. 같은 한국 날짜에 최소 3시간 간격으로 관측하고 조회수가 1,000회 이상 늘어난 영상 가운데, 게시 후 경과 기간이 비슷한 비교 대상 10편 이상에서 시간당 증가량이 상위 10%인 영상을 급상승으로 분류한다. [브리핑의 급상승 영상](http://localhost:3008/briefing#discovery)은 공개 표시가 가능한 관측끼리 비교한다. 공통 급상승 검색어에 서로 다른 두 채널 이상의 급상승 영상이 확인되면 관련 원본을 묶어 보여준다.

Google의 국가별 급상승 검색 RSS는 3시간마다 읽어 저장된 현지 영상의 제목과 대조한다. 이때 검색어 확인 시각과 실제 영상 조회 시각을 구분한다. 검색 API가 제한돼도 일치하는 영상을 재관측 후보로 우선 배정하며, 같은 관측을 한 편 더 세지 않는다.

## 국가별 YouTube 순위 대시보드

10개국 영상 순위는 업로더의 YouTube 채널 등록 국가가 선택한 국가와 일치하는 영상만 집계한다. 국가·분야 인기 차트에도 같은 기준을 적용한다. 채널이 국가를 공개하지 않으면 국가별 순위에서 제외한다. **한국과 미국은 각각 하루 최대 10,000편**, 나머지 8개국은 각각 최대 1,000편이다. 한국과 미국은 현지 채널의 최근 28일 공개 업로드까지 합쳐 같은 날 확인한 누적 조회수로 정렬한다. 두 나라의 Hostinger 타이머는 한국시간 09:35에 수집하고 13:35와 18:35에 각국의 미완료 회차를 이어간다. [국가별 순위 배포 방법](docs/hostinger.md#한국미국-일일-영상-각-10000편)

첫 화면에는 현재 수집 대상으로 설정한 국가 수가 표시된다. 차트 스튜디오와 브리핑의 관측 자료는 회원이 로그인한 뒤에 열 수 있다. **Google 계정으로 시작하기**를 누르면 [내 페이지](http://localhost:3008/my)가 열린다. [브리핑](http://localhost:3008/briefing)에서 국가와 분야를 골라 실제 상위 키워드와 원본 영상을 확인하고 웹 브리핑을 신청할 수 있다. 이메일 발송 상태와 웹에서 읽는 방법은 신청 화면에 표시한다. 계정으로 신청한 구독은 로그인한 기기에서, 비회원으로 신청한 구독은 신청한 브라우저의 비회원 상태에서 관리한다.

계정은 Google 로그인만 지원한다. 처음 로그인하면 계정이 만들어지고 이후에는 같은 계정이 열린다. 아이디·비밀번호 가입과 로그인은 제공하지 않는다.

[내 페이지](http://localhost:3008/my)에서는 관심 국가(최대 3개)와 분야(최대 5개), 추적 키워드(최대 10개)를 저장한다. 저장한 뒤에는 고른 국가의 분야별 상위 키워드와 근거 영상, 추적 키워드가 제목·채널·키워드에 들어간 순위 영상만 모아 보여주며 각 영상을 바로 후보함에 담을 수 있다. 처음 고른 국가가 먼저 열린다.

첫 방문에는 관심 설정 전에도 최근 공개 관측에서 영상 한 편과 선정 근거를 확인할 수 있다. 브리핑의 발견 국가는 영상을 찾은 수집 목록이며 조회수 증가는 같은 영상의 전 세계 누적값을 두 번 관측해 구한다. 내 페이지 또는 후보함의 **영상 제작 가이드**에서 소재 선정, 기획 메모, 40초 촬영 예시, 편집과 발행 후 회고를 볼 수 있다.

키워드 예측 화면은 사전 발행과 과거 재현의 결과를 구분한다. 같은 대상일의 공개 차트에서 예측한 키워드와 전날 상위 20개를 각각 채점하고, 실제 새로 진입한 키워드 가운데 몇 개를 포착했는지도 표시한다. 예측 근거를 조회할 수 있는 최근 30일 이내 회차만 집계한다. DB에 [예측 근거 마이그레이션](supabase/migrations/20261208000000_everycoll_forecast_evidence.sql)을 적용하고 [예약 SQL](supabase/schedule-youtube-review.sql)을 등록하면 15분마다 발행·채점 작업이 실행된다. 화면을 여는 시각은 발행 시각에 영향을 주지 않는다.

관리자는 [관리자 화면](http://localhost:3008/admin)에서 회원 수와 최근 로그인, 수집 실행 결과와 국가별 일일 점검을 확인하고 회원을 모든 기기에서 로그아웃하거나 차단할 수 있다. 관리자는 서버의 `EVERYCOLL_ADMIN_EMAILS`에 적은 Google 주소로 정하며, Google이 확인한 주소가 목록에 있으면 로그인할 때 권한이 부여되고 목록에서 빠지면 다음 로그인 때 회수된다. 주소는 로그인 순간에만 대조하고 저장하지 않는다.

차트 스튜디오는 **동영상** 탭으로 열린다. 영상 순위에서 **전체**는 선택한 국가·회차의 고유 영상을 합산하고, **동영상**과 **쇼츠**는 각 형식에서 1위부터 집계한다. 수집 시점의 누적 조회수가 많은 순서이며, 동률은 수집 순번으로 정한다. 조회수가 미제공된 영상은 목록 끝에 표시한다. 형식 근거가 부족한 영상은 전체에 포함하며 **형식 미확인** 탭에서도 확인할 수 있다.

형식 탭에서 분야별 순위, 키워드, 채널별 제작 사례도 조회할 수 있다. 키워드는 선택한 형식의 영상 제목과 태그로 다시 집계한다. 쇼츠는 공개일·재생 시간·화면 비율과 게시자의 쇼츠 표기로 추정한다. 과거 기록의 기술 정보를 보완할 때는 공개 영상 정보를 로컬에 최대 7일간 재사용하고 추가 확인 시각을 표시한다. [YouTube 쇼츠 기준](https://support.google.com/youtube/answer/15424877?hl=ko) · [YouTube 영상 화면 비율](https://developers.google.com/youtube/data/reference/rest/v3/videos#player.embedWidth)

매일 오전 9시(한국 시간) 회차는 국가·분야 키워드의 근거 영상 성과와 분야별 미리보기를 저장한다. 구독자가 등록한 키워드는 국가별 YouTube 검색 최대 50편으로 따로 평가한다. 같은 날짜에 관심 분야와 지정한 키워드가 모두 수집되면 구독 관리에서 그날의 브리핑을 볼 수 있다. 발송 대기 기록은 DB에 보관하며 이메일 전송은 별도 발송기 연결이 필요하다. 구독 취소 시 신청 정보와 개인별 브리핑 기록이 삭제된다.

구독 설정은 비공개 `everycoll.briefing_signups`에 저장한다. Windows 대시보드는 기존 Supabase 연결을 이용한다. 별도 서버에서는 `EVERYCOLL_BRIEFING_DATABASE_URL`에 스키마 사용 권한과 `everycoll.automatic_briefing(text,text,jsonb)`, `everycoll.briefing_preview(text,text,date)` 실행 권한을 가진 PostgreSQL 연결을 지정한다.

계정에는 `20261130012000_everycoll_accounts.sql`과 Google 로그인 마이그레이션이 필요하다. 서버용 PostgreSQL 역할에 `everycoll` 스키마 사용 권한과 `everycoll.account_access(text,text,jsonb)` 실행 권한을 부여한다. 계정 전용 연결은 `EVERYCOLL_ACCOUNT_DATABASE_URL`로 지정하며 생략하면 브리핑 연결을 사용한다. HTTPS 프록시 뒤에서 실행할 때는 `EVERYCOLL_PUBLIC_ORIGIN`을 외부 HTTPS 주소로 지정한다.

### Google 로그인 설정

1. 계정 데이터베이스에 [Google 로그인 마이그레이션](supabase/migrations/20261204000000_everycoll_google_login.sql)과 [관리자 마이그레이션](supabase/migrations/20261205000000_everycoll_admin.sql)을 차례로 적용한다. 관리자 마이그레이션은 `everycoll_dashboard` 역할이 있으면 `everycoll.admin_access(text,text,jsonb)` 실행 권한도 부여한다.
2. Google Auth Platform에서 앱의 브랜드와 대상을 설정하고 **웹 애플리케이션** 유형의 OAuth 클라이언트를 만든다. 승인된 리디렉션 URI에 서비스의 HTTPS 주소 뒤에 `/api/account/google/callback`을 붙여 등록한다. 로컬 테스트용 URI는 `http://localhost:3008/api/account/google/callback`이다. [Google 설정 안내](https://developers.google.com/identity/openid-connect/openid-connect#settingup)
3. 대시보드 서버에 `EVERYCOLL_GOOGLE_CLIENT_ID`, `EVERYCOLL_GOOGLE_CLIENT_SECRET`, `EVERYCOLL_PUBLIC_ORIGIN`을 설정한다. 마지막 값은 서비스의 기본 주소다(로컬은 `http://localhost:3008`). 관리자로 쓸 Google 주소는 `EVERYCOLL_ADMIN_EMAILS`에 쉼표로 구분해 적는다. 로컬에서는 `.env.local`에 입력하고 `npm run dashboard`로 시작한다. Vercel에서는 환경 변수를 설정한 뒤 다시 배포한다.
4. 첫 화면의 **Google 계정으로 시작하기**를 누른다. 처음 로그인하면 Google 계정 전용 Everycoll 계정이 생성된다. 이후 같은 Google 계정으로 로그인하면 해당 계정의 후보함과 브리핑이 열린다.

스튜디오의 **확인된 영상 전체**는 선택한 국가·날짜·분야에서 국가 근거, 분야 근거, 조회수와 일반 영상 형식을 확인한 고유 영상을 50편씩 보여준다. 여행은 영상 자체의 여행 근거와 채널 등록 국가도 확인한다. 대표 순위와 발행 키워드는 별도 탭에서 볼 수 있다. 브리핑에서 키워드가 보류된 분야는 확인된 영상이 있을 때 최대 3편을 미리 보여준다. [한국 분야별 영상](http://localhost:3008/studio?view=topics&country=KR&topic=travel&list=verified&format=video)

**카테고리별 키워드**에서 국가·날짜·분야를 선택하면 해당 목록의 제목과 업로더 태그에서 확인한 표현을 최대 100개까지 볼 수 있다. 채널 수, 근거 영상 수, 제목 등장 편수 순으로 정렬하며 각 키워드를 펼치면 근거 영상 원본이 나온다. [카테고리별 키워드 열기](http://localhost:3008/studio?view=topics&country=KR&topic=gaming&list=keywords)

[분야별 순위](http://localhost:3008/?view=topics&country=KR&topic=gaming)에서는 게임, 음악, 여행·이벤트, 교육, 스포츠, 엔터테인먼트, 영화·애니메이션, 코미디, 뉴스·정치, 과학·기술, 자동차·교통, 반려동물·동물, 인물·브이로그, 생활 노하우·스타일, 음식·요리, 패션, 뷰티, 피트니스, 경제·비즈니스, 취미를 선택할 수 있다. 정기 수집기는 10개국의 20개 분야를 수집하고, 선택한 국가·날짜·형식에서 영상이나 키워드가 확인된 분야를 편성한다. 정기 수집과 실시간 조회 모두 같은 국가의 원본을 사용한다. 카테고리 버튼에는 선택한 형식에서 확인된 편수 또는 키워드 수가 표시된다. 수집 달력에서 한국 시간 기준 관측일을 고를 수 있다.

분야별 목록은 해당 국가의 공식 분야 차트를 먼저 확인하고, 같은 국가·한국 시간 수집일의 차트에서 근거가 있는 영상을 수집 순서대로 추가한다. 차트에 있는 장르 14개는 공식 차트·등록 장르·영상 공개 주제 중 두 근거가 일치해야 한다. 음식·패션·뷰티·피트니스·경제·취미는 영상 공개 주제와 해시태그를 뺀 제목 본문 양쪽에 근거가 있어야 한다. 각 행에 원래 순위와 해당 근거를 표시하고, 과거 주제를 보완한 경우 별도 확인 시각을 표시한다. 한 분야에서 ID를 한 번만 센다. 일반 영상은 근거와 조회수가 있는 서로 다른 상위 20편에 채널 10곳 이상, 한 채널 최대 5편인 완료 회차에서 발행한다. 쇼츠·형식 미확인·전체 보기에서는 수집 원자료에서 최대 100편을 표시한다. [YouTube 영상 주제 정의](https://developers.google.com/youtube/data/reference/rest/v3/videos#topicDetails.topicCategories)

한국·일본·인도·태국·인도네시아의 여행·교육과 위 6개 주제에는 최근 28일의 현지 채널 영상을 추가한다. 이 8개 분야는 검증된 후보를 합쳐 영상 전체 누적 조회수순으로 정렬하고 원래 차트 순위·검색 위치·업로드 위치를 따로 표시한다. 채널 등록 국가와 재생 제한을 확인한 뒤 제목을 영상·채널 주제, 등록 장르 또는 같은 채널의 다른 업로드와 대조한다. 업로드 이력은 최근 180일 이내 공개 업로드 목록에서 같은 영상과 중복 제목을 제외하고 다른 3편 이상과 표본의 절반 이상이 일치해야 인정한다. [YouTube 검색 지역](https://developers.google.com/youtube/data/reference/rest/v3/search/list#parameters) · [채널 등록 국가](https://developers.google.com/youtube/data/reference/rest/v3/channels#snippet.country)

여행은 현지어 관련성순 검색, 장르 제한 없는 조회수순 검색, 국가 차트에서 후보를 발견한다. 확인한 채널의 최근 28일 공개 업로드를 50개씩 읽고 등록 국가와 분야를 대조한다. ‘여행 채널 상위 20’은 현지 채널별 대표 한 편씩 최대 20채널을 보여준다. 영상 제목이나 설명 첫부분에서 여행기·목적지 정보·현지 행사 근거를 찾는다. 제목에 나오는 목적지는 여행 태그와도 대조한다. 제작비 공개나 유명인 휴가 반응 등 별개 주제는 보류한다. 화면에 선정 근거와 보류 편수를 표시하고, 확인된 방송사·항공사·여행사는 운영 주체를 표시한다. 한국은 빠니보틀·곽튜브·원지의하루의 업로드를 검색과 독립적으로 확인한다. [한국 여행 채널 순위](http://localhost:3008/studio?view=topics&country=KR&topic=travel&list=videos)

모든 분야의 **전날 대비 조회수 증가순**은 같은 국가에서 인접한 한국 날짜에 12~36시간 간격으로 관측한 동일 영상의 증가량을 24시간으로 환산한다. 비교한 편수와 실제 관측 구간·증가량을 함께 표시한다.

**국가별 하루 1,000편 수집 점검**은 매일 한국시간 00:10에 전날 10개국의 국가 근거가 있는 고유 영상 수와 목표 부족분을 갱신한다. 분야별 공개 기준 충족 수, 5개 집중 국가의 현지 여행 영상·채널 수, 전날 조회수를 비교할 수 있는 여행 대표 영상 수도 기록한다. 정기 기본 검색은 집중 국가 5곳에서 8개 분야와 여행 보완 검색을 포함해 하루 45회다. [공식 할당량](https://developers.google.com/youtube/data/determine_quota_cost)

스튜디오의 실시간 수집은 관측한 한국 날짜에 국가별 첫 정상 회차를 로컬에 최대 7일간 보관하며, 일부 분야 조회가 실패한 회차는 더 많은 분야를 확인한 회차로 갱신한다. 같은 날 수집한 검색 원본을 재사용한다. 수집 기록 화면에서는 날짜와 관측 시각을 기준으로 최신 회차를 선택한다. 구독 브리핑은 정기 수집 회차를 사용한다.

`npm run dashboard`로 서버를 시작하고 [로컬 대시보드](http://localhost:3008)를 연다. 정기 수집기는 국가 전체 인기 차트를 먼저 읽고, 1,000편 목표에 미달하면 같은 국가의 분야별 인기 차트를 순회한다. 영상 ID로 중복을 제거하며 국가별 최대 1,000편과 각 영상의 출처 차트·원래 순위를 저장한다. 제공된 차트를 모두 읽으면 실제 편수로 마친다. [YouTube 인기 차트 API](https://developers.google.com/youtube/data/reference/rest/v3/videos/list)

**수집 달력**은 수집 기록과 실시간 화면에서 모두 열 수 있다. 실제 관측일(한국 시간)을 선택하면 그날의 수집 기록으로 이동한다. 보관 중인 날짜마다 최근 예약 회차를 열고, 같은 예약 시각에는 분야 차트를 포함하는 회차를 우선한다. 같은 회차에서 누락된 국가는 빈 상태로 표시한다. 달력 옆 **?**에서 순위 출처와 실제 관측 시각을 확인할 수 있다. **실시간**에서는 선택한 국가의 전체 인기 차트를 최대 1,000편까지 조회한다. 화면이 보이는 동안 5분마다 갱신하며 30초 안에 겹치는 요청은 직전 결과를 재사용한다.

처음 연결할 때는 실시간 화면에서 YouTube Data API v3 키를 입력한다. 실제 조회가 성공하면 Windows에서는 현재 사용자 계정으로 암호화해 저장한다. 서버 환경 변수나 프로젝트 `.env.local`의 `YOUTUBE_API_KEY`도 지원한다. 실시간 조회 결과는 로컬 서버의 메모리에 보관하고 수집 기록은 Supabase에서 읽는다.

영상 목록과 상세 화면에는 저장된 YouTube 원본 태그와 제목에서 고른 핵심 키워드가 표시된다. 검색창에서 영상 제목, 채널명, 키워드를 찾을 수 있다. 검색과 페이지 이동은 집계된 순위를 유지한다. 영상 상세에는 전체·형식별 순위와 YouTube 원본 차트 순위가 함께 표시된다.

[국가별 추천 키워드](http://localhost:3008/studio?view=keywords&country=KR)는 선택한 국가와 조건의 영상에서 추천어를 최대 1,000개까지 뽑는다. 영상의 근거값은 제목과 태그에 모두 나오면 1, 제목만이면 0.8, 대표 태그만이면 0.45에 출처 차트 순위 가중치를 곱한 값이다. 순위 가중치는 1위에서 100위까지 1에서 0.5로 등간격으로 줄고 이후에는 50을 순위로 나눈다. Everycoll은 검색에서 제목의 역할이 더 크다는 YouTube 안내를 참고해 제목에 더 높은 가중치를 주었다. 구체적인 배점은 Everycoll에서 정했다. [YouTube의 태그 안내](https://support.google.com/youtube/answer/146402?hl=ko)

채널별로 가장 강한 한 편씩의 근거값을 더한 뒤, 채널 ID 미확인 영상 중 가장 강한 한 편의 근거값과 비교해 큰 쪽을 근거 합계로 쓴다. **추천 점수 = 100 × 근거 합계 ÷ (근거 합계 + 2)**. 출처 차트 1위에서 제목·태그가 모두 일치하는 채널 두 곳을 50점 기준으로 삼았다. 같은 강도의 여섯 곳이면 75점이고, 100점은 이론상 상한이다. 근거 카드에는 계산식에 대입한 값, 영상별 반영값, 원본 링크가 표시된다. 근거 영상이 가장 많은 채널을 제외해 남은 사례를 보거나 검색 조건과 관측 시각을 포함한 HTML 카드를 저장할 수 있다.

[채널별 제작 사례](http://localhost:3008/?view=cases&country=KR)에서 채널 주소, 핸들, 채널 ID 또는 채널명을 입력한다. 이름 검색은 후보 채널을 선택해 확정한다. 최근 공개 업로드 최대 12편에서 반복되는 제작 유형과 공개 구독자 규모를 확인하고, 선택한 국가 차트에서 해당 유형과 규모가 비슷한 다른 채널의 영상을 보여준다. 구독자 수 비공개·미제공 채널은 콘텐츠 유형으로 비교하며, 화면에 적용된 기준과 실제 사례 수를 표시한다.

각 제작 사례에는 기준 채널의 최근 영상 중 같은 분야가 몇 편인지와 확인된 구독자 구간이 표시된다. 같은 영상의 전날·당일 조회수를 12~36시간 간격으로 확인하면 두 관측 시각과 실제 변화량도 표시한다.

영상 옆 **후보 담기**를 누르면 홈과 차트 스튜디오의 **후보함**에서 기획 메모를 저장하고 **촬영에 사용**을 표시할 수 있다. 로그인하면 같은 계정의 다른 기기에서도 이어서 볼 수 있다. 비회원 후보는 브라우저에 보관되며 로그인 후 **이 브라우저의 후보 가져오기**를 누르면 계정에 없는 후보와 메모를 복사한다. 공개 영상 제목을 다시 확인할 때는 영상 ID만 요청한다.

[수집 키워드](http://localhost:3008/?view=keywords&list=collected&mode=archive&country=KR)는 국가별로 중복을 제거한 제목 표현과 업로더 태그를 최대 1,000개 보여준다. 여러 채널 및 영상에서 관측된 표현을 우선하고, 한 영상의 태그에만 등장한 후보는 근거 카드에 출처를 표시한다. 국가별 차트가 제공하는 영상 수와 그 영상에서 수집하는 키워드 수는 화면에서 각각 확인할 수 있다.

**키워드 분석 → 내 키워드 평가**는 입력한 표현으로 선택한 국가에서 볼 수 있는 YouTube 영상을 관련성순 최대 50편 검색한다. **영상 게시일**을 선택하면 수집 기록 유무와 관계없이 한국 시간으로 그날 게시된 영상만 평가한다. 날짜를 해제하면 차트의 게시 기간과 수집일 마감 기준을 다시 적용한다. 누적 조회수·구독자·카테고리 필터는 두 경우 모두 적용한다. 조회수·좋아요·댓글은 통계 조회 시점의 누적값이며 같은 검색 표본은 최대 10분간 재사용한다. 제목 옆 **?**에서 사용한 표본 수, 계산식, 중앙값에 해당하는 실제 영상과 원본 통계 출처를 확인할 수 있다. [YouTube 영상 검색](https://developers.google.com/youtube/data/reference/rest/v3/search/list) · [영상 통계 조회](https://developers.google.com/youtube/data/reference/rest/v3/videos/list)

점수에는 영상별 누적 조회수(60점), 게시 후 일평균 조회수(30점), 반응률(10점)의 중앙값을 사용한다. 일평균은 현재 누적 조회수를 게시 이후 경과 일수(최소 1일)로 나눈 값이고, 반응률은 조회수가 양수이고 좋아요와 댓글이 모두 공개된 영상에서 두 반응 수의 합을 조회수로 나눈 백분율이다. 항목 점수는 배점 × 중앙값 ÷ (중앙값 + 기준값)이며 기준값은 각각 10만 회, 하루 1,000회, 3%다. 공개된 값이 있는 항목의 배점 합을 기준으로 총점을 100점 만점으로 환산하고 소수 첫째 자리로 반올림한다. 공개 조회수가 있는 영상이 없으면 평가를 보류한다.

카테고리 분포는 해당 국가에서 수집한 영상 한 편을 하나의 대표 카테고리에 포함해 계산한다. 영상을 열면 분류 근거와 해당 영상의 출처 차트 순위를 볼 수 있다. 분야를 선택하면 해당 국가·분야의 서로 다른 두 영상 이상에서 나온 키워드를 빈도순으로 최대 세 개 표시한다. [YouTube 원본 카테고리 필드](https://developers.google.com/youtube/data/reference/rest/v3/videos#snippet.categoryId)

**분석 필터**에서 채널 구독자 수, 영상 조회수, 게시 기간, 카테고리를 함께 선택할 수 있다. 영상 목록은 조건을 모두 충족한 영상끼리 조회수 순위를 다시 매기고, 추천 키워드는 그 영상의 제목과 태그로 점수와 순위를 다시 계산한다. 조회수와 게시 기간은 선택한 차트의 관측 시각을 기준으로 한다. 구독자 수는 채널 정보를 따로 조회한 시각의 공개 수치이며, 서버는 채널별 결과를 24시간 동안 재사용한다. 비공개이거나 수치가 없는 채널은 별도로 선택할 수 있다. [YouTube 구독자 수 기준](https://developers.google.com/youtube/data/reference/rest/v3/channels#statistics.subscriberCount)

Windows에서 [데이터 갱신 스크립트](dashboard/refresh.ps1)는 기존에 등록한 사용자 암호화 Supabase 토큰으로 읽기 전용 조회를 수행한다. 서버는 로컬 접속만 허용하며 조회 결과를 `dashboard/data/`에 보관한다. 저장본이 오래되면 접속 시 다시 조회한다.

## Vercel 대시보드 배포

Vercel에서 GitHub 저장소 루트를 연결하고 운영 브랜치를 `main`으로 지정한다. `npm run build`가 정적 화면과 에셋을 `dist/`에 생성한다. 홈은 `/`, 차트는 `/studio`, 수집일 목록은 `/api/rankings/dates`에서 확인한다. 국가 차트와 분야 기록은 Vercel의 Node.js 함수가 Supabase에서 읽는다. 매일 한국시간 09시 수집과 한국·미국 확장 차트 수집은 Hostinger 타이머가 실행한다.

1. Supabase 마이그레이션을 적용한 뒤 [대시보드 역할 SQL](deploy/vercel/dashboard-role.sql)을 한 번 실행하고 `psql`의 `\password everycoll_dashboard`로 비밀번호를 설정한다.
2. Vercel 프로젝트의 Production 환경 변수 `EVERYCOLL_DASHBOARD_DATABASE_URL`에 해당 역할의 TLS PostgreSQL 풀러 연결 문자열을 등록한다. Supabase 인증 기관이 필요하면 `EVERYCOLL_DATABASE_CA`에 프로젝트에서 받은 루트 인증서의 PEM 본문을 넣는다. 이 역할은 공개 승인을 받은 차트와 수집 집계를 조회하고 계정·구독용 함수를 호출한다. 기존 비공개 저장소 계정을 사용할 때는 `EVERYCOLL_BRIEFING_DATABASE_URL`과 `EVERYCOLL_ACCOUNT_DATABASE_URL`을 각각 지정할 수 있다.
3. 실시간 YouTube 조회를 운영할 경우 Vercel의 서버 환경 변수 `YOUTUBE_API_KEY`를 등록한다. 환경 변수 변경은 다음 배포부터 적용된다.

수집일 달력에는 `dashboard_allowed=true`인 미만료 국가 차트의 한국 날짜가 표시된다. 수집기의 `EVERYCOLL_DISPLAY_SOURCES` 기본값은 `most_popular`이며 새로 수집한 YouTube 국가·분야 차트는 웹에 공개된다. 기존 Hostinger 설정에 빈 값이 있으면 공개할 소스 목록에 `most_popular`를 추가한다. 이미 수집한 회차는 저장된 공개 설정을 따른다.

## 수집기 실행과 Hostinger 예약

Node.js 22 이상에서 `npm ci`, `npm run plan`, `npm test` 순서로 설정 계획과 저장 테스트를 확인할 수 있다. 실수집은 `node --env-file=.env.local worker/cli.mjs run`이고, 사전 점검은 끝의 `run`을 `check`로 바꾼다. 설정 예시는 [.env.example](.env.example)에 있다.

수집기는 X 지역 트렌드, TikTok 7일 인기 해시태그, YouTube 국가별 인기 영상, Threads 국가 트렌드를 지원한다. Threads 검색어와 소유자 게시물 ID를 설정하면 해당 조회도 수행한다. 아래 표에는 이후 연동할 수 있는 상세 API의 활용안도 포함한다. 서버에는 한 번 실행하고 종료하는 수집 명령을 예약한다. [Hostinger 업로드·첫 실행·예약 가이드](docs/hostinger.md)

## 플랫폼별 수집 및 활용

| 출처와 접근 조건 | 보관을 검토할 데이터 | 활용 |
|---|---|---|
| X 지역 트렌드 · 앱 토큰 | 지원 지역의 WOEID와 국가 코드, 트렌드 원문, 응답 순서, 제공된 경우 최근 24시간 게시물 수. 트렌드 응답에 없는 게시물·작성자 ID는 관련 게시물을 별도로 조회해 연결한다. | 같은 지역·시각의 트렌드 목록, 전날 대비 진입 및 순위 변화, 키워드별 관련 원문. [지역별 트렌드](https://docs.x.com/x-api/trends/trends-by-woeid/introduction) |
| X 게시물·사용자·미디어 · 필드별 권한 | 게시물·작성자·대화·참조 게시물 ID, 작성 시각, 본문, 언어, 해시태그·멘션·링크, 미디어 키와 정보, 반환된 계정 정보. 공개 지표에는 노출, 좋아요, 답글, 재게시, 인용, 북마크 등이 있다. 소유자용 클릭·성과 지표에는 별도 권한과 조회 기간이 적용된다. | 관련 대화와 인용 관계, 게시물 상세, 같은 게시물의 관측 시점별 지표. 게시물 노출과 동영상 재생은 각각의 원래 단위로 표시한다. [X 필드 사전](https://docs.x.com/x-api/fundamentals/data-dictionary) · [지표 정의](https://docs.x.com/x-api/fundamentals/metrics) |
| TikTok Discovery · 승인된 광고주 ID와 토큰 | 국가, 조회 기간, 카테고리, 해시태그 ID·이름, 제공된 순위와 상세 통계. 연관 영상 조회에서 영상 ID·공유 URL·임베드 URL을 연결한다. | 국가별 해시태그 차트, 기간별 관심 주제, 대표 영상. 7일 해시태그 조회수에는 국가와 7일 집계 기간을 함께 표시한다. [인기 해시태그](https://business-api.tiktok.com/portal/docs/get-popular-hashtags/v1.3) · [연관 영상](https://business-api.tiktok.com/portal/docs/get-trending-videos-related-to-hashtags/v1.3) |
| TikTok Display · 이용자가 승인한 계정과 권한 | 해당 계정의 허용된 프로필 ID와 영상 ID, 제목·설명, 생성 시각, 길이·해상도·커버·공유 URL, 영상별 조회·좋아요·댓글·공유 수. | 승인 계정 전용 영상 성과 화면. Discovery에서 연결한 타인 영상에는 해당 API가 실제로 반환한 필드를 사용한다. [영상 조회 권한](https://developers.tiktok.com/docs/en/tiktok-api-v2-video-query) · [영상 필드](https://developers.tiktok.com/docs/en/tiktok-api-v2-video-object) |
| YouTube Data API · 공개 API 키 | 국가 차트의 응답 순서, 영상 ID·채널 ID, 제목·설명·게시 시각·태그·카테고리·썸네일, 길이, 공개 상태 및 제공되는 영상 전체 조회·좋아요·댓글 수. | 음악·영화·게임 분야 국가별 인기 영상과 원본 링크. 같은 영상이 한국과 미국 차트에 함께 등장해도 누적 조회수는 한 영상의 값이다. [영상 조회](https://developers.google.com/youtube/data/reference/rest/v3/videos/list) · [영상 필드](https://developers.google.com/youtube/data/reference/rest/v3/videos) · [차트 범위 변경](https://developers.google.com/youtube/data/revision_history#july-10-2025) |
| Threads 국가 트렌드 · 앱 토큰 | `/trending_topics`는 미국·일본의 `trend_id`, 제목, 목록 순서를 반환한다. 설명은 미국에서 제공된다. 목록은 기본 접근으로 조회할 수 있고, `/{trend_id}/posts`로 관련 게시물을 가져오려면 고급 접근 승인이 필요하다. | 미국·일본 주제 상세와 원문 확인. 한국은 현재 미지원 상태로 기록한다. Meta는 트렌딩 데이터의 전송·변경을 제한하므로 화면 이용 조건을 확인한 수집 건에만 표시 권한을 설정한다. [Meta 트렌딩 토픽](https://developers.facebook.com/documentation/threads/trending-topics) |
| Threads 키워드·태그 검색 · 사용자 토큰 | `threads_basic`과 `threads_keyword_search`를 사용한다. 권한 승인 후 공개 게시물의 ID, 사용자명, 본문, 게시 시각, 원문 링크, 미디어 유형, 답글·인용 여부 등 반환 필드를 확보한다. 미디어 상세의 `owner` ID는 소유한 최상위 게시물에서 제공된다. | 특정 화제와 연관된 게시물 탐색. 검색 결과의 국가 값은 비워 둔다. [검색과 권한](https://developers.facebook.com/documentation/threads/keyword-search) · [게시물 필드](https://developers.facebook.com/documentation/threads/retrieve-and-discover-posts/retrieve-posts) |
| Threads 소유자 인사이트 · `threads_manage_insights` | 승인 계정의 게시물별 조회·좋아요·답글·재게시·인용·공유 수. 프로필 인사이트에는 제공 조건에 따라 조회, 링크 클릭, 팔로워 수와 집계 분포 등이 있다. | 소유자 전용 성과 추이. 공개 검색에서 빠진 조회수는 미제공으로 두고, API가 실제로 반환한 0건은 숫자 0으로 저장한다. [Meta 인사이트](https://developers.facebook.com/documentation/threads/insights) |

YouTube Analytics에서 제공하는 검색어는 권한을 받은 채널·영상의 유입 검색어다. YouTube 공개 API의 제목·조회수를 이용한 자체 인기 키워드 산출과 장기 통계 보관은 파생 데이터·보관 정책의 적용을 받는다. 기본 설계는 공개 영상 관측값에 최대 30일을 부여한다. 제목 등 메타데이터는 갱신 또는 삭제하고, 갱신한 현재 값은 새 관측으로 취급한다. [유입 검색어 예시](https://developers.google.com/youtube/analytics/sample-requests) · [보관 정책](https://developers.google.com/youtube/terms/developer-policies) · [추가 승인 범위](https://developers.google.com/youtube/terms/derived-metrics-policy)

## 데이터 모델

모든 테이블은 전용 PostgreSQL 스키마 `everycoll`에 있다. 수집 회차 한 건 아래에서 원본 페이지, 정규화한 항목, 관계, 지표, 설명을 함께 찾을 수 있다.

| 테이블 | 저장 단위와 쓰임 |
|---|---|
| `collection_runs` | 데이터 종류(`live`·`test`), SNS·소스·API 버전, 권한·검색 범위, 국가·집계 기간·요청 조건, 예정 시각·실제 관측 시각, 성공·실패·미지원, 만료 시각, 대시보드 표시 허용 여부. 같은 조건의 같은 회차는 한 건만 허용한다. |
| `api_responses` | 회차별 엔드포인트와 응답 페이지, 수신 시각, HTTP 상태, 저장이 허용된 응답 JSON. 중첩 객체와 배열, 미정규화 필드도 보관할 수 있다. 수집기는 인증 헤더, 토큰, 비밀값을 담은 URL을 저장 대상에서 제외한다. |
| `items` | 관측한 주제·태그·영상·게시물·프로필·답글·미디어·트랙 등의 식별자와 메타데이터. 원본 ID는 문자열로 보존한다. `external_id`가 없는 X 트렌드도 내부 `item_key`로 연결 가능하다. 원문 순위와 응답 순서에는 각각 `provider_rank`, `response_order`를 쓴다. |
| `item_links` | 한 회차 내 주제와 관련 게시물, 해시태그와 영상, 게시물과 작성자, 인용·답글 등 다대다 관계. 회차를 넘는 동일 대상은 플랫폼·종류·원본 ID로 조회한다. |
| `metrics` | 항목별 원래 지표명, 숫자, 단위, 적용 범위, 집계 기간·시작·종료, 세부 집계 조건. 예를 들어 TikTok 태그 7일 지역 조회수와 YouTube 영상 전체 누적 조회수를 구별한다. 누락된 지표에는 행을 만들지 않는다. |
| `explanations` | 언어별 설명, 편집 카테고리, 근거 상태와 출처 URL·제목 등. `sourced`에는 설명과 근거 URL이 필요하다. 배경을 확인하지 못한 경우 `unverified`를 사용한다. |

플랫폼이 새 필드를 추가하면 저장이 허용된 응답을 `api_responses.payload`에서 확인하고 필요한 값만 `items.attributes` 또는 `metrics`로 옮길 수 있다. 미디어는 반환된 ID·링크·메타데이터를 우선 대상으로 삼는다. 계정 권한이 필요한 응답은 별도 회차에 넣고, `scope_key`에는 해당 권한을 철회했을 때 자료를 찾을 수 있는 내부 식별자를 쓴다.

## 지표와 화면 운영안

1. **오늘의 순위.** 날짜·국가·SNS를 선택하면 해당 소스의 순서, 관측 시각, 집계 기간을 보여준다. 전날 같은 조건의 수집이 성공했고 목록 범위가 같을 때 순위 변화를 계산한다. 미수집·미지원·순위권 밖을 서로 다른 상태로 표시한다.
2. **키워드 상세.** 원문 표기, 대표 콘텐츠와 링크, 출처가 있는 한국어 설명, 같은 소스의 출현 이력을 보여준다. 동명 키워드나 서로 다른 플랫폼의 계정은 이름만으로 합치지 않는다.
3. **카테고리·성과.** 원래 카테고리와 편집 분류를 구별한다. 허용된 소스에서는 카테고리별 진입 항목 수와 추이를 보고, 권한이 있는 사용자는 자기 콘텐츠의 지표 변화를 볼 수 있다. 플랫폼 간에는 각 출처의 지표 정의·기간을 표시한다.
4. **수집 운영.** 국가·소스·검색 또는 계정 범위별로 회차를 만들고, 응답과 항목을 같은 트랜잭션으로 저장한 뒤 성공 상태를 기록하는 방식으로 계획한다. 지연 시 실제 관측 시각을 남긴다. 라이브 수집 시작 전 플랫폼별 권한, 호출 한도, 비용, 보관·표시 가능 기간을 확인한다.

`live_rankings`는 성공한 실수집 건 중 만료되지 않았고 공개 표시가 허용된 순위만 읽는 서버용 뷰다. 6개 테이블에 RLS를 켜고 브라우저 역할의 스키마 접근을 차단했다. `dashboard_allowed`의 기본값은 `false`다. 소유자 데이터에는 이 값을 켤 수 없다. 수집기는 중복 실행 잠금을 잡은 다음, `purge_expired_runs()`로 만료된 원본·항목·지표·근거를 함께 정리한다. 각 회차는 하나의 트랜잭션으로 내용을 저장한다.

## Supabase에서 테스트 확인

대상은 프로젝트 `woajelcxewisysfugeie`다. Table Editor에서 스키마 `everycoll`을 선택하면 된다. 보관 예시는 전부 합성 데이터이며 `dataset = 'test'`다. 예시의 한국시간 오전 9시는 테스트 기준 시각이다. [Table Editor](https://supabase.com/dashboard/project/woajelcxewisysfugeie/editor)

| 테스트 회차 | 응답 페이지 | 항목 | 관계 | 지표 | 설명 |
|---:|---:|---:|---:|---:|---:|
| 8 | 10 | 12 | 5 | 14 | 3 |

미국 Threads 트렌드 ID를 보존하고, 한국 Threads 국가 트렌드는 항목 없이 `unsupported`로 기록했다. 같은 Threads 게시물을 공개 검색·소유자 인사이트에서 각각 관측한 예시에서는 공개 조회수가 비어 있고, 소유자 조회수는 4,321, 인용은 0이다. 한국·미국 YouTube 차트에 등장한 같은 영상의 누적 조회수는 각 관측에서 12,500이다.

| 파일 | 역할 |
|---|---|
| [기본 마이그레이션](supabase/migrations/20261127083635_everycoll_trends.sql) | 6개 테이블, 외래 키, 인덱스, RLS, 순위 뷰, 만료 정리 함수 |
| [표시 권한 마이그레이션](supabase/migrations/20261127084425_everycoll_display_scope.sql) | 소스의 공개 표시 허용 여부와 순위 뷰 필터 |
| [테스트 INSERT](supabase/tests/seed.sql) | 고정 식별자를 사용하는 예시 데이터. 동일 파일을 재실행해도 건수가 유지된다. |
| [결과 검증](supabase/tests/verify.sql) | 수량·ID 정밀도·미지원 국가·권한별 지표·표시 격리를 확인한다. 성공하면 `passed = true`를 반환한다. |
| [제약 검증](supabase/tests/constraints.sql) | 권한·국가·보관 기한·설명 근거 제약과 연쇄 삭제를 점검한다. 이 테스트가 생성한 임시 관측만 정리한다. |

아래는 Table Editor에서 보기 어려운 ‘같은 게시물의 권한별 조회수’를 확인하는 SQL이다.

```sql
select r.source, r.access_scope, i.external_id, i.author_handle, m.value as views
from everycoll.collection_runs r
join everycoll.items i on i.run_id = r.id
left join everycoll.metrics m on m.run_id = i.run_id
    and m.item_key = i.item_key and m.metric_name = 'views'
where r.dataset = 'test' and r.platform = 'threads'
  and i.external_id = '18900000000000001'
order by r.source;
```
