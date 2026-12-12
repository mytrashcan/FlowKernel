# FlowKernel v0.2 설계

브라우저 → Spring MVC → PostgreSQL job_run ← Dispatcher → Go 프로세스

## ADR 001 · 고정된 작업만 실행

서버는 127.0.0.1에서 동작한다. 워커 경로는 FLOWKERNEL_WORKER로 주입한다. 작업명은 job 테이블에 등록된 값으로 제한하고 셸을 거치지 않는다. 워커가 한 줄만 출력하므로 종료 뒤 최대 4096바이트를 읽는다. 일반 빌드 명령으로 확장하기 전에 실시간 스트림 소비, 프로세스 트리 종료와 자원 격리가 필요하다.

## ADR 002 · PostgreSQL 대기열

Flyway가 작업 정의(job)와 실행 이력(job_run)을 관리한다. API는 저장 직후 202를 반환한다. 디스패처는 실행을 마치고 250ms 뒤 다음 선점을 시도한다. 단일 UPDATE 안에서 id 순으로 FOR UPDATE SKIP LOCKED를 적용해 여러 소비자가 같은 행을 선점하지 않도록 한다. 별도 프로세스가 실행되는 동안 트랜잭션을 유지하지 않는다.

대기 취소는 QUEUED 조건을 만족하는 행만 변경한다. 워커 실행 제한은 1.5초다. 15초 간격으로 시작 후 1분이 지난 RUNNING을 INTERRUPTED로 분류한다. 이전 실행의 부작용을 확인할 수 없으므로 자동으로 재시도하지 않는다. 장시간 작업을 도입할 때는 이 기준을 임대 갱신 방식으로 교체해야 한다. 현재 단일 디스패처이며 정확히 한 번 실행을 보장하지 않는다.

## 검증 범위

Go 단위 테스트와 실제 PostgreSQL 기반 통합 테스트에서 작업 선택, 대기 취소, 동시 선점, 중단 처리 및 실행 결과를 확인한다. 로컬 HTTP 검증에서는 slow, inventory, success 등록 후 마지막 요청을 취소하여 TIMED_OUT, SUCCEEDED, CANCELLED를 확인했다.

목표 환경은 OCI Ampere A1 2 OCPU, 12GB RAM이다. ARM64 실기 검증과 인증 도입 전까지 외부에 공개하지 않는다.
