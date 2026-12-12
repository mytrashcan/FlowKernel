# v0.1 요구사항과 API

운영자는 고정된 세 가지 작업을 실행하여 요청의 처리 결과와 프로세스의 종료 결과를 구별할 수 있어야 한다.

| POST 경로 | 기대 결과 | 종료 코드 |
|---|---|---|
| /api/demo/success | SUCCEEDED, 처리 건수 출력 | 0 |
| /api/demo/failure | FAILED, 누락 필드 출력 | 1 |
| /api/demo/slow | TIMED_OUT, 1.5초 경과 후 종료 요청 | null |

요청 본문은 필요 없다. 서버는 실행이 끝나면 HTTP 200과 함께 id(UUID), status, exitCode, elapsedMs, output을 반환한다. 시간은 프로세스 시작부터 결과 처리까지의 경과 밀리초다. 강제 종료 시 워커가 정상 반환한 코드가 없으므로 null을 사용한다.

- 허용 목록 이외의 작업은 HTTP 400으로 거절한다.
- 실행 슬롯이 점유된 동안 추가 요청은 HTTP 429로 거절한다. 대기열은 아직 없다.
- 실행 파일 시작 또는 출력 읽기에 실패하면 HTTP 503을 반환한다.
- 시간 초과 후 정상 작업을 다시 실행할 수 있어야 한다.

검증은 worker/main_test.go와 server의 DemoTest에서 수행한다. 동시 요청은 실습 01로 확인한다.
