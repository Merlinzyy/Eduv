import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { createVirtualSupabaseStorage } from '../config/virtualSupabaseStorage.js';
import { fail } from '../utils/helpers.js';

export const MAX_CHAT_FILES_PER_SEND = 10;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB
export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10MB (strictly < 10MB total per send)

const IMAGE_MIMES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
]);

const DOC_MIMES = new Map([
  ['application/pdf', '.pdf'],
  ['application/msword', '.doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-excel', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/vnd.ms-powerpoint', '.ppt'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  ['text/plain', '.txt'],
  ['text/csv', '.csv'],
  ['application/zip', '.zip'],
  ['application/x-zip-compressed', '.zip'],
]);

const DOC_EXTENSIONS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.zip',
]);

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.flv', '.wmv', '.m4v',
  '.3gp', '.3g2', '.mpeg', '.mpg', '.ogv', '.ts', '.mts', '.m2ts', '.vob',
]);

const VIDEO_MIMES = new Set([
  'application/mp4',
  'application/x-matroska',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/ogg',
]);

function hasVideoMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (!['avif', 'avis', 'mif1'].includes(brand)) return true;
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'AVI ') return true;
  if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56 && buf[3] === 0x01) return true;
  if (
    buf.length >= 8 &&
    buf[0] === 0x30 && buf[1] === 0x26 && buf[2] === 0xb2 && buf[3] === 0x75 &&
    buf[4] === 0x8e && buf[5] === 0x66 && buf[6] === 0xcf && buf[7] === 0x11
  ) return true;
  return false;
}

export function validateChatAttachment(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    fail(400, 'Vui lòng chọn ảnh hoặc tệp để gửi.');
  }

  const mime = String(file.mimetype || '').toLowerCase().split(';')[0].trim();
  const ext = extname(String(file.originalname || '')).toLowerCase();

  if (mime.startsWith('video/') || VIDEO_MIMES.has(mime) || VIDEO_EXTENSIONS.has(ext) || hasVideoMagicBytes(file.buffer)) {
    fail(400, 'Không hỗ trợ gửi video trong cuộc trò chuyện. Chỉ cho phép gửi ảnh hoặc tệp tài liệu.');
  }

  if (IMAGE_MIMES.has(mime)) {
    if (file.buffer.length > MAX_IMAGE_BYTES) {
      fail(400, 'Mỗi ảnh gửi lên không được vượt quá 5MB.');
    }
    return {
      kind: 'image',
      mime,
      ext: IMAGE_MIMES.get(mime),
    };
  }

  if (DOC_MIMES.has(mime) || (mime === 'application/octet-stream' && DOC_EXTENSIONS.has(ext))) {
    if (file.buffer.length >= MAX_FILE_BYTES) {
      fail(400, 'Tệp tài liệu phải nhỏ hơn 10MB.');
    }
    return {
      kind: 'file',
      mime: mime === 'application/octet-stream' ? 'application/octet-stream' : mime,
      ext: DOC_MIMES.get(mime) || ext,
    };
  }

  fail(400, 'Định dạng tệp không được hỗ trợ. Chỉ chấp nhận ảnh (JPEG, PNG, WebP, GIF) hoặc tài liệu (PDF, Word, Excel, PowerPoint, TXT, CSV, ZIP).');
}

export function validateChatBatch(files) {
  if (!Array.isArray(files) || files.length === 0) {
    fail(400, 'Vui lòng chọn ít nhất 1 ảnh hoặc tệp để gửi.');
  }
  if (files.length > MAX_CHAT_FILES_PER_SEND) {
    fail(400, 'Chỉ được gửi tối đa 10 ảnh/tệp trong một lần gửi.');
  }
  const totalBytes = files.reduce((sum, f) => sum + (f?.buffer?.length ?? f?.size ?? 0), 0);
  if (totalBytes >= MAX_FILE_BYTES) {
    fail(400, 'Tổng dung lượng các tệp gửi lên trong một lần phải nhỏ hơn 10MB.');
  }
  return files.map(file => ({
    file,
    validated: validateChatAttachment(file),
  }));
}

