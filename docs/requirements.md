# v0.3 API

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
