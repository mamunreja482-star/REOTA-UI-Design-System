import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Bell,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Lock,
  MessageCircle,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  User,
  X,
} from 'lucide-react';
import { BRAND } from '../assets/brand';
import { BrandLogo } from '../components/BrandLogo';
import { ToastMessage, UserProfile } from '../modules/types';
import {
  confirmFirebasePasswordReset,
  verifyFirebasePasswordResetOobCode,
} from '../services/firebase';
import {
  SecurityApiError,
  securityRequest,
  setAuthToken,
  setCsrfToken,
} from '../services/securityApi';
import { resolveApiUrl } from '../services/authTokenStorage';

export interface LoginPageProps {
  initialUserId?: string;
  initialSuccessBanner?: string | null;
  initialResetOobCode?: string | null;
  onClearResetOobCode?: () => void;
  onLoginSuccess: (
    user: UserProfile,
    permissions: Record<string, boolean>,
    sessionMeta?: { expiresAt?: string; rememberMe?: boolean }
  ) => void;
  onShowToast?: (
    type: ToastMessage['type'],
    title: string,
    description?: string
  ) => void;
}

type AuthStep =
  | 'LOGIN'
  | 'DEVICE_PENDING'
  | 'FORGOT_PASSWORD'
  | 'OOB_RESET';

interface CaptchaChallengeData {
  provider?: string;
  siteKey?: string;
  challengeId: string;
  svg: string;
  questionHint?: string;
}

interface PendingDeviceInfo {
  deviceId: string;
  deviceName?: string;
  browserInfo?: string;
  osInfo?: string;
  quotaExceeded?: boolean;
  approvedDeviceCount?: number;
  maxApprovedDevices?: number;
}

interface PublicReviewItem {
  id: string;
  author: string;
  serviceName: string;
  rating: number;
  comment: string;
  createdAt: string;
}

interface PublicNoticeItem {
  id: string;
  refNo?: string;
  date: string;
  title: string;
  category: 'ANNOUNCEMENT' | 'HOLIDAY' | 'WORKING_DAY';
  noticeCategory?: string;
  pdfUrl?: string;
  fileName?: string;
  publishedAt?: string | null;
}

function isSafeNoticePdfUrl(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || /^(javascript:|data:|blob:|vbscript:)/i.test(trimmed)) return false;
  if (/^\/api\/public\/portal\/notices\/[^/\s"'<>]+\/pdf$/i.test(trimmed)) return true;
  return /^https:\/\/[^\s"'<>]+$/i.test(trimmed);
}

const CENTER_MAPS_URL =
  'https://www.google.com/maps/search/?api=1&query=Village+Mamudpur+Chowmatha+More+Juginda+Domkal+Murshidabad+West+Bengal+742406';

const WHATSAPP_URL = 'https://wa.me/918101352105';

function resolveCaptchaImageSrc(rawSvg: string): string {
  const trimmed = rawSvg.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) return trimmed;
  return `data:image/svg+xml;utf8,${encodeURIComponent(trimmed)}`;
}

function getIstCounterStatus(): { isOpen: boolean; label: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date());
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const isOpen = hour >= 9 && hour < 17;
    return isOpen
      ? { isOpen: true, label: 'Counter Open Now · 9:00 AM – 5:00 PM IST' }
      : { isOpen: false, label: 'Counter Closed · Opens 9:00 AM IST' };
  } catch {
    return { isOpen: true, label: 'Counter Open Now · 9:00 AM – 5:00 PM IST' };
  }
}

function formatNoticeDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate || '');
  if (!m) return isoDate;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const idx = Number(m[2]) - 1;
  return `${m[3]}-${months[idx] || m[2]}-${m[1]}`;
}

/* Crisp Authentic Inline Vector Emblems (zero external hotlink dependencies) */
const PnbEmblem: React.FC<{ className?: string }> = ({ className = 'w-7 h-7' }) => (
  <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
    <rect x="2" y="2" width="36" height="36" rx="5" fill="#A20C33" />
    <path
      d="M11 10h6v10c0 2.6 1.5 4.2 3.8 4.2 1.2 0 2.2-.4 2.9-1.1V10h6v20h-5.8v-2.2c-1.3 1.6-3.2 2.6-5.6 2.6-4.4 0-7.3-3.1-7.3-8.1V10z"
      fill="#FBBF24"
    />
    <circle cx="14" cy="31.5" r="2.2" fill="#FBBF24" />
  </svg>
);

const AadhaarEmblem: React.FC = () => (
  <svg viewBox="0 0 48 40" className="w-10 h-8" aria-hidden="true">
    <path d="M10 24c0-7.7 6.3-14 14-14s14 6.3 14 14" fill="none" stroke="#EAB308" strokeWidth="2.5" strokeLinecap="round" />
    <path d="M14 24c0-5.5 4.5-10 10-10s10 4.5 10 10" fill="none" stroke="#DC2626" strokeWidth="2.5" strokeLinecap="round" />
    <path d="M18 24c0-3.3 2.7-6 6-6s6 2.7 6 6" fill="none" stroke="#B91C1C" strokeWidth="2.2" strokeLinecap="round" />
    <circle cx="24" cy="24" r="2.6" fill="#DC2626" />
    <line x1="8" y1="24" x2="40" y2="24" stroke="#F59E0B" strokeWidth="1.5" />
    <text x="24" y="34" textAnchor="middle" fill="#B91C1C" fontSize="6.5" fontWeight="800" fontFamily="sans-serif">AADHAAR</text>
  </svg>
);

const PanEmblem: React.FC = () => (
  <svg viewBox="0 0 44 40" className="w-9 h-8" aria-hidden="true">
    <circle cx="22" cy="19" r="15" fill="#EFF6FF" stroke="#1E3A8A" strokeWidth="2" />
    <path d="M12 18h20v6a10 10 0 0 1-20 0v-6z" fill="#1D4ED8" />
    <path d="M12 18a10 10 0 0 1 20 0H12z" fill="#DC2626" opacity="0.85" />
    <circle cx="22" cy="18" r="3.5" fill="#FFFFFF" stroke="#082356" strokeWidth="1.2" />
    <text x="22" y="29" textAnchor="middle" fill="#FFFFFF" fontSize="6.2" fontWeight="800" fontFamily="sans-serif">PAN</text>
  </svg>
);

