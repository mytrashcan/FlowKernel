# FlowKernel

PostgreSQL에 작업 요청을 저장하고 Go 워커로 병렬 실행하는 로컬 작업 관리 시스템. Spring Boot 4.2와 Java 25를 사용한다.

## v0.9 기능

- [ARM64 배포](infra/arm64/DEPLOY.md)와 [PostgreSQL 백업·복구 검증](docs/recovery.md)

- 운영 지표, Prometheus 수집과 경보 규칙, Grafana 대시보드, [워커 비교 실험](docs/benchmarks/README.md)
- Spring Security 세션 인증, 역할별 접근 제어, 계정 관리와 감사 기록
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

첫 실행에서 관리자 계정 `admin`을 만든다. 로컬 비밀번호는 프로젝트의 `.data/admin-password.txt`에 자동 생성한다. 이 파일은 평문이며 Git에서 제외된다. 다른 사람에게 전달하거나 포트폴리오에 포함하지 않는다. 관리자 비밀번호는 계정을 처음 만들 때만 적용되므로 파일 편집으로 기존 비밀번호가 바뀌지 않는다.

[대시보드](http://127.0.0.1:8787/)에서 작업을 등록한다. 실행 중인 서버는 Ctrl+C로 종료한다. 실행용 JAR는 .tools로 복사한다. 서버를 교체하려면 기존 프로세스를 종료한 후 다시 실행한다. DB는 별도로 실행되며 다음 명령으로 종료할 수 있다.

~~~powershell
./.tools/pg/bin/pg_ctl.exe stop -D .data/postgres -m fast
~~~

테스트와 패키징은 ./scripts/dev.ps1로 실행한다. 통합 테스트는 flowkernel_test 스키마만 초기화한다.

[API 명세](docs/requirements.md) · [구조와 설계 결정](docs/architecture.md)

현재 단일 호스트 전용이다. 호스트 간 암호화 통신과 OCI ARM64 배포는 계획 단계다.

## CI 빌드

빌드 탭에서 main의 커밋을 확인하고 테스트 및 빌드를 실행한다. 성공하면 작업 번호, 커밋, 테스트 로그, 대상 플랫폼과 SHA-256을 확인하고 워커를 다운로드할 수 있다. 현재 대상은 이 저장소의 worker 디렉터리다. 빌드 프로세스는 호스트 권한으로 실행되므로 신뢰하는 코드만 main에 반영한다. OCI 배포는 자동 실행되지 않는다.

## 접근 권한

| 역할 | 조회 및 YAML 검증 | 작업·예약·파이프라인·빌드 실행 | 계정 관리 및 감사 조회 |
|---|---|---|---|
| VIEWER | 가능 | 제한 | 제한 |
| OPERATOR | 가능 | 가능 | 제한 |
| ADMIN | 가능 | 가능 | 가능 |

관리 탭에서 계정을 만들고 역할과 활성 상태를 변경한다. 기본 관리자와 자신의 계정은 변경할 수 없다. 역할 변경 또는 비활성화 시 기존 세션의 다음 API 요청에서 재인증을 요구한다. 이미 열린 로그 스트림은 종료 시점까지 유지될 수 있다.

### 빌드 검증

실행 중인 로컬 서버에서 저장소 루트의 `node scripts/verify-ci.mjs`를 실행하면 실제 빌드 한 건을 등록한다. 로컬 main과 기록된 SHA 일치 여부, SSE 바이트 오프셋과 원본 로그, Go 테스트 통과, 다운로드 크기와 SHA-256, ELF64 AArch64 헤더를 검증한다.
검증 스크립트는 로컬 초기 관리자 계정을 기본으로 사용한다. 별도 운영자 계정으로 실행하려면 FLOWKERNEL_CI_USER와 FLOWKERNEL_CI_PASSWORD 환경 변수를 함께 설정한다.

## 운영 지표

FlowKernel에 로그인해 운영 지표 탭을 열면 전체 대기열과 최근 60분 지표가 보인다. 외부 수집기는 선택 사항이다. 서버가 시작된 뒤 별도 PowerShell 창에서 아래 스크립트를 각각 실행한다.

1. `./scripts/prometheus.ps1`로 [Prometheus](http://127.0.0.1:9090)를 띄운다. 메트릭 수집 주기는 10초다. 로컬 시계열 보존 한도는 7일과 512MB로 설정했다.
2. `./scripts/grafana.ps1`로 [Grafana 운영 현황](http://127.0.0.1:3000/d/flowkernel-ops)을 띄운다. Grafana의 로컬 관리자 이름은 admin이며 별도 초기 비밀번호는 .data/grafana-password.txt에 있다.
3. 수집이 시작되면 `./scripts/verify-monitoring.ps1`로 인증, 구간별 건수, 수집 상태, 규칙 4개, 패널 6개와 쿼리 14개를 검증한다.

서비스들은 127.0.0.1에만 바인딩한다. Prometheus 웹 화면은 별도 로그인 없이 로컬에서 접근할 수 있다. 경보는 Prometheus 내부 평가만 구성했으며 외부 메시지는 발송하지 않는다. 각 콘솔에서 Ctrl+C로 해당 프로세스를 종료한다.
