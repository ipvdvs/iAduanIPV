/**
 * DEV PIN API. Deploy a separate version as the owner, with the public URL
 * used by the static site. This version serves JSON only. Existing owner-only
 * versions keep their original HTML routes.
 */
const PIN_GATEWAY_ADMIN_ID_ = 'SET_OWNER_STAFF_ID';
const PIN_GATEWAY_ATTEMPTS_ = 'IADUAN_PIN_GATEWAY_ATTEMPTS_V1';
const PIN_GATEWAY_TTL_ = 20 * 60;
let pinGatewayIdentity_ = null;
let pinGatewayAdminConfirmed_ = false;

function doGet() {
  return pinGatewayOutput_({ok: true, service: 'iaduan-pin', version: 1});
}

function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents;
    if (typeof raw !== 'string' || raw.length > 22000000) {
      throw pinGatewayError_('BAD_REQUEST', 'Saiz atau format permintaan tidak sah.');
    }
    let request;
    try { request = JSON.parse(raw); } catch (error) {
      throw pinGatewayError_('BAD_REQUEST', 'Format permintaan tidak sah.');
    }
    if (!request || typeof request.method !== 'string' || !Array.isArray(request.args)) {
      throw pinGatewayError_('BAD_REQUEST', 'Format permintaan tidak sah.');
    }
    return pinGatewayOutput_({ok: true, data: pinGatewayDispatch_(request)});
  } catch (error) {
    if (error && error.pinGatewayCode) {
      return pinGatewayOutput_({ok: false, code: error.pinGatewayCode, message: error.message});
    }
    return pinGatewayOutput_({ok: false, code: 'OPERATION_FAILED',
      message: 'Operasi belum dapat disahkan. Semak status sebelum mencuba semula.'});
  } finally {
    pinGatewayIdentity_ = null;
    pinGatewayAdminConfirmed_ = false;
  }
}

function pinGatewayOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function pinGatewayError_(code, message) {
  const error = new Error(message);
  error.pinGatewayCode = code;
  return error;
}

