/**
 * Short Post Scheduler
 * 自分が運営するYouTubeチャンネルへ、Driveに置いた動画を予約投稿する。
 *
 * 使い方：
 *  1. 「YT投稿待ち」フォルダにジョブフォルダを作り、video.mp4・job.json（任意で thumbnail.jpg）を置く
 *  2. 15分おきのトリガー processQueue() がアップロードし、result.json を書いて「YT投稿済み」へ移す
 *
 * job.json の例：
 * {
 *   "channel": "michikusa",                 // CHANNELS のキー
 *   "title": "…｜裏校則 #3 #shorts",
 *   "description": "…",
 *   "tags": ["裏校則","ショートアニメ"],
 *   "publish_at": "2026-12-04T19:00:00+09:00",  // 過去 or 省略なら即公開
 *   "made_for_kids": false,
 *   "contains_synthetic_media": true,
 *   "approved_by": "渡邉",
 *   "approved_at": "2026-12-03T12:00:00+09:00"
 * }
 * approved_by が無いジョブは投稿しない（投稿前の確認ルール）。
 *
 * 必要なライブラリ：OAuth2（スクリプトID 1B7FSrk5Zi6L1rSxxTDgDEUsPzlukDsi4KGuTMorsTQHhGBzBkMun4iDF）
 * スクリプトプロパティ：CLIENT_ID, CLIENT_SECRET, QUEUE_FOLDER_ID, DONE_FOLDER_ID
 */

const CHANNELS = {
  yurai:     { label: 'モノの由来ラボ' },
  michikusa: { label: 'ミチクサ・ショート' }
  // 新しいチャンネルはここに1行足し、Webアプリの画面から「許可」を押すだけ
};

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly'
];

function props_() { return PropertiesService.getScriptProperties(); }

function service_(key) {
  const p = props_();
  return OAuth2.createService('yt_' + key)
    .setAuthorizationBaseUrl('https://accounts.google.com/o/oauth2/v2/auth')
    .setTokenUrl('https://oauth2.googleapis.com/token')
    .setClientId(p.getProperty('CLIENT_ID'))
    .setClientSecret(p.getProperty('CLIENT_SECRET'))
    .setCallbackFunction('authCallback')
    .setPropertyStore(p)
    .setScope(SCOPES.join(' '))
    .setParam('access_type', 'offline')
    .setParam('prompt', 'consent')
    .setParam('include_granted_scopes', 'true');
}

/** 管理画面：チャンネルごとの許可状況と「許可する」リンク */
function doGet() {
  let html = '<h2>Short Post Scheduler</h2><p>運営者：渡邉涼太（個人）。自分のチャンネルへの予約投稿専用。</p><table border="1" cellpadding="6">';
  html += '<tr><th>チャンネル</th><th>状態</th><th>操作</th></tr>';
  Object.keys(CHANNELS).forEach(function (key) {
    const s = service_(key);
    const ok = s.hasAccess();
    const info = ok ? channelTitle_(s) : '';
    const url = s.getAuthorizationUrl({ channel: key });
    html += '<tr><td>' + CHANNELS[key].label + '</td><td>' + (ok ? '許可済み（' + info + '）' : '未許可') +
      '</td><td><a href="' + url + '" target="_blank">' + (ok ? '再許可' : '許可する') + '</a></td></tr>';
  });
  html += '</table><p>アクセス権の取り消し：<a href="https://security.google.com/settings/security/permissions" target="_blank">Googleのセキュリティ設定</a></p>' +
    '<p><a href="https://watanaberyotajl-hash.github.io/short-post-scheduler/privacy.html" target="_blank">Privacy Policy</a> · <a href="https://www.youtube.com/t/terms" target="_blank">YouTube Terms of Service</a></p>';
  return HtmlService.createHtmlOutput(html).setTitle('Short Post Scheduler');
}

function authCallback(request) {
  const key = request.parameter.channel;
  const ok = service_(key).handleCallback(request);
  return HtmlService.createHtmlOutput(ok ? CHANNELS[key].label + ' の許可が完了しました。このタブは閉じてください。' : '許可されませんでした。');
}

function channelTitle_(s) {
  const r = UrlFetchApp.fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
    headers: { Authorization: 'Bearer ' + s.getAccessToken() }, muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText());
  return (j.items && j.items[0]) ? j.items[0].snippet.title : '?';
}