export function createStorageService({ env, supabase }) {
  const bucket = env.supabaseBucket || 'chat-images';
  const virtualStorage = supabase
    ? null
    : createVirtualSupabaseStorage({
        bucket,
        signedUrlSecret: env.signedUrlSecret,
        ttlSeconds: env.signedUrlTtlSeconds,
      });

  async function uploadPrivateObject(objectPath, buffer, contentType) {
    if (supabase) {
      const { error } = await supabase.storage
        .from(bucket)
        .upload(objectPath, buffer, { contentType, upsert: false });
      if (error) {
        throw new Error(`Supabase Storage upload failed: ${error.message}`);
      }
      return { objectPath, provider: 'supabase_private' };
    }
    virtualStorage.putObject(objectPath, buffer, contentType);
    return { objectPath, provider: 'virtual_supabase_private' };
  }

  async function getSignedUrl(objectPath, convId, userId = '') {
    if (!objectPath) return null;
    if (supabase) {
      const ttl = Math.max(60, Number(env.signedUrlTtlSeconds || 300));
      const { data, error } = await supabase.storage.from(bucket).createSignedUrl(objectPath, ttl);
      if (error) {
        throw new Error(`Supabase createSignedUrl failed: ${error.message}`);
      }
      return data.signedUrl;
    }
    return virtualStorage.createSignedUrl({
      objectPath,
      convId,
      userId,
      expiresIn: env.signedUrlTtlSeconds,
    });
  }

  async function saveChatAttachments(conversationId, files) {
    const validatedItems = validateChatBatch(files);
    const saved = [];
    for (const { file, validated } of validatedItems) {
      const filename = `${randomUUID()}${validated.ext}`;
      const objectPath = `${conversationId}/${filename}`;
      const uploaded = await uploadPrivateObject(objectPath, file.buffer, validated.mime);
      saved.push({
        messageType: validated.kind,
        objectPath: uploaded.objectPath,
        name: file.originalname || filename,
        mime: validated.mime,
        size: file.buffer.length,
        provider: uploaded.provider,
      });
    }
    return saved;
  }

  async function saveReceiptImage(orderCode, file) {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      fail(400, 'Vui lòng tải lên ảnh biên lai chuyển khoản.');
    }
    const validated = validateChatAttachment(file);
    if (validated.kind !== 'image') {
      fail(400, 'Biên lai chuyển khoản phải là tệp ảnh (JPEG, PNG, WebP, GIF).');
    }
    const filename = `${randomUUID()}${validated.ext}`;
    const objectPath = `receipts/${orderCode}/${filename}`;
    const uploaded = await uploadPrivateObject(objectPath, file.buffer, validated.mime);
    return {
      objectPath: uploaded.objectPath,
      mime: validated.mime,
      size: file.buffer.length,
      provider: uploaded.provider,
    };
  }

  function resolveVirtualSignedObject(query) {
    if (!virtualStorage) {
      fail(404, 'Đường dẫn lưu trữ ảo không khả dụng khi dùng Supabase Cloud.');
    }
    const check = virtualStorage.verifySignedUrlParams(query);
    if (!check.valid) {
      const msg = check.reason === 'EXPIRED_URL'
        ? 'Liên kết tệp đã hết hạn (Signed URL expired).'
        : 'Bạn không có quyền truy cập tệp này hoặc chữ ký không hợp lệ.';
      fail(403, msg);
    }
    const obj = virtualStorage.getObject(check.objectPath);
    if (!obj) fail(404, 'Không tìm thấy tệp trong bộ nhớ lưu trữ.');
    return obj;
  }

  return {
    validateChatAttachment,
    validateChatBatch,
    saveChatAttachments,
    saveReceiptImage,
    getSignedUrl,
    resolveVirtualSignedObject,
  };
}