function pinGatewayDigest_(text) {
  return staffPinHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

function pinGatewayUsers_() {
  const sheet = getDevDatabase_().getSheetByName('PENGGUNA');
  const count = sheet ? sheet.getLastRow() - 1 : 0;
  return count < 1 ? [] : sheet.getRange(2, 1, count, 5).getValues()
    .map(row => ({id: String(row[0]).trim(), email: String(row[1]).trim(), name: String(row[2]).trim(),
      admin: String(row[4]).trim().toUpperCase() === 'ADMIN'}))
    .filter(row => row.id && row.name);
}

function pinGatewayRecord_(storage, id) {
  const raw = storage[staffPinPropertyKey_(id)];
  try {
    const v = raw && JSON.parse(raw);
    return v && v.version === 1 && /^[0-9a-f]{32}$/.test(v.salt) && /^[0-9a-f]{64}$/.test(v.hash) ? v : null;
  } catch (error) {
    return null;
  }
}

function pinGatewayLogin_(pin) {
  if (typeof pin !== 'string' || !/^[0-9]{6}$/.test(pin)) {
    throw pinGatewayError_('INVALID_PIN', 'Masukkan PIN enam digit.');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw pinGatewayError_('BUSY', 'Sistem sibuk. Cuba sebentar lagi.');
  try {
    const props = PropertiesService.getScriptProperties();
    const all = props.getProperties();
    const pepper = all[STAFF_PIN_CONFIG_.pepperKey];
    if (!pepper) throw pinGatewayError_('UNAVAILABLE', 'Log masuk PIN belum tersedia.');

    const now = Date.now();
    const failureLog = JSON.parse(all[PIN_GATEWAY_ATTEMPTS_] || '[]')
      .filter(time => typeof time === 'number' && now - time < 24 * 60 * 60 * 1000);
    if (failureLog.length >= 18 || failureLog.filter(time => now - time < 15 * 60 * 1000).length >= 5) {
      throw pinGatewayError_('LOCKED', 'Terlalu banyak cubaan PIN. Cuba lagi kemudian atau hubungi urus setia.');
    }
    let identity = null;
    let matches = 0;
    for (const user of pinGatewayUsers_()) {
      const record = pinGatewayRecord_(all, user.id);
      if (!record) continue;
      const valid = staffPinEqual_(staffPinMac_(pepper, user.id, record.salt, pin), record.hash);
      if (valid) {
        matches++;
        if (Number(record.lockUntil || 0) <= now) identity = {user: user, hash: record.hash};
      }
    }
    if (matches !== 1 || !identity) {
      props.setProperty(PIN_GATEWAY_ATTEMPTS_, JSON.stringify(failureLog.concat(now)));
      throw pinGatewayError_('INVALID_PIN', 'PIN tidak sah atau dikunci sementara.');
    }

    const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
    CacheService.getScriptCache().put('ipvs:' + pinGatewayDigest_(token), JSON.stringify({
      user: identity.user,
      pinHash: identity.hash
    }), PIN_GATEWAY_TTL_);
    return {token: token, profile: pinGatewayProfile_(identity.user)};
  } finally {
    lock.releaseLock();
  }
}

function pinGatewayProfile_(user) {
  return {name: user.name, role: user.id === PIN_GATEWAY_ADMIN_ID_ && user.admin === true ? 'admin' : 'staff'};
}

function pinGatewaySession_(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    throw pinGatewayError_('AUTH', 'Log masuk menggunakan PIN.');
  }
  const key = 'ipvs:' + pinGatewayDigest_(token);
  const raw = CacheService.getScriptCache().get(key);
  if (!raw) throw pinGatewayError_('AUTH', 'Sesi tamat. Log masuk semula.');
  const session = JSON.parse(raw);
  const props = PropertiesService.getScriptProperties();
  const storage = {};
  const property = staffPinPropertyKey_(session.user.id);
  storage[property] = props.getProperty(property);
  const record = pinGatewayRecord_(storage, session.user.id);
  if (!record || !staffPinEqual_(record.hash, session.pinHash) || Number(record.lockUntil || 0) > Date.now()) {
    CacheService.getScriptCache().remove(key);
    throw pinGatewayError_('AUTH', 'Sesi tamat. Log masuk semula.');
  }
  return session.user;
}

function requireAdmin_() {
  if (!pinGatewayIdentity_ || pinGatewayIdentity_.id !== PIN_GATEWAY_ADMIN_ID_) {
    throw pinGatewayError_('ADMIN_ONLY', 'PIN ini tiada akses Admin.');
  }
  if (!pinGatewayAdminConfirmed_) {
    const active = pinGatewayUsers_().filter(user => user.id === pinGatewayIdentity_.id && user.admin);
    if (active.length !== 1) throw pinGatewayError_('ADMIN_ONLY', 'PIN ini tiada akses Admin.');
    pinGatewayAdminConfirmed_ = true;
  }
  return pinGatewayIdentity_.email || pinGatewayIdentity_.id;
}

function pinGatewayReceipt_(user, requestId) {
  const id = normaliseComplaintRequestId_(requestId);
  const db = getDevDatabase_();
  const sheet = db.getSheetByName('ADUAN');
  requireComplaintIdempotencyColumns_(sheet);
  const found = findComplaintRequest_(sheet, id);
  if (found && pinGatewayUsers_().filter(entry => entry.name === user.name).length === 1) {
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 14).getValues();
    const belongs = rows.some(row => String(row[13]).trim().toLowerCase() === id &&
      String(row[3]).trim() === user.name);
    if (belongs) return {found: true, requestId: id, complaintId: found.complaintId};
  }
  return {found: false, requestId: id};
}

function pinGatewayDispatch_(request) {
  if (request.method === 'login') {
    if (request.args.length !== 1) throw pinGatewayError_('BAD_REQUEST', 'Permintaan log masuk tidak sah.');
    return pinGatewayLogin_(request.args[0]);
  }
  const user = pinGatewaySession_(request.token);
  pinGatewayIdentity_ = user;
  const args = request.args;
  switch (request.method) {
    case 'session': return pinGatewayProfile_(user);
    case 'logout': {
      CacheService.getScriptCache().remove('ipvs:' + pinGatewayDigest_(request.token));
      return {signedOut: true};
    }
    case 'getFormOptions': return {staff: [{id: user.id, name: user.name}]};
    case 'checkComplaintSubmissionStatus': return pinGatewayReceipt_(user, args[0]);
    case 'submitComplaint': {
      const form = args[0];
      if (!form || typeof form !== 'object' || Array.isArray(form)) {
        throw pinGatewayError_('BAD_REQUEST', 'Maklumat aduan tidak sah.');
      }
      return submitComplaintForPinSession_({
        staffId: user.id,
        location: form.location,
        description: form.description,
        images: form.images,
        requestId: form.requestId
      });
    }
    case 'getAdminComplaints': requireAdmin_(); return getAdminComplaints();
    case 'getAdminComplaintImages': requireAdmin_(); return getAdminComplaintImages(args[0]);
    case 'getAdminActionHistory': requireAdmin_(); return getAdminActionHistory(args[0]);
    case 'checkAdminActionSaveStatus': requireAdmin_(); return checkAdminActionSaveStatus(args[0]);
    case 'saveAdminAction': requireAdmin_(); return saveAdminAction(args[0]);
    default: throw pinGatewayError_('BAD_REQUEST', 'Operasi tidak tersedia.');
  }
}


