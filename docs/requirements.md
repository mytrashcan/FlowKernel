# v0.8 API

모든 경로는 로컬 서버 기준이다. v0.1의 동기식 /api/demo 경로는 제거했다.

| 요청 | 응답 |
|---|---|
| POST /api/runs?job=inventory | 202와 새 실행의 id. 미등록 작업명은 400 |
| GET /api/runs | id 내림차순 최근 100건 |
| GET /api/runs/{id} | 실행 상세. 존재하지 않으면 404 |
| POST /api/runs/{id}/cancel | 대기 중이면 204. 취소할 수 없으면 409 |

inventory는 운영체제, CPU 아키텍처, 논리 CPU 수와 Go 버전을 수집한다. success, failure, slow는 각각 정상 처리, 오류, 제한 시간 초과를 재현하는 샘플이다.

작업은 QUEUED에서 RUNNING으로 이동한다. 대기 중에는 CANCELLED로 전환할 수 있다. 실행 후에는 SUCCEEDED, FAILED, TIMED_OUT, INTERRUPTED 중 하나로 종료한다.

조회 결과에는 id, job, status, created_at, started_at, finished_at, elapsed_ms, exit_code, output이 포함된다. 시작 또는 종료 전에는 해당 시각이 null이다. 정상 종료 코드를 얻지 못한 경우 exit_code는 null이다.

## 예약과 재시도

즉시 등록과 예약 생성 모두 priority(0 낮음, 1 보통, 2 높음) 및 retries(0~3)를 받는다. 기본값은 보통과 재시도 없음이다.

| 요청 | 결과 |
|---|---|
| POST /api/schedules | job, cron 쿼리 파라미터를 받아 201과 예약 id 반환 |
| GET /api/schedules | 삭제되지 않은 예약과 다음 실행 시각 |
| POST /api/schedules/{id}/pause | 다음 실행을 비우고 204 반환 |
| POST /api/schedules/{id}/resume | 현재 시각 이후의 다음 실행을 계산하고 204 반환 |
| POST /api/schedules/{id}/remove | 예약을 보관 처리하고 204 반환. 기존 실행 기록과 대기 건은 유지 |

Cron은 Asia/Seoul 기준 초·분·시·일·월·요일 순이다. 예를 들어 매일 오전 9시는 0 0 9 * * * 이다. 쿼리 문자열로 보낼 때는 URL 인코딩한다.

실행 조회 결과의 attempt는 최초 1부터 시작한다. retry_of는 바로 이전 실행 ID이고 available_at은 선점이 가능한 최초 시각이다. schedule_id는 예약 ID이며 최초 예약 실행의 scheduled_at은 해당 예약 시각이다.

## 워커

GET /api/workers는 name, platform, last_seen, online, active_id를 반환한다. 최근 6초 동안 통신이 없으면 오프라인이다. 실행 목록과 상세의 worker_name은 담당 워커 이름이다. 임대 토큰은 HTTP API에서 제공하지 않는다.

서버의 gRPC 계약은 server/src/main/proto/worker.proto에 정의한다. Go 워커가 Poll로 실행을 요청하고 Heartbeat로 임대를 연장한 뒤 Complete로 결과를 보고한다. 세 요청에 모두 실행 시 생성한 공유 토큰이 필요하다. 개발 서버는 로컬 루프백 9797 포트에서만 gRPC를 제공한다. TLS가 없으므로 외부 네트워크에 노출하지 않는다.

## 파이프라인 API

| 요청 | 반환값 |
|---|---|
| POST /api/pipelines/validate | 검증 결과와 위상 정렬한 단계 목록. 실행 이력은 생성하지 않는다. |
| POST /api/pipelines | 202와 신규 파이프라인 ID. 유효하지 않은 정의는 400과 오류 메시지 |
| GET /api/pipelines | 최근 파이프라인 50건 |
| GET /api/pipelines/{id} | YAML 원문과 단계별 전체 시도 목록. 없는 ID는 404 |

POST 본문은 text/plain;charset=UTF-8 형식의 YAML이다. name은 최대 80자, steps는 1~32개의 단계로 구성한다. 단계 ID는 영문자로 시작하며 영문, 숫자, 밑줄, 하이픈을 최대 40자까지 허용한다. job은 등록된 작업명이다. needs는 선행 ID 목록이며 생략하면 즉시 실행 대상이다. 선택 항목 priority와 retries는 개별 작업과 같은 범위를 사용한다. 알 수 없는 설정, 중복 키, 순환 의존성, 없는 선행 단계는 거절한다. 실행 정의에는 비밀값을 넣지 않는다.

