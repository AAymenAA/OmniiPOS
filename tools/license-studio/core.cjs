'use strict';

const crypto = require('node:crypto');

const LICENSE_KEY_PREFIX = 'OMNI1';
const REG_CODE_PREFIX = 'OMNI-ID';

// Public verification key ONLY (matches OmniPOS client server/licensePublicKey.ts).
// Private signing keys are NEVER embedded or committed in this tool.
const DEFAULT_OMNIPOS_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEARVFlDT+TbAP2SJwE2HxbGmQ4DfCl1GMg2DKs0zbXPIw=
-----END PUBLIC KEY-----`;

function computeDeviceKeyHash(devicePublicKeySpkiB64) {
  return crypto
    .createHash('sha256')
    .update(String(devicePublicKeySpkiB64 || '').trim(), 'utf8')
    .digest('base64url');
}

function computeDeviceKeyId(devicePublicKeySpkiB64) {
  const hex = crypto
    .createHash('sha256')
    .update(String(devicePublicKeySpkiB64 || '').trim(), 'utf8')
    .digest('hex')
    .toUpperCase();
  return `DK-${hex.slice(0, 12)}`;
}

function parseServerIdentityInput(input) {
  const cleaned = String(input || '')
    .trim()
    .replace(/\s+/g, '');
  if (!cleaned) {
    throw new Error('Server Device Identity (OMNI-ID-... or OMNI-SRV-...) is required');
  }

  if (cleaned.startsWith(`${REG_CODE_PREFIX}-`)) {
    const encoded = cleaned.slice(REG_CODE_PREFIX.length + 1);
    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      throw new Error('Malformed OMNI-ID registration code (invalid encoding)');
    }
    const fp = typeof parsed?.fp === 'string' ? parsed.fp.trim().toUpperCase() : '';
    const pk = typeof parsed?.pk === 'string' ? parsed.pk.trim() : '';
    if (!/^OMNI-SRV-[A-Z0-9-]{6,}$/.test(fp) || !pk) {
      throw new Error('Malformed OMNI-ID payload (missing fingerprint or device public key)');
    }
    let pubObj;
    try {
      pubObj = crypto.createPublicKey({
        key: Buffer.from(pk, 'base64url'),
        format: 'der',
        type: 'spki',
      });
    } catch {
      throw new Error('OMNI-ID public key is not valid X.509 SPKI DER');
    }
    if (pubObj.asymmetricKeyType !== 'ec') {
      throw new Error('OMNI-ID registration code must contain an ECDSA P-256 public key');
    }

    return {
      format: 'v2-device-identity',
      serverFingerprint: fp,
      devicePublicKeySpkiB64: pk,
      dpk: computeDeviceKeyHash(pk),
      dkid: computeDeviceKeyId(pk),
    };
  }

  const upper = cleaned.toUpperCase();
  if (/^OMNI-SRV-[A-Z0-9-]{6,}$/.test(upper)) {
    return {
      format: 'v1-fingerprint-only',
      serverFingerprint: upper,
      devicePublicKeySpkiB64: null,
      dpk: null,
      dkid: null,
    };
  }

  throw new Error('Invalid identifier format (expected OMNI-ID-... or OMNI-SRV-XXXX-XXXX-XXXX)');
}

function derivePublicKeyFromPrivatePem(privateKeyPem) {
  const privKey = crypto.createPrivateKey(String(privateKeyPem || '').trim());
  if (privKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('Vendor signing key must be an Ed25519 private key');
  }
  const pubObj = crypto.createPublicKey(privKey);
  return pubObj.export({ type: 'spki', format: 'pem' }).toString().trim();
}

function publicKeyFingerprint(publicKeyPem) {
  const clean = String(publicKeyPem || '').trim();
  if (!clean) return '';
  return crypto.createHash('sha256').update(clean, 'utf8').digest('hex').toUpperCase().slice(0, 16);
}

function validatePrivateKeyMatchesPublic(privateKeyPem, expectedPublicKeyPem = DEFAULT_OMNIPOS_PUBLIC_KEY_PEM) {
  const derivedPub = derivePublicKeyFromPrivatePem(privateKeyPem);
  const expectedPub = crypto.createPublicKey(String(expectedPublicKeyPem).trim()).export({
    type: 'spki',
    format: 'pem',
  }).toString().trim();
  return {
    matches: derivedPub === expectedPub,
    derivedPublicKeyPem: derivedPub,
    keyFingerprint: publicKeyFingerprint(derivedPub),
    expectedFingerprint: publicKeyFingerprint(expectedPub),
  };
}

function generateVendorKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
    keyFingerprint: publicKeyFingerprint(publicKey),
  };
}

function issuePermanentLicense({
  privateKeyPem,
  publicKeyPem = DEFAULT_OMNIPOS_PUBLIC_KEY_PEM,
  serverIdentity,
  maxDevices = 4,
  customerName = 'OmniPOS Client',
  notes = '',
  nowMs = Date.now(),
}) {
  if (!privateKeyPem || !String(privateKeyPem).trim()) {
    throw new Error('Private signing key is not loaded in the Key Vault');
  }

  const parsedIdentity = parseServerIdentityInput(serverIdentity);
  const parsedMax = Number.parseInt(String(maxDevices), 10);
  if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 500) {
    throw new Error('Max allowed devices must be an integer between 1 and 500');
  }

  const cleanCustomer = String(customerName || '').trim().slice(0, 80) || 'OmniPOS Client';
  const cleanNotes = String(notes || '').trim().slice(0, 200);
  const licenseId = `LIC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const issuedAt = new Date(nowMs).toISOString();

  const payload = {
    v: parsedIdentity.dpk ? 2 : 1,
    id: licenseId,
    type: 'permanent',
    fp: parsedIdentity.serverFingerprint,
    ...(parsedIdentity.dpk ? { dpk: parsedIdentity.dpk } : {}),
    ...(parsedIdentity.dkid ? { dkid: parsedIdentity.dkid } : {}),
    maxDev: parsedMax,
    cust: cleanCustomer,
    iat: issuedAt,
    ...(cleanNotes ? { notes: cleanNotes } : {}),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .sign(null, Buffer.from(encodedPayload, 'utf8'), privateKeyPem)
    .toString('base64url');
  const activationKey = `${LICENSE_KEY_PREFIX}-${encodedPayload}.${signature}`;

  const verifyPub = String(publicKeyPem || DEFAULT_OMNIPOS_PUBLIC_KEY_PEM).trim();
  const verified = crypto.verify(
    null,
    Buffer.from(encodedPayload, 'utf8'),
    verifyPub,
    Buffer.from(signature, 'base64url')
  );
  if (!verified) {
    throw new Error(
      'Signing key does not match the embedded OmniPOS verification public key (server/licensePublicKey.ts)'
    );
  }

  return {
    activationKey,
    payload,
    summary: {
      licenseId,
      version: payload.v,
      customerName: cleanCustomer,
      serverFingerprint: parsedIdentity.serverFingerprint,
      deviceKeyId: parsedIdentity.dkid || null,
      maxDevices: parsedMax,
      notes: cleanNotes || null,
      issuedAt,
      activationKey,
    },
  };
}