function submitComplaintForPinSession_(payload) {
  if (!pinGatewayIdentity_ || pinGatewayIdentity_.id !== payload.staffId) {
    throw pinGatewayError_('AUTH', 'Log masuk menggunakan PIN.');
  }
  if (!payload || typeof payload !== 'object') {
    throw new Error('Maklumat aduan tidak sah.');
  }

  const staffId = String(
    payload.staffId || ''
  ).trim();

  const requestId = normaliseComplaintRequestId_(payload.requestId);

  const location = String(
    payload.location || ''
  ).trim();

  const description = String(
    payload.description || ''
  ).trim();

  if (!staffId) {
    throw new Error('Sila pilih nama.');
  }

  if (location.length === 0) {
  throw new Error(
    'Sila nyatakan lokasi kerosakan.'
  );
}

if (location.length > 150) {
  throw new Error(
    'Lokasi tidak boleh melebihi 150 aksara.'
  );
}

  if (description.length < 5 ||
      description.length > 2000) {
    throw new Error(
      'Keterangan mestilah 5 hingga 2000 aksara.'
    );
  }

  // Sekatan kasar jumlah aduan sehari.
  // Bukan perlindungan spam yang lengkap.
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(30000)) {
    throw new Error(
      'Sistem sedang sibuk. Cuba sebentar lagi.'
    );
  }

  try {
    const ss = getDevDatabase_();

    const userSheet =
      ss.getSheetByName('PENGGUNA');

    const complaintSheet =
      ss.getSheetByName('ADUAN');

    if (!userSheet || !complaintSheet) {
      throw new Error(
        'Struktur database tidak lengkap.'
      );
    }

    // Sahkan ID staf berdasarkan spreadsheet.
    const userLastRow = userSheet.getLastRow();

    if (userLastRow < 2) {
      throw new Error(
        'Senarai staf masih kosong.'
      );
    }

    const users = userSheet.getRange(
      2, 1, userLastRow - 1, 5
    ).getValues();

    const user = users.find(function(row) {
      return String(row[0]).trim() === staffId &&
             String(row[2]).trim() !== '';
    });

    if (!user) {
      throw new Error(
        'Nama pelapor tidak ditemui.'
      );
    }


    // Semak durable receipt sebelum had harian, ID, atau upload.
    requireComplaintIdempotencyColumns_(complaintSheet);
    const requestHash = complaintRequestHash_(
      staffId, location, description, payload.images || []
    );
    const existing = findComplaintRequest_(complaintSheet, requestId);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new Error(
          'ID penghantaran sudah digunakan untuk aduan berlainan. ' +
          'Hubungi urus setia sebelum menghantar semula.'
        );
      }
      return complaintReceipt_(existing.complaintId, requestId, true);
    }

    const now = new Date();

    // Had global asas: maksimum 100
    // aduan dalam satu hari.
    const today = Utilities.formatDate(
      now,
      'Asia/Kuala_Lumpur',
      'yyyy-MM-dd'
    );

    const props = PropertiesService
      .getScriptProperties();

    const countKey = 'DEV_ADUAN_COUNT_' + today;

    const currentCount = Number(
      props.getProperty(countKey) || 0
    );

    if (currentCount >= 100) {
      throw new Error(
        'Had aduan harian dicapai. ' +
        'Hubungi urus setia.'
      );
    }

    const id = nextComplaintId_(
      complaintSheet
    );

    const row = [
      id,                           // ADUAN_ID
      now,                          // TARIKH_ADUAN
      '',                           // PELAPOR_EMAIL
      safeSheetText_(user[2]),      // PELAPOR_NAMA
      safeSheetText_(user[3]),      // PELAPOR_UNIT
      safeSheetText_(location),     // LOKASI
      '',                           // KATEGORI
      safeSheetText_(description),  // KETERANGAN
      'BAHARU',                     // STATUS
      'NORMAL',                     // KEUTAMAAN
      '',                           // GAMBAR_FILE_IDS
      now,                          // TARIKH_KEMASKINI
      '',                           // TARIKH_SELESAI
      requestId,                    // REQUEST_ID (N)
      requestHash                   // REQUEST_HASH (O)
    ];

    
    // Simpan gambar sebelum merekodkan aduan.
    let savedImageIds = [];
    let appendAttempted = false;

    try {
      savedImageIds = saveComplaintImages_(
        id,
        payload.images || []
      );

      // Kolum K: GAMBAR_FILE_IDS
      row[10] = savedImageIds.join(',');

      // Receipt dan aduan direkodkan dalam baris yang sama.
      appendAttempted = true;
      complaintSheet.appendRow(row);

    } catch (error) {
      // Jika appendRow melaporkan ralat selepas berjaya menulis,
      // pastikan receipt dahulu sebelum memadam gambar.
      if (appendAttempted) {
        let persisted;
        try {
          persisted = findComplaintRequest_(complaintSheet, requestId);
        } catch (readError) {
          throw new Error(
            'Status simpanan belum dapat dipastikan. ' +
            'Hubungi urus setia sebelum menghantar semula.'
          );
        }
        if (persisted) {
          if (persisted.requestHash !== requestHash) {
            throw new Error('Rekod penghantaran tidak sepadan.');
          }
          return complaintReceipt_(persisted.complaintId, requestId, true);
        }
      }

      // Hanya bersihkan gambar jika rekod disahkan tiada.
      savedImageIds.forEach(function(fileId) {
        try {
          DriveApp.getFileById(fileId)
            .setTrashed(true);
        } catch (cleanupError) {
          console.error(cleanupError);
        }
      });

      throw error;
    }

    try {
      props.setProperty(
        countKey,
        String(currentCount + 1)
      );
    } catch (counterError) {
      console.error(counterError);
    }


    return complaintReceipt_(id, requestId, false);

  } finally {
    lock.releaseLock();
  }
}

