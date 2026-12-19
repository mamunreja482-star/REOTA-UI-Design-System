import { resolveApiUrl } from './authTokenStorage';
import { buildApiHeaders, extractApiErrorDetails } from './httpHeaders';
import {
  compressCustomerPhoto,
  validateCustomerPhotoFile,
} from '../utils/customerValidation';
import { isSafeStorageRelativePath } from '../../shared/photoPolicy';

export interface CustomerPhotoUploadResult {
  photoStoragePath: string;
  photoDownloadURL: string;
  fileSizeBytes: number;
  mimeType: string;
}

export class CustomerPhotoUploadError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly isStorageUnavailable: boolean;

  constructor(message: string, status = 500, code = 'UPLOAD_FAILED') {
    super(message);
    this.name = 'CustomerPhotoUploadError';
    this.status = status;
    this.code = code;
    this.isStorageUnavailable =
      status === 503 || code === 'STORAGE_NOT_ENABLED' || code === 'STORAGE_UNAVAILABLE';
  }
}

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Unable to read compressed photograph bytes for upload.'));
    reader.readAsDataURL(blob);
  });
}

function encodeStoragePathSegments(storagePath: string): string {
  return storagePath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export async function uploadCustomerPhotoToStorage(params: {
  customerId: string;
  file: File | Blob;
  fileName?: string;
  onProgress?: (percent: number) => void;
}): Promise<CustomerPhotoUploadResult> {
  const cleanCustomerId = String(params.customerId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanCustomerId) {
    throw new CustomerPhotoUploadError(
      '[invalid-argument] Valid Customer ID is required before uploading customer photograph.',
      422,
      'INVALID_CUSTOMER_ID'
    );
  }

  const rawValidationErr =
    params.file instanceof File
      ? validateCustomerPhotoFile({
          name: params.file.name,
          type: params.file.type || '',
          size: params.file.size,
        })
      : params.file.size <= 0
      ? 'Selected photograph file is empty or unreadable.'
      : params.file.size > 5 * 1024 * 1024
      ? 'Photograph size exceeds the 5 MB maximum limit.'
      : null;
  if (rawValidationErr) {
    throw new CustomerPhotoUploadError(rawValidationErr, 422, 'INVALID_PHOTO');
  }

  const resolvedName =
    params.fileName ||
    (params.file instanceof File ? params.file.name : `profile_${Date.now()}.jpg`);

  params.onProgress?.(10);
  const uploadFile = await compressCustomerPhoto(params.file, {
    maxWidth: 800,
    maxHeight: 800,
    targetMaxBytes: 15 * 1024,
    quality: 0.75,
    preferredFileName: resolvedName,
  });

  const validationErr = validateCustomerPhotoFile({
    name: uploadFile.name,
    type: uploadFile.type || 'image/jpeg',
    size: uploadFile.size,
  });
  if (validationErr) {
    throw new CustomerPhotoUploadError(validationErr, 422, 'INVALID_PHOTO');
  }

  params.onProgress?.(35);
  const base64 = await readBlobAsBase64(uploadFile);
  if (!base64) {
    throw new CustomerPhotoUploadError('Photograph payload is empty.', 422, 'EMPTY_PHOTO');
  }

  params.onProgress?.(55);
  const headers = buildApiHeaders({
    contentType: 'application/json',
    includeAuth: true,
    includeCsrf: true,
  });

  let res: Response;
  try {
    res = await fetch(resolveApiUrl('/api/erp/storage/upload'), {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        folder: `customers/${cleanCustomerId}`,
        fileName: uploadFile.name,
        contentType: uploadFile.type || 'image/jpeg',
        imageOnly: true,
        base64,
      }),
    });
  } catch {
    throw new CustomerPhotoUploadError(
      'Network error while contacting authenticated photograph upload service.',
      503,
      'STORAGE_UNAVAILABLE'
    );
  }

  const body = (await res.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
    data?: {
      storagePath?: string;
      downloadUrl?: string;
      fileSizeBytes?: number;
      mimeType?: string;
      code?: string;
    } | null;
  } | null;

  if (!res.ok || !body?.success || !body.data?.storagePath || !body.data?.downloadUrl) {
    const details = extractApiErrorDetails(
      res.status,
      body,
      `Photograph upload failed with HTTP ${res.status}.`
    );
    const errCode =
      details.code && !details.code.startsWith('HTTP_')
        ? details.code
        : res.status === 401
          ? 'UNAUTHENTICATED'
          : res.status === 403
            ? 'FORBIDDEN'
            : res.status === 503
              ? 'STORAGE_UNAVAILABLE'
              : 'UPLOAD_FAILED';
    throw new CustomerPhotoUploadError(details.message, res.status || 500, errCode);
  }

  params.onProgress?.(100);
  return {
    photoStoragePath: body.data.storagePath,
    photoDownloadURL: body.data.downloadUrl,
    fileSizeBytes: Number(body.data.fileSizeBytes || uploadFile.size),
    mimeType: String(body.data.mimeType || uploadFile.type || 'image/jpeg'),
  };
}

export async function deleteCustomerPhotoFromStorage(photoStoragePath?: string | null): Promise<void> {
  const cleanPath = String(photoStoragePath || '').trim();
  if (!cleanPath || cleanPath.startsWith('local_fallback/')) return;
  if (!isSafeStorageRelativePath(cleanPath, new Set(['customers']))) return;

  const headers = buildApiHeaders({
    contentType: null,
    includeAuth: true,
    includeCsrf: true,
  });

  try {
    await fetch(
      resolveApiUrl(`/api/erp/storage/files/${encodeStoragePathSegments(cleanPath)}`),
      {
        method: 'DELETE',
        credentials: 'include',
        headers,
      }
    );
  } catch {
    // Non-fatal cleanup error
  }
}
