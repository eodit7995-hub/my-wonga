/**
 * 백년식당 출퇴근 키오스크 — 구글 드라이브 자동 백업 (Google Apps Script)
 * ------------------------------------------------------------------
 * 설치 4단계
 *  1) script.google.com → 새 프로젝트 → 이 파일 내용을 전부 붙여넣고 저장(Ctrl+S)
 *  2) 배포 → 새 배포 → 유형 선택: 웹 앱
 *       · 설명: 백년식당 출퇴근 백업
 *       · 다음 사용자로 실행: 나
 *       · 액세스 권한: 모든 사용자
 *  3) [배포] → 구글 계정 권한 승인(허용) → 나오는 웹 앱 URL 복사
 *       (https://script.google.com/macros/s/..../exec)
 *  4) 태블릿 키오스크 → 구성원 탭 → 구글 드라이브 백업 칸에 URL 붙여넣기 → [URL 저장]
 *       → [☁️ 지금 백업] → “백업 완료” 확인
 *
 * 동작
 *  · 백업(POST): 앱이 보낸 JSON을 드라이브의 '백년식당_출퇴근_백업.json' 에 덮어씁니다.
 *  · 복원(GET ?action=restore): 그 파일 내용을 그대로 돌려줍니다.
 *  · 파일은 드라이브 최상위(내 드라이브)에 만들어지며, 스크립트가 만든 파일이라
 *    같은 이름이 여러 개 생기지 않도록 항상 첫 번째 파일을 갱신합니다.
 */

var FILE_NAME = '백년식당_출퇴근_백업.json';

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return json_({ ok: false, error: '내용이 없습니다' });
    }
    var text = e.postData.contents;
    JSON.parse(text); // 형식 검사 (잘못된 JSON이면 여기서 예외)

    var files = DriveApp.getFilesByName(FILE_NAME);
    var file;
    if (files.hasNext()) {
      file = files.next();
      file.setContent(text);
    } else {
      file = DriveApp.createFile(FILE_NAME, text, MimeType.PLAIN_TEXT);
    }
    return json_({
      ok: true,
      updatedAt: new Date().toISOString(),
      fileId: file.getId(),
      size: text.length
    });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || 'restore';
    if (action !== 'restore') {
      return json_({ ok: true, message: '백년식당 출퇴근 백업 서버입니다' });
    }
    var files = DriveApp.getFilesByName(FILE_NAME);
    if (!files.hasNext()) {
      return json_({ ok: false, error: '백업 파일이 없습니다' });
    }
    var f = files.next();
    var content = f.getBlob().getDataAsString('UTF-8');
    var obj = JSON.parse(content);
    obj.ok = true;
    obj.updatedAt = f.getLastUpdated().toISOString();
    return json_(obj);
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** (선택) 편집기에서 한 번 실행하면 권한 승인과 파일 생성을 미리 확인할 수 있습니다. */
function testOnce() {
  var files = DriveApp.getFilesByName(FILE_NAME);
  Logger.log(files.hasNext() ? '백업 파일 있음' : '백업 파일 없음. 앱에서 백업을 실행하세요.');
}