~~~powershell
$base = 'http://127.0.0.1:8787/api'
$session = Invoke-RestMethod "$base/session" -SessionVariable web
$login = @{username='admin'; password=(Get-Content .data/admin-password.txt -Raw).Trim()}
Invoke-RestMethod "$base/login" -WebSession $web -Method Post -Body $login -Headers @{'X-CSRF-TOKEN'=$session.csrf}
$session = Invoke-RestMethod "$base/session" -WebSession $web
$headers = @{'X-CSRF-TOKEN'=$session.csrf}
$yaml = Get-Content examples/parallel.yaml -Raw
$uri = 'http://127.0.0.1:8787/api/pipelines'
$result = Invoke-RestMethod $uri -WebSession $web -Headers $headers -Method Post -ContentType 'text/plain;charset=UTF-8' -Body $yaml
Invoke-RestMethod "$uri/$($result.id)" -WebSession $web
~~~

## 저장소별 빌드

| 요청 | 동작 |
|---|---|
| GET /api/builds/sources | 등록된 ID, 브랜치, 프로젝트 경로와 승인 이미지 목록. 원격 주소와 로컬 경로는 제외 |
| GET /api/builds/source?source=upstream | 지정한 브랜치의 커밋 해시 조회. 생략하면 로컬 flowkernel 사용 |
| POST /api/builds | JSON의 source와 revision을 검증하고 202와 실행 ID 반환. source 기본값은 flowkernel. 미등록 404, 커밋 변경 409, 동기화 중 429, Git 오류 503 |
| GET /api/builds?source=upstream | 해당 저장소의 최근 50건과 브랜치, 모듈, 커밋, 워커, 이미지, 결과물 이름, 상태, 크기, SHA-256. 필터 생략 시 전체 최근 50건 |
| GET /api/builds/{id}/steps | 버전 2 단계별 id, name, needs, status, elapsedMs. 스냅샷이 없으면 빈 배열, 알 수 없는 실행은 404 |
| GET /api/builds/{id}/events | SSE chunk 이벤트는 Base64 바이트, ID는 로그 오프셋. end 이벤트는 최종 상태 |
| GET /api/builds/{id}/artifact | 성공한 결과만 다운로드. 테스트 전용 실행은 404, 기록된 파일이 소실되면 410, 해시가 다르면 409 |
| POST /api/builds/github | GitHub push 서명과 저장소, 브랜치, 커밋을 검증하고 전달 ID별로 한 번 등록 |

GitHub 수신은 기본적으로 꺼져 있다. FLOWKERNEL_GITHUB_REPO에 owner/repository, FLOWKERNEL_WEBHOOK_SECRET에 32자 이상의 비밀값을 설정하면 서명 검증을 활성화한다. 이 웹훅은 기본 flowkernel 전용이며 추가 저장소의 자동 체크아웃은 콘솔·API 빌드 요청에만 적용된다. 해당 커밋이 로컬 main과 일치해야 하며 서버는 루프백에서만 수신한다.

## 세션과 운영 계정

GET /api/session에서 username, role, csrf를 읽는다. 로그인 전에도 쿠키를 유지하며 POST /api/login에 username과 password를 폼으로 보내고 X-CSRF-TOKEN 헤더에 csrf를 넣는다. 로그인 후 GET /api/session에서 새 토큰을 받고 이후 변경 요청에 사용한다. POST /api/logout은 세션을 종료한다. GitHub 수신 경로는 별도 HMAC 인증을 적용한다.

| 요청 | 동작 |
|---|---|
| GET /api/admin/users | 비밀번호를 제외한 계정 목록 |
| POST /api/admin/users | username, password, role을 입력해 계정 생성 |
| POST /api/admin/users/{username} | role 및 enabled를 함께 지정해 수정 |
| GET /api/admin/projects | 프로젝트별 username, source, role 목록 |
| POST /api/admin/projects/{source}/{username} | role에 VIEWER, OPERATOR 또는 NONE을 지정해 부여 또는 회수 |
| GET /api/admin/secrets | source_id, name, updated_at 목록 |
| POST /api/admin/secrets/{source}/{name} | value 필드에 새 값을 보내 등록 또는 교체 |
| POST /api/admin/secrets/{source}/{name}/remove | 이름으로 삭제 |
| GET /api/admin/audit | 최근 100건. actor 쿼리로 계정 필터링 가능 |

