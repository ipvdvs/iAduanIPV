/** Public JSON entry points for the Google-authenticated Admin deployment. */
const ADMIN_OAUTH_EMAIL_ = 'ipvdvs@gmail.com';
const ADMIN_OAUTH_REDIRECT_ = 'https://ipvdvs.github.io/iAduanIPV/';
const ADMIN_OAUTH_CONFIG_ = {id:'IADUAN_GOOGLE_OAUTH_CLIENT_ID', secret:'IADUAN_GOOGLE_OAUTH_CLIENT_SECRET'};
let adminOAuthPrincipal_ = '';

function doGet() {
  return adminOAuthOutput_({ok:true, service:'iaduan-admin-google'});
}

function doPost(e) {
  adminOAuthPrincipal_ = '';
  try {
    const raw = e && e.postData && e.postData.contents;
    if (typeof raw !== 'string' || raw.length > 32000) {
      throw adminOAuthError_('BAD_REQUEST','Format permintaan tidak sah.');
    }
    let request;
    try { request = JSON.parse(raw); } catch (error) {
      throw adminOAuthError_('BAD_REQUEST','Format permintaan tidak sah.');
    }
    if (!request || typeof request.method !== 'string' || !Array.isArray(request.args)) {
      throw adminOAuthError_('BAD_REQUEST','Format permintaan tidak sah.');
    }
    return adminOAuthOutput_({ok:true, data:adminOAuthDispatch_(request)});
  } catch (error) {
    if (error && error.adminOAuthCode) {
      return adminOAuthOutput_({ok:false, code:error.adminOAuthCode, message:error.message});
    }
    console.error('Admin API error:', error && error.name);
    return adminOAuthOutput_({ok:false, code:'FAILED', message:'Operasi Admin belum dapat disahkan. Cuba lagi atau semak status simpanan.'});
  } finally {
    adminOAuthPrincipal_ = '';
  }
}

function adminOAuthOutput_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function adminOAuthError_(code, message) {
  const error = new Error(message);
  error.adminOAuthCode = code;
  return error;
}

function adminOAuthRandom_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g,'').toLowerCase();
}

function adminOAuthDigest_(value) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/,'');
}

function adminOAuthConfig_() {
  const store = PropertiesService.getScriptProperties();
  const id = store.getProperty(ADMIN_OAUTH_CONFIG_.id);
  const secret = store.getProperty(ADMIN_OAUTH_CONFIG_.secret);
  if (!id || !secret) throw adminOAuthError_('UNAVAILABLE','Log masuk Admin sedang disediakan.');
  return {id:id, secret:secret};
}

function adminOAuthBegin_() {
  const state = adminOAuthRandom_();
  const verifier = adminOAuthRandom_();
  CacheService.getScriptCache().put('admin-google-state:'+state,verifier,600);
  const fields = {
    client_id:adminOAuthConfig_().id, redirect_uri:ADMIN_OAUTH_REDIRECT_, scope:'openid email',
    response_type:'code', prompt:'select_account', login_hint:ADMIN_OAUTH_EMAIL_,
    state:state, code_challenge:adminOAuthDigest_(verifier), code_challenge_method:'S256'
  };
  return {state:state, url:'https://accounts.google.com/o/oauth2/v2/auth?'+
    Object.keys(fields).map(k=>encodeURIComponent(k)+'='+encodeURIComponent(fields[k])).join('&')};
}

function adminOAuthTakeVerifier_(state) {
  const key = 'admin-google-state:'+state;
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw adminOAuthError_('BUSY','Log masuk sibuk. Cuba lagi.');
  try {
    const verifier = cache.get(key);
    if (!verifier) throw adminOAuthError_('AUTH','Permintaan log masuk telah tamat. Tekan Sign in with Google semula.');
    cache.remove(key);
    return verifier;
  } finally {
    lock.releaseLock();
  }
}

function adminOAuthFinish_(code, state) {
  if (typeof code !== 'string' || !code || code.length > 2048 ||
      typeof state !== 'string' || !/^[0-9a-f]{64}$/.test(state)) {
    throw adminOAuthError_('AUTH','Permintaan pengesahan Google tidak sah.');
  }
  const verifier = adminOAuthTakeVerifier_(state);
  const config = adminOAuthConfig_();
  const exchange = UrlFetchApp.fetch('https://oauth2.googleapis.com/token',{
    method:'post', muteHttpExceptions:true, followRedirects:false,
    payload:{code:code, client_id:config.id, client_secret:config.secret, redirect_uri:ADMIN_OAUTH_REDIRECT_,
      grant_type:'authorization_code', code_verifier:verifier}
  });
  if (exchange.getResponseCode() !== 200) {
    throw adminOAuthError_('AUTH','Google tidak dapat mengesahkan sesi ini. Cuba log masuk semula.');
  }
  const access = JSON.parse(exchange.getContentText()).access_token;
  if (typeof access !== 'string' || !access) throw adminOAuthError_('AUTH','Sesi Google tidak sah.');
  const info = UrlFetchApp.fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers:{Authorization:'Bearer '+access}, muteHttpExceptions:true, followRedirects:false
  });
  if (info.getResponseCode() !== 200) throw adminOAuthError_('AUTH','Identiti Google tidak dapat disahkan.');
  const profile = JSON.parse(info.getContentText());
  if (profile.email_verified !== true || String(profile.email || '').trim().toLowerCase() !== ADMIN_OAUTH_EMAIL_) {
    throw adminOAuthError_('FORBIDDEN','Akses Admin hanya untuk ipvdvs@gmail.com.');
  }
  const session = adminOAuthRandom_();
  CacheService.getScriptCache().put('admin-google-session:'+adminOAuthDigest_(session),ADMIN_OAUTH_EMAIL_,1200);
  return {token:session, profile:{name:ADMIN_OAUTH_EMAIL_}};
}

function adminOAuthDispatch_(request) {
  const args = request.args;
  if (request.method === 'oauthBegin' && args.length === 0) return adminOAuthBegin_();
  if (request.method === 'oauthFinish' && args.length === 2) return adminOAuthFinish_(args[0],args[1]);

  const token = request.token;
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    throw adminOAuthError_('AUTH','Log masuk Google diperlukan.');
  }
  const key = 'admin-google-session:'+adminOAuthDigest_(token);
  const cache = CacheService.getScriptCache();
  adminOAuthPrincipal_ = cache.get(key) || '';
  requireAdmin_();
  const noArguments = ['session','logout','getAdminComplaints'];
  if (args.length !== (noArguments.includes(request.method) ? 0 : 1)) {
    throw adminOAuthError_('BAD_REQUEST','Input operasi Admin tidak sah.');
  }
  switch (request.method) {
    case 'session': return {name:ADMIN_OAUTH_EMAIL_};
    case 'logout': cache.remove(key); return {signedOut:true};
    case 'getAdminComplaints': return getAdminComplaints();
    case 'getAdminComplaintImages': return getAdminComplaintImages(args[0]);
    case 'getAdminActionHistory': return getAdminActionHistory(args[0]);
    case 'checkAdminActionSaveStatus': return checkAdminActionSaveStatus(args[0]);
    case 'saveAdminAction': return saveAdminAction(args[0]);
    default: throw adminOAuthError_('BAD_REQUEST','Operasi Admin tidak tersedia.');
  }
}

function requireAdmin_() {
  if (adminOAuthPrincipal_ !== ADMIN_OAUTH_EMAIL_) {
    throw adminOAuthError_('AUTH','Sesi Admin tamat. Log masuk Google semula.');
  }
  return ADMIN_OAUTH_EMAIL_;
}