const VoterEmblem: React.FC = () => (
  <svg viewBox="0 0 44 40" className="w-9 h-8" aria-hidden="true">
    <rect x="6" y="7" width="32" height="26" rx="4" fill="#F0FDF4" stroke="#15803D" strokeWidth="2" />
    <rect x="6" y="7" width="32" height="8" rx="3" fill="#FF9933" />
    <rect x="6" y="25" width="32" height="8" rx="3" fill="#138808" />
    <circle cx="22" cy="20" r="3.5" fill="#1E3A8A" />
    <path d="M14 20h3M27 20h3" stroke="#1E3A8A" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

const RationEmblem: React.FC = () => (
  <svg viewBox="0 0 44 40" className="w-9 h-8" aria-hidden="true">
    <circle cx="22" cy="20" r="15" fill="#FEFCE8" stroke="#65A30D" strokeWidth="2" />
    <path d="M22 10c-4 3-6 7.5-6 12 4 0 6-2 6-5 0 3 2 5 6 5 0-4.5-2-9-6-12z" fill="#65A30D" />
    <path d="M13 24c1.5 4.2 5 7 9 7s7.5-2.8 9-7H13z" fill="#15803D" />
    <line x1="22" y1="13" x2="22" y2="24" stroke="#FEFCE8" strokeWidth="1.2" />
  </svg>
);

const GovtSchemeEmblem: React.FC = () => (
  <svg viewBox="0 0 40 40" className="w-8 h-8" aria-hidden="true">
    <rect x="11" y="28" width="18" height="4" rx="1" fill="#A16207" />
    <rect x="14" y="24" width="12" height="4" fill="#CA8A04" />
    <path d="M15 24v-9a5 5 0 0 1 10 0v9H15z" fill="#B45309" />
    <circle cx="20" cy="11" r="3.2" fill="#CA8A04" />
    <circle cx="15" cy="13" r="2.2" fill="#A16207" />
    <circle cx="25" cy="13" r="2.2" fill="#A16207" />
    <circle cx="20" cy="30" r="1.2" fill="#FEF08A" />
  </svg>
);

const EducationEmblem: React.FC = () => (
  <svg viewBox="0 0 44 40" className="w-9 h-8" aria-hidden="true">
    <path d="M22 6L5 14l17 8 17-8L22 6z" fill="#1E3A8A" />
    <path d="M11 18v7.5c0 2.5 5 5 11 5s11-2.5 11-5V18l-11 5-11-5z" fill="#0F172A" />
    <path d="M36 15.5v10" stroke="#D97706" strokeWidth="2.2" strokeLinecap="round" />
    <circle cx="36" cy="26.5" r="2" fill="#D97706" />
  </svg>
);

const CertificateEmblem: React.FC = () => (
  <svg viewBox="0 0 44 40" className="w-9 h-8" aria-hidden="true">
    <rect x="8" y="6" width="24" height="28" rx="3" fill="#F8FAFC" stroke="#475569" strokeWidth="1.8" />
    <line x1="13" y1="13" x2="27" y2="13" stroke="#64748B" strokeWidth="1.8" strokeLinecap="round" />
    <line x1="13" y1="18" x2="27" y2="18" stroke="#64748B" strokeWidth="1.8" strokeLinecap="round" />
    <line x1="13" y1="23" x2="21" y2="23" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" />
    <circle cx="30" cy="27" r="6" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.5" />
    <path d="M27.5 27l1.8 1.8 3.4-3.6" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const PrintingEmblem: React.FC = () => (
  <svg viewBox="0 0 44 40" className="w-9 h-8" aria-hidden="true">
    <rect x="6" y="10" width="20" height="15" rx="2.5" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.6" />
    <circle cx="13" cy="16" r="2.2" fill="#1D4ED8" />
    <path d="M9.5 22c0-2 1.6-3.2 3.5-3.2s3.5 1.2 3.5 3.2" fill="#1D4ED8" />
    <line x1="18.5" y1="15" x2="23.5" y2="15" stroke="#64748B" strokeWidth="1.4" />
    <line x1="18.5" y1="19" x2="23.5" y2="19" stroke="#64748B" strokeWidth="1.4" />
    <rect x="20" y="16" width="18" height="16" rx="2.5" fill="#FFFFFF" stroke="#0F766E" strokeWidth="1.8" />
    <rect x="23" y="20" width="12" height="5" rx="1" fill="#0F766E" />
    <line x1="23" y1="28" x2="31" y2="28" stroke="#64748B" strokeWidth="1.6" />
  </svg>
);

interface PortalServiceCard {
  id: string;
  label: string;
  desc: string;
  toneClass: string;
  emblem: React.ReactNode;
}

const PORTAL_SERVICE_CARDS: PortalServiceCard[] = [
  {
    id: 'aadhaar',
    label: 'Aadhaar Services',
    desc: 'Aadhaar demographic support, PVC prints & authorized e-KYC assistance at our counter.',
    toneClass: 'mun-portal-service-card-red',
    emblem: <AadhaarEmblem />,
  },
  {
    id: 'pan',
    label: 'PAN Card Services',
    desc: 'New PAN application, correction & instant e-PAN card printing services.',
    toneClass: 'mun-portal-service-card-red',
    emblem: <PanEmblem />,
  },
  {
    id: 'voter',
    label: 'Voter Card Services',
    desc: 'New voter enrollment, EPIC correction, shifting & digital card download support.',
    toneClass: 'mun-portal-service-card-amber',
    emblem: <VoterEmblem />,
  },
  {
    id: 'ration',
    label: 'Ration Card Services',
    desc: 'West Bengal Khadya Sathi linking, family member updates & card status checks.',
    toneClass: 'mun-portal-service-card-amber',
    emblem: <RationEmblem />,
  },
  {
    id: 'banking',
    label: 'Banking & Financial Services',
    desc: 'PNB Banking BC Point, AePS cash withdrawal, deposit, account opening & remittances.',
    toneClass: 'mun-portal-service-card-blue',
    emblem: <PnbEmblem className="w-8 h-8" />,
  },
  {
    id: 'schemes',
    label: 'Government Scheme Services',
    desc: 'Ayushman Bharat PM-JAY, Krishak Bandhu, Lakshmir Bhandar & state citizen schemes.',
    toneClass: 'mun-portal-service-card-slate',
    emblem: <GovtSchemeEmblem />,
  },
  {
    id: 'education',
    label: 'Education & Student Services',
    desc: 'Scholarship applications, online exam forms, admit cards & admission portals.',
    toneClass: 'mun-portal-service-card-amber',
    emblem: <EducationEmblem />,
  },
  {
    id: 'certificates',
    label: 'Certificate & Land Records',
    desc: 'Banglarbhumi land records, caste/income/domicile certificates & mutation support.',
    toneClass: 'mun-portal-service-card-slate',
    emblem: <CertificateEmblem />,
  },
  {
    id: 'printing',
    label: 'Printing, Photo & Online Forms',
    desc: 'Passport photos, smart PVC card printing, lamination, scanning & online form fill-up.',
    toneClass: 'mun-portal-service-card-green',
    emblem: <PrintingEmblem />,
  },
];

export const LoginPage: React.FC<LoginPageProps> = ({
  initialUserId = '',
  initialSuccessBanner = null,
  initialResetOobCode = null,
  onClearResetOobCode,
  onLoginSuccess,
  onShowToast,
}) => {
  const [isLoginModalOpen, setIsLoginModalOpen] = useState<boolean>(
    Boolean(initialResetOobCode)
  );
  const [isNoticesModalOpen, setIsNoticesModalOpen] = useState(false);

  const [step, setStep] = useState<AuthStep>(
    initialResetOobCode ? 'OOB_RESET' : 'LOGIN'
  );
  const [userId, setUserId] = useState(initialUserId);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [selectedServiceNote, setSelectedServiceNote] = useState<string | null>(null);
  const [trackQuery, setTrackQuery] = useState('');
  const [counterStatus, setCounterStatus] = useState(() => getIstCounterStatus());

  // Live DB data for Customer Feedback & Notice Board (zero mock fallbacks)
  const [reviews, setReviews] = useState<PublicReviewItem[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(true);
  const [notices, setNotices] = useState<PublicNoticeItem[]>([]);
  const [noticesLoading, setNoticesLoading] = useState(true);

  // Server 3-layer challenge tracking (Layer 1 -> ch1., Layer 2 -> ch2.)
  const [ch1ChallengeId, setCh1ChallengeId] = useState('');
  const [ch1CredSignature, setCh1CredSignature] = useState('');
  const [otpChallengeId, setOtpChallengeId] = useState('');

  // CAPTCHA (preloaded dynamically for Layer 2)
  const [captcha, setCaptcha] = useState<CaptchaChallengeData | null>(null);
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaAnswer, setCaptchaAnswer] = useState('');

  // SMS OTP (Layer 3)
  const [maskedMobile, setMaskedMobile] = useState('');
  const [smsOtp, setSmsOtp] = useState('');
  const [sandboxOtpPreview, setSandboxOtpPreview] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);
  const userIdInputRef = useRef<HTMLInputElement | null>(null);
  const smsOtpInputRef = useRef<HTMLInputElement | null>(null);

  const [pendingDevice, setPendingDevice] = useState<PendingDeviceInfo | null>(null);

  // Forgot password (OTP) state
  const [forgotUserId, setForgotUserId] = useState(initialUserId);
  const [forgotChallengeId, setForgotChallengeId] = useState('');
  const [forgotMaskedMobile, setForgotMaskedMobile] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotSandboxOtp, setForgotSandboxOtp] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  // OOB password reset state
  const [oobEmail, setOobEmail] = useState('');
  const [oobVerifying, setOobVerifying] = useState(Boolean(initialResetOobCode));
  const [oobNewPassword, setOobNewPassword] = useState('');
  const [oobConfirmPassword, setOobConfirmPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(initialSuccessBanner);

  // Refresh IST counter status every minute
  useEffect(() => {
    const timer = window.setInterval(() => {
      setCounterStatus(getIstCounterStatus());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Load live citizen reviews & live announcements from read-only public endpoints
  useEffect(() => {
    let active = true;
    const loadPortalFeeds = async () => {
      try {
        const revRes = await fetch('/api/public/portal/reviews');
        if (revRes.ok) {
          const json = (await revRes.json()) as { data?: { reviews?: PublicReviewItem[] } };
          if (active && Array.isArray(json.data?.reviews)) {
            setReviews(json.data.reviews);
          }
        }
      } catch {
        // Keep empty state honestly if unavailable
      } finally {
        if (active) setReviewsLoading(false);
      }

      try {
        const notRes = await fetch('/api/public/portal/notices');
        if (notRes.ok) {
          const json = (await notRes.json()) as { data?: { notices?: PublicNoticeItem[] } };
          if (active && Array.isArray(json.data?.notices)) {
            setNotices(json.data.notices);
          }
        }
      } catch {
        // Keep empty state honestly if unavailable
      } finally {
        if (active) setNoticesLoading(false);
      }
    };
    void loadPortalFeeds();
    return () => {
      active = false;
    };
  }, []);

  const loadCaptcha = useCallback(async (clearError = false) => {
    if (clearError) setErrorMsg(null);
    setCaptchaLoading(true);
    try {
      const res = await securityRequest<CaptchaChallengeData>('/api/auth/captcha');
      setCaptcha(res.data);
      setCaptchaAnswer('');
    } catch (err) {
      const msg =
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Unable to load security CAPTCHA.';
      setErrorMsg(msg);
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  const openOfficialLoginModal = useCallback(() => {
    setErrorMsg(null);
    if (step === 'FORGOT_PASSWORD') {
      setStep('LOGIN');
    }
    setIsLoginModalOpen(true);
    if (!captcha?.svg && !captchaLoading) {
      void loadCaptcha(false);
    }
    window.setTimeout(() => {
      userIdInputRef.current?.focus();
    }, 120);
  }, [captcha?.svg, captchaLoading, loadCaptcha, step]);

  const closeOfficialLoginModal = useCallback(() => {
    if (submitting || sendingOtp) return;
    setIsLoginModalOpen(false);
    setErrorMsg(null);
  }, [sendingOtp, submitting]);

  // Close modals on Escape key
  useEffect(() => {
    if (!isLoginModalOpen && !isNoticesModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isNoticesModalOpen) {
          setIsNoticesModalOpen(false);
        } else if (isLoginModalOpen) {
          closeOfficialLoginModal();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeOfficialLoginModal, isLoginModalOpen, isNoticesModalOpen]);

  useEffect(() => {
    if (!initialResetOobCode && isLoginModalOpen && !captcha?.svg && !captchaLoading) {
      void loadCaptcha(false);
    }
  }, [captcha?.svg, captchaLoading, initialResetOobCode, isLoginModalOpen, loadCaptcha]);

  useEffect(() => {
    if (initialUserId) {
      setUserId(initialUserId);
      setForgotUserId(initialUserId);
    }
  }, [initialUserId]);

  useEffect(() => {
    if (initialSuccessBanner) {
      setSuccessMsg(initialSuccessBanner);
    }
  }, [initialSuccessBanner]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!initialResetOobCode) return;
    let active = true;
    setIsLoginModalOpen(true);
    setStep('OOB_RESET');
    setOobVerifying(true);
    setErrorMsg(null);
    verifyFirebasePasswordResetOobCode(initialResetOobCode)
      .then((email) => {
        if (!active) return;
        setOobEmail(email);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Invalid or expired password reset link.'
        );
      })
      .finally(() => {
        if (active) setOobVerifying(false);
      });
    return () => {
      active = false;
    };
  }, [initialResetOobCode]);

  const handleQuickTrackSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = trackQuery.trim();
    if (!q) {
      window.location.href = '/?public=booking&mode=track';
      return;
    }
    if (/^(MAP|REF|APT)-/i.test(q)) {
      window.location.href = `/?public=booking&mode=track&trackAppointment=${encodeURIComponent(q)}`;
      return;
    }
    window.location.href = '/?public=booking&mode=track';
  };

  const handleIdentifierOrPasswordChange = (
    nextUserId: string,
    nextPassword: string,
    nextRemember: boolean
  ) => {
    const nextSig = `${nextUserId.trim()}\n${nextPassword.trim()}\n${String(nextRemember)}`;
    if (ch1CredSignature && nextSig !== ch1CredSignature) {
      setCh1ChallengeId('');
      setCh1CredSignature('');
      setOtpChallengeId('');
      setMaskedMobile('');
      setSandboxOtpPreview(null);
      setSmsOtp('');
    }
  };

  /**
   * Executes Layer 1 (/api/auth/login-credentials) -> Layer 2 (/api/auth/verify-captcha)
   * or /api/auth/resend-otp if an active SMS OTP challenge is already issued.
   */
  const handleSendOtpFlow = async () => {
    if (sendingOtp || submitting) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    if (otpChallengeId) {
      if (resendCooldown > 0) {
        setErrorMsg(`Please wait ${resendCooldown}s before requesting another OTP.`);
        return;
      }
      setSendingOtp(true);
      try {
        const res = await securityRequest<{
          challengeId?: string;
          maskedMobile?: string;
          resendCooldownSeconds?: number;
          sandboxOtpPreview?: string;
        }>('/api/auth/resend-otp', {
          method: 'POST',
          body: JSON.stringify({ challengeId: otpChallengeId }),
        });
        if (res.data.challengeId) setOtpChallengeId(res.data.challengeId);
        if (res.data.maskedMobile) setMaskedMobile(res.data.maskedMobile);
        setSandboxOtpPreview(res.data.sandboxOtpPreview ?? null);
        setResendCooldown(res.data.resendCooldownSeconds ?? 60);
        setSuccessMsg('A new SMS OTP has been dispatched to your registered mobile.');
        smsOtpInputRef.current?.focus();
      } catch (err) {
        setErrorMsg(
          err instanceof SecurityApiError || err instanceof Error
            ? err.message
            : 'Unable to resend OTP.'
        );
      } finally {
        setSendingOtp(false);
      }
      return;
    }

    const cleanId = userId.trim();
    const cleanPwd = password.trim();
    const cleanCaptcha = captchaAnswer.trim();

    if (!cleanId || !cleanPwd) {
      setErrorMsg('User ID and Password are required.');
      return;
    }
    if (!captcha?.challengeId || !cleanCaptcha) {
      setErrorMsg('Enter the 5-character security CAPTCHA code before requesting SMS OTP.');
      return;
    }

    const credSignature = `${cleanId}\n${cleanPwd}\n${String(rememberMe)}`;
    setSendingOtp(true);
    try {
      let activeCh1Id = ch1ChallengeId;
      if (!activeCh1Id || ch1CredSignature !== credSignature) {
        const credRes = await securityRequest<{
          challengeId: string;
          nextStep: string;
          userId: string;
          captcha: CaptchaChallengeData;
        }>('/api/auth/login-credentials', {
          method: 'POST',
          timeoutMs: 15000,
          body: JSON.stringify({
            userId: cleanId,
            password: cleanPwd,
            rememberMe,
          }),
        });
        activeCh1Id = credRes.data.challengeId;
        setCh1ChallengeId(activeCh1Id);
        setCh1CredSignature(credSignature);
      }

      const capRes = await securityRequest<{
        challengeId: string;
        nextStep: string;
        maskedMobile: string;
        resendCooldownSeconds?: number;
        sandboxOtpPreview?: string;
      }>('/api/auth/verify-captcha', {
        method: 'POST',
        timeoutMs: 15000,
        body: JSON.stringify({
          challengeId: activeCh1Id,
          captchaId: captcha.challengeId,
          captchaAnswer: cleanCaptcha,
        }),
      });

      setCh1ChallengeId('');
      setOtpChallengeId(capRes.data.challengeId);
      setMaskedMobile(capRes.data.maskedMobile || '');
      setSandboxOtpPreview(capRes.data.sandboxOtpPreview || null);
      setResendCooldown(capRes.data.resendCooldownSeconds ?? 60);
      setSmsOtp('');
      setSuccessMsg('OTP sent to your registered mobile number.');
      setTimeout(() => {
        smsOtpInputRef.current?.focus();
      }, 40);
    } catch (err) {
      if (err instanceof SecurityApiError) {
        const nextCaptcha = (err.data as { captcha?: CaptchaChallengeData } | undefined)?.captcha;
        if (nextCaptcha) {
          setCaptcha(nextCaptcha);
          setCaptchaAnswer('');
        }
        if (err.status === 401 || err.status === 403) {
          setCh1ChallengeId('');
          setCh1CredSignature('');
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to verify credentials and send OTP.');
      }
    } finally {
      setSendingOtp(false);
    }
  };

  /**
   * Main CTA ("Continue"):
   * - If SMS OTP has not been sent yet, runs Send OTP flow (Layers 1 + 2).
   * - Once SMS OTP challenge is issued, verifies Layer 3 (/api/auth/verify-sms-otp)
   *   and completes login directly.
   */
  const handleMainLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || sendingOtp) return;

    if (!otpChallengeId) {
      await handleSendOtpFlow();
      return;
    }

    setErrorMsg(null);
    const cleanOtp = smsOtp.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      setErrorMsg('Enter the 6-digit SMS OTP sent to your registered mobile.');
      smsOtpInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId?: string;
        nextStep?: string;
        user?: UserProfile;
        permissions?: Record<string, boolean>;
        csrfToken?: string;
        accessToken?: string;
        session?: {
          expiresAt?: string;
          rememberMe?: boolean;
        };
        device?: PendingDeviceInfo;
      }>('/api/auth/verify-sms-otp', {
        method: 'POST',
        timeoutMs: 15000,
        body: JSON.stringify({
          challengeId: otpChallengeId,
          otp: cleanOtp,
        }),
      });
      setOtpChallengeId('');

      if (res.data.user) {
        if (res.data.csrfToken) setCsrfToken(res.data.csrfToken);
        if (res.data.accessToken) setAuthToken(res.data.accessToken);
        onShowToast?.('success', 'Signed In', `Welcome back, ${res.data.user.fullName}`);
        onLoginSuccess(res.data.user, res.data.permissions || {}, {
          expiresAt: res.data.session?.expiresAt,
          rememberMe: Boolean(res.data.session?.rememberMe ?? rememberMe),
        });
        return;
      }

      setErrorMsg('Authentication session was not returned. Please try again.');
    } catch (err) {
      if (err instanceof SecurityApiError) {
        const errData = err.data as {
          code?: string;
          approvalRequired?: boolean;
          quotaExceeded?: boolean;
          approvedDeviceCount?: number;
          maxApprovedDevices?: number;
          device?: PendingDeviceInfo;
        } | undefined;
        if (errData?.code === 'DEVICE_APPROVAL_REQUIRED' && errData.device) {
          setOtpChallengeId('');
          setPendingDevice({
            ...errData.device,
            quotaExceeded: errData.quotaExceeded,
            approvedDeviceCount: errData.approvedDeviceCount,
            maxApprovedDevices: errData.maxApprovedDevices,
          });
          setStep('DEVICE_PENDING');
          return;
        }
        if ((err.status === 401 || err.status === 403) && /Restart login/i.test(err.message)) {
          setOtpChallengeId('');
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'SMS OTP verification failed.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestForgotOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!forgotUserId.trim()) {
      setErrorMsg('Enter your assigned User ID.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{
        challengeId: string;
        maskedMobile: string;
        sandboxOtpPreview?: string;
      }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ userId: forgotUserId.trim() }),
      });
      setForgotChallengeId(res.data.challengeId);
      setForgotMaskedMobile(res.data.maskedMobile || '');
      setForgotSandboxOtp(res.data.sandboxOtpPreview || null);
      setSuccessMsg(res.message || 'Password reset OTP dispatched.');
    } catch (err) {
      setErrorMsg(
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Unable to initiate password reset.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCompleteForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    if (newPassword !== confirmNewPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await securityRequest<{ reset: boolean }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          challengeId: forgotChallengeId,
          otp: forgotOtp.trim(),
          newPassword,
          confirmPassword: confirmNewPassword,
        }),
      });
      setForgotChallengeId('');
      setForgotOtp('');
      setNewPassword('');
      setConfirmNewPassword('');
      setUserId(forgotUserId.trim());
      setPassword('');
      resetToLogin(false);
      setSuccessMsg(
        res.message || 'Password updated successfully. Sign in using your new password.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof SecurityApiError || err instanceof Error
          ? err.message
          : 'Password reset failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOobResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!initialResetOobCode || submitting) return;
    setErrorMsg(null);
    if (!oobNewPassword || oobNewPassword !== oobConfirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await confirmFirebasePasswordReset(initialResetOobCode, oobNewPassword);
      setSuccessMsg('Password reset complete. Sign in with your new password.');
      setOobNewPassword('');
      setOobConfirmPassword('');
      onClearResetOobCode?.();
      resetToLogin(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to complete password reset.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const resetToLogin = (clearSuccess = true) => {
    setStep('LOGIN');
    setCh1ChallengeId('');
    setCh1CredSignature('');
    setOtpChallengeId('');
    setMaskedMobile('');
    setSmsOtp('');
    setSandboxOtpPreview(null);
    setResendCooldown(0);
    setPendingDevice(null);
    setErrorMsg(null);
    if (clearSuccess) setSuccessMsg(null);
    void loadCaptcha(false);
  };

  const hasActiveAuthChallenge = Boolean(ch1ChallengeId || otpChallengeId);

  return (
    <div
      className="mun-login-shell"
      data-mun-login-active-challenge={hasActiveAuthChallenge ? 'true' : 'false'}
    >
      {/* Top White Navigation Bar (No Contact Strip, No Subtitle) */}
      <header className="mun-portal-navbar">
        <div className="mun-portal-container mun-portal-navbar-inner">
          <a href="#portal-home" className="mun-portal-brand">
            <img
              src={BRAND.logoPath}
              alt="MUN COMPUTER Logo"
              className="mun-portal-brand-logo"
            />
            <span className="mun-portal-brand-title">{BRAND.name}</span>
          </a>

          <nav aria-label="Portal Navigation" className="mun-portal-nav-links">
            <a href="#portal-home" className="mun-portal-nav-link mun-portal-nav-link-active">
              Home
            </a>
            <a href="#portal-about" className="mun-portal-nav-link">
              About
            </a>
            <a href="#portal-services" className="mun-portal-nav-link">
              Services
            </a>
            <a href="#portal-notices" className="mun-portal-nav-link">
              Notices
            </a>
            <a href="#portal-contact" className="mun-portal-nav-link">
              Contact
            </a>
          </nav>

          <div className="mun-portal-nav-actions">
            <button
              type="button"
              onClick={openOfficialLoginModal}
              className="mun-portal-login-trigger"
            >
              <span>Official Login</span>
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <a href="/?public=booking" className="mun-portal-official-btn">
              <span>Book Appointment</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      </header>

      <main className="mun-login-stage">
        {/* Hero Section (Split 2-Column Layout) */}
        <section id="portal-home" className="mun-portal-hero">
          {/* Subtle circuit lines accent matching brand design */}
          <svg
            viewBox="0 0 1440 520"
            preserveAspectRatio="xMidYMid slice"
            className="mun-portal-hero-bg-svg"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id="munHeroGlow" cx="72%" cy="48%" r="48%">
                <stop offset="0%" stopColor="#1e3a8a" stopOpacity="0.45" />
                <stop offset="65%" stopColor="#0b2447" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="munHeroRedGlow" cx="20%" cy="85%" r="36%">
                <stop offset="0%" stopColor="#9f1239" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#071934" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="1440" height="520" fill="url(#munHeroGlow)" />
            <rect width="1440" height="520" fill="url(#munHeroRedGlow)" />
            <g stroke="#e11d48" strokeOpacity="0.22" strokeWidth="1" fill="none">
              <path d="M0,120 H140 L180,160 H310" />
              <path d="M0,370 H95 L130,335 H240" />
              <path d="M1440,140 H1280 L1240,180 H1110" />
              <path d="M1440,400 H1290 L1245,355 H1140" />
            </g>
            <g stroke="#60a5fa" strokeOpacity="0.18" strokeWidth="1" fill="none">
              <path d="M40,470 H210 L250,430 H420" />
              <path d="M1020,75 H1180 L1220,115 H1400" />
              <path d="M560,40 V90 L600,130" />
            </g>
            <g fill="#f87171" fillOpacity="0.32">
              <circle cx="310" cy="160" r="3" />
              <circle cx="240" cy="335" r="2.5" />
              <circle cx="1110" cy="180" r="3" />
              <circle cx="1140" cy="355" r="2.5" />
            </g>
            <g fill="#93c5fd" fillOpacity="0.25">
              <circle cx="420" cy="430" r="2.5" />
              <circle cx="1020" cy="75" r="2.5" />
              <circle cx="600" cy="130" r="2.5" />
            </g>
          </svg>

          <div className="mun-portal-container mun-portal-hero-grid">
            {/* Left Column */}
            <div className="mun-portal-hero-left">
              <div className="mun-portal-welcome-pill">
                <Sparkles className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span>WELCOME TO {BRAND.name}</span>
              </div>

              <h1 className="mun-portal-hero-title">
                MUN <span className="mun-portal-hero-title-accent">COMPUTER</span>
              </h1>

              <p className="mun-portal-hero-subtitle">
                Digital Seva &amp; Banking Point
              </p>

              <div className="mun-portal-partner-row">
                <div className="mun-portal-partner-badge">
                  <span className="mun-portal-partner-icon">
                    <img
                      src={BRAND.cscLogoPath}
                      alt="CSC Official Logo"
                      className="mun-portal-partner-icon-img"
                    />
                  </span>
                  <span>Common Service Centre</span>
                </div>
                <div className="mun-portal-partner-badge">
                  <span className="mun-portal-partner-icon">
                    <PnbEmblem className="w-5 h-5" />
                  </span>
                  <span>Banking BC Point</span>
                </div>
              </div>

              <div className="mun-portal-hero-actions">
                <a href="/?public=booking" className="mun-portal-btn-red">
                  <CalendarCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Book Appointment Now</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
                <a href="#portal-services" className="mun-portal-btn-outline">
                  <Info className="h-4 w-4" aria-hidden="true" />
                  <span>Explore Services</span>
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </a>
              </div>

              <div className="mun-portal-location-bar">
                <div className="mun-portal-location-logos">
                  <span className="mun-portal-loc-tile">
                    <img
                      src={BRAND.cscLogoPath}
                      alt="CSC"
                      className="h-4 w-auto object-contain"
                    />
                  </span>
                  <span className="mun-portal-loc-tile">
                    <PnbEmblem className="w-5 h-5" />
                  </span>
                </div>
                <span>
                  Authorized CSC Center &amp; Bank BC Point — Mamudpur, Juginda, Domkal, Murshidabad, West Bengal
                </span>
              </div>
            </div>

            {/* Right Column: Citizen Quick Access & Live Status */}
            <div className="mun-portal-quick-card">
              <div className="mun-portal-quick-title">
                Citizen Quick Access &amp; Live Status
              </div>

              <div
                className={`mun-portal-status-pill ${
                  counterStatus.isOpen
                    ? 'mun-portal-status-pill-open'
                    : 'mun-portal-status-pill-closed'
                }`}
                role="status"
              >
                <span
                  className={`mun-portal-status-dot ${
                    counterStatus.isOpen
                      ? 'mun-portal-status-dot-open'
                      : 'mun-portal-status-dot-closed'
                  }`}
                  aria-hidden="true"
                />
                <span>{counterStatus.label}</span>
              </div>

              <h2 className="mun-portal-track-heading">
                Track Appointment &amp; Download Slip
              </h2>

              <form onSubmit={handleQuickTrackSubmit} className="mun-portal-track-form">
                <input
                  type="text"
                  value={trackQuery}
                  onChange={(e) => setTrackQuery(e.target.value)}
                  placeholder="Enter Appointment ID / Mobile No..."
                  aria-label="Enter Appointment ID or Mobile Number"
                  className="mun-portal-track-input"
                />
                <button type="submit" className="mun-portal-track-submit">
                  <span>Scan QR / Track</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>

              <div className="mun-portal-quick-actions">
                <a href="/?public=booking" className="mun-portal-quick-action-btn">
                  <Calendar className="h-4 w-4 text-slate-600" aria-hidden="true" />
                  <span>Book New Slot</span>
                </a>
                <a href="/?public=booking&mode=track" className="mun-portal-quick-action-btn">
                  <Download className="h-4 w-4 text-slate-600" aria-hidden="true" />
                  <span>Download Receipt/Slip</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* Services Grid (2 Rows × 5 Columns) */}
        <section id="portal-services" className="mun-portal-services-section">
          <div className="mun-portal-container">
            <div className="mun-portal-section-header">
              <h2 className="mun-portal-section-title">
                Our Digital &amp; Computer Services
              </h2>
              <p className="mun-portal-section-subtitle">
                Explore our wide range of citizen, CSC, banking &amp; business services
              </p>
              <span className="mun-portal-section-underline" aria-hidden="true" />
            </div>

            <div className="mun-portal-services-grid">
              {PORTAL_SERVICE_CARDS.map((srv) => (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => setSelectedServiceNote(`${srv.label}: ${srv.desc}`)}
                  className={`mun-portal-service-card ${srv.toneClass}`}
                >
                  <span className="mun-portal-service-emblem">{srv.emblem}</span>
                  <span className="mun-portal-service-label">{srv.label}</span>
                </button>
              ))}

              <a
                href="/?public=booking"
                className="mun-portal-service-card mun-portal-service-card-featured"
              >
                <span className="inline-flex items-center gap-2.5">
                  <span className="mun-portal-service-emblem">
                    <ShieldCheck className="h-6 w-6 text-slate-200" aria-hidden="true" />
                  </span>
                  <span className="mun-portal-service-label">Full Service Catalog</span>
                </span>
                <ArrowRight className="h-4 w-4 text-rose-400 shrink-0" aria-hidden="true" />
              </a>
            </div>

            {selectedServiceNote && (
              <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-[#082356] flex flex-wrap items-center justify-between gap-3">
                <span>{selectedServiceNote}</span>
                <div className="flex items-center gap-3 shrink-0">
                  <a
                    href="/?public=booking"
                    className="text-xs font-bold text-[#1d4ed8] hover:underline"
                  >
                    Book This Service &rarr;
                  </a>
                  <button
                    type="button"
                    onClick={() => setSelectedServiceNote(null)}
                    className="text-xs font-bold text-[#dc2626] hover:underline cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Bottom Live Section (2 Columns Only) */}
            <div className="mun-portal-info-grid">
              {/* Left Card: Customer Feedback (Live Reviews) */}
              <div className="mun-portal-info-card">
                <div className="space-y-3">
                  <div className="mun-portal-info-heading">
                    <MessageCircle className="h-4 w-4 text-[#082356]" aria-hidden="true" />
                    <span>Customer Feedback (Live Reviews)</span>
                  </div>

                  {reviewsLoading ? (
                    <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>Loading verified reviews...</span>
                    </div>
                  ) : reviews.length === 0 ? (
                    <p className="text-xs text-slate-500 leading-relaxed py-2">
                      No published citizen reviews yet. Verified feedback submitted with consent appears here automatically.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {reviews.slice(0, 3).map((rev) => (
                        <div key={rev.id} className="flex items-start gap-2.5 text-xs text-slate-700">
                          <div
                            className="inline-flex items-center gap-0.5 shrink-0 pt-0.5"
                            aria-label={`${rev.rating} out of 5 stars`}
                          >
                            {[1, 2, 3, 4, 5].map((n) => (
                              <Star
                                key={n}
                                className={`h-3.5 w-3.5 ${
                                  n <= rev.rating
                                    ? 'fill-amber-400 text-amber-400'
                                    : 'text-slate-300'
                                }`}
                                aria-hidden="true"
                              />
                            ))}
                          </div>
                          <p className="leading-snug text-slate-700">
                            {rev.comment}{' '}
                            <span className="font-semibold text-slate-900">– {rev.author}</span>
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={openOfficialLoginModal}
                  className="mun-portal-btn-blue"
                >
                  <span>Portal Feedback</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {/* Right Card: Notice Board (Live Announcements) */}
              <div id="portal-notices" className="mun-portal-info-card">
                <div className="space-y-3">
                  <div className="mun-portal-info-heading">
                    <Bell className="h-4 w-4 text-[#dc2626]" aria-hidden="true" />
                    <span>Notice Board (Live Announcements)</span>
                  </div>

                  {noticesLoading ? (
                    <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>Loading live announcements...</span>
                    </div>
                  ) : notices.length === 0 ? (
                    <p className="text-xs text-slate-500 leading-relaxed py-2">
                      No active announcements published right now. Official counter updates and holiday notices appear here automatically.
                    </p>
                  ) : (
                    <ul className="space-y-2.5 text-xs text-slate-700">
                      {notices.slice(0, 3).map((item) => {
                        const hasPdf = isSafeNoticePdfUrl(item.pdfUrl);
                        const pdfHref = hasPdf && item.pdfUrl ? resolveApiUrl(item.pdfUrl) : '';
                        return (
                          <li key={item.id} className="flex items-start gap-2">
                            <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="leading-snug">
                                <span className="font-semibold text-[#082356]">
                                  {formatNoticeDate(item.date)}:
                                </span>{' '}
                                {item.title}
                              </div>
                              {(item.refNo || item.noticeCategory || hasPdf) && (
                                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                  {item.refNo && (
                                    <span className="font-mono font-semibold text-[#082356] bg-slate-100 px-1.5 py-0.5 rounded">
                                      {item.refNo}
                                    </span>
                                  )}
                                  {item.noticeCategory && (
                                    <span className="text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                                      {item.noticeCategory}
                                    </span>
                                  )}
                                  {hasPdf && (
                                    <a
                                      href={pdfHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 font-semibold text-[#dc2626] hover:underline"
                                    >
                                      <Download className="h-3 w-3" aria-hidden="true" />
                                      <span>View / Download PDF</span>
                                    </a>
                                  )}
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setIsNoticesModalOpen(true)}
                  className="mun-portal-notice-link"
                >
                  <span>View All Notices</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Dark Navy 4-Column Footer */}
      <footer id="portal-contact" className="mun-portal-footer">
        <div className="mun-portal-container">
          <div id="portal-about" className="mun-portal-footer-grid">
            {/* Column 1: Location */}
            <div>
              <h3 className="mun-portal-footer-heading">Location</h3>
              <p className="text-xs leading-relaxed text-slate-300 max-w-xs">
                Village Mamudpur, Chowmatha More, P.O. Juginda, P.S. Domkal, Murshidabad, WB - 742406
              </p>
              <a
                href={CENTER_MAPS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mun-portal-footer-link mt-2.5"
              >
                <span>Open in Google Maps</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>

            {/* Column 2: CSC Authorized */}
            <div className="flex flex-col items-start">
              <h3 className="mun-portal-footer-heading">CSC Authorized</h3>
              <div className="rounded-md bg-white px-2.5 py-1.5 inline-flex items-center justify-center mb-2">
                <img
                  src={BRAND.cscLogoPath}
                  alt="CSC Common Service Centre"
                  className="h-6 w-auto object-contain"
                />
              </div>
              <span className="text-xs text-slate-300">Common Service Centre</span>
            </div>

            {/* Column 3: Official Portal */}
            <div>
              <h3 className="mun-portal-footer-heading">Official Portal</h3>
              <a
                href={BRAND.websiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-slate-200 hover:text-white hover:underline"
              >
                www.muncomputer.org
              </a>
            </div>

            {/* Column 4: Quick Links */}
            <div>
              <h3 className="mun-portal-footer-heading">Quick Links</h3>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-slate-300">
                <a href="#portal-home" className="hover:text-white">Home</a>
                <span aria-hidden="true">·</span>
                <a href="/?public=booking" className="hover:text-white">Book Appointment</a>
                <span aria-hidden="true">·</span>
                <a href="/?public=booking&mode=track" className="hover:text-white">
                  Track &amp; Download Slip
                </a>
                <span aria-hidden="true">·</span>
                <a href="#portal-notices" className="hover:text-white">Notices</a>
                <span aria-hidden="true">·</span>
                <a href="#portal-contact" className="hover:text-white">Contact</a>
              </div>
            </div>
          </div>

          <div className="mun-login-footer">
            <div className="mun-login-footer-version" title={`Build ${BRAND.version}`}>
              Version v{BRAND.baseVersion}
            </div>
            <div>{BRAND.copyrightNotice}</div>
          </div>
        </div>
      </footer>

      {/* Floating WhatsApp Button */}
      <a
        href={WHATSAPP_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Chat on WhatsApp"
        className="mun-portal-whatsapp-float"
      >
        <span className="mun-portal-whatsapp-text">Chat on WhatsApp</span>
        <span className="mun-portal-whatsapp-circle" aria-hidden="true">
          <MessageCircle className="h-5 w-5 fill-current" />
        </span>
      </a>

      {/* Notices Modal Popup */}
      {isNoticesModalOpen && (
        <div
          className="mun-login-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsNoticesModalOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label="All Live Announcements"
            className="mun-login-card"
          >
            <button
              type="button"
              onClick={() => setIsNoticesModalOpen(false)}
              aria-label="Close notices"
              className="mun-login-modal-close"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="pr-8">
              <h2 className="text-lg font-extrabold text-[#082356]">
                Notice Board (Live Announcements)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Official announcements and upcoming counter holiday notices
              </p>
            </div>

            {notices.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 text-center">
                No active announcements published right now.
              </div>
            ) : (
              <ul className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                {notices.map((item) => {
                  const hasPdf = isSafeNoticePdfUrl(item.pdfUrl);
                  const pdfHref = hasPdf && item.pdfUrl ? resolveApiUrl(item.pdfUrl) : '';
                  return (
                    <li
                      key={item.id}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-start gap-2.5 text-xs"
                    >
                      <Calendar className="h-4 w-4 text-[#dc2626] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[#082356]">
                            {formatNoticeDate(item.date)}
                          </span>
                          {item.refNo && (
                            <span className="font-mono text-[10px] font-semibold text-[#082356] bg-white border border-slate-200 px-1.5 py-0.5 rounded">
                              {item.refNo}
                            </span>
                          )}
                          {item.noticeCategory && (
                            <span className="text-[10px] font-medium text-slate-600 bg-white border border-slate-200 px-1.5 py-0.5 rounded">
                              {item.noticeCategory}
                            </span>
                          )}
                        </div>
                        <div className="text-slate-700 leading-snug">{item.title}</div>
                        {hasPdf && (
                          <div className="pt-0.5">
                            <a
                              href={pdfHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 font-semibold text-[#dc2626] hover:underline"
                            >
                              <Download className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>View / Download PDF</span>
                            </a>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <button
              type="button"
              onClick={() => setIsNoticesModalOpen(false)}
              className="mun-login-secondary-btn"
            >
              Close
            </button>
          </section>
        </div>
      )}

      {/* Official Login Modal Popup (Triggered by "Official Login" button) */}
      {isLoginModalOpen && (
        <div
          className="mun-login-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeOfficialLoginModal();
          }}
        >
          <section
            id="official-login-card"
            role="dialog"
            aria-modal="true"
            aria-label={`${BRAND.name} Official Login`}
            className="mun-login-card"
          >
            <button
              type="button"
              onClick={closeOfficialLoginModal}
              disabled={submitting || sendingOtp}
              aria-label="Close login modal"
              className="mun-login-modal-close"
            >
              <X className="h-5 w-5" />
            </button>

            <header className="mun-login-header">
              <BrandLogo variant="login" />
              <div className="mun-login-brand-titles">
                <h2 className="mun-login-heading" aria-label={BRAND.name}>
                  MUN <span className="mun-login-heading-accent">COMPUTER</span>
                </h2>
                <p className="mun-login-restricted">{BRAND.portalRestrictedNotice}</p>
              </div>
            </header>

            {successMsg && (
              <div className="mun-login-banner-success" role="status">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{successMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div className="mun-login-banner-error" role="alert">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {step === 'LOGIN' && (
              <form onSubmit={handleMainLoginSubmit} className="mun-login-form">
                <div className="mun-login-field-group">
                  <label htmlFor="erp-user-id" className="mun-login-label">
                    User ID
                  </label>
                  <div className="mun-login-input-wrap">
                    <span className="mun-login-input-icon" aria-hidden="true">
                      <User className="h-4 w-4" />
                    </span>
                    <input
                      id="erp-user-id"
                      ref={userIdInputRef}
                      type="text"
                      autoComplete="username"
                      value={userId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setUserId(val);
                        handleIdentifierOrPasswordChange(val, password, rememberMe);
                      }}
                      placeholder="MC2627110001"
                      required
                      className="mun-login-input mun-login-input-with-icon"
                    />
                  </div>
                </div>

                <div className="mun-login-field-group">
                  <label htmlFor="erp-password" className="mun-login-label">
                    Password
                  </label>
                  <div className="mun-login-input-wrap">
                    <span className="mun-login-input-icon" aria-hidden="true">
                      <Lock className="h-4 w-4" />
                    </span>
                    <input
                      id="erp-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPassword(val);
                        handleIdentifierOrPasswordChange(userId, val, rememberMe);
                      }}
                      placeholder="Enter your password"
                      required
                      className="mun-login-input mun-login-input-with-icon mun-login-input-with-toggle"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="mun-login-visibility-btn"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="mun-login-field-group">
                  <div className="mun-login-label-row">
                    <label htmlFor="erp-captcha-answer" className="mun-login-label">
                      Security CAPTCHA
                    </label>
                  </div>

                  <div className="mun-login-captcha-row">
                    <div className="mun-login-captcha-box">
                      {captcha?.svg ? (
                        <img
                          src={resolveCaptchaImageSrc(captcha.svg)}
                          alt="Security CAPTCHA Challenge"
                          className="mun-login-captcha-img"
                        />
                      ) : (
                        <span className="text-xs text-slate-500 px-2">
                          {captchaLoading ? 'Loading...' : 'Unavailable'}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadCaptcha(true)}
                        disabled={captchaLoading}
                        aria-label="Refresh CAPTCHA"
                        className="mun-login-captcha-refresh-btn"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${captchaLoading ? 'animate-spin' : ''}`}
                        />
                        <span>Refresh</span>
                      </button>
                    </div>

                    <div className="mun-login-captcha-input-wrap">
                      <input
                        id="erp-captcha-answer"
                        type="text"
                        value={captchaAnswer}
                        onChange={(e) => setCaptchaAnswer(e.target.value)}
                        placeholder="Enter 5-character CAPTCHA"
                        maxLength={8}
                        autoComplete="off"
                        required={!otpChallengeId}
                        disabled={Boolean(otpChallengeId)}
                        className="mun-login-input mun-login-input-mono uppercase"
                      />
                    </div>
                  </div>
                </div>

                <div className="mun-login-field-group">
                  <div className="mun-login-label-row">
                    <label htmlFor="erp-sms-otp" className="mun-login-label">
                      SMS OTP
                    </label>
                    {otpChallengeId && maskedMobile && (
                      <span className="text-xs font-medium text-blue-700">
                        Sent to {maskedMobile}
                      </span>
                    )}
                  </div>

                  {sandboxOtpPreview && (
                    <div className="mun-login-banner-sandbox">
                      Development OTP Preview:{' '}
                      <span className="font-bold font-mono">{sandboxOtpPreview}</span>
                    </div>
                  )}

                  <div className="mun-login-otp-row">
                    <button
                      type="button"
                      onClick={() => void handleSendOtpFlow()}
                      disabled={sendingOtp || submitting || (Boolean(otpChallengeId) && resendCooldown > 0)}
                      className="mun-login-send-otp-btn"
                    >
                      {sendingOtp ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Sending...</span>
                        </>
                      ) : otpChallengeId && resendCooldown > 0 ? (
                        <span>Resend ({resendCooldown}s)</span>
                      ) : (
                        <span>Send OTP</span>
                      )}
                    </button>

                    <div className="mun-login-otp-input-wrap mun-login-input-wrap">
                      <span className="mun-login-input-icon" aria-hidden="true">
                        <Smartphone className="h-4 w-4" />
                      </span>
                      <input
                        id="erp-sms-otp"
                        ref={smsOtpInputRef}
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={smsOtp}
                        onChange={(e) => setSmsOtp(e.target.value)}
                        placeholder="Enter 6-digit OTP"
                        autoComplete="one-time-code"
                        className="mun-login-input mun-login-input-with-icon mun-login-input-mono"
                      />
                    </div>
                  </div>
                </div>

                <div className="mun-login-meta-row">
                  <label className="mun-login-checkbox-label">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => {
                        const nextRemember = e.target.checked;
                        setRememberMe(nextRemember);
                        handleIdentifierOrPasswordChange(userId, password, nextRemember);
                      }}
                      className="mun-login-checkbox"
                    />
                    <span>Keep session active (up to 4 hrs)</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setSuccessMsg(null);
                      setForgotUserId(userId.trim());
                      setForgotChallengeId('');
                      setStep('FORGOT_PASSWORD');
                    }}
                    className="mun-login-link-btn"
                  >
                    Forgot Password?
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={submitting || sendingOtp}
                  className="mun-login-submit-btn"
                >
                  {(submitting || sendingOtp) && (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  <span>
                    {submitting
                      ? 'Verifying OTP & Logging In...'
                      : sendingOtp
                        ? 'Sending OTP...'
                        : 'Continue'}
                  </span>
                </button>
              </form>
            )}

            {step === 'DEVICE_PENDING' && pendingDevice && (
              <div className="mun-login-form text-center">
                <div className="mx-auto h-10 w-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-950">
                    Master Admin Device Approval Required
                  </h3>
                  <p className="text-xs text-slate-600">
                    {pendingDevice.quotaExceeded
                      ? `Global approved device quota (${pendingDevice.approvedDeviceCount ?? 3}/${pendingDevice.maxApprovedDevices ?? 3}) is full. Ask Master Admin to approve this device.`
                      : 'This device is pending verification by Master Admin before dashboard access is allowed.'}
                  </p>
                  <p className="text-xs font-mono font-semibold text-slate-800 pt-1">
                    Device ID: {pendingDevice.deviceId}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => resetToLogin(true)}
                  className="mun-login-secondary-btn"
                >
                  Return to Sign In
                </button>
              </div>
            )}

            {step === 'FORGOT_PASSWORD' && (
              <div className="mun-login-form">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-950">
                    Reset Account Password
                  </h3>
                  <p className="text-xs text-slate-600">
                    Verify your registered mobile OTP to set a new password.
                  </p>
                </div>

                {!forgotChallengeId ? (
                  <form onSubmit={handleRequestForgotOtp} className="mun-login-form">
                    <div className="mun-login-field-group">
                      <label htmlFor="forgot-user-id" className="mun-login-label">
                        User ID
                      </label>
                      <input
                        id="forgot-user-id"
                        type="text"
                        value={forgotUserId}
                        onChange={(e) => setForgotUserId(e.target.value)}
                        placeholder="MC2627110001"
                        required
                        className="mun-login-input"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="mun-login-submit-btn"
                    >
                      {submitting ? 'Sending OTP...' : 'Send Reset OTP'}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleCompleteForgotReset} className="mun-login-form">
                    {forgotSandboxOtp && (
                      <div className="mun-login-banner-sandbox">
                        Development OTP Preview:{' '}
                        <span className="font-bold font-mono">{forgotSandboxOtp}</span>
                      </div>
                    )}
                    <p className="text-xs text-slate-600">
                      OTP sent to {forgotMaskedMobile || 'registered mobile'}.
                    </p>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={forgotOtp}
                      onChange={(e) => setForgotOtp(e.target.value)}
                      placeholder="6-digit SMS OTP"
                      required
                      className="mun-login-input mun-login-input-mono"
                    />
                    <div className="mun-login-input-wrap">
                      <input
                        type={showNewPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="New strong password (12+ chars)"
                        required
                        className="mun-login-input mun-login-input-with-toggle"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword((p) => !p)}
                        aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                        className="mun-login-visibility-btn"
                      >
                        {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="Confirm new password"
                      required
                      className="mun-login-input"
                    />
                    <button
                      type="submit"
                      disabled={submitting}
                      className="mun-login-submit-btn"
                    >
                      {submitting ? 'Updating...' : 'Reset Password'}
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  onClick={() => resetToLogin(true)}
                  className="mun-login-secondary-btn"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to Login</span>
                </button>
              </div>
            )}

            {step === 'OOB_RESET' && (
              <form onSubmit={handleOobResetSubmit} className="mun-login-form">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-slate-950">
                    Set New Password
                  </h3>
                  {oobVerifying ? (
                    <p className="text-xs text-slate-600">Verifying reset link...</p>
                  ) : (
                    <p className="text-xs text-slate-600">
                      Resetting password for {oobEmail || 'your account'}.
                    </p>
                  )}
                </div>

                <input
                  type="password"
                  autoComplete="new-password"
                  value={oobNewPassword}
                  onChange={(e) => setOobNewPassword(e.target.value)}
                  placeholder="New strong password"
                  required
                  className="mun-login-input"
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  value={oobConfirmPassword}
                  onChange={(e) => setOobConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  required
                  className="mun-login-input"
                />

                <button
                  type="submit"
                  disabled={submitting || oobVerifying}
                  className="mun-login-submit-btn"
                >
                  {submitting ? 'Saving...' : 'Confirm Password Reset'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClearResetOobCode?.();
                    resetToLogin(true);
                  }}
                  className="mun-login-secondary-btn"
                >
                  Back to Login
                </button>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