계정명은 영문 소문자로 시작하는 3~32자이며 영문 소문자, 숫자, 밑줄과 하이픈만 허용한다. anonymous와 github는 감사 로그용 예약어다. 비밀번호는 12자 이상이고 UTF-8 기준 최대 72바이트다.

계정의 전역 역할이 ADMIN이면 모든 저장소에 접근할 수 있다. 기존 계정을 포함해 그 외 사용자는 내장 저장소도 프로젝트 권한이 있어야 한다. 권한이 없는 저장소와 실행은 목록에서 숨기며 직접 조회하면 404를 반환한다. 조회 전용 사용자의 실행 및 취소 요청은 403으로 거절한다. 계정 역할이 VIEWER인 사용자에게 프로젝트 OPERATOR를 부여하면 409를 반환한다. 권한 변경 후 다시 로그인한다.

시크릿 이름은 FK_ 다음에 영문 대문자로 시작하는 1~48자의 대문자, 숫자, 밑줄을 사용한다. 값은 공백만 있는 문자열을 제외한 인쇄 가능 ASCII 8~4096자다. 형식 2의 각 단계가 secrets 배열로 요청한다. 빌드당 고유 이름은 최대 16개다. 마스터 키가 없으면 저장 요청에 503을 반환한다. 호스트 빌드용 저장소에는 등록할 수 없다.

## 빌드 파일 보존

관리자 전용 경로는 /api/admin/retention/{source}이다. 모든 POST 요청은 세션과 CSRF 토큰을 요구한다.

| 요청 | 동작 |
| --- | --- |
| GET | logDays, artifactDays, keepLast, enabled, generation 반환 |
| POST /preview | 수정한 정책을 받아 최대 100건의 items, bytes, more, token 반환 |
| POST /save | policy와 미리보기 token을 받고 정책을 저장한 뒤 새 generation 반환 |
| POST /run | 현재 저장된 정책의 미리보기 token을 받아 즉시 정리하고 runs, pending, deletedBytes 반환 |

보존일은 0~3650일이며 0은 무기한이다. 최근 보호 건수는 1~1000이다. 로그와 산출물이 모두 무기한이면 자동 정리를 켤 수 없다. 검증 오류는 400, 저장소 미등록은 404, 정책 버전이나 대상 변경은 409다. 미리보기는 파일을 변경하지 않는다. 자동 정리를 켜면 향후 조건에 맞는 파일도 삭제된다.

빌드 목록은 log_expired_at과 artifact_expired_at을 제공한다. 만료된 로그의 events 요청과 만료된 산출물 요청은 410으로 응답한다. 해당 프로젝트 접근 권한이 없으면 만료 여부와 관계없이 404다. 자동 실행 기록은 관리자 감사 로그에서 system:retention으로 필터링한다.

## 운영 지표

GET /api/operations는 로그인한 모든 역할에 허용된다. recordedAt은 수집 시각이며 queue는 즉시 실행 가능, 재시도 대기, 선행 대기, 실행 중, 최장 대기 초를 담는다. workers는 등록 및 온라인 수, hour는 종료한 시도와 P95 지연 시간(ms), buckets는 오래된 순으로 정렬한 5분 구간 12개다.

GET /actuator/prometheus는 전용 Bearer 토큰을 요구한다. 로컬 개발 실행 시 .data/metrics-token에 난수를 생성한다. 콘솔 세션만으로 수집하거나 일반 워커에 토큰을 전달하지 않는다.

## 관리자 저장소 API

GET /api/admin/sources는 콘솔에서 등록한 저장소, 허용 호스트와 암호화 가능 여부를 반환한다. 각 항목의 authenticated는 인증 정보 저장 여부다. POST 요청은 관리자 세션과 CSRF 토큰이 필요하다.

- POST /api/admin/sources에 source 객체(id, origin, branch, module, image)를 전달한다. 비공개 저장소는 최상위에 username과 token을 함께 보낸다. 브랜치 확인에 성공하면 201과 프로젝트 ID, 커밋을 반환한다.
- POST /api/admin/sources/{id}/{action}에 현재 generation을 보낸다. check는 연결을 검사하고 pause는 신규 실행을 막는다. resume은 연결 확인 후 재개한다. rotate는 새 username과 token을 검증한 뒤 교체한다. forget은 저장한 인증 정보를 지우고 일시중지한다.
- 허용되지 않은 호스트는 403, ID 중복과 버전 충돌은 409, 일시중지한 프로젝트의 일반 커밋 조회와 신규 빌드는 423이다. 대기 중인 작업과 과거 이력은 유지한다.
