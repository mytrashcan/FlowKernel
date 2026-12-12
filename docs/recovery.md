# 백업 검증과 ARM64 패키지

PowerShell 7에서 로컬 개발 서버를 한 번 실행해 초기 관리자를 생성한 뒤 저장소 루트에서 실행한다. Node.js와 Git이 필요하다.

```powershell
./scripts/dev.ps1
./scripts/pg-tools.ps1
node scripts/recovery.mjs verify
```

backup 명령은 .data/backups 아래에 백업만 생성한다. verify에 백업 ID를 붙이면 해당 백업을 재검증한다. 인자 없이 verify를 실행하면 새 백업을 만들고 검증한다. 비밀번호가 변경된 경우 백업 시점의 관리자 비밀번호를 FLOWKERNEL_RECOVERY_PASSWORD로 지정한다. 이 경로는 Windows 로컬 개발용이다. Linux Compose 백업은 [배포 가이드](../infra/arm64/DEPLOY.md)의 별도 형식을 사용한다.

- PostgreSQL flowkernel 스키마와 빌드 로그, 성공한 바이너리를 저장한다. 실행 중인 작업이 있거나 백업 전후 테이블 지문이 바뀌면 중단한다. 워커의 last_seen은 비교 대상에서 제외한다. 작업과 예약이 없는 시간에 실행한다.
- 체크섬과 DB의 파일 크기 및 해시를 확인한다. 체크섬은 파일 손상 검출용이다. 신뢰할 수 있는 백업만 복원한다.
- 무작위 이름의 새 DB와 임시 파일 트리를 사용한다. 복원한 10개 테이블(프로젝트 권한 도입 전 백업은 9개)의 행 수와 내용을 비교한 후 별도 루프백 포트로 서버를 실행한다. 워커와 예약을 끄고 인증, 이력, 계정, 가장 최근 성공 파일의 다운로드를 검증한다. ID 발급을 시험하고 임시 DB와 파일을 정리한다. 원본 DB를 덮어쓰지 않는다.
- 백업은 계정 해시와 로그가 포함된 민감 자료다. 저장소와 배포본에서 제외하며 보존 기간은 운영자가 관리한다.

깨끗한 main에서 `./scripts/package-arm64.ps1`을 실행하면 테스트와 빌드 후 .tools/releases 아래 패키지와 체크섬을 생성한다. -OutDir로 경로를 변경할 수 있다. 배포 이미지에서 Git 번들을 복제하여 로컬 main을 고정한다. JVM과 두 워커는 루프백 gRPC를 사용하고 빌드 디렉터리만 볼륨에 보존한다.