const ACTION_CONFIG = Object.freeze({
  statuses: [
    'BAHARU',
    'DALAM_SEMAKAN',
    'DALAM_TINDAKAN',
    'SELESAI',
    'DITOLAK'
  ],
  maxAssigneeLength: 150,
  maxNoteLength: 2000
});

function actionText_(value) {
  return String(value == null ? '' : value).trim();
}

function validActionDate_(value) {
  if (!value) return true;

  const text = actionText_(value);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return false;
  }

  const parts = text.split('-').map(Number);

  const date = new Date(Date.UTC(
    parts[0],
    parts[1] - 1,
    parts[2]
  ));

  return date.getUTCFullYear() === parts[0] &&
    date.getUTCMonth() === parts[1] - 1 &&
    date.getUTCDate() === parts[2];
}

function validateAdminAction_(payload) {
  if (!payload || typeof payload !== 'object' ||
      Array.isArray(payload)) {
    throw new Error('Maklumat tindakan tidak sah.');
  }

  const complaintId = actionText_(payload.complaintId);
  const actionId = actionText_(payload.actionId);
  const status = actionText_(payload.status);
  const assignee = actionText_(payload.assignee);
  const note = actionText_(payload.note);
  const targetDate = actionText_(payload.targetDate);

  if (!/^IPV-\d{4}-\d{4,}$/.test(complaintId)) {
    throw new Error('Nombor aduan tidak sah.');
  }

  if (!ACTION_CONFIG.statuses.includes(status)) {
    throw new Error('Status aduan tidak sah.');
  }

  if (assignee.length < 3 ||
      assignee.length > ACTION_CONFIG.maxAssigneeLength) {
    throw new Error(
      'Pihak bertanggungjawab mesti 3 hingga 150 aksara.'
    );
  }

  if (note.length < 10 ||
      note.length > ACTION_CONFIG.maxNoteLength) {
    throw new Error(
      'Catatan mesti 10 hingga 2000 aksara.'
    );
  }

  if (!validActionDate_(targetDate)) {
    throw new Error('Format tarikh sasaran tidak sah.');
  }

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

if (!uuidPattern.test(actionId)) {
  throw new Error('ID permintaan tindakan tidak sah.');
}


return {
  actionId: actionId,
  complaintId: complaintId,
  status: status,
  assignee: assignee,
  note: note,
  targetDate: targetDate
};

}

