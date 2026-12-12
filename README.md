# FlowKernel

PostgreSQL에 작업 요청을 저장하고 Go 워커로 순차 실행하는 로컬 작업 관리 시스템. Spring Boot 4.2와 Java 25를 사용한다.

## v0.2 기능

- 작업 등록과 대기 취소, 상태 필터, 최근 100건의 실행 이력과 출력 조회
- 시스템 정보 수집 및 정상·오류·시간 초과 샘플 작업
- DB에서 실행 대상을 원자적으로 선점하고 오래된 실행을 중단 상태로 분류

## Windows x64에서 실행

PowerShell 7, curl.exe, tar.exe가 필요하다. 저장소 루트에서 다음 명령을 실행한다.

~~~powershell
./scripts/dev.ps1 -Run
~~~

첫 실행 시 체크섬을 확인한 JDK 25, Go, Maven, PostgreSQL 17 바이너리를 .tools에 설치한다. DB 파일과 로컬 암호는 .data에 저장한다. 두 디렉터리는 Git에서 제외된다. .data를 삭제하면 실행 기록이 사라진다.

[대시보드](http://127.0.0.1:8787/)에서 작업을 등록한다. 실행 중인 서버는 Ctrl+C로 종료한다. Windows에서는 실행 중인 JAR가 잠기므로 재빌드 전에 서버를 종료한다. DB는 별도로 실행되며 다음 명령으로 종료할 수 있다.

~~~powershell
./.tools/pg/bin/pg_ctl.exe stop -D .data/postgres -m fast
~~~

테스트와 패키징은 ./scripts/dev.ps1로 실행한다. 통합 테스트는 flowkernel_test 스키마만 초기화한다.

[API 명세](docs/requirements.md) · [구조와 설계 결정](docs/architecture.md)

현재 단일 호스트 전용이다. 예약 실행, 원격 워커, 인증 및 OCI ARM64 배포는 계획 단계다.