/** トリガーから15分おきに実行 */
function processQueue() {
  const p = props_();
  const queue = DriveApp.getFolderById(p.getProperty('QUEUE_FOLDER_ID'));
  const done = DriveApp.getFolderById(p.getProperty('DONE_FOLDER_ID'));
  const jobs = queue.getFolders();
  while (jobs.hasNext()) {
    const f = jobs.next();
    if (f.getFilesByName('result.json').hasNext()) continue;
    const jf = f.getFilesByName('job.json');
    const vf = f.getFilesByName('video.mp4');
    if (!jf.hasNext() || !vf.hasNext()) continue;      // 素材がそろうまで待つ
    let job;
    try { job = JSON.parse(jf.next().getBlob().getDataAsString('UTF-8')); }
    catch (e) { writeResult_(f, { error: 'job.json が読めません: ' + e }); continue; }
    if (!job.approved_by) continue;                    // 確認前は投稿しない
    try {
      const res = upload_(job, vf.next(), f);
      writeResult_(f, res);
      f.moveTo(done);
    } catch (e) {
      writeResult_(f, { error: String(e) });
    }
  }
}

function upload_(job, videoFile, folder) {
  const s = service_(job.channel);
  if (!s.hasAccess()) throw new Error('チャンネル未許可: ' + job.channel);
  const token = s.getAccessToken();

  const now = new Date();
  const at = job.publish_at ? new Date(job.publish_at) : null;
  const scheduled = at && at.getTime() > now.getTime() + 5 * 60 * 1000;
  const status = {
    privacyStatus: scheduled ? 'private' : (job.privacy || 'public'),
    selfDeclaredMadeForKids: !!job.made_for_kids,
    containsSyntheticMedia: job.contains_synthetic_media !== false
  };
  if (scheduled) status.publishAt = at.toISOString();

  const meta = {
    snippet: { title: job.title, description: job.description || '', tags: job.tags || [], categoryId: job.category_id || '1' },
    status: status
  };

  // 1) resumable セッション開始
  const init = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'post', contentType: 'application/json; charset=UTF-8',
      headers: { Authorization: 'Bearer ' + token, 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(videoFile.getSize()) },
      payload: JSON.stringify(meta), muteHttpExceptions: true });
  if (init.getResponseCode() !== 200) throw new Error('init ' + init.getResponseCode() + ' ' + init.getContentText());
  const loc = init.getHeaders()['Location'] || init.getHeaders()['location'];

  // 2) 動画本体
  const put = UrlFetchApp.fetch(loc, {
    method: 'put', contentType: 'video/mp4', headers: { Authorization: 'Bearer ' + token },
    payload: videoFile.getBlob().getBytes(), muteHttpExceptions: true });
  const code = put.getResponseCode();
  if (code !== 200 && code !== 201) throw new Error('upload ' + code + ' ' + put.getContentText());
  const video = JSON.parse(put.getContentText());

  // 3) サムネイル（任意）
  let thumb = 'none';
  const tf = folder.getFilesByName('thumbnail.jpg');
  if (tf.hasNext()) {
    const t = UrlFetchApp.fetch('https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=' + video.id, {
      method: 'post', contentType: 'image/jpeg', headers: { Authorization: 'Bearer ' + token },
      payload: tf.next().getBlob().getBytes(), muteHttpExceptions: true });
    thumb = t.getResponseCode() === 200 ? 'ok' : 'failed ' + t.getResponseCode();
  }

  return {
    channel: job.channel, videoId: video.id, url: 'https://youtube.com/shorts/' + video.id,
    privacyStatus: video.status && video.status.privacyStatus,
    publishAt: video.status && video.status.publishAt, thumbnail: thumb, uploadedAt: now.toISOString()
  };
}

function writeResult_(folder, obj) {
  folder.createFile('result.json', JSON.stringify(obj, null, 2), MimeType.PLAIN_TEXT);
}

/** 初回だけ手動実行：15分おきのトリガーを作る */
function setupTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processQueue') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processQueue').timeBased().everyMinutes(15).create();
}

/** 許可を取り消したいとき（チャンネル単位） */
function resetChannel(key) { service_(key).reset(); }