function safeActionText_(value) {
  const text = actionText_(value);

  // Elakkan formula injection dalam Sheets.
  if (/^[\s]*[=+\-@]/.test(text)) {
    return "'" + text;
  }

  return text;
}

function assertActionIdNotUsed_(tindakanSheet, actionId) {
  const lastRow = tindakanSheet.getLastRow();

  if (lastRow < 2) {
    return;
  }

  const ids = tindakanSheet
    .getRange(2, 1, lastRow - 1, 1)
    .getValues();

  const normalizedId = actionText_(actionId).toLowerCase();

  const alreadyExists = ids.some(function(row) {
    return actionText_(row[0]).toLowerCase() === normalizedId;
  });

  if (alreadyExists) {
    throw new Error(
      'ID permintaan ini sudah direkodkan. ' +
      'Tiada tindakan baharu disimpan. ' +
      'Sila semak sejarah tindakan sebelum mencuba semula.'
    );
  }
}

function saveAdminAction(payload) {
  // Semak identiti pada backend.
  const adminEmail = requireAdmin_();

  // Validasi sebelum menyentuh database.
  const input = validateAdminAction_(payload);

  const lock = LockService.getScriptLock();

  if (!lock.tryLock(30000)) {
    throw new Error(
      'Sistem sedang sibuk. Cuba sebentar lagi.'
    );
  }

  try {
    const ss = getDevDatabase_();

    // Pastikan database pembangunan.
    if (ss.getName() !==
        'iADUAN_IPV_DATABASE_DEV') {
      throw new Error(
        'Database pembangunan tidak sepadan.'
      );
    }

    const aduanSheet = ss.getSheetByName('ADUAN');
    const tindakanSheet =
      ss.getSheetByName('TINDAKAN');

    if (!aduanSheet || !tindakanSheet) {
      throw new Error(
        'Tab database tidak lengkap.'
      );
    }
    
assertActionIdNotUsed_(tindakanSheet, input.actionId);


    const lastRow = aduanSheet.getLastRow();

    if (lastRow < 2) {
      throw new Error('Tiada rekod aduan.');
    }

    const ids = aduanSheet.getRange(
      2, 1, lastRow - 1, 1
    ).getValues();

    const matchIndex = ids.findIndex(
      function(row) {
        return String(row[0]).trim() ===
          input.complaintId;
      }
    );

    if (matchIndex === -1) {
      throw new Error('Aduan tidak ditemui.');
    }

    const rowNumber = matchIndex + 2;

    const currentStatus = String(
      aduanSheet.getRange(
        rowNumber, 9
      ).getValue()
    ).trim();

    if (!ACTION_CONFIG.statuses.includes(
      currentStatus
    )) {
      throw new Error(
        'Status asal aduan tidak sah.'
      );
    }

    const now = new Date();
 
const actionId = input.actionId;


    // Sediakan rekod sejarah tindakan.
    const actionRow = [
      actionId,
      input.complaintId,
      now,
      adminEmail,
      currentStatus,
      input.status,
      safeActionText_(input.note),
      safeActionText_(input.assignee),
      input.targetDate
    ];

    // Simpan nilai asal untuk pemulihan
    // jika berlaku kegagalan biasa.
    const oldUpdatedAt = aduanSheet
      .getRange(rowNumber, 12).getValue();

    const oldCompletedAt = aduanSheet
      .getRange(rowNumber, 13).getValue();

    const nextCompletedAt =
      input.status === 'SELESAI'
        ? (currentStatus === 'SELESAI' &&
           oldCompletedAt ? oldCompletedAt : now)
        : '';

    let historyRowNumber = null;

    try {
      // 1. Rekod sejarah tindakan dahulu.
      historyRowNumber =
        tindakanSheet.getLastRow() + 1;

      tindakanSheet
        .getRange(historyRowNumber, 1, 1, 9)
        .setValues([actionRow]);

      SpreadsheetApp.flush();

      // 2. Kemas kini status aduan.
      aduanSheet
        .getRange(rowNumber, 9)
        .setValue(input.status);

      aduanSheet
        .getRange(rowNumber, 12)
        .setValue(now);

      aduanSheet
        .getRange(rowNumber, 13)
        .setValue(nextCompletedAt);

      SpreadsheetApp.flush();

    } catch (error) {
      // Pemulihan terbaik bagi ralat biasa.
      // Jika gagal, rekod perlu disemak manual.
      let rollbackFailed = false;

      try {
        aduanSheet.getRange(
          rowNumber, 9
        ).setValue(currentStatus);

        aduanSheet.getRange(
          rowNumber, 12
        ).setValue(oldUpdatedAt);

        aduanSheet.getRange(
          rowNumber, 13
        ).setValue(oldCompletedAt);

        if (historyRowNumber !== null) {
          const savedId = String(
            tindakanSheet.getRange(
              historyRowNumber, 1
            ).getValue()
          );

          if (savedId === actionId) {
            tindakanSheet.deleteRow(
              historyRowNumber
            );
          }
        }

        SpreadsheetApp.flush();

      } catch (rollbackError) {
        rollbackFailed = true;
        console.error(rollbackError);
      }

      if (rollbackFailed) {
        throw new Error(
          'Ralat penyimpanan dan pemulihan. ' +
          'Semak ADUAN serta TINDAKAN ' +
          'sebelum mencuba semula.'
        );
      }

      throw new Error(
        'Gagal menyimpan tindakan. ' +
        'Semak rekod sebelum cuba lagi. ' +
        error.message
      );
    }

    return {
      success: true,
      actionId: actionId,
      complaintId: input.complaintId,
      previousStatus: currentStatus,
      newStatus: input.status,
      message: 'Tindakan berjaya disimpan.'
    };

  } finally {
    lock.releaseLock();
  }
}

