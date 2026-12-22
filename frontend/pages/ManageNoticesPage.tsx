import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Calendar,
  ExternalLink,
  FileText,
  FileUp,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { erpApi } from '../services/erpApi';
import {
  uploadAttachmentToFirebaseStorage,
  type UploadedCloudAttachment,
} from '../services/storageService';
import { extractFriendlyErrorMessage } from '../services/firebase';
import { resolveApiUrl } from '../services/authTokenStorage';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ErpNoticeItem, NoticeCategory, ToastMessage, UserProfile } from '../modules/types';

interface ManageNoticesPageProps {
  currentUser: UserProfile;
  onShowToast: (type: ToastMessage['type'], title: string, description?: string) => void;
}

const NOTICE_CATEGORY_OPTIONS: NoticeCategory[] = [
  'Holiday',
  'Counter Update',
  'Urgent',
  'General',
];

function getDefaultTodayIst(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ManageNoticesPage: React.FC<ManageNoticesPageProps> = ({
  currentUser,
  onShowToast,
}) => {
  const [notices, setNotices] = useState<ErpNoticeItem[]>([]);
  const [nextRefNo, setNextRefNo] = useState<string>('Auto-generated on save');
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [uploadingPdf, setUploadingPdf] = useState<boolean>(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ErpNoticeItem | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);

  // Notice Creation Form State
  const [title, setTitle] = useState<string>('');
  const [noticeDate, setNoticeDate] = useState<string>(() => getDefaultTodayIst());
  const [category, setCategory] = useState<NoticeCategory>('General');
  const [isActive, setIsActive] = useState<boolean>(true);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadedPdf, setUploadedPdf] = useState<UploadedCloudAttachment | null>(null);

  // Table Filters
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'DRAFT'>('ALL');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadNotices = useCallback(async () => {
    setLoading(true);
    try {
      const res = await erpApi.listNotices();
      const payload = res.data;
      setNotices(Array.isArray(payload?.notices) ? payload.notices : []);
      if (payload?.nextRefNo) setNextRefNo(payload.nextRefNo);
      if (payload?.todayIst) {
        const serverToday = payload.todayIst;
        setNoticeDate((prev) => prev || serverToday);
      }
    } catch (err) {
      onShowToast(
        'error',
        'Unable to load notices',
        extractFriendlyErrorMessage(err, 'Failed to fetch notices and Ref No. preview.')
      );
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadNotices();
  }, [loadNotices]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (!file) return;
    const isPdfMime = file.type === 'application/pdf';
    const isPdfExt = file.name.toLowerCase().endsWith('.pdf');
    if (!isPdfMime && !isPdfExt) {
      onShowToast('error', 'PDF Required', 'Please select a valid .pdf document.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      onShowToast('error', 'File Too Large', 'Notice PDF must not exceed 10 MB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
    setUploadedPdf(null);
  };

  const uploadNoticePdfFile = async (file: File): Promise<UploadedCloudAttachment> => {
    const stamp = Date.now();
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const uploaded = await uploadAttachmentToFirebaseStorage({
      file,
      folder: 'notices',
      fileName: `${stamp}_${safeName}`,
      contentType: 'application/pdf',
      imageOnly: false,
    });
    setUploadedPdf(uploaded);
    return uploaded;
  };

  const handleUploadOnlyClick = async () => {
    if (!selectedFile) {
      onShowToast('info', 'Select a PDF first', 'Choose a .pdf file before uploading to storage.');
      return;
    }
    setUploadingPdf(true);
    try {
      const uploaded = await uploadNoticePdfFile(selectedFile);
      onShowToast(
        'success',
        'PDF Uploaded to notices/',
        `${selectedFile.name} stored at ${uploaded.storagePath}`
      );
    } catch (err) {
      onShowToast(
        'error',
        'PDF Upload Failed',
        extractFriendlyErrorMessage(err, 'Unable to upload notice PDF to Firebase Storage notices/ folder.')
      );
    } finally {
      setUploadingPdf(false);
    }
  };

  const handlePublishSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (cleanTitle.length < 2) {
      onShowToast('info', 'Notice Title Required', 'Enter a Notice Title (at least 2 characters).');
      return;
    }
    if (!selectedFile && !uploadedPdf) {
      onShowToast('info', 'PDF Attachment Required', 'Select and upload a PDF circular before saving.');
      return;
    }

    setSubmitting(true);
    try {
      let attachment = uploadedPdf;
      if (!attachment && selectedFile) {
        setUploadingPdf(true);
        try {
          attachment = await uploadNoticePdfFile(selectedFile);
        } finally {
          setUploadingPdf(false);
        }
      }
      if (!attachment) {
        throw new Error('Notice PDF upload did not complete.');
      }

      const res = await erpApi.createNotice({
        title: cleanTitle,
        category,
        date: noticeDate || getDefaultTodayIst(),
        isActive,
        storagePath: attachment.storagePath,
        fileName: selectedFile?.name || attachment.storagePath.split('/').pop() || 'notice.pdf',
        fileSizeBytes: attachment.fileSizeBytes || selectedFile?.size,
      });

      const createdNotice = res.data?.notice;
      if (createdNotice) {
        setNotices((prev) => [
          createdNotice,
          ...prev.filter((item) => item.id !== createdNotice.id && item.refNo !== createdNotice.refNo),
        ]);
      } else {
        await loadNotices();
      }
      if (res.data?.nextRefNo) {
        setNextRefNo(res.data.nextRefNo);
      }
      setTitle('');
      setCategory('General');
      setNoticeDate(getDefaultTodayIst());
      setIsActive(true);
      setSelectedFile(null);
      setUploadedPdf(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

      onShowToast(
        'success',
        isActive ? 'Notice Published Live' : 'Notice Saved as Draft',
        createdNotice ? `${createdNotice.refNo} — ${createdNotice.title}` : cleanTitle
      );
    } catch (err) {
      onShowToast(
        'error',
        'Notice Save Failed',
        extractFriendlyErrorMessage(err, 'Unable to save notice.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (notice: ErpNoticeItem) => {
    setTogglingId(notice.id);
    try {
      const nextActive = !notice.isActive;
      const res = await erpApi.updateNotice(notice.id || notice.refNo, { isActive: nextActive });
      const updated = res.data?.notice;
      if (updated) {
        setNotices((prev) =>
          prev.map((n) => (n.id === notice.id || n.refNo === notice.refNo ? updated : n))
        );
      } else {
        await loadNotices();
      }
      onShowToast(
        'success',
        nextActive ? 'Notice Activated' : 'Notice Moved to Draft',
        `${updated?.refNo || notice.refNo} is now ${nextActive ? 'live on the Notice Board' : 'hidden from the public Notice Board'}.`
      );
    } catch (err) {
      onShowToast(
        'error',
        'Status Update Failed',
        extractFriendlyErrorMessage(err, 'Unable to update notice visibility.')
      );
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await erpApi.deleteNotice(deleteTarget.id || deleteTarget.refNo);
      setNotices((prev) =>
        prev.filter((n) => n.id !== deleteTarget.id && n.refNo !== deleteTarget.refNo)
      );
      if (res.data?.nextRefNo) {
        setNextRefNo(res.data.nextRefNo);
      }
      onShowToast('success', 'Notice Deleted', `${deleteTarget.refNo} has been removed.`);
      setDeleteTarget(null);
    } catch (err) {
      onShowToast(
        'error',
        'Delete Failed',
        extractFriendlyErrorMessage(err, 'Unable to delete notice.')
      );
    } finally {
      setDeleting(false);
    }
  };

  const filteredNotices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notices.filter((n) => {
      if (statusFilter === 'ACTIVE' && !n.isActive) return false;
      if (statusFilter === 'DRAFT' && n.isActive) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.refNo.toLowerCase().includes(q) ||
        n.category.toLowerCase().includes(q) ||
        (n.fileName || '').toLowerCase().includes(q)
      );
    });
  }, [notices, searchQuery, statusFilter]);

  const activeCount = useMemo(() => notices.filter((n) => n.isActive).length, [notices]);
  const draftCount = notices.length - activeCount;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Manage Notices (Live Notice Board)
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Publish official circulars and holiday updates with PDF attachments directly to the public MUN COMPUTER Notice Board.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono text-slate-600 dark:text-slate-400">
          <span>Active: <strong className="text-emerald-700 dark:text-emerald-400">{activeCount}</strong></span>
          <span>·</span>
          <span>Draft: <strong className="text-amber-700 dark:text-amber-400">{draftCount}</strong></span>
        </div>
      </div>

      {/* Add Notice Form Card */}
      <section
        aria-label="Add Notice Form"
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 sm:p-6 shadow-sm"
      >
        <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-[#0D2A6C] dark:text-blue-400" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Add New Notice
            </h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Operator: <span className="font-mono font-semibold">{currentUser.userId}</span>
          </span>
        </div>

        <form onSubmit={handlePublishSubmit} className="mt-5 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Notice Title */}
            <div className="md:col-span-2">
              <label
                htmlFor="notice-title-input"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Notice Title <span className="text-[#E61C24]">*</span>
              </label>
              <input
                id="notice-title-input"
                type="text"
                required
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Domkal Counter Holiday Notice"
                className="w-full h-10 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]"
              />
            </div>

            {/* Notice Ref No. (Read-only Auto-generated Universal Ref Preview) */}
            <div>
              <label
                htmlFor="notice-refno-preview"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Notice Ref No. (Auto-Generated)
              </label>
              <input
                id="notice-refno-preview"
                type="text"
                readOnly
                value={nextRefNo}
                aria-readonly="true"
                className="w-full h-10 px-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 font-mono text-sm font-semibold text-slate-800 dark:text-slate-100 cursor-not-allowed"
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Sequential Ref No. assigned atomically via the central Reference System on save.
              </p>
            </div>

            {/* Notice Date */}
            <div>
              <label
                htmlFor="notice-date-input"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Notice Date <span className="text-[#E61C24]">*</span>
              </label>
              <div className="relative">
                <input
                  id="notice-date-input"
                  type="date"
                  required
                  value={noticeDate}
                  onChange={(e) => setNoticeDate(e.target.value)}
                  className="w-full h-10 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]"
                />
              </div>
            </div>

            {/* Category */}
            <div>
              <label
                htmlFor="notice-category-select"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Category <span className="text-[#E61C24]">*</span>
              </label>
              <select
                id="notice-category-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as NoticeCategory)}
                className="w-full h-10 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]"
              >
                {NOTICE_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>

            {/* Status Toggle (Active / Draft) */}
            <div>
              <span className="block text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 mb-1.5">
                Visibility Status
              </span>
              <div
                role="group"
                aria-label="Notice publication status"
                className="inline-flex rounded-md border border-slate-300 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-800 h-10"
              >
                <button
                  type="button"
                  onClick={() => setIsActive(true)}
                  aria-pressed={isActive}
                  className={`px-4 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#0B132B] text-white dark:bg-[#0D2A6C]'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Active (Live)
                </button>
                <button
                  type="button"
                  onClick={() => setIsActive(false)}
                  aria-pressed={!isActive}
                  className={`px-4 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    !isActive
                      ? 'bg-amber-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Draft (Hidden)
                </button>
              </div>
            </div>

            {/* Upload PDF */}
            <div className="md:col-span-2">
              <label
                htmlFor="notice-pdf-file"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Upload PDF Notice <span className="text-[#E61C24]">*</span>
              </label>
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3.5 rounded-md border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60">
                <input
                  ref={fileInputRef}
                  id="notice-pdf-file"
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={handleFileChange}
                  className="text-xs text-slate-700 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-[#0B132B] file:text-white hover:file:bg-[#0D2A6C] file:cursor-pointer"
                />
                {selectedFile && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    loading={uploadingPdf}
                    onClick={handleUploadOnlyClick}
                    icon={<Upload className="h-3.5 w-3.5" />}
                  >
                    {uploadedPdf ? 'Re-upload PDF' : 'Upload PDF to notices/'}
                  </Button>
                )}
              </div>

              {selectedFile && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <FileUp className="h-3.5 w-3.5 text-[#0D2A6C] dark:text-blue-400" aria-hidden="true" />
                  <span className="font-medium">{selectedFile.name}</span>
                  <span className="font-mono text-slate-500">({formatFileSize(selectedFile.size)})</span>
                  {uploadedPdf ? (
                    <span className="font-mono text-emerald-700 dark:text-emerald-400">
                      Uploaded: {uploadedPdf.storagePath}
                    </span>
                  ) : (
                    <span className="text-slate-500 dark:text-slate-400">
                      Ready to upload to Firebase Storage <code className="font-mono">notices/</code>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setTitle('');
                setCategory('General');
                setNoticeDate(getDefaultTodayIst());
                setIsActive(true);
                setSelectedFile(null);
                setUploadedPdf(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
            >
              Reset Form
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={submitting}
              icon={<FileText className="h-4 w-4" />}
            >
              {isActive ? 'Publish Notice' : 'Save Draft'}
            </Button>
          </div>
        </form>
      </section>

      {/* Published & Draft Notices Table */}
      <section
        aria-label="Published and Draft Notices"
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-sm overflow-hidden"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            All Notices ({filteredNotices.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title or Ref No..."
                className="h-9 pl-8 pr-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]"
              />
            </div>
            <select
              aria-label="Filter notices by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'DRAFT')}
              className="h-9 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0D2A6C]"
            >
              <option value="ALL">All Status</option>
              <option value="ACTIVE">Active Only</option>
              <option value="DRAFT">Draft Only</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Loading notices...
          </div>
        ) : filteredNotices.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No notices found matching your criteria.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-4">Ref No.</th>
                  <th className="py-3 px-4">Notice Title</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {filteredNotices.map((notice) => {
                  const pdfHref = resolveApiUrl(notice.pdfUrl);
                  return (
                    <tr
                      key={notice.id || notice.refNo}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-[#0D2A6C] dark:text-blue-400 whitespace-nowrap">
                        {notice.refNo}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-white">
                          {notice.title}
                        </div>
                        {notice.fileName && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate max-w-md">
                            PDF: {notice.fileName}
                            {notice.fileSizeBytes ? ` (${formatFileSize(notice.fileSizeBytes)})` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {notice.category}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3" aria-hidden="true" />
                          {notice.date}
                        </span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded border ${
                            notice.isActive
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                              : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                          }`}
                        >
                          {notice.isActive ? 'Active' : 'Draft'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <a
                            href={pdfHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 h-8 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium text-[#0D2A6C] dark:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            View PDF
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            loading={togglingId === notice.id}
                            onClick={() => void handleToggleActive(notice)}
                          >
                            {notice.isActive ? 'Set Draft' : 'Publish'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`Delete ${notice.refNo}`}
                            onClick={() => setDeleteTarget(notice)}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#E61C24]" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title="Delete Notice?"
        description={
          deleteTarget
            ? `Permanently delete ${deleteTarget.refNo} ("${deleteTarget.title}") and remove its PDF from the Notice Board?`
            : ''
        }
        confirmLabel="Delete Notice"
        loading={deleting}
      />
    </div>
  );
};
