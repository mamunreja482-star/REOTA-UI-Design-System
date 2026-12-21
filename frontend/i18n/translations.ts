import React, { createContext, useContext } from 'react';

export type LanguageCode = 'en' | 'bn' | 'hi';

export const LANGUAGE_LABELS: Record<LanguageCode, string> = {
  en: 'English',
  bn: 'বাংলা',
  hi: 'हिन्दी',
};

export interface TranslationDictionary {
  appTagline: string;
  workspace: string;
  quickAdd: string;
  searchPlaceholder: string;
  notifications: string;
  markAllRead: string;
  signOut: string;
  lightMode: string;
  darkMode: string;
  brightness: string;
  screenBrightness: string;
  brightnessReset: string;
  brightnessDecrease: string;
  brightnessIncrease: string;
  brightnessSavedHint: string;
  saveChanges: string;
  cancel: string;
  confirm: string;
  refreshView: string;
  newApplication: string;
  addCustomer: string;
  newPayment: string;
  createReceipt: string;
  addExpense: string;
  quickActions: string;
  operationsDashboard: string;
  today: string;
  thisWeek: string;
  thisMonth: string;
  customizableWidgets: string;
  masterSettingsTitle: string;
  masterSettingsSubtitle: string;
  searchSettingsPlaceholder: string;
  managerProposalBanner: string;
  navGroups: Record<string, string>;
  navLabels: Record<string, string>;
  dashboardWidgets: Record<string, string>;
  reportsTitle: string;
  exportPdf: string;
  exportCsv: string;
  exportExcel: string;
  publicBooking?: {
    sendOtpDisabledReason: string;
    step1VerifyOtpHint: string;
    step1NameRequiredHint: string;
    step2SelectServiceReason: string;
  };
  trackSlip?: {
    pageTitle: string;
    pageSubtitle: string;
    scanQr: string;
    referenceLabel: string;
    referencePlaceholder: string;
    trackingTokenLabel: string;
    trackingTokenPlaceholder: string;
    mobileLabel: string;
    mobilePlaceholder: string;
    captchaLabel: string;
    captchaPlaceholder: string;
    captchaRefresh: string;
    captchaLoading: string;
    captchaLoadError: string;
    viewSlipBtn: string;
    findSlipBtn: string;
    lookingUp: string;
    retryBtn: string;
    clearBtn: string;
    printSlipBtn: string;
    downloadPdfBtn: string;
    maskedBadge: string;
    staffBadge: string;
    privacyNote: string;
    errRefAndMobileRequired: string;
    errInvalidMobile: string;
    errCaptchaRequired: string;
    errNotFound: string;
    errRateLimited: string;
    errGeneric: string;
    qrNoticeWithToken: string;
    qrNoticeNoToken: string;
    slipTitle: string;
    customerHeading: string;
    scheduleHeading: string;
    servicesHeading: string;
    timelineHeading: string;
    auditHeading: string;
    loadingAudit: string;
    tokenLabel: string;
    dateLabel: string;
    unitSingular: string;
    unitPlural: string;
    minutesShort: string;
    statusLabels: Record<string, string>;
    statusGuidance: Record<string, string>;
  };
}

