import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { AlertCircle, Camera, ImageUp, Keyboard, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { parseAndValidateAppointmentQrUrl } from '../../shared/appointmentQr';
import { Button } from './Button';

export interface AppointmentQrScanResult {
  appointmentId: string;
  trackingToken: string | null;
  mobile?: string | null;
}

interface AppointmentQrScannerModalProps {
  open: boolean;
  expectedAppUrl: string;
  onClose: () => void;
  onScanSuccess: (result: AppointmentQrScanResult) => void;
}

type CameraStatus =
  | 'initializing'
  | 'scanning'
  | 'insecure_context'
  | 'permission_denied'
  | 'no_camera'
  | 'camera_error';

function classifyCameraError(err: unknown): { status: CameraStatus; message: string } {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const msg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = `${name} ${msg}`.toLowerCase();

  if (
    lower.includes('notallowed') ||
    lower.includes('permission') ||
    lower.includes('denied')
  ) {
    return {
      status: 'permission_denied',
      message:
        'Camera permission was denied. Allow camera access in your browser settings, upload a QR screenshot, or close this window to enter your details manually.',
    };
  }
  if (
    lower.includes('notfound') ||
    lower.includes('devicenotfound') ||
    lower.includes('no camera') ||
    lower.includes('requested device not found')
  ) {
    return {
      status: 'no_camera',
      message:
        'No camera was found on this device. You can upload a QR screenshot below or enter your Appointment ID and Tracking Token manually.',
    };
  }
  return {
    status: 'camera_error',
    message:
      'Unable to start the camera scanner. Try uploading a QR screenshot below or enter your Appointment ID and Tracking Token manually.',
  };
}

export const AppointmentQrScannerModal: React.FC<AppointmentQrScannerModalProps> = ({
  open,
  expectedAppUrl,
  onClose,
  onScanSuccess,
}) => {
  const reactId = useId();
  const scannerRegionId = `mun-appt-qr-reader-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const handledScanRef = useRef(false);
  const isMountedRef = useRef(true);

  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('initializing');
  const [cameraMessage, setCameraMessage] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);

  const stopScanner = useCallback(async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (!instance) return;
    try {
      if (instance.isScanning) {
        await instance.stop();
      }
    } catch {
      // Ignore stop errors during teardown
    }
    try {
      instance.clear();
    } catch {
      // Ignore clear errors during teardown
    }
  }, []);

  const handleDecodedText = useCallback(
    async (decodedText: string) => {
      if (handledScanRef.current) return;
      const parsed = parseAndValidateAppointmentQrUrl(decodedText, expectedAppUrl);
      if (!parsed.ok) {
        if (isMountedRef.current) {
          setScanError(parsed.message);
        }
        return;
      }

      handledScanRef.current = true;
      await stopScanner();
      onScanSuccess({
        appointmentId: parsed.appointmentId,
        trackingToken: parsed.trackingToken,
        mobile: parsed.mobile,
      });
    },
    [expectedAppUrl, onScanSuccess, stopScanner]
  );

  const startCamera = useCallback(async () => {
    setScanError(null);
    setCameraMessage(null);
    handledScanRef.current = false;

    if (typeof window === 'undefined') return;

    const isSecure =
      window.isSecureContext ||
      window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';

    if (!isSecure) {
      setCameraStatus('insecure_context');
      setCameraMessage(
        'Camera scanning requires a secure HTTPS connection. Please open this page over HTTPS, upload a QR screenshot, or enter your Appointment ID and Tracking Token manually.'
      );
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setCameraStatus('no_camera');
      setCameraMessage(
        'Your browser does not support camera scanning on this device. Upload a QR screenshot below or enter your Appointment ID and Tracking Token manually.'
      );
      return;
    }

    setCameraStatus('initializing');
    await stopScanner();

    try {
      const html5Qr = new Html5Qrcode(scannerRegionId);
      scannerRef.current = html5Qr;
      await html5Qr.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: { width: 220, height: 220 },
          aspectRatio: 1,
        },
        (decodedText) => {
          void handleDecodedText(decodedText);
        },
        () => {
          // Ignore per-frame decode misses
        }
      );
      if (isMountedRef.current) {
        setCameraStatus('scanning');
      } else {
        await stopScanner();
      }
    } catch (err) {
      await stopScanner();
      if (!isMountedRef.current) return;
      const classified = classifyCameraError(err);
      setCameraStatus(classified.status);
      setCameraMessage(classified.message);
    }
  }, [handleDecodedText, scannerRegionId, stopScanner]);

  useEffect(() => {
    isMountedRef.current = true;
    if (!open) {
      void stopScanner();
      return () => {
        isMountedRef.current = false;
      };
    }

    const timer = window.setTimeout(() => {
      if (isMountedRef.current) {
        void startCamera();
      }
    }, 0);

    return () => {
      isMountedRef.current = false;
      window.clearTimeout(timer);
      void stopScanner();
    };
  }, [open, startCamera, stopScanner]);

  const handleClose = useCallback(() => {
    void stopScanner();
    onClose();
  }, [onClose, stopScanner]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setScanError(null);
    setUploadingImage(true);
    try {
      let scanner = scannerRef.current;
      const wasScanning = Boolean(scanner && scanner.isScanning);
      if (wasScanning && scanner) {
        await scanner.stop().catch(() => {});
      }
      if (!scanner) {
        scanner = new Html5Qrcode(scannerRegionId);
        scannerRef.current = scanner;
      }
      const decodedText = await scanner.scanFile(file, false);
      const parsed = parseAndValidateAppointmentQrUrl(decodedText, expectedAppUrl);
      if (!parsed.ok) {
        setScanError(parsed.message);
        if (wasScanning) {
          void startCamera();
        }
        return;
      }
      handledScanRef.current = true;
      await stopScanner();
      onScanSuccess({
        appointmentId: parsed.appointmentId,
        trackingToken: parsed.trackingToken,
        mobile: parsed.mobile,
      });
    } catch {
      setScanError(
        'Could not read a valid appointment QR code from that image. Try a clearer screenshot or enter your details manually.'
      );
      if (cameraStatus === 'scanning') {
        void startCamera();
      }
    } finally {
      if (isMountedRef.current) {
        setUploadingImage(false);
      }
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="appointment-qr-modal-title"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Camera className="h-4 w-4 text-[#0D2A6C] shrink-0" />
            <h3
              id="appointment-qr-modal-title"
              className="text-sm font-bold text-[#0B132B] truncate"
            >
              Scan Appointment QR Code
            </h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close QR scanner"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-[#0B132B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="relative rounded-lg border border-slate-200 bg-slate-950 overflow-hidden min-h-[240px] flex items-center justify-center">
            <div
              id={scannerRegionId}
              className={`w-full ${cameraStatus === 'scanning' || cameraStatus === 'initializing' ? 'block' : 'hidden'}`}
            />

            {cameraStatus === 'initializing' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/85 text-white text-xs gap-2 p-4 text-center">
                <RefreshCw className="h-5 w-5 animate-spin text-slate-300" />
                <span>Starting rear camera scanner...</span>
              </div>
            )}

            {(cameraStatus === 'insecure_context' ||
              cameraStatus === 'permission_denied' ||
              cameraStatus === 'no_camera' ||
              cameraStatus === 'camera_error') && (
              <div className="p-5 text-center space-y-2.5 bg-slate-50 w-full min-h-[240px] flex flex-col items-center justify-center">
                <ShieldAlert className="h-7 w-7 text-amber-600" />
                <p className="text-xs font-semibold text-[#0B132B]">
                  {cameraStatus === 'insecure_context'
                    ? 'HTTPS Required for Camera'
                    : cameraStatus === 'permission_denied'
                      ? 'Camera Permission Denied'
                      : cameraStatus === 'no_camera'
                        ? 'No Camera Detected'
                        : 'Camera Unavailable'}
                </p>
                <p className="text-xs text-slate-600 leading-relaxed max-w-xs">
                  {cameraMessage}
                </p>
                {cameraStatus !== 'insecure_context' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void startCamera()}
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                  >
                    Try Camera Again
                  </Button>
                )}
              </div>
            )}
          </div>

          {scanError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-[#E61C24]/5 border border-[#E61C24]/25 text-xs text-[#E61C24] flex items-start gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{scanError}</span>
            </div>
          )}

          <div className="space-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handleImageUpload(e)}
            />
            <Button
              type="button"
              variant="outline"
              className="w-full justify-center"
              loading={uploadingImage}
              onClick={() => fileInputRef.current?.click()}
              icon={<ImageUp className="h-4 w-4" />}
            >
              Upload QR Image
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full justify-center"
              onClick={handleClose}
              icon={<Keyboard className="h-4 w-4" />}
            >
              Enter Details Manually
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
