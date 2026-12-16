/**
 * PMU LEGAL AUTO-BRIDGE (Google Drive -> GitHub docs/gemini-8h-drop/)
 * Cài 1 lần duy nhất tại https://script.google.com (trên tài khoản Gmail dùng Gemini):
 * 1) Tạo dự án mới, dán toàn bộ file này vào Code.gs.
 * 2) Vào Project Settings -> Script Properties, thêm 2 biến:
 *    - GITHUB_TOKEN : Fine-grained PAT có quyền Contents: Read & Write cho repo huynhvithuanphat-droid/pmu-legal-web
 *    - GITHUB_REPO  : huynhvithuanphat-droid/pmu-legal-web
 * 3) Vào Triggers (biểu tượng đồng hồ bên trái) -> Add Trigger:
 *    - Function: syncGeminiJsonToGitHub
 *    - Event source: Time-driven -> Minutes timer -> Every 5 minutes
 *
 * Từ đó trở đi: Bất cứ lúc nào Gemini xuất file daily-202*.json sang Google Drive
 * (bấm "Xuất sang Google Drive"), script này tự động đẩy file lên GitHub trong vòng 5 phút
 * -> GitHub Actions PMU Gemini Intake tự gộp toàn văn -> Web PMU tự cập nhật 100%!
 */
function syncGeminiJsonToGitHub() {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('GITHUB_TOKEN');
  const repo = props.getProperty('GITHUB_REPO') || 'huynhvithuanphat-droid/pmu-legal-web';
  if (!token) throw new Error('Chua cai Script Property GITHUB_TOKEN');

  const syncedKey = 'SYNCED_DRIVE_FILE_IDS_V1';
  const synced = JSON.parse(props.getProperty(syncedKey) || '{}');

  // Tìm tất cả file daily-20*.json trên Google Drive (không nằm trong thùng rác)
  const files = DriveApp.searchFiles("title contains 'daily-20' and title contains '.json' and trashed = false");
  while (files.hasNext()) {
    const file = files.next();
    const id = file.getId();
    const name = file.getName();
    const updated = file.getLastUpdated().getTime();
    if (!/^daily-20\d{2}-\d{2}-\d{2}.*\.json$/i.test(name)) continue;
    if (synced[id] && synced[id] >= updated) continue;

    const bytes = file.getBlob().getBytes();
    const b64 = Utilities.base64Encode(bytes);
    const apiUrl = `https://api.github.com/repos/${repo}/contents/docs/gemini-8h-drop/${encodeURIComponent(name)}`;
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };

    // Lấy sha cũ nếu file đã tồn tại để ghi đè an toàn
    let sha = undefined;
    const getRes = UrlFetchApp.fetch(apiUrl, { method: 'get', headers, muteHttpExceptions: true });
    if (getRes.getResponseCode() === 200) {
      sha = JSON.parse(getRes.getContentText()).sha;
    }

    const payload = {
      message: `auto(drive-bridge): cap nhat ${name} tu Gemini`,
      content: b64,
      branch: 'main'
    };
    if (sha) payload.sha = sha;

    const putRes = UrlFetchApp.fetch(apiUrl, {
      method: 'put',
      contentType: 'application/json',
      headers,
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    const code = putRes.getResponseCode();
    if (code === 200 || code === 201) {
      synced[id] = updated;
      props.setProperty(syncedKey, JSON.stringify(synced));
      Logger.log('Da day len GitHub: ' + name);
    } else {
      Logger.log('Loi day ' + name + ': HTTP ' + code + ' ' + putRes.getContentText().slice(0, 300));
    }
  }
}
