/**
 * Pasang salinan fail ini dalam kedua-dua projek GAS DEV.
 * Dalam doGet(e), panggil iaduanPagesBridge_(e, 'staff') atau
 * iaduanPagesBridge_(e, 'admin') dan pulangkan nilainya jika ada.
 * Deployment kedua-dua projek mengekalkan akses pemilik Gmail.
 */
function iaduanPagesBridge_(e, role) {
  const channel = String(e && e.parameter && e.parameter.pagesBridge || '');
  if (!channel) return null;
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(channel)) {
    return HtmlService.createHtmlOutput('<p>Permintaan sambungan tidak sah.</p>');
  }
  iaduanRequirePagesIdentity_(role);
  const config = JSON.stringify({channel: channel, role: role, origin: 'https://ipvdvs.github.io'});
  const html = [
    '<!doctype html><html lang="ms"><meta charset="utf-8"><style>',
    'body{display:grid;place-items:center;min-height:94vh;margin:0;background:#e9f3ec;font:16px system-ui;color:#153633}',
    'main{max-width:340px;margin:12px;padding:22px;border-radius:22px;background:#fffef9;box-shadow:0 8px 0 #c4dbce}',
    'button{background:#20594b;color:white;border:0;border-radius:12px;padding:10px 13px;font:inherit}',
    '</style><main><h1>Sambungan iADUAN IPV</h1><p id="status">Menyambungkan akaun Google…</p>',
    '<button id="return" type="button" hidden>Kembali ke iADUAN</button></main><script>',
    'const config = ' + config + ';',
    'let peer; try { peer = window.opener || window.top.opener; } catch (error) {}',
    'const state = document.getElementById("status");',
    'const returnButton = document.getElementById("return");',
    'function reply(type, extra) {', 
    '  if (peer) peer.postMessage(Object.assign({type:type,channel:config.channel,role:config.role},extra),config.origin);',
    '}',
    'if (peer) {',
    '  window.addEventListener("message", event => {',
    '    const request = event.data;',
    '    if (event.origin !== config.origin || event.source !== peer || !request ||',
    '        request.type !== "iaduan:request" || request.channel !== config.channel ||',
    '        request.role !== config.role || typeof request.id !== "string") return;',
    '    google.script.run.withSuccessHandler(value => reply("iaduan:result",{id:request.id,ok:true,result:value}))',
    '      .withFailureHandler(error => reply("iaduan:result",{id:request.id,ok:false,error:error.message || "Operasi gagal."}))',
    '      .iaduanPagesRpc(config.role, request.method, request.args);',
    '  });',
    '  reply("iaduan:ready",{});',
    '  state.textContent = "Sambungan aktif. Biarkan tetingkap ini terbuka semasa menggunakan iADUAN.";',
    '  returnButton.hidden = false; returnButton.onclick = () => peer.focus();',
    '  try { peer.focus(); } catch (error) {}',
    '} else { state.textContent = "Buka sambungan dari butang Sambung ke iADUAN di GitHub Pages.";}',
    '</script></html>'
  ].join('\n');
  return HtmlService.createHtmlOutput(html)
    .setTitle('Sambungan iADUAN IPV')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function iaduanRequirePagesIdentity_(role) {
  const actualRole = typeof requireAdmin_ === 'function' ? 'admin' : 'staff';
  if (role !== actualRole) throw new Error('Akses aplikasi tidak dibenarkan.');
  if (actualRole === 'admin') {
    requireAdmin_();
  } else if (!String(Session.getActiveUser().getEmail() || '').trim()) {
    throw new Error('Sila log masuk dengan akaun Google yang dibenarkan.');
  }
}

function iaduanPagesRpc(role, method, args) {
  iaduanRequirePagesIdentity_(role);
  if (!Array.isArray(args) || args.length !== (method === 'getFormOptions' || method === 'getAdminComplaints' ? 0 : 1)) {
    throw new Error('Input operasi tidak sah.');
  }
  if (role === 'staff') {
    switch (method) {
      case 'getFormOptions': return getFormOptions();
      case 'checkComplaintSubmissionStatus': return checkComplaintSubmissionStatus(args[0]);
      case 'submitComplaint': return submitComplaint(args[0]);
      default: throw new Error('Operasi tidak dibenarkan.');
    }
  }
  switch (method) {
    case 'getAdminComplaints': return getAdminComplaints();
    case 'getAdminComplaintImages': return getAdminComplaintImages(args[0]);
    case 'getAdminActionHistory': return getAdminActionHistory(args[0]);
    case 'checkAdminActionSaveStatus': return checkAdminActionSaveStatus(args[0]);
    case 'saveAdminAction': return saveAdminAction(args[0]);
    default: throw new Error('Operasi tidak dibenarkan.');
  }
}