function getAdminComplaints() {
  requireAdmin_();

  const ss = getDevDatabase_();

  const sheet = ss.getSheetByName('ADUAN');

  if (!sheet) {
    throw new Error('Tab ADUAN tidak ditemui.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return {
      total: 0,
      counts: {},
      complaints: []
    };
  }

  // Baca 13 kolum daripada tab ADUAN.
  const rows = sheet.getRange(
    2, 1, lastRow - 1, 13
  ).getValues();

  const complaints = rows
    .filter(function(row) {
      return String(row[0]).trim() !== '';
    })
    .map(function(row) {
      return {
        id: String(row[0] || ''),
        date: row[1] instanceof Date
          ? Utilities.formatDate(
              row[1],
              'Asia/Kuala_Lumpur',
              'dd/MM/yyyy HH:mm'
            )
          : String(row[1] || ''),
        reporter: String(row[3] || ''),
        unit: String(row[4] || ''),
        location: String(row[5] || ''),
        category: String(row[6] || ''),
        description: String(row[7] || ''),
        status: String(row[8] || ''),
        priority: String(row[9] || ''),
        imageCount: String(row[10] || '')
          .split(',')
          .filter(Boolean)
          .length
      };
    });

  // Aduan terbaharu dipaparkan dahulu.
  complaints.reverse();

  const counts = {
    BAHARU: 0,
    DALAM_SEMAKAN: 0,
    DALAM_TINDAKAN: 0,
    SELESAI: 0,
    DITOLAK: 0
  };

  complaints.forEach(function(item) {
    if (Object.prototype.hasOwnProperty.call(
      counts, item.status
    )) {
      counts[item.status]++;
    }
  });

  return {
    total: complaints.length,
    counts: counts,
    complaints: complaints
  };
}

