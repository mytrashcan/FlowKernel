# FlowKernel 0.15.0 · Linux ARM64

OCI Ampere A1 2 OCPU, RAM 12GB 기준이다. Linux ARM64에 Docker Engine, Compose v2(권장 2.39 이상), OpenSSL, curl, GNU coreutils와 tar가 필요하다. 첫 빌드에서 Docker Hub 이미지와 Go 모듈을 내려받는다. 패키지에는 서버와 웹 콘솔, ARM64 워커, 자체 CI용 main 브랜치 Git 번들, 모니터링 설정이 들어 있다. 번들의 커밋은 REVISION에 기록된다.

기존 설치를 업그레이드한 경우 관리자 계정으로 관리 → 프로젝트 권한에서 사용자별 저장소 접근 권한을 지정한다. 내장 저장소도 포함한다. 저장소 ID를 다른 프로젝트에 재사용하지 않는다.

## 처음 실행하기

배포 파일과 체크섬을 같은 디렉터리에 두고 실행한다. 기존에 flowkernel이라는 Compose 프로젝트가 없는 호스트에서 시작한다.

```sh
sha256sum -c FlowKernel-0.15.0-linux-arm64.tar.gz.sha256
tar -xzf FlowKernel-0.15.0-linux-arm64.tar.gz
cd flowkernel-0.15.0
sh start.sh
```

처음 실행할 때 .env와 private/에 무작위 비밀번호와 토큰을 만든다. 콘솔과 Grafana의 초기 사용자 이름은 둘 다 admin이다. 신뢰할 수 있는 터미널에서 .env의 CONSOLE_PASSWORD와 GRAFANA_PASSWORD를 각각 확인한다. 이 파일을 공유하거나 Git에 올리지 않는다. DB의 앱 계정은 슈퍼유저 권한이 없다.

호스트의 루프백에만 포트를 연다. OCI 방화벽에 앱 포트를 추가할 필요가 없다. PC에서 아래 명령의 user@host를 SSH 접속 대상으로 바꾼다.

```sh
ssh -N -L 18787:127.0.0.1:8787 -L 13000:127.0.0.1:3000 user@host
```

