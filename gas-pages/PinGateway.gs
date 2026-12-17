/**
 * DEV PIN API. Deploy a separate version as the owner, with the public URL
 * used by the static site. This version serves JSON only. Existing owner-only
 * versions keep their original HTML routes.
 */
const PIN_GATEWAY_ATTEMPTS_ = 'IADUAN_PIN_GATEWAY_ATTEMPTS_V1';
const PIN_GATEWAY_TTL_ = 20 * 60;
const PIN_GATEWAY_MAIN_LOCATIONS_ = Object.freeze([
  'Asrama',
  'Blok latihan 1',
  'Blok Latihan 2',
  'Surau',
  'Dewan makan',
  'Pejabat pentadbiran',
  'Kuarters',
  'Lain-lain'
]);
let pinGatewayIdentity_ = null;

function doGet() {
  return pinGatewayOutput_({ok: true, service: 'iaduan-pin', version: 3});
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
    .map(row => ({id: String(row[0]).trim(), email: String(row[1]).trim(), name: String(row[2]).trim()}))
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
  return {name: user.name};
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

function pinGatewayComplaintStatuses_(sessionUser) {
  const users = pinGatewayUsers_();
  const user = users.find(entry => entry.id === sessionUser.id);
  if (!user) throw pinGatewayError_('AUTH', 'Log masuk menggunakan PIN.');
  const reporterName = pinGatewayReporterValue_(safeSheetText_(user.name));
  const reporterEmail = pinGatewayReporterValue_(user.email);
  const uniqueName = reporterName && users.filter(entry =>
    pinGatewayReporterValue_(safeSheetText_(entry.name)) === reporterName).length === 1;
  const uniqueEmail = reporterEmail && users.filter(entry =>
    pinGatewayReporterValue_(entry.email) === reporterEmail).length === 1;

  const sheet = getDevDatabase_().getSheetByName('ADUAN');
  if (!sheet) throw pinGatewayError_('UNAVAILABLE', 'Senarai aduan belum dapat dimuatkan.');
  const count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  const statuses = Object.values(COMPLAINT_STATUS);
  const reports = [];
  for (const row of sheet.getRange(2, 1, count, 12).getValues()) {
    const id = String(row[0] || '').trim();
    if (!id) continue;
    const email = pinGatewayReporterValue_(row[2]);
    const ownReport = email
      ? uniqueEmail && email === reporterEmail
      : uniqueName && pinGatewayReporterValue_(row[3]) === reporterName;
    if (!ownReport) continue;
    const status = String(row[8] || '').trim().toUpperCase();
    reports.push({
      id: id,
      filedAt: pinGatewayComplaintDate_(row[1]),
      location: String(row[5] || ''),
      status: statuses.includes(status) ? status : '',
      updatedAt: pinGatewayComplaintDate_(row[11])
    });
  }
  return reports.sort((a, b) => b.filedAt.localeCompare(a.filedAt) || b.id.localeCompare(a.id));
}

function pinGatewayReporterValue_(value) {
  return String(value || '').trim().normalize('NFC').toLowerCase();
}

function pinGatewayComplaintDate_(value) {
  return value instanceof Date && !isNaN(value.getTime())
    ? Utilities.formatDate(value, 'Asia/Kuala_Lumpur', 'yyyy-MM-dd')
    : '';
}

function pinGatewayLocation_(mainLocation, detail) {
  // Old installations submit only the original free-text location.
  if (mainLocation === undefined) return detail;
  if (!PIN_GATEWAY_MAIN_LOCATIONS_.includes(mainLocation)) {
    throw pinGatewayError_('BAD_REQUEST', 'Sila pilih lokasi utama yang sah.');
  }
  return mainLocation + ' — ' + detail;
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
    case 'getFormOptions': return {
      staff: [{id: user.id, name: user.name}],
      mainLocations: PIN_GATEWAY_MAIN_LOCATIONS_
    };
    case 'checkComplaintSubmissionStatus': return pinGatewayReceipt_(user, args[0]);
    case 'getMyComplaintStatuses': {
      if (args.length !== 0) throw pinGatewayError_('BAD_REQUEST', 'Format permintaan tidak sah.');
      return pinGatewayComplaintStatuses_(user);
    }
    case 'submitComplaint': {
      const form = args[0];
      if (!form || typeof form !== 'object' || Array.isArray(form)) {
        throw pinGatewayError_('BAD_REQUEST', 'Maklumat aduan tidak sah.');
      }
      return submitComplaintForPinSession_({
        staffId: user.id,
        mainLocation: form.mainLocation,
        location: form.location,
        description: form.description,
        images: form.images,
        requestId: form.requestId
      });
    }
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

  let location = String(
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

  location = pinGatewayLocation_(payload.mainLocation, location);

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