function getAdminComplaintImages(complaintId) {
  requireAdmin_();

  const id = String(complaintId || '').trim();

  if (!/^IPV-\d{4}-\d{4,}$/.test(id)) {
    throw new Error('Nombor aduan tidak sah.');
  }

  const ss = getDevDatabase_();

  const sheet = ss.getSheetByName('ADUAN');

  if (!sheet) {
    throw new Error('Tab ADUAN tidak ditemui.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return [];
  }

  const rows = sheet.getRange(
    2, 1, lastRow - 1, 11
  ).getValues();

  const row = rows.find(function(item) {
    return String(item[0]).trim() === id;
  });

  if (!row) {
    throw new Error('Aduan tidak ditemui.');
  }

  const imageIds = String(row[10] || '')
    .split(',')
    .map(function(value) {
      return value.trim();
    })
    .filter(Boolean);

  if (imageIds.length > 3) {
    throw new Error(
      'Bilangan gambar melebihi had.'
    );
  }

  const images = imageIds.map(function(fileId, index) {
    const file = DriveApp.getFileById(fileId);

    // Had semakan keselamatan tambahan.
    if (![
      'image/jpeg',
      'image/png',
      'image/webp'
    ].includes(file.getMimeType())) {
      throw new Error(
        'Format gambar tidak dibenarkan.'
      );
    }

    if (file.getSize() > 5 * 1024 * 1024) {
      throw new Error(
        'Saiz gambar melebihi had.'
      );
    }

    const blob = file.getBlob();

    return {
      name: file.getName(),
      index: index + 1,
      mimeType: file.getMimeType(),
      dataUrl:
        'data:' + file.getMimeType() +
        ';base64,' +
        Utilities.base64Encode(blob.getBytes())
    };
  });

  return images;
}

function getAdminActionHistory(complaintId) {
  // Pengesahan admin pada backend.
  requireAdmin_();

  const id = String(complaintId || '').trim();

  if (!/^IPV-\d{4}-\d{4,}$/.test(id)) {
    throw new Error('Nombor aduan tidak sah.');
  }

  const ss = getDevDatabase_();

  if (ss.getName() !== 'iADUAN_IPV_DATABASE_DEV') {
    throw new Error('Database DEV tidak sepadan.');
  }

  const aduanSheet = ss.getSheetByName('ADUAN');
  const sheet = ss.getSheetByName('TINDAKAN');

  if (!aduanSheet || !sheet) {
    throw new Error('Tab database tidak lengkap.');
  }

  // Pastikan aduan benar-benar wujud.
  const aduanLastRow = aduanSheet.getLastRow();

  const aduanIds = aduanLastRow > 1
    ? aduanSheet.getRange(
        2, 1, aduanLastRow - 1, 1
      ).getValues()
    : [];

  const exists = aduanIds.some(function(row) {
    return String(row[0]).trim() === id;
  });

  if (!exists) {
    throw new Error('Aduan tidak ditemui.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return [];
  }

  const rows = sheet.getRange(
    2, 1, lastRow - 1, 9
  ).getValues();

  return rows
    .filter(function(row) {
      return String(row[1]).trim() === id;
    })
    .map(function(row) {
      const rawDate = row[2];

      return {
        actionId: String(row[0] || ''),
        date: rawDate instanceof Date
          ? Utilities.formatDate(
              rawDate,
              'Asia/Kuala_Lumpur',
              'dd/MM/yyyy HH:mm'
            )
          : String(rawDate || ''),
        admin: String(row[3] || ''),
        previousStatus: String(row[4] || ''),
        newStatus: String(row[5] || ''),
        note: String(row[6] || ''),
        assignee: String(row[7] || ''),
        targetDate: row[8] instanceof Date
          ? Utilities.formatDate(
              row[8],
              'Asia/Kuala_Lumpur',
              'yyyy-MM-dd'
            )
          : String(row[8] || '')
      };
    })
    .reverse();
}

function checkAdminActionSaveStatus(actionId) {
  requireAdmin_();

  const id = String(actionId || '').trim();

  // Terima UUID standard sahaja.
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (!uuidPattern.test(id)) {
    throw new Error('ID tindakan tidak sah.');
  }

  const ss = getDevDatabase_();

  if (ss.getName() !== 'iADUAN_IPV_DATABASE_DEV') {
    throw new Error('Database DEV tidak sepadan.');
  }

  const sheet = ss.getSheetByName('TINDAKAN');

  if (!sheet) {
    throw new Error('Tab TINDAKAN tidak ditemui.');
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < 2) {
    return {
      found: false,
      actionId: id
    };
  }

  const ids = sheet.getRange(
    2, 1, lastRow - 1, 1
  ).getValues();

  const found = ids.some(function(row) {
    return String(row[0] || '')
      .trim()
      .toLowerCase() === id.toLowerCase();
  });

  return {
    found: found,
    actionId: id
  };
}
