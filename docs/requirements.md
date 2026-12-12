# v0.2 API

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
