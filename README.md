# FlowKernel

PostgreSQL에 작업 요청을 저장하고 Go 워커로 병렬 실행하는 로컬 작업 관리 시스템. Spring Boot 4.2와 Java 25를 사용한다.

## v0.6 기능

- 로컬 main의 Go 워커 테스트와 Linux ARM64 빌드, 실시간 로그 및 SHA-256 검증 다운로드
- YAML 기반 DAG 실행, 의존 관계 그래프, 단계별 재시도와 실패 격리
- gRPC와 Protobuf 기반 독립 Go 워커 두 개, 임대 갱신과 로컬 프로세스 자동 복구
- React와 TypeScript로 만든 운영 콘솔, 서울 시간 기준 Cron 예약, 일시 정지와 재개
- 우선순위 3단계와 최대 3회의 지수 백오프 재시도
- 작업 등록과 대기 취소, 상태 필터, 최근 100건의 실행 이력과 출력 조회
- 시스템 정보 수집 및 정상·오류·시간 초과 샘플 작업
- DB에서 실행 대상을 원자적으로 선점하고 오래된 실행을 중단 상태로 분류

## 파이프라인

대시보드의 파이프라인 탭에서 YAML을 검증하면 실행 전 의존 관계를 볼 수 있다. 실행 후에는 단계별 담당 워커와 출력, 각 시도의 상태를 조회한다. 이전 실행을 선택하고 복사해 편집하면 새 파이프라인으로 실행할 수 있다.

- [분기와 합류](examples/parallel.yaml)에서는 prepare 완료 후 inspect와 verify가 모두 성공해야 finish를 실행한다.
- [실패 격리](examples/retry.yaml)에서는 두 시간 초과 작업을 병렬로 실행한다. timeoutB가 한 번 재시도한 뒤에도 실패하면 publish와 notify를 건너뛴다. 독립 단계 separate는 계속 실행한다.

## Windows x64에서 실행

Git과 로컬 main 브랜치, Node.js 22.12 이상과 npm, PowerShell 7, curl.exe, tar.exe가 필요하다. 저장소 루트에서 다음 명령을 실행한다.

~~~powershell
./scripts/dev.ps1 -Run
~~~

첫 실행 시 체크섬을 확인한 JDK 25, Go, Maven, PostgreSQL 17 바이너리를 .tools에 설치한다. DB 파일과 로컬 암호는 .data에 저장한다. 두 디렉터리는 Git에서 제외된다. .data를 삭제하면 실행 기록이 사라진다.

[대시보드](http://127.0.0.1:8787/)에서 작업을 등록한다. 실행 중인 서버는 Ctrl+C로 종료한다. 실행용 JAR는 .tools로 복사한다. 서버를 교체하려면 기존 프로세스를 종료한 후 다시 실행한다. DB는 별도로 실행되며 다음 명령으로 종료할 수 있다.

~~~powershell
./.tools/pg/bin/pg_ctl.exe stop -D .data/postgres -m fast
~~~

테스트와 패키징은 ./scripts/dev.ps1로 실행한다. 통합 테스트는 flowkernel_test 스키마만 초기화한다.

[API 명세](docs/requirements.md) · [구조와 설계 결정](docs/architecture.md)

현재 단일 호스트 전용이다. 호스트 간 암호화 통신, 웹 사용자 인증 및 OCI ARM64 배포는 계획 단계다.

## CI 빌드

빌드 탭에서 main의 커밋을 확인하고 테스트 및 빌드를 실행한다. 성공하면 작업 번호, 커밋, 테스트 로그, 대상 플랫폼과 SHA-256을 확인하고 워커를 다운로드할 수 있다. 현재 대상은 이 저장소의 worker 디렉터리다. 빌드 프로세스는 호스트 권한으로 실행되므로 신뢰하는 코드만 main에 반영한다. OCI 배포는 자동 실행되지 않는다.

### 빌드 검증

실행 중인 로컬 서버에서 저장소 루트의 `node scripts/verify-ci.mjs`를 실행하면 실제 빌드 한 건을 등록한다. 로컬 main과 기록된 SHA 일치 여부, SSE 바이트 오프셋과 원본 로그, Go 테스트 통과, 다운로드 크기와 SHA-256, ELF64 AArch64 헤더를 검증한다.