function verifyLicenseKey({
  activationKey,
  publicKeyPem = DEFAULT_OMNIPOS_PUBLIC_KEY_PEM,
  expectedIdentity = '',
}) {
  const raw = String(activationKey || '')
    .trim()
    .replace(/\s+/g, '');
  if (!raw.startsWith(`${LICENSE_KEY_PREFIX}-`)) {
    return { valid: false, reason: 'INVALID_FORMAT', message: 'Key must start with OMNI1-' };
  }
  const body = raw.slice(LICENSE_KEY_PREFIX.length + 1);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= body.length - 1 || body.indexOf('.', dotIdx + 1) !== -1) {
    return { valid: false, reason: 'INVALID_FORMAT', message: 'Malformed activation key structure' };
  }
  const encodedPayload = body.slice(0, dotIdx);
  const signatureB64 = body.slice(dotIdx + 1);

  const verifyPub = String(publicKeyPem || DEFAULT_OMNIPOS_PUBLIC_KEY_PEM).trim();
  let verified = false;
  try {
    verified = crypto.verify(
      null,
      Buffer.from(encodedPayload, 'utf8'),
      verifyPub,
      Buffer.from(signatureB64, 'base64url')
    );
  } catch {
    verified = false;
  }

  if (!verified) {
    return { valid: false, reason: 'INVALID_SIGNATURE', message: 'Ed25519 signature verification failed' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD', message: 'Corrupted JSON payload' };
  }

  let identityMatch = null;
  if (expectedIdentity && String(expectedIdentity).trim()) {
    const expected = parseServerIdentityInput(expectedIdentity);
    const fpMatches = payload.fp === expected.serverFingerprint;
    const dpkMatches = !expected.dpk || !payload.dpk || payload.dpk === expected.dpk;
    identityMatch = {
      checked: true,
      fpMatches,
      dpkMatches,
      overallMatch: fpMatches && dpkMatches,
    };
    if (!identityMatch.overallMatch) {
      return {
        valid: false,
        reason: !fpMatches ? 'FINGERPRINT_MISMATCH' : 'DEVICE_IDENTITY_MISMATCH',
        message: !fpMatches
          ? `Fingerprint mismatch (license=${payload.fp}, expected=${expected.serverFingerprint})`
          : `TPM/CNG Device Key mismatch (license=${payload.dkid || 'none'}, expected=${expected.dkid})`,
        payload,
        identityMatch,
      };
    }
  }

  return {
    valid: true,
    reason: 'VALID',
    message: 'Valid OmniPOS Permanent License',
    payload,
    identityMatch,
  };
}

function buildLicenseExportFileContent(issued) {
  const s = issued.summary || issued;
  const lines = [
    '====================================================================',
    '                    OmniPOS — PERMANENT LICENSE                     ',
    '====================================================================',
    `License ID       : ${s.licenseId}`,
    `Customer / Store : ${s.customerName}`,
    `License Version  : v${s.version || 2}`,
    `Server ID (HW)   : ${s.serverFingerprint}`,
    ...(s.deviceKeyId ? [`Device Key (TPM) : ${s.deviceKeyId}`] : []),
    `Max Devices      : ${s.maxDevices}`,
    `Issued At        : ${s.issuedAt}`,
    ...(s.notes ? [`Notes            : ${s.notes}`] : []),
    '',
    'ACTIVATION KEY (Copy the entire line below and paste into OmniPOS):',
    '--------------------------------------------------------------------',
    s.activationKey,
    '--------------------------------------------------------------------',
  ];
  return `${lines.join('\n')}\n`;
}

module.exports = {
  DEFAULT_OMNIPOS_PUBLIC_KEY_PEM,
  LICENSE_KEY_PREFIX,
  REG_CODE_PREFIX,
  buildLicenseExportFileContent,
  computeDeviceKeyHash,
  computeDeviceKeyId,
  derivePublicKeyFromPrivatePem,
  generateVendorKeypair,
  issuePermanentLicense,
  parseServerIdentityInput,
  publicKeyFingerprint,
  validatePrivateKeyMatchesPublic,
  verifyLicenseKey,
};