[콘솔](http://127.0.0.1:18787)에서 워커 두 개의 연결과 빌드 성공을 확인한다. [Grafana](http://127.0.0.1:13000/d/flowkernel-ops)에서 수집 상태를 확인한다. 문제 발생 시 `docker compose ps`와 `docker compose logs --tail 80 app db`를 확인한다. CI는 내장 저장소의 신뢰된 Go 코드만 대상으로 한다. 임의의 외부 PR을 실행하는 격리 환경은 제공하지 않는다.

## 빌드 시크릿 키

신규 설치는 init.sh에서 .env의 MASTER_KEY를 생성한다. 기존 설치에서 이 항목이 없고 이전 키로 암호화한 데이터가 없을 때만 아래 명령으로 새 키를 추가한다. 복구할 때는 백업 당시의 키를 사용한다. 키는 DB 덤프와 분리해 보관한다.

```sh
if ! grep -q '^MASTER_KEY=' .env; then
    umask 077
    openssl rand -hex 32 | sed 's/^/MASTER_KEY=/' >> .env
fi
```

Compose 앱을 다시 생성하면 변경한 설정을 읽는다. 키가 없으면 시크릿 저장과 조회를 사용하는 빌드는 실패한다. 시크릿을 쓰지 않는 빌드는 기존처럼 동작한다.

## 보존 정책

관리 → 프로젝트 권한에서 저장소를 고른 뒤 파일 보존 설정의 정리 대상을 미리 확인한다. 자동 정리는 기본적으로 꺼져 있다. 활성화하면 시작 1분 후부터 매시간 저장소별로 최대 100건의 만료 파일을 정리한다. DB를 복구하면 이전 보존 정책도 적용된다. 백업과 Git 캐시는 별도 관리한다.

## 백업과 재시작

실행 중인 작업이 없는 시간에 `sh backup.sh`를 실행한다. 앱이 잠시 중단되고 종료 시 다시 시작된다. backups/UTC시각/ 아래 DB 덤프, 빌드 디렉터리와 체크섬을 만든다. .tmp로 끝나는 디렉터리는 미완성이다. 백업에는 계정 해시와 로그가 있으므로 접근을 제한하고 암호화해 별도 보관한다. Prometheus 시계열과 Grafana에서 수동으로 바꾼 설정은 포함되지 않는다.

중지는 `docker compose down`, 재시작은 `sh start.sh`를 사용한다. down에 -v를 붙이면 영속 데이터가 삭제된다. 업그레이드할 때는 백업 후 .env와 private/를 새 디렉터리로 안전하게 옮기고 동일한 프로젝트 이름과 볼륨을 유지한다. 이미 초기화된 DB의 암호는 .env를 수정해도 변경되지 않는다.

## 빈 호스트로 복원하기

같은 버전 패키지와 신뢰된 백업만 사용한다. 원본 서버는 중지해 예약 실행이 중복되지 않도록 한다. 새 호스트에서 압축을 풀고 flowkernel-0.15.0 디렉터리로 이동한다. 아래 경로를 실제 백업 디렉터리로 바꾼다. 기존 볼륨이 있는 환경에서는 실행하지 않는다.

```sh
set -eu
backup=/absolute/path/to/backup
(cd "$backup" && sha256sum -c SHA256SUMS)
sha256sum -c SHA256SUMS
sh init.sh
docker compose build app
docker compose up -d --wait db
test "$(docker compose exec -T db psql -U flowkernel -d flowkernel -Atc "SELECT count(*) FROM pg_namespace WHERE nspname='flowkernel'")" = 0
docker compose run --rm --no-deps -T --entrypoint sh app -ec 'cd /var/lib/flowkernel && test -z "$(ls -A builds)" && tar -xzf -' < "$backup/builds.tar.gz"
docker compose exec -T db pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U flowkernel -d flowkernel < "$backup/database.dump"
sh start.sh
```

복원된 콘솔에는 백업 시점의 계정과 비밀번호로 로그인한다. 관리자 계정, 최근 이력, 빌드 파일의 SHA-256을 확인한다. Grafana는 새로 초기화된다.

## 다른 Git 저장소 연결

관리 화면에서 HTTPS 저장소를 추가하려면 아래 빌드 전용 Docker 데몬과 이미지를 먼저 준비한다. 기본 허용 호스트는 github.com이다. 사내 Git은 .env에 `GIT_HOSTS=github.com,git.example.org:8443`처럼 정확한 호스트와 명시한 포트를 적고 앱을 다시 생성한다. 사설 인증 기관을 쓰면 compose.override.yaml에서 앱에 CA 번들을 읽기 전용으로 마운트하고 FLOWKERNEL_GIT_CA_FILE에 컨테이너 내부 경로를 지정한다. 관리 → 저장소 관리에서 등록할 때만 읽기 전용 토큰을 입력한다. MASTER_KEY는 DB와 분리해 백업한다.

파일 설정으로 추가 저장소가 필요하면 압축을 푼 디렉터리에서 sources.json과 compose.override.yaml을 별도로 만든다. 원본 compose.yaml은 체크섬 검사를 위해 유지한다. 아래 예시는 공개 FlowKernel 저장소의 main 브랜치를 HTTPS로 가져온다. 실행 전 표시된 커밋을 검토한다.

```json
[{"id":"upstream","origin":"https://github.com/mytrashcan/FlowKernel.git","branch":"main","module":"worker"}]
```

```yaml
services:
  app:
    environment:
      FLOWKERNEL_SOURCES: /etc/flowkernel/sources.json
    volumes:
      - ./sources.json:/etc/flowkernel/sources.json:ro
```

컨테이너 사용자 UID 10001에 설정 파일 읽기 권한을 부여한다. URL에 토큰이나 비밀번호를 넣지 않는다. 처음 적용할 때 sh start.sh를 실행한다. 설정 파일만 변경한 경우 docker compose restart app으로 다시 읽는다. 빌드에 필요한 Go 모듈은 이미지에 미리 준비해야 한다. image를 생략한 기존 Go 빌드는 앱 컨테이너에서 직접 실행한다. 프로젝트별 열람 권한은 제공하지 않는다. 설정 두 파일은 별도 보관한다. 볼륨 백업은 Git 소스 캐시를 포함한다.

## 범용 빌드용 Docker 연결

앱 이미지에 Docker CLI를 포함한다. 기본 Compose 구성은 빌드용 데몬 접근 권한을 부여하지 않는다. Docker 워크플로를 사용하려면 빌드 전용 Linux Docker 호스트를 준비한다. 아래는 상호 TLS가 설정된 전용 데몬의 예다. 기존 compose.override.yaml의 app 설정에 병합하고 실제 호스트 이름으로 바꾼다.

```yaml
services:
  app:
    environment:
      FLOWKERNEL_SOURCES: /etc/flowkernel/sources.json
      DOCKER_HOST: tcp://build-engine.internal:2376
      DOCKER_TLS_VERIFY: "1"
      DOCKER_CERT_PATH: /run/build-client
    volumes:
      - ./sources.json:/etc/flowkernel/sources.json:ro
      - ./private/build-client:/run/build-client:ro
```

빌드 전용 데몬에 대한 클라이언트 인증서 ca.pem, cert.pem, key.pem을 private/build-client에 두고 UID 10001만 읽을 수 있게 제한한다. Docker 접근 권한은 해당 데몬을 제어할 수 있는 권한이다. 앱 호스트의 시스템 Docker 소켓을 공유하지 않는다. HTTP 평문으로 데몬을 공개하지 않는다.

```json
[{"id":"java-demo","origin":"https://github.com/mytrashcan/FlowKernel.git","branch":"main","module":"examples/ci/java","image":"eclipse-temurin:21-jdk-jammy"}]
```

예제 사용 전 빌드용 데몬에서 docker pull eclipse-temurin:21-jdk-jammy를 실행한다. 이미지 내부에 /bin/sh, tar, timeout, cat, mkdir와 빌드 도구가 필요하다. 프로젝트 안의 .flowkernel.yml에 선언된 이미지가 설정과 일치해야 한다. 빌드는 네트워크 없이 실행하며 의존성은 미리 준비한다. 연결이나 이미지가 없으면 빌드가 실패한다. 애플리케이션의 호스트 모드로 재시도하지 않는다.
