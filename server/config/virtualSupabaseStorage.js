import crypto from 'node:crypto';

export function createVirtualSupabaseStorage({ bucket = 'chat-images', signedUrlSecret, ttlSeconds = 300 }) {
  const objects = new Map(); // objectPath -> { buffer, contentType, size, createdAt }

  function signPayload({ bucketName, objectPath, convId, userId, exp }) {
    const raw = `${bucketName}|${objectPath}|${convId}|${userId}|${exp}`;
    return crypto.createHmac('sha256', signedUrlSecret).update(raw).digest('hex');
  }

  function putObject(objectPath, buffer, contentType) {
    objects.set(objectPath, {
      buffer: Buffer.from(buffer),
      contentType: contentType || 'application/octet-stream',
      size: buffer.length,
      createdAt: Date.now(),
    });
    return { path: objectPath };
  }

  function getObject(objectPath) {
    return objects.get(objectPath) ?? null;
  }

  function createSignedUrl({ objectPath, convId, userId = '', expiresIn = ttlSeconds }) {
    const exp = Math.floor(Date.now() / 1000) + Math.max(10, Number(expiresIn || ttlSeconds));
    const sig = signPayload({ bucketName: bucket, objectPath, convId, userId, exp });
    const params = new URLSearchParams({
      path: objectPath,
      convId: String(convId || ''),
      uid: String(userId || ''),
      exp: String(exp),
      sig,
    });
    return `/api/storage/signed?${params.toString()}`;
  }

  function verifySignedUrlParams(query) {
    const objectPath = String(query?.path ?? '');
    const convId = String(query?.convId ?? '');
    const userId = String(query?.uid ?? '');
    const exp = Number(query?.exp ?? 0);
    const sig = String(query?.sig ?? '').toLowerCase();

    if (!objectPath || !convId || !Number.isFinite(exp) || !/^[0-9a-f]{64}$/.test(sig)) {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }
    if (Math.floor(Date.now() / 1000) > exp) {
      return { valid: false, reason: 'EXPIRED_URL' };
    }
    // Enforce that the signed path belongs to this conversation or receipt folder
    const validScope = objectPath.startsWith(`${convId}/`) || objectPath.startsWith(`receipts/${convId}/`);
    if (!validScope) {
      return { valid: false, reason: 'SCOPE_MISMATCH' };
    }

    const expected = signPayload({ bucketName: bucket, objectPath, convId, userId, exp });
    const a = Buffer.from(sig, 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }
    return { valid: true, objectPath, convId, userId };
  }

  return {
    isVirtual: true,
    bucket,
    putObject,
    getObject,
    createSignedUrl,
    verifySignedUrlParams,
  };
}