export const TRANSLATIONS: Record<LanguageCode, TranslationDictionary> = {
  en: {
    appTagline: 'Business Management Suite',
    workspace: 'Workspace',
    quickAdd: 'Quick Add',
    searchPlaceholder: 'Search customers, applications, modules...',
    notifications: 'Notifications',
    markAllRead: 'Mark all read',
    signOut: 'Sign Out',
    lightMode: 'Light',
    darkMode: 'Dark',
    brightness: 'Brightness',
    screenBrightness: 'Screen Brightness',
    brightnessReset: 'Reset',
    brightnessDecrease: 'Decrease brightness',
    brightnessIncrease: 'Increase brightness',
    brightnessSavedHint: 'Applies cleanly across pages, modals & themes · Saved locally',
    saveChanges: 'Save Changes',
    cancel: 'Cancel',
    confirm: 'Confirm',
    refreshView: 'Refresh View',
    newApplication: 'New Application',
    addCustomer: 'Add Customer',
    newPayment: 'New Payment',
    createReceipt: 'Create Receipt',
    addExpense: 'Add Expense',
    quickActions: 'Quick Actions',
    operationsDashboard: 'Operations Dashboard',
    today: 'Today',
    thisWeek: 'This Week',
    thisMonth: 'This Month',
    customizableWidgets: 'Customize Widgets',
    masterSettingsTitle: 'Master Settings & Global Configuration',
    masterSettingsSubtitle: 'Centralized business, financial-year, localization, security, backup, and operational governance for MUN COMPUTER.',
    searchSettingsPlaceholder: 'Search settings modules...',
    managerProposalBanner: 'Manager Access Mode: Direct Master Settings changes require Admin approval. You can submit change proposals for permitted modules.',
    navGroups: {
      Overview: 'Overview',
      'CSC Digital Center': 'CSC Digital Center',
      'Citizen Portal': 'Citizen Portal',
      Operations: 'Operations',
      'IndianOil LPG Management': 'IndianOil LPG Management',
      Finance: 'Finance',
      'Catalog & Team': 'Catalog & Team',
      'Reports & BI': 'Reports & BI',
      'Security & Access': 'Security & Access',
      'Quality & Release': 'Quality & Release',
      System: 'System',
    },
    navLabels: {
      dashboard: 'Dashboard',
      customers: 'Customers',
      services: 'Services',
      applications: 'Applications',
      appointments: 'Appointments',
      feedback: 'Feedback & Rewards',
      transactions: 'Transactions',
      'bills-receipts': 'Bills / Receipts',
      'wbsedcl-billing': 'WBSEDCL Bill Payment',
      'indianoil-lpg': 'IndianOil LPG Management',
      cashbook: 'Cashbook',
      expenses: 'Expenses',
      income: 'Income',
      'finance-hub': 'Financial Engine (01–94)',
      'chart-of-accounts': 'CoA, Vouchers & GL',
      'banking-csp': 'Banking, BRS & PNB CSP',
      employees: 'Employment Management',
      products: 'Products & POS',
      inventory: 'Inventory & COGS',
      users: 'User Management',
      'add-user': 'Add New User',
      roles: 'Role Management',
      permissions: 'Permission Matrix',
      'registration-requests': 'Registration Requests',
      approvals: 'Approval Management',
      'login-history': 'Login History',
      'security-logs': 'Security & Audit Logs',
      sessions: 'Session Management',
      'security-dashboard': 'Security & Threat Center',
      'device-monitoring': 'Devices & OTP Logs',
      'backup-recovery': 'Backup & Restore DR',
      'data-recovery': 'Data Recovery Archive',
      'user-profile': 'My Profile',
      reports: 'Reporting Dashboard',
      'reports-catalog': 'All Reports Center',
      'reports-analytics': 'Business Analytics',
      'reports-builder': 'Custom Report Builder',
      'reports-scheduler': 'Scheduled Reports',
      'reports-archive': 'Archive & Report Audit',
      notifications: 'Notifications',
      'master-settings': 'Master Settings',
      'qa-dashboard': 'BI & Quality Releases',
      'qa-workbench': 'Test Execution Workbench',
      'qa-bugs': 'Bugs, Security & Perf',
      'qa-release': 'UAT, Reconciliation & Release',
      'csc-services-root': 'Services',
      'csc-service-categories': 'Service Categories',
      'csc-services': 'Sub-Services (663)',
      'csc-pvc': 'PVC Card Printing Desk',
      'csc-orders': 'CSC Orders & Doc Vault',
      'csc-grievances': 'Grievance & RTI Tracker',
      'csc-schemes': 'Official Schemes Hub',
      'csc-operators': 'Operator Control (11 Perms)',
      'annapurna-yojana': 'Annapurna Yojana Cases',
      'customer-portal': 'Citizen Self-Service Portal',
      settings: 'System Architecture',
    },
    dashboardWidgets: {
      'Total Customers': 'Total Customers',
      'Total Applications': 'Total Applications',
      'Today Collection': "Today's Collection",
      'Pending Payments': 'Pending Payments',
      'Total Expenses': 'Total Expenses',
      'Today Profit': "Today's Profit",
      'Recent Activities': 'Recent Activities',
      'Pending Approvals': 'Pending Approvals',
      'Service-wise Reports': 'Service-wise Reports',
      'Monthly Collection': 'Monthly Collection',
    },
    reportsTitle: 'Reports & Export Center',
    exportPdf: 'Print / Save PDF',
    exportCsv: 'Export CSV',
    exportExcel: 'Export Excel (.xls)',
    publicBooking: {
      sendOtpDisabledReason: 'Enter a valid 10-digit mobile number.',
      step1VerifyOtpHint: 'Verify your mobile number with SMS OTP to continue.',
      step1NameRequiredHint: 'Enter Applicant Full Name to continue to Step 2.',
      step2SelectServiceReason: 'Please select at least one service to continue.',
    },
    trackSlip: {
      pageTitle: 'Track Appointment & Download Slip',
      pageSubtitle: 'Enter both your Reference / Appointment ID and registered 10-digit mobile number with security code.',
      scanQr: 'Scan QR',
      referenceLabel: 'Appointment ID / Reference Number',
      referencePlaceholder: 'e.g. MAP-2026-27-000001',
      trackingTokenLabel: 'Tracking Token (Optional)',
      trackingTokenPlaceholder: 'Optional token from your slip or QR',
      mobileLabel: 'Registered Mobile Number',
      mobilePlaceholder: '10-digit mobile number',
      captchaLabel: 'Security Code (CAPTCHA)',
      captchaPlaceholder: 'Enter code shown',
      captchaRefresh: 'New code',
      captchaLoading: 'Loading security code...',
      captchaLoadError: 'Could not load security code. Please retry.',
      viewSlipBtn: 'View Appointment Slip',
      findSlipBtn: 'Find Slip',
      lookingUp: 'Checking booking...',
      retryBtn: 'Retry',
      clearBtn: 'Clear',
      printSlipBtn: 'Print Slip',
      downloadPdfBtn: 'Download PDF',
      maskedBadge: 'Privacy-Protected Public Copy',
      staffBadge: 'Full Staff Copy',
      privacyNote: 'For your privacy, mobile number, name, customer ID, and internal remarks are masked on public lookups.',
      errRefAndMobileRequired: 'Enter both your Reference / Appointment ID (or Tracking Token) and registered 10-digit mobile number.',
      errInvalidMobile: 'Enter a valid 10-digit Indian mobile number starting with 6-9.',
      errCaptchaRequired: 'Enter the security code shown above to continue.',
      errNotFound: 'No matching appointment slip found. Please check your reference number and registered mobile number.',
      errRateLimited: 'Too many lookup attempts. Please wait a few minutes and retry.',
      errGeneric: 'Unable to retrieve your appointment slip right now. Please retry.',
      qrNoticeWithToken: 'Appointment details scanned from QR. Enter your registered 10-digit mobile number and security code to view your slip.',
      qrNoticeNoToken: 'Appointment ID filled from QR. Enter your registered 10-digit mobile number and security code to view your slip.',
      slipTitle: 'APPOINTMENT CONFIRMATION SLIP',
      customerHeading: 'Customer',
      scheduleHeading: 'Schedule (IST)',
      servicesHeading: 'Services',
      timelineHeading: 'Booking Status Timeline',
      auditHeading: 'Audit History',
      loadingAudit: 'Loading audit logs...',
      tokenLabel: 'Token',
      dateLabel: 'Date',
      unitSingular: 'unit',
      unitPlural: 'units',
      minutesShort: 'min',
      statusLabels: {
        CONFIRMED: 'CONFIRMED',
        BOOKED: 'BOOKED',
        PENDING: 'PENDING',
        'PENDING APPROVAL': 'PENDING APPROVAL',
        RESCHEDULED: 'RESCHEDULED',
        'CHECKED IN': 'CHECKED IN',
        'CHECKED-IN': 'CHECKED IN',
        'IN PROGRESS': 'IN PROGRESS',
        'IN-PROGRESS': 'IN PROGRESS',
        SERVING: 'SERVING',
        COMPLETED: 'COMPLETED',
        CANCELLED: 'CANCELLED',
        'NO SHOW': 'NO SHOW',
        'NO-SHOW': 'NO SHOW',
      },
      statusGuidance: {
        CONFIRMED: 'Please arrive 10 minutes before your scheduled slot with original documents.',
        BOOKED: 'Please arrive 10 minutes before your scheduled slot with original documents.',
        PENDING: 'Your booking request is pending confirmation from the MUN COMPUTER desk.',
        'PENDING APPROVAL': 'Your booking request is pending confirmation from the MUN COMPUTER desk.',
        RESCHEDULED: 'This appointment was rescheduled. Please follow the updated date and time slot above.',
        'CHECKED IN': 'You are checked in. Please wait for your queue token to be called.',
        'CHECKED-IN': 'You are checked in. Please wait for your queue token to be called.',
        'IN PROGRESS': 'Your appointment is currently being served at the counter.',
        'IN-PROGRESS': 'Your appointment is currently being served at the counter.',
        SERVING: 'Your appointment is currently being served at the counter.',
        COMPLETED: 'Service completed. Thank you for visiting MUN COMPUTER.',
        CANCELLED: 'This appointment has been cancelled. Please book a new slot if you still need service.',
        'NO SHOW': 'Marked as missed / no show. Please contact the counter or book a new appointment.',
        'NO-SHOW': 'Marked as missed / no show. Please contact the counter or book a new appointment.',
      },
    },
  },
  bn: {
    appTagline: 'ব্যবসা পরিচালনা সিস্টেম',
    workspace: 'ওয়ার্কস্পেস',
    quickAdd: 'দ্রুত যোগ করুন',
    searchPlaceholder: 'গ্রাহক, আবেদন বা মডিউল খুঁজুন...',
    notifications: 'বিজ্ঞপ্তি',
    markAllRead: 'সব পঠিত চিহ্নিত করুন',
    signOut: 'লগ আউট',
    lightMode: 'লাইট',
    darkMode: 'ডার্ক',
    brightness: 'উজ্জ্বলতা',
    screenBrightness: 'স্ক্রিনের উজ্জ্বলতা',
    brightnessReset: 'রিসেট',
    brightnessDecrease: 'উজ্জ্বলতা কমান',
    brightnessIncrease: 'উজ্জ্বলতা বাড়ান',
    brightnessSavedHint: 'সমস্ত পেজ, মোডাল ও থিমে প্রযোজ্য · ব্রাউজারে সংরক্ষিত',
    saveChanges: 'সংরক্ষণ করুন',
    cancel: 'বাতিল',
    confirm: 'নিশ্চিত করুন',
    refreshView: 'তথ্য রিফ্রেশ করুন',
    newApplication: 'নতুন আবেদন',
    addCustomer: 'গ্রাহক যোগ করুন',
    newPayment: 'নতুন পেমেন্ট',
    createReceipt: 'রসিদ তৈরি করুন',
    addExpense: 'খরচ যোগ করুন',
    quickActions: 'দ্রুত পদক্ষেপ',
    operationsDashboard: 'অপারেশনস ড্যাশবোর্ড',
    today: 'আজ',
    thisWeek: 'এই সপ্তাহ',
    thisMonth: 'এই মাস',
    customizableWidgets: 'উইজেট কাস্টমাইজ',
    masterSettingsTitle: 'মাস্টার সেটিংস ও গ্লোবাল কনফিগারেশন',
    masterSettingsSubtitle: 'MUN COMPUTER-এর কোম্পানি প্রোফাইল, সার্ভিস রেট, ভাষা, নিরাপত্তা, ব্যাকআপ এবং অনুমোদন পরিচালনা।',
    searchSettingsPlaceholder: 'সেটিংস মডিউল খুঁজুন...',
    managerProposalBanner: 'ম্যানেজার অ্যাক্সেস মোড: সরাসরি পরিবর্তনের জন্য অ্যাডমিন অনুমোদন প্রয়োজন। অনুমোদিত মডিউলের জন্য প্রস্তাব জমা দিন।',
    navGroups: {
      Overview: 'সংক্ষিপ্ত বিবরণ',
      'CSC Digital Center': 'সিএসসি ডিজিটাল কেন্দ্র',
      'Citizen Portal': 'নাগরিক পোর্টাল',
      Operations: 'কার্যক্রম',
      'IndianOil LPG Management': 'ইন্ডিয়ানঅয়েল এলপিজি ব্যবস্থাপনা',
      Finance: 'আর্থিক হিসাব',
      'Catalog & Team': 'তালিকা ও দল',
      'Reports & BI': 'রিপোর্ট ও বিশ্লেষণ',
      'Security & Access': 'নিরাপত্তা ও অ্যাক্সেস',
      'Quality & Release': 'গুণমান ও রিলিজ (QA)',
      System: 'সিস্টেম',
    },
    navLabels: {
      dashboard: 'ড্যাশবোর্ড',
      customers: 'গ্রাহক তালিকা',
      services: 'পরিষেবাসমূহ',
      applications: 'আবেদনসমূহ',
      appointments: 'অ্যাপয়েন্টমেন্ট',
      feedback: 'মতামত ও রিওয়ার্ড',
      transactions: 'লেনদেন',
      'bills-receipts': 'বিল ও রসিদ',
      'wbsedcl-billing': 'WBSEDCL বিল পেমেন্ট',
      'indianoil-lpg': 'ইন্ডিয়ানঅয়েল এলপিজি ব্যবস্থাপনা',
      cashbook: 'ক্যাশবুক',
      expenses: 'খরচ',
      income: 'আয়',
      'finance-hub': 'আর্থিক ইঞ্জিন (০১–৯৪)',
      'chart-of-accounts': 'অ্যাকাউন্ট চার্ট ও ভাউচার',
      'banking-csp': 'ব্যাংকিং, বিআরএস ও PNB CSP',
      employees: 'এইচআর ও পেরোল ব্যবস্থাপনা',
      products: 'পণ্য ও পিওএস',
      inventory: 'ইনভেন্টরি ও COGS',
      users: 'ব্যবহারকারী ব্যবস্থাপনা',
      'add-user': 'নতুন ব্যবহারকারী',
      roles: 'ভূমিকা ব্যবস্থাপনা',
      permissions: 'অনুমতি ম্যাট্রিক্স',
      'registration-requests': 'নিবন্ধন অনুরোধ',
      approvals: 'অনুমোদন ব্যবস্থাপনা',
      'login-history': 'লগইন ইতিহাস',
      'security-logs': 'নিরাপত্তা ও অডিট লগ',
      sessions: 'সেশন ব্যবস্থাপনা',
      'security-dashboard': 'নিরাপত্তা ও থ্রেট কেন্দ্র',
      'device-monitoring': 'ডিভাইস ও OTP লগ',
      'backup-recovery': 'ব্যাকআপ ও রিস্টোর DR',
      'data-recovery': 'ডেটা পুনরুদ্ধার আর্কাইভ',
      'user-profile': 'আমার প্রোফাইল',
      reports: 'রিপোর্টিং ড্যাশবোর্ড',
      'reports-catalog': 'সকল রিপোর্ট কেন্দ্র',
      'reports-analytics': 'ব্যবসা বিশ্লেষণ',
      'reports-builder': 'কাস্টম রিপোর্ট নির্মাতা',
      'reports-scheduler': 'স্বয়ংক্রিয় রিপোর্ট সূচি',
      'reports-archive': 'আর্কাইভ ও রিপোর্ট অডিট',
      notifications: 'বিজ্ঞপ্তি',
      'master-settings': 'মাস্টার সেটিংস',
      'qa-dashboard': 'QA এক্সিকিউটিভ ড্যাশবোর্ড',
      'qa-workbench': 'টেস্ট এক্সিকিউশন ওয়ার্কবেঞ্চ',
      'qa-bugs': 'বাগ, নিরাপত্তা ও পারফরম্যান্স',
      'qa-release': 'UAT, হিসাব ও রিলিজ অনুমোদন',
      'csc-services-root': 'পরিষেবা',
      'csc-service-categories': 'পরিষেবা বিভাগ',
      'csc-services': 'উপ-পরিষেবা (৬৬৩)',
      'csc-pvc': 'পিভিসি কার্ড প্রিন্টিং ডেস্ক',
      'csc-orders': 'সিএসসি অর্ডার ও ডক ভল্ট',
      'csc-grievances': 'অভিযোগ ও আরটিআই ট্র্যাকার',
      'csc-schemes': 'সরকারি স্কিম হাব',
      'csc-operators': 'অপারেটর নিয়ন্ত্রণ (১১ অনুমতি)',
      'annapurna-yojana': 'অন্নপূর্ণা যোজনা কেস',
      'customer-portal': 'নাগরিক স্ব-সেবা পোর্টাল',
      settings: 'সিস্টেম আর্কিটেকচার',
    },
    dashboardWidgets: {
      'Total Customers': 'মোট গ্রাহক',
      'Total Applications': 'মোট আবেদন',
      'Today Collection': 'আজকের আদায়',
      'Pending Payments': 'বকেয়া পেমেন্ট',
      'Total Expenses': 'মোট খরচ',
      'Today Profit': 'আজকের লাভ',
      'Recent Activities': 'সাম্প্রতিক কার্যক্রম',
      'Pending Approvals': 'অপেক্ষমাণ অনুমোদন',
      'Service-wise Reports': 'পরিষেবা ভিত্তিক রিপোর্ট',
      'Monthly Collection': 'মাসিক সংগ্রহ',
    },
    reportsTitle: 'রিপোর্ট ও এক্সপোর্ট কেন্দ্র',
    exportPdf: 'প্রিন্ট / PDF সংরক্ষণ',
    exportCsv: 'CSV ডাউনলোড',
    exportExcel: 'Excel (.xls) ডাউনলোড',
    publicBooking: {
      sendOtpDisabledReason: 'সঠিক ১০ সংখ্যার মোবাইল নম্বর লিখুন।',
      step1VerifyOtpHint: 'এগিয়ে যেতে SMS OTP দিয়ে আপনার মোবাইল নম্বর যাচাই করুন।',
      step1NameRequiredHint: 'ধাপ ২-এ যেতে আবেদনকারীর পুরো নাম লিখুন।',
      step2SelectServiceReason: 'এগিয়ে যেতে কমপক্ষে একটি পরিষেবা নির্বাচন করুন।',
    },
    trackSlip: {
      pageTitle: 'অ্যাপয়েন্টমেন্ট ট্র্যাক ও স্লিপ ডাউনলোড',
      pageSubtitle: 'নিরাপত্তা কোডসহ আপনার রেফারেন্স / অ্যাপয়েন্টমেন্ট আইডি এবং নিবন্ধিত ১০ সংখ্যার মোবাইল নম্বর উভয়ই লিখুন।',
      scanQr: 'QR স্ক্যান করুন',
      referenceLabel: 'অ্যাপয়েন্টমেন্ট আইডি / রেফারেন্স নম্বর',
      referencePlaceholder: 'যেমন MAP-2026-27-000001',
      trackingTokenLabel: 'ট্র্যাকিং টোকেন (ঐচ্ছিক)',
      trackingTokenPlaceholder: 'স্লিপ বা QR থেকে প্রাপ্ত টোকেন (ঐচ্ছিক)',
      mobileLabel: 'নিবন্ধিত মোবাইল নম্বর',
      mobilePlaceholder: '১০ সংখ্যার মোবাইল নম্বর',
      captchaLabel: 'নিরাপত্তা কোড (CAPTCHA)',
      captchaPlaceholder: 'উপরের কোডটি লিখুন',
      captchaRefresh: 'নতুন কোড',
      captchaLoading: 'নিরাপত্তা কোড লোড হচ্ছে...',
      captchaLoadError: 'নিরাপত্তা কোড লোড করা যায়নি। পুনরায় চেষ্টা করুন।',
      viewSlipBtn: 'অ্যাপয়েন্টমেন্ট স্লিপ দেখুন',
      findSlipBtn: 'স্লিপ খুঁজুন',
      lookingUp: 'বুকিং যাচাই হচ্ছে...',
      retryBtn: 'পুনরায় চেষ্টা করুন',
      clearBtn: 'মুছে ফেলুন',
      printSlipBtn: 'স্লিপ প্রিন্ট করুন',
      downloadPdfBtn: 'PDF ডাউনলোড',
      maskedBadge: 'গোপনীয়তা-সুরক্ষিত কপি',
      staffBadge: 'সম্পূর্ণ স্টাফ কপি',
      privacyNote: 'আপনার গোপনীয়তার জন্য সাধারণ অনুসন্ধানে মোবাইল নম্বর, নাম, গ্রাহক আইডি ও অভ্যন্তরীণ মন্তব্য আড়াল রাখা হয়।',
      errRefAndMobileRequired: 'রেফারেন্স / অ্যাপয়েন্টমেন্ট আইডি (অথবা ট্র্যাকিং টোকেন) এবং নিবন্ধিত ১০ সংখ্যার মোবাইল নম্বর উভয়ই লিখুন।',
      errInvalidMobile: '৬-৯ দিয়ে শুরু হওয়া সঠিক ১০ সংখ্যার ভারতীয় মোবাইল নম্বর লিখুন।',
      errCaptchaRequired: 'এগিয়ে যেতে উপরের নিরাপত্তা কোডটি লিখুন।',
      errNotFound: 'কোনো মিল থাকা অ্যাপয়েন্টমেন্ট স্লিপ পাওয়া যায়নি। রেফারেন্স নম্বর ও নিবন্ধিত মোবাইল নম্বর পুনরায় যাচাই করুন।',
      errRateLimited: 'অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ অপেক্ষা করে পুনরায় চেষ্টা করুন।',
      errGeneric: 'এই মুহূর্তে অ্যাপয়েন্টমেন্ট স্লিপ দেখানো যাচ্ছে না। পুনরায় চেষ্টা করুন।',
      qrNoticeWithToken: 'QR থেকে অ্যাপয়েন্টমেন্ট তথ্য নেওয়া হয়েছে। স্লিপ দেখতে নিবন্ধিত ১০ সংখ্যার মোবাইল নম্বর এবং নিরাপত্তা কোড লিখুন।',
      qrNoticeNoToken: 'QR থেকে অ্যাপয়েন্টমেন্ট আইডি নেওয়া হয়েছে। স্লিপ দেখতে নিবন্ধিত ১০ সংখ্যার মোবাইল নম্বর এবং নিরাপত্তা কোড লিখুন।',
      slipTitle: 'অ্যাপয়েন্টমেন্ট নিশ্চিতকরণ স্লিপ',
      customerHeading: 'গ্রাহক',
      scheduleHeading: 'সময়সূচি (IST)',
      servicesHeading: 'পরিষেবাসমূহ',
      timelineHeading: 'বুকিং স্ট্যাটাস টাইমলাইন',
      auditHeading: 'অডিট ইতিহাস',
      loadingAudit: 'অডিট লগ লোড হচ্ছে...',
      tokenLabel: 'টোকেন',
      dateLabel: 'তারিখ',
      unitSingular: 'ইউনিট',
      unitPlural: 'ইউনিট',
      minutesShort: 'মিনিট',
      statusLabels: {
        CONFIRMED: 'নিশ্চিত',
        BOOKED: 'বুকড',
        PENDING: 'অপেক্ষমাণ',
        'PENDING APPROVAL': 'অনুমোদনের অপেক্ষায়',
        RESCHEDULED: 'পুনর্নির্ধারিত',
        'CHECKED IN': 'চেক-ইন সম্পন্ন',
        'CHECKED-IN': 'চেক-ইন সম্পন্ন',
        'IN PROGRESS': 'চলমান',
        'IN-PROGRESS': 'চলমান',
        SERVING: 'পরিষেবা চলছে',
        COMPLETED: 'সম্পন্ন',
        CANCELLED: 'বাতিল',
        'NO SHOW': 'অনুপস্থিত',
        'NO-SHOW': 'অনুপস্থিত',
      },
      statusGuidance: {
        CONFIRMED: 'অনুগ্রহ করে নির্ধারিত সময়ের ১০ মিনিট আগে মূল নথিপত্রসহ উপস্থিত থাকুন।',
        BOOKED: 'অনুগ্রহ করে নির্ধারিত সময়ের ১০ মিনিট আগে মূল নথিপত্রসহ উপস্থিত থাকুন।',
        PENDING: 'আপনার বুকিং অনুরোধটি MUN COMPUTER ডেস্কের নিশ্চিতকরণের অপেক্ষায় রয়েছে।',
        'PENDING APPROVAL': 'আপনার বুকিং অনুরোধটি MUN COMPUTER ডেস্কের নিশ্চিতকরণের অপেক্ষায় রয়েছে।',
        RESCHEDULED: 'এই অ্যাপয়েন্টমেন্টটি পুনর্নির্ধারিত হয়েছে। উপরের নতুন তারিখ ও সময় অনুসরণ করুন।',
        'CHECKED IN': 'আপনার চেক-ইন সম্পন্ন হয়েছে। আপনার টোকেন নম্বর ডাকা পর্যন্ত অপেক্ষা করুন।',
        'CHECKED-IN': 'আপনার চেক-ইন সম্পন্ন হয়েছে। আপনার টোকেন নম্বর ডাকা পর্যন্ত অপেক্ষা করুন।',
        'IN PROGRESS': 'কাউন্টারে বর্তমানে আপনার পরিষেবা প্রদান চলছে।',
        'IN-PROGRESS': 'কাউন্টারে বর্তমানে আপনার পরিষেবা প্রদান চলছে।',
        SERVING: 'কাউন্টারে বর্তমানে আপনার পরিষেবা প্রদান চলছে।',
        COMPLETED: 'পরিষেবা সম্পন্ন হয়েছে। MUN COMPUTER-এ আসার জন্য ধন্যবাদ।',
        CANCELLED: 'এই অ্যাপয়েন্টমেন্টটি বাতিল করা হয়েছে। প্রয়োজন হলে নতুন স্লট বুক করুন।',
        'NO SHOW': 'অনুপস্থিত হিসেবে চিহ্নিত। অনুগ্রহ করে কাউন্টারে যোগাযোগ করুন বা নতুন বুকিং করুন।',
        'NO-SHOW': 'অনুপস্থিত হিসেবে চিহ্নিত। অনুগ্রহ করে কাউন্টারে যোগাযোগ করুন বা নতুন বুকিং করুন।',
      },
    },
  },
  hi: {
    appTagline: 'बिज़नेस मैनेजमेंट सूट',
    workspace: 'कार्यक्षेत्र',
    quickAdd: 'त्वरित जोड़ें',
    searchPlaceholder: 'ग्राहक, आवेदन, मॉड्यूल खोजें...',
    notifications: 'सूचनाएं',
    markAllRead: 'सभी पढ़ा हुआ मानें',
    signOut: 'लॉग आउट',
    lightMode: 'लाइट',
    darkMode: 'डार्क',
    brightness: 'ब्राइटनेस',
    screenBrightness: 'स्क्रीन ब्राइटनेस',
    brightnessReset: 'रीसेट',
    brightnessDecrease: 'ब्राइटनेस कम करें',
    brightnessIncrease: 'ब्राइटनेस बढ़ाएं',
    brightnessSavedHint: 'सभी पेज, मोडल और थीम पर लागू · ब्राउज़र में सहेजा गया',
    saveChanges: 'परिवर्तन सहेजें',
    cancel: 'रद्द करें',
    confirm: 'पुष्टि करें',
    refreshView: 'डेटा रीफ़्रेश करें',
    newApplication: 'नया आवेदन',
    addCustomer: 'ग्राहक जोड़ें',
    newPayment: 'नया भुगतान',
    createReceipt: 'रसीद बनाएं',
    addExpense: 'खर्च जोड़ें',
    quickActions: 'त्वरित कार्य',
    operationsDashboard: 'ऑपरेशंस डैशबोर्ड',
    today: 'आज',
    thisWeek: 'इस सप्ताह',
    thisMonth: 'इस माह',
    customizableWidgets: 'विजेट कस्टमाइज़',
    masterSettingsTitle: 'मास्टर सेटिंग्स और ग्लोबल कॉन्फ़िगरेशन',
    masterSettingsSubtitle: 'MUN COMPUTER के लिए कंपनी प्रोफ़ाइल, सेवा दरें, भाषा, सुरक्षा, बैकअप और अनुमोदन नियंत्रण।',
    searchSettingsPlaceholder: 'सेटिंग्स मॉड्यूल खोजें...',
    managerProposalBanner: 'प्रबंधक एक्सेस मोड: सीधे मास्टर सेटिंग्स परिवर्तन के लिए एडमिन अनुमोदन आवश्यक है। आप अनुमत मॉड्यूल के लिए प्रस्ताव भेज सकते हैं।',
    navGroups: {
      Overview: 'अवलोकन',
      'CSC Digital Center': 'सीएससी डिजिटल केंद्र',
      'Citizen Portal': 'नागरिक पोर्टल',
      Operations: 'संचालन',
      'IndianOil LPG Management': 'इंडियनऑयल एलपीजी प्रबंधन',
      Finance: 'वित्त',
      'Catalog & Team': 'कैटलॉग और टीम',
      'Reports & BI': 'रिपोर्ट और विश्लेषण',
      'Security & Access': 'सुरक्षा और एक्सेस',
      'Quality & Release': 'गुणवत्ता और रिलीज़ (QA)',
      System: 'सिस्टम',
    },
    navLabels: {
      dashboard: 'डैशबोर्ड',
      customers: 'ग्राहक',
      services: 'सेवाएं',
      applications: 'आवेदन',
      appointments: 'अपॉइंटमेंट',
      feedback: 'फीडबैक और रिवार्ड्स',
      transactions: 'लेनदेन',
      'bills-receipts': 'बिल और रसीद',
      'wbsedcl-billing': 'WBSEDCL बिल भुगतान',
      'indianoil-lpg': 'इंडियनऑयल एलपीजी प्रबंधन',
      cashbook: 'कैशबुक',
      expenses: 'खर्च',
      income: 'आय',
      'finance-hub': 'फाइनेंशियल इंजन (01–94)',
      'chart-of-accounts': 'अकाउंट चार्ट और वाउचर',
      'banking-csp': 'बैंकिंग, BRS और PNB CSP',
      employees: 'एचआर और पेरोल प्रबंधन',
      products: 'उत्पाद और POS',
      inventory: 'इन्वेंटरी और COGS',
      users: 'उपयोगकर्ता प्रबंधन',
      'add-user': 'नया उपयोगकर्ता जोड़ें',
      roles: 'भूमिका प्रबंधन',
      permissions: 'अनुमति मैट्रिक्स',
      'registration-requests': 'पंजीकरण अनुरोध',
      approvals: 'अनुमोदन प्रबंधन',
      'login-history': 'लॉगिन इतिहास',
      'security-logs': 'सुरक्षा और ऑडिट लॉग',
      sessions: 'सत्र प्रबंधन',
      'security-dashboard': 'सुरक्षा और थ्रेट केंद्र',
      'device-monitoring': 'डिवाइस और OTP लॉग',
      'backup-recovery': 'बैकअप और रीस्टोर DR',
      'data-recovery': 'डेटा रिकवरी आर्काइव',
      'user-profile': 'मेरी प्रोफ़ाइल',
      reports: 'रिपोर्टिंग डैशबोर्ड',
      'reports-catalog': 'सभी रिपोर्ट केंद्र',
      'reports-analytics': 'बिजनेस एनालिटिक्स',
      'reports-builder': 'कस्टम रिपोर्ट बिल्डर',
      'reports-scheduler': 'शेड्यूल्ड रिपोर्ट्स',
      'reports-archive': 'आर्काइव और रिपोर्ट ऑडिट',
      notifications: 'सूचनाएं',
      'master-settings': 'मास्टर सेटिंग्स',
      'qa-dashboard': 'QA कार्यकारी डैशबोर्ड',
      'qa-workbench': 'टेस्ट निष्पादन कार्यक्षेत्र',
      'qa-bugs': 'बग, सुरक्षा और प्रदर्शन',
      'qa-release': 'UAT, मिलान और रिलीज़ अनुमोदन',
      'csc-services-root': 'सेवाएं',
      'csc-service-categories': 'सेवा श्रेणियाँ',
      'csc-services': 'उप-सेवाएं (663)',
      'csc-pvc': 'पीवीसी कार्ड प्रिंटिंग डेस्क',
      'csc-orders': 'सीएससी ऑर्डर और डॉक वॉल्ट',
      'csc-grievances': 'शिकायत और आरटीआई ट्रैकर',
      'csc-schemes': 'सरकारी योजना हब',
      'csc-operators': 'ऑपरेटर नियंत्रण (11 अनुमतियाँ)',
      'annapurna-yojana': 'अन्नपूर्णा योजना केस',
      'customer-portal': 'नागरिक स्व-सेवा पोर्टल',
      settings: 'सिस्टम आर्किटेक्चर',
    },
    dashboardWidgets: {
      'Total Customers': 'कुल ग्राहक',
      'Total Applications': 'कुल आवेदन',
      'Today Collection': 'आज का संग्रह',
      'Pending Payments': 'बकाया भुगतान',
      'Total Expenses': 'कुल खर्च',
      'Today Profit': 'आज का लाभ',
      'Recent Activities': 'हाल की गतिविधियाँ',
      'Pending Approvals': 'लंबित अनुमोदन',
      'Service-wise Reports': 'सेवा-वार रिपोर्ट',
      'Monthly Collection': 'मासिक संग्रह',
    },
    reportsTitle: 'रिपोर्ट और एक्सपोर्ट केंद्र',
    exportPdf: 'प्रिंट / PDF सहेजें',
    exportCsv: 'CSV एक्सपोर्ट',
    exportExcel: 'Excel (.xls) एक्सपोर्ट',
    publicBooking: {
      sendOtpDisabledReason: 'एक मान्य 10 अंकों का मोबाइल नंबर दर्ज करें।',
      step1VerifyOtpHint: 'आगे बढ़ने के लिए SMS OTP से अपना मोबाइल नंबर सत्यापित करें।',
      step1NameRequiredHint: 'चरण 2 पर जाने के लिए आवेदक का पूरा नाम दर्ज करें।',
      step2SelectServiceReason: 'आगे बढ़ने के लिए कम से कम एक सेवा चुनें।',
    },
    trackSlip: {
      pageTitle: 'अपॉइंटमेंट ट्रैक और स्लिप डाउनलोड',
      pageSubtitle: 'सुरक्षा कोड के साथ अपना संदर्भ / अपॉइंटमेंट आईडी और पंजीकृत 10 अंकों का मोबाइल नंबर दोनों दर्ज करें।',
      scanQr: 'QR स्कैन करें',
      referenceLabel: 'अपॉइंटमेंट आईडी / संदर्भ संख्या',
      referencePlaceholder: 'जैसे MAP-2026-27-000001',
      trackingTokenLabel: 'ट्रैकिंग टोकन (वैकल्पिक)',
      trackingTokenPlaceholder: 'स्लिप या QR से टोकन',
      mobileLabel: 'पंजीकृत मोबाइल नंबर',
      mobilePlaceholder: '10 अंकों का मोबाइल नंबर',
      captchaLabel: 'सुरक्षा कोड (CAPTCHA)',
      captchaPlaceholder: 'दिखाया गया कोड दर्ज करें',
      captchaRefresh: 'नया कोड',
      captchaLoading: 'सुरक्षा कोड लोड हो रहा है...',
      captchaLoadError: 'सुरक्षा कोड लोड नहीं हो सका। पुनः प्रयास करें।',
      viewSlipBtn: 'अपॉइंटमेंट स्लिप देखें',
      findSlipBtn: 'स्लिप खोजें',
      lookingUp: 'बुकिंग जांची जा रही है...',
      retryBtn: 'पुनः प्रयास करें',
      clearBtn: 'साफ़ करें',
      printSlipBtn: 'स्लिप प्रिंट करें',
      downloadPdfBtn: 'PDF डाउनलोड',
      maskedBadge: 'गोपनीयता-सुरक्षित प्रति',
      staffBadge: 'पूर्ण स्टाफ प्रति',
      privacyNote: 'गोपनीयता के लिए सार्वजनिक खोज में मोबाइल नंबर, नाम, ग्राहक आईडी और आंतरिक टिप्पणियाँ छिपाई जाती हैं।',
      errRefAndMobileRequired: 'अपना संदर्भ / अपॉइंटमेंट आईडी और पंजीकृत 10 अंकों का मोबाइल नंबर दोनों दर्ज करें।',
      errInvalidMobile: '6-9 से शुरू होने वाला मान्य 10 अंकों का मोबाइल नंबर दर्ज करें।',
      errCaptchaRequired: 'आगे बढ़ने के लिए ऊपर दिखाया गया सुरक्षा कोड दर्ज करें।',
      errNotFound: 'कोई मेल खाने वाली अपॉइंटमेंट स्लिप नहीं मिली। कृपया संदर्भ संख्या और मोबाइल नंबर जांचें।',
      errRateLimited: 'बहुत अधिक प्रयास हुए। कृपया कुछ मिनट बाद पुनः प्रयास करें।',
      errGeneric: 'अभी अपॉइंटमेंट स्लिप प्राप्त नहीं हो सकी। कृपया पुनः प्रयास करें।',
      qrNoticeWithToken: 'QR से विवरण प्राप्त हुए। स्लिप देखने के लिए पंजीकृत मोबाइल नंबर और सुरक्षा कोड दर्ज करें।',
      qrNoticeNoToken: 'QR से अपॉइंटमेंट आईडी भरी गई। स्लिप देखने के लिए मोबाइल नंबर और सुरक्षा कोड दर्ज करें।',
      slipTitle: 'अपॉइंटमेंट पुष्टि स्लिप',
      customerHeading: 'ग्राहक',
      scheduleHeading: 'समय-सारणी (IST)',
      servicesHeading: 'सेवाएँ',
      timelineHeading: 'बुकिंग स्थिति टाइमलाइन',
      auditHeading: 'ऑडिट इतिहास',
      loadingAudit: 'ऑडिट लॉग लोड हो रहे हैं...',
      tokenLabel: 'टोकन',
      dateLabel: 'दिनांक',
      unitSingular: 'यूनिट',
      unitPlural: 'यूनिट',
      minutesShort: 'मिनट',
      statusLabels: {
        CONFIRMED: 'पुष्ट',
        BOOKED: 'बुक किया गया',
        PENDING: 'लंबित',
        'PENDING APPROVAL': 'अनुमोदन लंबित',
        RESCHEDULED: 'पुनर्निर्धारित',
        'CHECKED IN': 'चेक-इन',
        'CHECKED-IN': 'चेक-इन',
        'IN PROGRESS': 'प्रगति पर',
        'IN-PROGRESS': 'प्रगति पर',
        SERVING: 'सेवा जारी',
        COMPLETED: 'पूर्ण',
        CANCELLED: 'रद्द',
        'NO SHOW': 'अनुपस्थित',
        'NO-SHOW': 'अनुपस्थित',
      },
      statusGuidance: {
        CONFIRMED: 'कृपया अपने निर्धारित समय से 10 मिनट पहले मूल दस्तावेज़ों के साथ पहुँचें।',
        BOOKED: 'कृपया अपने निर्धारित समय से 10 मिनट पहले मूल दस्तावेज़ों के साथ पहुँचें।',
        PENDING: 'आपका बुकिंग अनुरोध MUN COMPUTER डेस्क की पुष्टि के लिए लंबित है।',
        'PENDING APPROVAL': 'आपका बुकिंग अनुरोध MUN COMPUTER डेस्क की पुष्टि के लिए लंबित है।',
        RESCHEDULED: 'यह अपॉइंटमेंट पुनर्निर्धारित हुआ है। कृपया नई तिथि और समय का पालन करें।',
        'CHECKED IN': 'आपका चेक-इन हो चुका है। कृपया अपना टोकन पुकारे जाने की प्रतीक्षा करें।',
        'CHECKED-IN': 'आपका चेक-इन हो चुका है। कृपया अपना टोकन पुकारे जाने की प्रतीक्षा करें।',
        'IN PROGRESS': 'काउंटर पर आपकी सेवा वर्तमान में चल रही है।',
        'IN-PROGRESS': 'काउंटर पर आपकी सेवा वर्तमान में चल रही है।',
        SERVING: 'काउंटर पर आपकी सेवा वर्तमान में चल रही है।',
        COMPLETED: 'सेवा पूर्ण हुई। MUN COMPUTER आने के लिए धन्यवाद।',
        CANCELLED: 'यह अपॉइंटमेंट रद्द कर दिया गया है। आवश्यकता होने पर नया स्लॉट बुक करें।',
        'NO SHOW': 'अनुपस्थित चिह्नित। कृपया काउंटर से संपर्क करें या नई बुकिंग करें।',
        'NO-SHOW': 'अनुपस्थित चिह्नित। कृपया काउंटर से संपर्क करें या नई बुकिंग करें।',
      },
    },
  },
};

interface LanguageContextValue {
  language: LanguageCode;
  setLanguage: (lang: LanguageCode) => void;
  t: TranslationDictionary;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'en',
  setLanguage: () => {},
  t: TRANSLATIONS.en,
});

export const LanguageProvider: React.FC<{
  language: LanguageCode;
  onChangeLanguage: (lang: LanguageCode) => void;
  children: React.ReactNode;
}> = ({ language, onChangeLanguage, children }) => {
  return React.createElement(
    LanguageContext.Provider,
    {
      value: {
        language,
        setLanguage: onChangeLanguage,
        t: TRANSLATIONS[language] ?? TRANSLATIONS.en,
      },
    },
    children
  );
};

export function useLanguage() {
  return useContext(LanguageContext);
}
